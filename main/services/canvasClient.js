'use strict';

// Polite Canvas LMS REST + GraphQL client.
// Handles RFC 5988 Link pagination (numeric & cursor bookmarks), 401 token expiry (without clearing cache),
// 429 & 403 Rate Limit Exceeded backoff, X-Rate-Limit-Remaining pacing, cross-origin Authorization stripping,
// 3-step file uploads, and guarded assignment submission (confirm === true required).
const fs = require('fs');
const path = require('path');
const { normalizeCanvasUrl, isSameOrigin, normalizeCanvasFileUrl } = require('./canvasUrl');

const MAX_PAGES_DEFAULT = 50;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']);

function parseNextLink(linkHeader) {
  const raw = String(linkHeader || '');
  if (!raw) return null;
  for (const part of raw.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel\s*=\s*"?next"?/i);
    if (m && m[1]) return m[1];
  }
  return null;
}

function sniffImageMime(buf, headerType = '') {
  const cleanHdr = String(headerType || '').split(';')[0].trim().toLowerCase();
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.slice(0, 6).toString('ascii').match(/^GIF8[79]a$/)) return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (cleanHdr === 'image/svg+xml' || /^\s*(<\?xml[\s\S]*?)?<svg\b/i.test(buf.slice(0, 512).toString('utf8'))) return 'image/svg+xml';
  return '';
}

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function createCanvasError(message, { status = 0, code = 'CANVAS_ERROR', tokenExpired = false, rateLimited = false, forbidden = false } = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.tokenExpired = tokenExpired;
  err.rateLimited = rateLimited;
  err.forbidden = forbidden;
  return err;
}

/** What Canvas says went wrong, out of the few shapes its error answers take. */
function canvasReason(text) {
  let json = null;
  try { json = JSON.parse(text); } catch { return ''; }
  const errors = json?.errors;
  const found = [];
  const collect = (v) => {
    if (typeof v === 'string') found.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      if (typeof v.message === 'string') found.push(v.message);
      else Object.values(v).forEach(collect);
    }
  };
  collect(errors ?? json?.message ?? json?.error);
  return found.map((m) => m.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 3).join(' ').slice(0, 240);
}

/** Canvas answers 401 both for a bad token and for a page this person may not see. Only the first signs you out. */
function isTokenRejected(headers, text) {
  let status = '';
  try { status = String(JSON.parse(text)?.status || ''); } catch { /* not JSON */ }
  if (status === 'unauthorized') return false;
  if (headers?.get?.('www-authenticate') || status === 'unauthenticated') return true;
  return !/not authorized|unauthorized/i.test(canvasReason(text));
}

/** True when Canvas answered that this part of a course is closed to this person, not when it could not be reached. */
function isClosedToUser(err) {
  return !err?.tokenExpired && (Boolean(err?.forbidden) || err?.status === 403 || err?.status === 404);
}

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

class CanvasClient {
  constructor({ store, fetchImpl = null, minSpacingMs = 100 } = {}) {
    this.store = store;
    this._fetch = fetchImpl || ((...args) => globalThis.fetch(...args));
    this.minSpacingMs = Math.max(0, Number(minSpacingMs) || 0);
    this._nextReqAt = 0;
    this._turn = Promise.resolve();
    this._remaining = 600;
    this._newQuizzesAvailable = null; // null = unprobed, true/false = cached
    this.tokenExpired = false;
    this.baseUrl = '';
    this.token = '';
    this.reloadConfig();
  }

  reloadConfig() {
    const s = this.store?.get?.() || {};
    this.baseUrl = normalizeCanvasUrl(s.baseUrl || '');
    this.token = String(s.token || '').trim();
    this.tokenExpired = false;
    this._newQuizzesAvailable = null;
  }

  get isAuthenticated() {
    return Boolean(this.baseUrl && this.token && !this.tokenExpired);
  }

  getAuthHeaders(targetUrl) {
    if (!this.token || !this.baseUrl || !isSameOrigin(targetUrl, this.baseUrl)) return {};
    return { Authorization: `Bearer ${this.token}` };
  }

  buildDownloadRequest(fileRef = {}) {
    const rawUrl = String(fileRef.fileurl || fileRef.url || '').trim();
    const resolved = rawUrl && this.baseUrl ? new URL(rawUrl, this.baseUrl).href : rawUrl;
    return {
      url: resolved,
      headers: this.getAuthHeaders(resolved),
    };
  }

  /** Requests started together go out one after another. Each gap counts from the request before it, so a busy computer sends no burst. */
  _pace() {
    this._turn = this._turn.then(async () => {
      const wait = this._nextReqAt - Date.now();
      if (wait > 0) await sleep(wait);
      this._nextReqAt = Date.now() + this.minSpacingMs + (this._remaining < 50 ? 600 : 0);
    });
    return this._turn;
  }

  /** fetch() with a time limit and an error a student can act on. */
  async _send(url, init, { signal = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    try {
      return await this._fetch(url, { ...init, signal: withTimeout(signal, timeoutMs) });
    } catch (err) {
      if (signal?.aborted) throw err;
      const slow = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw createCanvasError(
        slow ? 'Canvas took too long to answer. Try again in a moment.' : 'Could not reach Canvas. Check your internet connection and the site address.',
        { code: slow ? 'TIMEOUT' : 'OFFLINE' }
      );
    }
  }

  async request(pathOrUrl, { method = 'GET', body = null, headers = {}, signal = null, raw = false, retries = 2 } = {}) {
    if (!this.baseUrl || !this.token) {
      throw createCanvasError('Not signed in to Canvas.', { status: 401, code: 'NOT_AUTHENTICATED' });
    }
    const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${this.baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
    if (!isSameOrigin(url, this.baseUrl)) {
      throw createCanvasError('Refusing to send Canvas credentials to a different origin.', { code: 'CROSS_ORIGIN_REFUSED' });
    }

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      await this._pace();
      const reqHeaders = {
        Accept: 'application/json',
        ...this.getAuthHeaders(url),
        ...headers,
      };
      const init = { method, headers: reqHeaders };
      if (body !== null && body !== undefined) {
        if (typeof body === 'string' || body instanceof Uint8Array || (typeof FormData !== 'undefined' && body instanceof FormData)) {
          init.body = body;
        } else {
          reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
          init.body = JSON.stringify(body);
        }
      }

      const res = await this._send(url, init, { signal });
      const rem = res.headers?.get?.('x-rate-limit-remaining');
      if (rem !== null && rem !== undefined && Number.isFinite(Number(rem))) {
        this._remaining = Number(rem);
      }

      const text = raw && res.ok ? '' : await res.text();
      if (res.status === 401 && isTokenRejected(res.headers, text)) {
        this.tokenExpired = true;
        throw createCanvasError('Your Canvas access token is invalid or expired. Please reconnect in Settings → Accounts.', {
          status: 401,
          code: 'TOKEN_EXPIRED',
          tokenExpired: true,
        });
      }

      const isRateLimit403 = res.status === 403 && this._remaining <= 0;
      const looksRateLimited = isRateLimit403 || res.status === 429 || (res.status === 403 && /rate limit/i.test(text));
      if (looksRateLimited) {
        if (attempt < retries) {
          const retryAfter = Number(res.headers?.get?.('retry-after') || 0);
          await sleep(retryAfter > 0 ? retryAfter * 1000 : 1200 * (attempt + 1));
          continue;
        }
        throw createCanvasError('Canvas rate limit reached. Please wait a moment and try again.', {
          status: res.status,
          code: 'RATE_LIMITED',
          rateLimited: true,
        });
      }

      if (res.status === 403 || res.status === 401) {
        throw createCanvasError('Canvas denied access to this item (it may be hidden or locked by your instructor).', {
          status: res.status,
          code: 'FORBIDDEN',
          forbidden: true,
        });
      }

      if (res.status === 404) {
        throw createCanvasError('Canvas has nothing here: it was removed, or it is not open to you.', { status: 404, code: 'NOT_FOUND' });
      }

      if (!res.ok) {
        const why = canvasReason(text);
        throw createCanvasError(why ? `Canvas: ${why}` : `Canvas had a problem answering (HTTP ${res.status}). Try again later.`, { status: res.status });
      }

      if (raw) return res;
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, headers: res.headers, json, text };
    }
  }

  /**
   * Follows RFC 5988 Link rel="next" URLs verbatim (supports both numeric page=N and cursor page=first bookmarks).
   */
  async fetchAllPages(pathOrUrl, { maxPages = MAX_PAGES_DEFAULT, signal = null } = {}) {
    const first = pathOrUrl.includes('per_page=') ? pathOrUrl : `${pathOrUrl}${pathOrUrl.includes('?') ? '&' : '?'}per_page=100`;
    const out = [];
    let nextUrl = first;
    let pages = 0;
    while (nextUrl && pages < maxPages) {
      pages += 1;
      const res = await this.request(nextUrl, { signal });
      if (Array.isArray(res.json)) out.push(...res.json);
      else if (res.json && typeof res.json === 'object') return res.json;
      const link = res.headers?.get?.('link') || '';
      const rawNext = parseNextLink(link);
      nextUrl = rawNext && isSameOrigin(rawNext, this.baseUrl) ? rawNext : null;
    }
    return out;
  }

  async graphql(query, variables = {}) {
    const res = await this.request('/api/graphql', { method: 'POST', body: { query, variables } });
    return res.json;
  }

  /** Fetches a Canvas file safely, stripping Authorization/Cookie on any cross-origin 302 redirect (e.g. S3). */
  async fetchBinarySafe(fileUrl, { maxBytes = MAX_INLINE_IMAGE_BYTES, signal = null } = {}) {
    let currentUrl = new URL(String(fileUrl), this.baseUrl).href;
    let headers = { ...this.getAuthHeaders(currentUrl) };
    let res = null;
    for (let hop = 0; hop <= 5; hop += 1) {
      res = await this._send(currentUrl, { method: 'GET', headers, redirect: 'manual' }, { signal });
      if (!REDIRECT_STATUSES.has(res.status)) break;
      const loc = res.headers?.get?.('location');
      if (!loc) break;
      const nextUrl = new URL(loc, currentUrl).href;
      if (!isSameOrigin(nextUrl, this.baseUrl)) headers = {};
      currentUrl = nextUrl;
    }
    if (!res || !res.ok) throw createCanvasError(`Failed to fetch Canvas file (HTTP ${res ? res.status : 'error'})`, { status: res?.status || 0 });
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) throw createCanvasError('Canvas image exceeds inline preview limit.');
    return { buffer: Buffer.from(ab), contentType: res.headers?.get?.('content-type') || '' };
  }

  async fetchInlineImageDataUrl(rawUrl) {
    if (!this.isAuthenticated) return '';
    if (!isSameOrigin(rawUrl, this.baseUrl)) return '';
    try {
      const { buffer, contentType } = await this.fetchBinarySafe(rawUrl, { maxBytes: MAX_INLINE_IMAGE_BYTES });
      const mime = sniffImageMime(buffer, contentType);
      if (!mime || !ALLOWED_IMAGE_MIME.has(mime)) return '';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch {
      return '';
    }
  }

  // ---- Core Read Endpoints ----
  getProfile() {
    return this.request('/api/v1/users/self/profile').then((r) => r.json);
  }
  getCourses() {
    return this.fetchAllPages('/api/v1/courses?enrollment_state=active&include[]=term&include[]=total_scores&include[]=teachers&include[]=course_image&include[]=syllabus_body&include[]=favorites');
  }
  getCourseTabs(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/tabs`);
  }
  getModules(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/modules?include[]=items&include[]=content_details`);
  }
  getAssignmentGroups(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/assignment_groups?include[]=assignments&include[]=submission&include[]=discussion_topic`);
  }
  getAssignments(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/assignments?include[]=submission&include[]=rubric`);
  }
  getAssignmentSubmission(courseId, assignmentId) {
    return this.request(`/api/v1/courses/${courseId}/assignments/${assignmentId}/submissions/self?include[]=submission_history&include[]=submission_comments&include[]=rubric_assessment`).then((r) => r.json);
  }
  getPages(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/pages`);
  }
  getPage(courseId, slug) {
    return this.request(`/api/v1/courses/${courseId}/pages/${encodeURIComponent(slug)}`).then((r) => r.json);
  }
  getFolders(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/folders`);
  }
  getFiles(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/files`);
  }
  getFilePublicUrl(fileId) {
    return this.request(`/api/v1/files/${fileId}/public_url`).then((r) => r.json?.public_url || '');
  }
  getDiscussions(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/discussion_topics`);
  }
  /** Canvas leaves announcements out of a course's discussions unless they are asked for. */
  getCourseAnnouncements(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/discussion_topics?only_announcements=true`);
  }
  getDiscussionView(courseId, topicId) {
    return this.request(`/api/v1/courses/${courseId}/discussion_topics/${topicId}/view?include_new_entries=1`).then((r) => r.json);
  }
  getAnnouncements(courseIds = []) {
    if (!courseIds.length) return Promise.resolve([]);
    const qs = courseIds.map((id) => `context_codes[]=course_${encodeURIComponent(id)}`).join('&');
    return this.fetchAllPages(`/api/v1/announcements?${qs}&active_only=true`);
  }
  getPeople(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/users?include[]=enrollments&include[]=email`);
  }
  getEnrollments(courseId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/enrollments?user_id=self&include[]=grades`);
  }
  getConversations() {
    return this.fetchAllPages('/api/v1/conversations');
  }
  getConversation(id) {
    return this.request(`/api/v1/conversations/${id}`).then((r) => r.json);
  }
  getTodo() {
    return this.fetchAllPages('/api/v1/users/self/todo');
  }
  getPlannerNotes() {
    return this.fetchAllPages('/api/v1/planner_notes');
  }
  createPlannerNote({ title, details = '', todo_date = '', course_id = null } = {}) {
    const body = { title: String(title || '').trim(), details: String(details || '').trim() };
    if (!body.title) throw createCanvasError('Planner note title is required.');
    if (todo_date) body.todo_date = todo_date;
    if (course_id) body.course_id = course_id;
    return this.request('/api/v1/planner_notes', { method: 'POST', body }).then((r) => r.json);
  }
  updatePlannerNote(id, patch = {}) {
    const noteId = encodeURIComponent(String(id || '').trim());
    if (!noteId) throw createCanvasError('Planner note id is required.');
    const body = {};
    if (patch.title !== undefined) body.title = String(patch.title || '').trim();
    if (patch.details !== undefined) body.details = String(patch.details || '').trim();
    if (patch.todo_date !== undefined) body.todo_date = patch.todo_date || null;
    if (patch.course_id !== undefined) body.course_id = patch.course_id || null;
    return this.request(`/api/v1/planner_notes/${noteId}`, { method: 'PUT', body }).then((r) => r.json);
  }
  deletePlannerNote(id) {
    const noteId = encodeURIComponent(String(id || '').trim());
    if (!noteId) throw createCanvasError('Planner note id is required.');
    return this.request(`/api/v1/planner_notes/${noteId}`, { method: 'DELETE' }).then((r) => r.json);
  }
  async setPlannerNoteComplete(noteId, markedComplete) {
    const numId = Number(noteId);
    if (!Number.isFinite(numId) || numId <= 0) throw createCanvasError('Valid planner note id is required.');
    const complete = Boolean(markedComplete);
    const overrides = await this.fetchAllPages('/api/v1/planner/overrides').catch(() => []);
    const existing = (Array.isArray(overrides) ? overrides : []).find(
      (o) => o?.plannable_type === 'planner_note' && Number(o?.plannable_id) === numId
    );
    if (existing?.id) {
      return this.request(`/api/v1/planner/overrides/${encodeURIComponent(existing.id)}`, {
        method: 'PUT',
        body: { marked_complete: complete },
      }).then((r) => r.json);
    }
    return this.request('/api/v1/planner/overrides', {
      method: 'POST',
      body: { plannable_type: 'planner_note', plannable_id: numId, marked_complete: complete },
    }).then((r) => r.json);
  }
  dismissTodo(ignoreUrl) {
    const raw = String(ignoreUrl || '').trim();
    if (!raw || !this.baseUrl) throw createCanvasError('Invalid Canvas To-Do dismiss URL.');
    let parsed;
    let base;
    try {
      base = new URL(this.baseUrl);
      parsed = new URL(raw, base);
    } catch {
      throw createCanvasError('Invalid Canvas To-Do dismiss URL.');
    }
    // Strictly same-origin and scoped to the user's self To-Do ignore endpoint (never mutates coursework).
    if (parsed.origin !== base.origin || !parsed.pathname.startsWith('/api/v1/users/self/todo')) {
      throw createCanvasError('Refusing to dismiss a To-Do URL outside Canvas self/todo.');
    }
    return this.request(`${parsed.pathname}${parsed.search}`, { method: 'DELETE' }).then((r) => r.json);
  }
  /** The person's own events and those of their courses. Canvas takes ten calendars per request. */
  async getCalendarEvents(courseIds = []) {
    const start = new Date(Date.now() - 14 * 86400000).toISOString();
    const end = new Date(Date.now() + 90 * 86400000).toISOString();
    const base = `/api/v1/calendar_events?type=event&start_date=${encodeURIComponent(start)}&end_date=${encodeURIComponent(end)}`;
    const eventsOf = async (ids) => {
      try {
        return await this.fetchAllPages(base + ids.map((id) => `&context_codes[]=course_${encodeURIComponent(id)}`).join(''));
      } catch (err) {
        if (!isClosedToUser(err)) throw err;
        // Canvas refuses the whole request when one of its courses is closed: ask for each course on its own.
        const out = [];
        if (ids.length > 1) for (const id of ids) out.push(...await eventsOf([id]));
        return out;
      }
    };
    const out = [...await this.fetchAllPages(base)];
    for (let i = 0; i < courseIds.length; i += 10) out.push(...await eventsOf(courseIds.slice(i, i + 10)));
    return out;
  }

  // ---- Quizzes (Classic + New Quizzes detection & graceful fallback) ----
  /** `courseAssignments`: the course's assignments when the caller has them already, which saves a request. */
  async getQuizzes(courseId, courseAssignments = null) {
    const orNone = (err) => {
      if (isClosedToUser(err)) return [];
      throw err;
    };
    const [classic, assignments] = await Promise.all([
      this.fetchAllPages(`/api/v1/courses/${courseId}/quizzes`).catch(orNone),
      courseAssignments || this.fetchAllPages(`/api/v1/courses/${courseId}/assignments`).catch(orNone),
    ]);
    const list = (Array.isArray(classic) ? classic : []).map((q) => ({ ...q, engine: 'classic' }));
    const seenAssign = new Set(list.map((q) => String(q.assignment_id || '')));
    // Hosted Canvas New Quizzes show up as assignments with is_quiz_lti_assignment: true.
    for (const a of Array.isArray(assignments) ? assignments : []) {
      if ((a.is_quiz_lti_assignment || a.is_quiz_assignment) && !seenAssign.has(String(a.id))) {
        list.push({
          id: `lti-${a.id}`,
          assignment_id: a.id,
          title: a.name,
          description: a.description || '',
          due_at: a.due_at,
          lock_at: a.lock_at,
          unlock_at: a.unlock_at,
          points_possible: a.points_possible,
          allowed_attempts: a.allowed_attempts ?? -1,
          published: a.published !== false,
          locked_for_user: Boolean(a.locked_for_user),
          html_url: a.html_url,
          engine: 'new',
        });
      }
    }
    return list;
  }

  getQuizSubmissions(courseId, quizId) {
    return this.request(`/api/v1/courses/${courseId}/quizzes/${quizId}/submissions`).then((r) => r.json?.quiz_submissions || []);
  }
  getQuizSubmissionQuestions(quizSubmissionId) {
    return this.request(`/api/v1/quiz_submissions/${quizSubmissionId}/questions?include[]=quiz_question`).then((r) => r.json?.quiz_submission_questions || []);
  }
  getQuizQuestionsAdmin(courseId, quizId) {
    return this.fetchAllPages(`/api/v1/courses/${courseId}/quizzes/${quizId}/questions`);
  }

  async getNewQuizItems(courseId, assignmentId) {
    const reason = 'This Canvas site does not let students read New Quizzes questions.';
    if (this._newQuizzesAvailable === false) return { available: false, items: [], reason };
    try {
      const items = await this.fetchAllPages(`/api/quiz/v1/courses/${courseId}/quizzes/${assignmentId}/items`);
      this._newQuizzesAvailable = true;
      return { available: true, items: Array.isArray(items) ? items : [] };
    } catch (err) {
      if (isClosedToUser(err) || err.status === 501) {
        // 404 and 501 mean the whole API is missing; a refusal is about this one quiz.
        if (!err.forbidden) this._newQuizzesAvailable = false;
        return { available: false, items: [], reason };
      }
      throw err;
    }
  }

  // ---- OfflineVault Adapter ----
  /**
   * Every file of a course. A part the course hides counts as empty; when Canvas cannot be reached this throws,
   * because PolyKit removes the offline copy of any file missing from a finished list.
   */
  async listCourseFilesForVault(courseId, { assignments: known = null } = {}) {
    const rawId = String(courseId || '').replace(/^canvas:/, '');
    const orNone = (err) => {
      if (isClosedToUser(err)) return [];
      throw err;
    };
    const [folders, files] = await Promise.all([
      this.getFolders(rawId).catch(orNone),
      this.getFiles(rawId).catch(orNone),
    ]);
    const folderName = new Map((folders || []).map((f) => [String(f.id), f.full_name || f.name || 'Course Files']));
    const bySection = new Map();
    const seenIds = new Set();
    const seenUrls = new Set();

    const addFile = (section, f) => {
      if (!f || !f.url || f.locked_for_user || f.hidden_for_user) return;
      const fid = f.id !== undefined && f.id !== null ? String(f.id) : '';
      const cleanUrl = normalizeCanvasFileUrl(f.url) || f.url;
      if (fid && seenIds.has(fid)) return;
      if (cleanUrl && seenUrls.has(cleanUrl)) return;
      if (fid) seenIds.add(fid);
      if (cleanUrl) seenUrls.add(cleanUrl);
      const secName = section || 'Course Files';
      if (!bySection.has(secName)) bySection.set(secName, []);
      bySection.get(secName).push({
        id: fid,
        filename: f.filename || f.display_name || `file-${fid || 'item'}`,
        fileurl: cleanUrl,
        filesize: Number(f.size || 0),
        timemodified: f.updated_at ? Math.floor(Date.parse(f.updated_at) / 1000) : 0,
        mimetype: f['content-type'] || '',
      });
    };

    for (const f of files || []) {
      addFile(folderName.get(String(f.folder_id)) || 'Course Files', f);
    }

    // Fallback/augment: Module File items (works even when instructors hide the Files tab -> 403).
    const modules = await this.getModules(rawId).catch(orNone);
    for (const mod of modules || []) {
      const secName = mod.name || 'Modules';
      for (const item of mod.items || []) {
        if (item.type !== 'File' || !item.content_id) continue;
        if (seenIds.has(String(item.content_id))) continue;
        try {
          const r = await this.request(`/api/v1/files/${item.content_id}`);
          if (r?.json) addFile(secName, r.json);
        } catch (err) {
          orNone(err); // a locked or removed file is skipped
        }
      }
    }

    // Fallback/augment: Assignment attachments[].
    const assignments = known || await this.getAssignments(rawId).catch(orNone);
    for (const a of assignments || []) {
      for (const att of Array.isArray(a.attachments) ? a.attachments : []) {
        addFile('Assignments', att);
      }
    }

    return [...bySection.entries()].map(([name, modFiles]) => ({
      name,
      modules: [{ name, modname: 'resource', files: modFiles }],
    }));
  }

  /** Canvas's three-step upload. Returns the new file's id. */
  async _uploadSubmissionFile({ courseId, assignmentId, filePath }) {
    const name = path.basename(filePath);
    const failed = (why) => createCanvasError(`"${name}" could not be uploaded${why ? ` (${why})` : ''}. Nothing was submitted.`);
    let blob;
    try {
      blob = await fs.openAsBlob(filePath);
    } catch {
      throw failed('the file is gone or cannot be read');
    }
    const slot = await this.request(`/api/v1/courses/${courseId}/assignments/${assignmentId}/submissions/self/files`, {
      method: 'POST',
      body: { name, size: blob.size },
    });
    const uploadUrl = slot.json?.upload_url;
    if (!uploadUrl) throw failed('Canvas gave no upload address');
    const form = new FormData();
    for (const [k, v] of Object.entries(slot.json?.upload_params || {})) form.append(k, String(v));
    form.append('file', blob, name);
    // The upload address may be another company's storage, so it never gets the Canvas token.
    const upRes = await this._send(uploadUrl, { method: 'POST', body: form, redirect: 'manual' }, { timeoutMs: UPLOAD_TIMEOUT_MS });
    const redirected = REDIRECT_STATUSES.has(upRes.status);
    if (!redirected && !upRes.ok) throw failed(`HTTP ${upRes.status}`);
    let done = await upRes.json().catch(() => null);
    const next = upRes.headers?.get?.('location') || done?.location || '';
    if (!done?.id && next) {
      // Step 3: Canvas records the file when this address is opened.
      const confirmUrl = new URL(next, uploadUrl).href;
      done = isSameOrigin(confirmUrl, this.baseUrl)
        ? (await this.request(confirmUrl)).json
        : await this._send(confirmUrl, { method: 'GET' }).then((r) => r.json()).catch(() => null);
    }
    if (!done?.id) throw failed('Canvas did not confirm it');
    return done.id;
  }

  // ---- Guarded Write Methods (Desktop UI only; confirm === true REQUIRED for submissions) ----
  async submitAssignment({ courseId, assignmentId, submissionType, body = '', url = '', filePaths = [], confirm = false } = {}) {
    if (confirm !== true) {
      throw createCanvasError('Assignment submission cancelled: explicit confirmation (confirm: true) is required.', { code: 'CONFIRM_REQUIRED' });
    }
    const submission = { submission_type: submissionType };
    if (submissionType === 'online_text_entry') {
      submission.body = String(body || '').trim();
      if (!submission.body) throw createCanvasError('Write your response before submitting.');
    } else if (submissionType === 'online_url') {
      submission.url = String(url || '').trim();
      if (!/^https?:\/\/[^\s/]+/i.test(submission.url)) throw createCanvasError('Enter the full web address, starting with https://.');
    } else if (submissionType === 'online_upload') {
      const paths = Array.isArray(filePaths) ? filePaths : [];
      if (!paths.length) throw createCanvasError('Choose at least one file to submit.');
      // All files or none: one that fails to upload stops the submission.
      submission.file_ids = [];
      for (const fp of paths) submission.file_ids.push(await this._uploadSubmissionFile({ courseId, assignmentId, filePath: fp }));
    } else {
      throw createCanvasError(`Unsupported submission type: ${submissionType}`);
    }

    const submitted = await this.request(`/api/v1/courses/${courseId}/assignments/${assignmentId}/submissions`, {
      method: 'POST',
      body: { submission },
    });
    return submitted.json;
  }

  postDiscussionReply(courseId, topicId, message, parentEntryId = null) {
    const endpoint = parentEntryId
      ? `/api/v1/courses/${courseId}/discussion_topics/${topicId}/entries/${parentEntryId}/replies`
      : `/api/v1/courses/${courseId}/discussion_topics/${topicId}/entries`;
    return this.request(endpoint, { method: 'POST', body: { message: String(message || '') } }).then((r) => r.json);
  }

  replyConversation(conversationId, body) {
    return this.request(`/api/v1/conversations/${conversationId}/add_message`, {
      method: 'POST',
      body: { body: String(body || '') },
    }).then((r) => r.json);
  }
}

module.exports = {
  CanvasClient,
  parseNextLink,
  sniffImageMime,
  createCanvasError,
  isClosedToUser,
};
