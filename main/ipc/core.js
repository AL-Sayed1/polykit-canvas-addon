'use strict';

const { normalizeCanvasUrl, CANVAS_URL_HINT } = require('../services/canvasUrl');

const { isClosedToUser } = require('../services/canvasClient');
const { stripHtml } = require('../services/canvasHtmlSanitizer');

const COURSES_AT_ONCE = 4;
const CACHE_FILE = 'coursework_cache.json';
const SIGNED_OUT = Object.freeze({ authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null });

const toSeconds = (iso) => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
};

// Work handed in outside Canvas (on paper, or nothing to hand in) is only late when Canvas says so.
const HANDED_IN_ONLINE = new Set(['online_upload', 'online_text_entry', 'online_url', 'online_quiz', 'media_recording', 'discussion_topic', 'student_annotation']);

/** One of the statuses PolyKit's coursework data knows. */
function assignmentStatus(a, now = Date.now()) {
  const sub = a.submission || {};
  if (sub.excused || sub.workflow_state === 'graded') return 'graded';
  if (sub.workflow_state === 'submitted' || sub.workflow_state === 'pending_review') return 'submitted';
  if (sub.missing) return 'overdue';
  if (!a.due_at || Date.parse(a.due_at) >= now) return 'pending';
  const online = (a.submission_types || []).some((t) => HANDED_IN_ONLINE.has(t)) || a.is_quiz_lti_assignment;
  return online ? 'overdue' : 'unknown';
}

/** Forgets the account, what was synced for it, and the web review window's own sign-in. */
async function signOut({ api, stateStore, client, webReview }) {
  stateStore.clear();
  client.reloadConfig();
  api.cache.deleteFile(CACHE_FILE);
  api.emit('auth-changed', { ...SIGNED_OUT });
  await webReview?.clear?.();
}

function registerCoreIpc({ api, stateStore, client, webReview }) {
  api.ipc.handle('status', () => {
    const s = stateStore.get();
    return {
      success: true,
      authenticated: Boolean(s.baseUrl && s.token && !client.tokenExpired),
      tokenExpired: Boolean(client.tokenExpired),
      baseUrl: s.baseUrl,
      userInfo: s.userInfo,
    };
  });

  api.ipc.handle('saveLogin', async ({ baseUrl, token } = {}) => {
    const url = normalizeCanvasUrl(baseUrl);
    if (!url) return { success: false, message: CANVAS_URL_HINT };
    const prev = stateStore.get();
    const prevExpired = client.tokenExpired;
    // A blank token keeps the saved one, but only for the site it was saved for.
    const cleanToken = String(token || '').trim() || (url === prev.baseUrl ? prev.token : '');
    if (!cleanToken) return { success: false, message: 'Paste your Canvas access token (Account → Settings → Approved Integrations → + New Access Token).' };

    stateStore.save({ baseUrl: url, token: cleanToken });
    client.reloadConfig();
    try {
      const profile = await client.getProfile();
      stateStore.save({ baseUrl: url, token: cleanToken, userInfo: profile });
      client.reloadConfig();
      // Another site or another person: the last account's courses must not show under this one.
      const sameAccount = prev.baseUrl === url && String(prev.userInfo?.id ?? '') === String(profile?.id ?? '');
      if (!sameAccount) {
        api.cache.deleteFile(CACHE_FILE);
        await webReview?.clear?.();
      }
      api.emit('auth-changed', { authenticated: true, tokenExpired: false, baseUrl: url, userInfo: profile });
      return { success: true, baseUrl: url, userInfo: profile };
    } catch (err) {
      // Restore previous credentials if verification failed.
      stateStore.save({ baseUrl: prev.baseUrl, token: prev.token, userInfo: prev.userInfo });
      client.reloadConfig();
      client.tokenExpired = prevExpired;
      const message = err?.tokenExpired ? 'Canvas did not accept this token. Check that you copied all of it and that it has not expired.' : err?.message;
      return { success: false, message: message || 'Could not verify Canvas token.' };
    }
  });

  api.ipc.handle('logout', async () => {
    await signOut({ api, stateStore, client, webReview });
    return { success: true };
  });

  api.ipc.handle('webLogin', async () => {
    const s = stateStore.get();
    if (!s.baseUrl) return { success: false, message: 'Connect Canvas with your site URL first.' };
    return webReview.openWebLogin(s.baseUrl);
  });

  api.ipc.handle('cached', () => ({
    success: true,
    data: api.cache.readJson(CACHE_FILE, {}) || {},
  }));

  api.ipc.handle('sync', async () => {
    if (!client.isAuthenticated) {
      return { success: false, tokenExpired: Boolean(client.tokenExpired), message: client.tokenExpired ? 'Canvas token expired — reconnect to sync.' : 'Not signed in to Canvas.' };
    }
    try {
      // Without the course list there is nothing to sync, so a failure here leaves the last sync as it was.
      const courses = await client.getCourses();
      const courseIds = (courses || []).map((c) => c.id).filter(Boolean);
      const prev = api.cache.readJson(CACHE_FILE, {}) || {};
      let missed = 0;
      let workAt = Date.now(); // how new the work's statuses are
      /** Keeps what the last sync had for a part Canvas could not be asked about now. A part that is closed is empty. */
      const orKeep = (promise, kept) => promise.catch((err) => {
        if (err?.tokenExpired) throw err;
        if (isClosedToUser(err)) return null;
        missed += 1;
        return { kept: Array.isArray(kept) ? kept : [] };
      });
      const keptOf = (r) => r?.kept || null;
      const orKeepWork = async (promise, kept) => {
        const got = await orKeep(promise, kept);
        if (keptOf(got)) workAt = Math.min(workAt, Date.parse(prev.workAt || prev.syncedAt) || 0);
        return got;
      };
      const listOf = (r) => keptOf(r) || (Array.isArray(r) ? r : []);
      const ofCourse = (list, cid) => (list || []).filter((x) => String(x.courseId) === String(cid));

      const [todo, plannerNotes, calendarEvents, conversations] = await Promise.all([
        orKeep(client.getTodo(), prev.todo),
        orKeep(client.getPlannerNotes(), prev.plannerNotes),
        orKeep(client.getCalendarEvents(courseIds), prev.calendarEvents),
        orKeep(client.getConversations(), prev.messages),
      ]);
      // Every course, a few at a time: asking for all of them at once runs into Canvas's rate limit.
      const perCourse = [];
      for (let i = 0; i < courseIds.length; i += COURSES_AT_ONCE) {
        perCourse.push(...await Promise.all(courseIds.slice(i, i + COURSES_AT_ONCE).map(async (cid) => {
          const assignments = await orKeepWork(client.getAssignments(cid), ofCourse(prev.assignments, cid));
          const known = Array.isArray(assignments) ? assignments : null;
          const quizzes = await orKeepWork(client.getQuizzes(cid, known), ofCourse(prev.assessments, cid));
          return { cid, assignments, quizzes, known };
        })));
      }
      const announcements = await orKeep(client.getAnnouncements(courseIds), prev.announcements);

      const courseById = new Map((courses || []).map((c) => [String(c.id), c]));
      const flatAssignments = [];
      const flatQuizzes = [];
      const grades = [];

      for (const c of courses || []) {
        const enr = (c.enrollments || []).find((e) => e.type === 'student') || c.enrollments?.[0] || null;
        if (enr && (enr.computed_current_score !== undefined || enr.computed_current_grade)) {
          grades.push({
            courseId: String(c.id),
            courseCode: c.course_code || c.name,
            totalFormatted: enr.computed_current_grade || (enr.computed_current_score !== null ? `${enr.computed_current_score}%` : ''),
            percentage: enr.computed_current_score !== null && enr.computed_current_score !== undefined ? `${enr.computed_current_score}%` : '',
            items: [],
          });
        }
      }

      for (const { cid, assignments, quizzes } of perCourse) {
        const c = courseById.get(String(cid)) || {};
        const code = c.course_code || c.name || `Course ${cid}`;
        const statusOf = new Map(); // by assignment id, for the quizzes that are assignments too
        if (keptOf(assignments)) flatAssignments.push(...keptOf(assignments));
        else {
          for (const a of assignments || []) {
            const status = assignmentStatus(a);
            statusOf.set(String(a.id), status);
            flatAssignments.push({
              ...a,
              courseId: String(cid),
              courseCode: code,
              title: a.name,
              dueAt: toSeconds(a.due_at),
              status,
              url: a.html_url || '',
              hasFiles: Boolean((a.attachments || []).length),
            });
          }
        }
        if (keptOf(quizzes)) flatQuizzes.push(...keptOf(quizzes));
        else {
          for (const q of quizzes || []) {
            const status = statusOf.get(String(q.assignment_id || '')) || 'unknown';
            flatQuizzes.push({
              ...q,
              courseId: String(cid),
              courseCode: code,
              title: q.title,
              assignmentId: q.assignment_id ? String(q.assignment_id) : '',
              kind: q.engine === 'new' ? 'new-quiz' : 'quiz',
              openAt: toSeconds(q.unlock_at),
              closeAt: toSeconds(q.due_at || q.lock_at),
              status,
              attemptsCount: status === 'submitted' || status === 'graded' ? 1 : 0,
              graded: q.quiz_type === 'assignment' || q.engine === 'new',
              url: q.html_url || '',
            });
          }
        }
      }

      const normCourses = (courses || []).map((c) => {
        const enr = (c.enrollments || []).find((e) => e.type === 'student') || c.enrollments?.[0] || {};
        return {
          ...c,
          id: String(c.id),
          code: c.course_code || c.name || `C${c.id}`,
          title: c.name || c.course_code || `Course ${c.id}`,
          term: c.term?.name || '',
          starred: Boolean(c.is_favorite),
          currentScore: enr.computed_current_score ?? null,
          currentGrade: enr.computed_current_grade || '',
          url: `${client.baseUrl}/courses/${c.id}`,
        };
      });

      const normAnnouncements = keptOf(announcements) || listOf(announcements).map((a) => {
        const cid = String(a.context_code || '').replace(/^course_/, '');
        const c = courseById.get(cid) || {};
        return {
          ...a,
          courseId: cid,
          courseCode: c.course_code || c.name || 'Canvas',
          title: a.title,
          bodyText: stripHtml(a.message).slice(0, 600),
          author: a.author?.display_name || a.user_name || '',
          postedAt: toSeconds(a.posted_at),
          url: a.html_url || '',
        };
      });

      // File names of every course, for Spotlight's `materials:` and the materials AI tool. One course at a time.
      const materials = [];
      for (const c of normCourses) {
        const known = perCourse.find((p) => String(p.cid) === c.id)?.known || null;
        const sections = await orKeep(client.listCourseFilesForVault(c.id, { assignments: known }), ofCourse(prev.materials, c.id));
        if (keptOf(sections)) {
          materials.push(...keptOf(sections));
          continue;
        }
        for (const section of sections || []) {
          for (const file of section.modules.flatMap((mod) => mod.files)) {
            materials.push({ id: file.id, courseId: c.id, courseCode: c.code, section: section.name, name: file.filename, files: [file] });
          }
        }
      }

      const payload = {
        syncedAt: new Date().toISOString(),
        workAt: new Date(workAt).toISOString(),
        courses: normCourses,
        assignments: flatAssignments,
        assessments: flatQuizzes,
        grades,
        announcements: normAnnouncements,
        updates: [],
        teachers: [],
        materials,
        todo: listOf(todo),
        plannerNotes: listOf(plannerNotes),
        calendarEvents: listOf(calendarEvents),
        messages: keptOf(conversations) || listOf(conversations).map((conv) => ({
          ...conv,
          id: String(conv.id),
          title: conv.subject || 'Conversation',
          unreadCount: conv.workflow_state === 'unread' ? 1 : 0,
          lastText: conv.last_message || '',
          updatedAt: toSeconds(conv.last_message_at),
        })),
      };
      api.cache.writeJson(CACHE_FILE, payload);
      api.emit('coursework-updated', payload);
      return { success: true, data: payload, ...(missed ? { partial: true, message: 'Canvas did not answer for everything, so some pages show the last sync.' } : {}) };
    } catch (err) {
      if (err?.tokenExpired) {
        api.emit('auth-changed', { authenticated: false, tokenExpired: true, baseUrl: client.baseUrl, userInfo: stateStore.get().userInfo });
      }
      return { success: false, tokenExpired: Boolean(err?.tokenExpired), message: err?.message || 'Canvas sync failed.' };
    }
  });
}

/** Work handed in here stops counting as due at once, not after the next sync. */
function markSubmitted(api, assignmentId, submission) {
  const cache = api.cache.readJson(CACHE_FILE, {}) || {};
  const id = String(assignmentId);
  const isIt = (a) => String(a.id) === id;
  if (!(cache.assignments || []).some(isIt)) return;
  const next = {
    ...cache,
    workAt: new Date().toISOString(),
    assignments: cache.assignments.map((a) => (isIt(a) ? { ...a, status: 'submitted', submission: { ...(a.submission || {}), ...(submission || {}), missing: false } } : a)),
    todo: (cache.todo || []).filter((t) => String(t.assignment?.id || '') !== id),
  };
  api.cache.writeJson(CACHE_FILE, next);
  api.emit('coursework-updated', next);
}

module.exports = { registerCoreIpc, signOut, assignmentStatus, markSubmitted };
