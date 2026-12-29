'use strict';

// Official Canvas LMS addon main module for PolyKit 4.0+.
// Wires Canvas capabilities strictly through PolyKit's standard LMS-agnostic hooks.
const fs = require('fs');
const path = require('path');
const { normalizeCanvasUrl, normalizeCanvasFileUrl, matchesCanvasFileUrl } = require('./services/canvasUrl');
const { setHtmlParser } = require('./services/canvasHtmlSanitizer');
const { CanvasClient } = require('./services/canvasClient');
const { createCanvasWebReview } = require('./services/canvasWebReview');
const { registerCoreIpc, signOut, markSubmitted } = require('./ipc/core');
const { registerCoursesIpc } = require('./ipc/courses');
const { registerAssignmentsIpc } = require('./ipc/assignments');
const { registerQuizzesIpc } = require('./ipc/quizzes');
const { registerSocialIpc } = require('./ipc/social');
const { registerPlannerIpc } = require('./ipc/planner');

const CACHE_FILE = 'coursework_cache.json';

function createAddonStateStore(api) {
  /** Whose token it is and for which site. Kept beside the token, because settings may come from another computer. */
  const readAccount = () => {
    try {
      return JSON.parse(api.secrets.get('account') || 'null');
    } catch {
      return null;
    }
  };
  return {
    get() {
      const settings = api.settings.get() || {};
      const token = api.secrets.get('token') || '';
      const account = token ? readAccount() || settings : settings;
      return {
        baseUrl: normalizeCanvasUrl(account.baseUrl || ''),
        token,
        userInfo: token && account.userInfo && typeof account.userInfo === 'object' ? account.userInfo : null,
      };
    },
    save({ baseUrl, token, userInfo } = {}) {
      const was = this.get();
      const site = baseUrl !== undefined ? normalizeCanvasUrl(baseUrl) : was.baseUrl;
      const { userInfo: old, ...settings } = api.settings.get() || {};
      if (site !== settings.baseUrl || old !== undefined) api.settings.set({ ...settings, baseUrl: site }); // the site to offer next time
      if (token !== undefined ? token : was.token) api.secrets.set('account', JSON.stringify({ baseUrl: site, userInfo: (userInfo !== undefined ? userInfo : was.userInfo) || null }));
      if (token !== undefined) {
        if (token) {
          api.secrets.set('token', String(token));
          api.log.redact(String(token));
        } else {
          api.secrets.set('token', '');
          api.secrets.set('account', '');
        }
      }
      return this.get();
    },
    clear() {
      api.secrets.clear();
    },
    /** Up to 1.2.1 the account was in settings, and what Canvas answered in the data folder. */
    moveOldFiles() {
      if (api.secrets.get('token') && !readAccount()) this.save({});
      if (api.dataDir) {
        try { fs.rmSync(path.join(api.dataDir, 'dropped-files'), { recursive: true, force: true }); } catch (err) { api.log?.warn?.('dropped files', err.message); }
      }
      const old = api.data.readJson(CACHE_FILE, null);
      if (!old) return;
      if (api.secrets.get('token') && !api.cache.readJson(CACHE_FILE, null)) api.cache.writeJson(CACHE_FILE, old);
      api.data.deleteFile(CACHE_FILE);
    },
  };
}

let activeState = null;

const isDone = (item) => item.status === 'submitted' || item.status === 'graded';

/** "in 45 minutes", "in 5 hours", "in 2 days". */
function inTime(hours) {
  const say = (n, unit) => `in ${n} ${unit}${n === 1 ? '' : 's'}`;
  if (hours < 1) return say(Math.max(1, Math.round(hours * 60)), 'minute');
  if (hours < 48) return say(Math.round(hours), 'hour');
  return say(Math.round(hours / 24), 'day');
}

function activate(api) {
  if (api.html && typeof api.html.parse === 'function') setHtmlParser(api.html.parse);

  const stateStore = createAddonStateStore(api);
  stateStore.moveOldFiles();
  const initial = stateStore.get();
  if (initial.token) api.log.redact(initial.token);

  const client = new CanvasClient({ store: stateStore });
  const webReview = createCanvasWebReview({ api });
  activeState = { api, stateStore, client, webReview };

  // Remote course-file source backing PolyKit OfflineVault, DownloadManager & noteMaterials.
  api.fileSources.register({
    id: 'canvas',
    label: 'Canvas',
    isAuthenticated: () => client.isAuthenticated,
    matchesUrl: (url) => matchesCanvasFileUrl(url, client.baseUrl),
    normalizeUrl: normalizeCanvasFileUrl,
    allowedOrigin: () => client.baseUrl,
    listCourses: async (forceRefresh = false) => client.getCourses(Boolean(forceRefresh)),
    listCourseFiles: async (courseId, forceRefresh = false) => client.listCourseFilesForVault(courseId, Boolean(forceRefresh)),
    buildDownloadRequest: (fileRef) => client.buildDownloadRequest(fileRef),
    fetchDataUrl: (url) => client.fetchInlineImageDataUrl(url),
  });

  // Scoped Vimeo / YouTube Referer header rules for embedded course lectures.
  api.net.addHeaderRule({
    urls: [
      'https://player.vimeo.com/*',
      'https://www.youtube-nocookie.com/embed/*',
      'https://www.youtube.com/embed/*',
    ],
    isActive: () => client.isAuthenticated,
    setHeaders: () => (client.baseUrl ? { Referer: `${client.baseUrl}/` } : {}),
  });

  // Scheduled deadline & announcement alerts via core DeadlineNotifier.
  const quizAlert = (q, { nowSec, thresholdsHours }) => {
    const close = Number(q.closeAt || 0);
    if (!close || close <= nowSec || isDone(q)) return null;
    const hoursLeft = (close - nowSec) / 3600;
    const match = thresholdsHours.find((th) => hoursLeft <= th);
    return match ? { key: `canvas:quiz:${q.id}:${match}`, title: `Quiz closes ${inTime(hoursLeft)}`, body: `${q.courseCode || 'Canvas'}: ${q.title}` } : null;
  };
  api.notifier.addSource({
    id: 'assignments',
    check: async ({ nowSec, thresholdsHours }) => {
      if (!client.isAuthenticated) return [];
      const cached = api.cache.readJson(CACHE_FILE, {}) || {};
      const out = [];
      const quizzes = new Map((cached.assessments || []).filter((q) => q.assignment_id).map((q) => [String(q.assignment_id), q]));
      for (const a of Array.isArray(cached.assignments) ? cached.assignments : []) {
        // A quiz that is an assignment too is the same alert from both sources, so PolyKit sends it once.
        const quiz = quizzes.get(String(a.id));
        if (quiz?.closeAt) {
          const alert = quizAlert(quiz, { nowSec, thresholdsHours });
          if (alert) out.push(alert);
          continue;
        }
        const due = Number(a.dueAt || 0);
        if (!due || due <= nowSec || isDone(a)) continue;
        const hoursLeft = (due - nowSec) / 3600;
        const match = thresholdsHours.find((th) => hoursLeft <= th);
        if (!match) continue;
        out.push({ key: `canvas:assign:${a.id}:${match}`, title: `Due ${inTime(hoursLeft)}`, body: `${a.courseCode || 'Canvas'}: ${a.title || a.name}` });
      }
      return out;
    },
  });

  api.notifier.addSource({
    id: 'quizzes',
    check: async (when) => {
      if (!client.isAuthenticated) return [];
      const cached = api.cache.readJson(CACHE_FILE, {}) || {};
      return (Array.isArray(cached.assessments) ? cached.assessments : []).map((q) => quizAlert(q, when)).filter(Boolean);
    },
  });

  api.notifier.addSource({
    id: 'announcements',
    check: async () => {
      if (!client.isAuthenticated) return [];
      const cached = api.cache.readJson(CACHE_FILE, {}) || {};
      const recentCutoff = Math.floor(Date.now() / 1000) - 24 * 3600;
      return (cached.announcements || [])
        .filter((a) => Number(a.postedAt || 0) >= recentCutoff)
        .slice(0, 5)
        .map((a) => ({ key: `canvas:ann:${a.id}`, title: `${a.courseCode || 'Canvas'} Announcement`, body: a.title || '' }));
    },
  });

  api.study.addImportSource({
    id: 'canvas-quizzes',
    label: 'Canvas Quizzes',
    description: 'Import Canvas Classic and New Quizzes into Study Hub decks.',
    importSelection: async (payload = {}) => ({ success: true, cards: Array.isArray(payload.cards) ? payload.cards : [] }),
  });

  api.capabilities.provide('lms.canvas', { client, webReview });

  api.onSignOut(() => signOut({ api, stateStore, client, webReview }));

  registerCoreIpc({ api, stateStore, client, webReview });
  registerCoursesIpc({ api, client });
  registerAssignmentsIpc({ api, client, onSubmitted: (id, submission) => markSubmitted(api, id, submission) });
  registerQuizzesIpc({ api, client, webReview });
  registerSocialIpc({ api, client, stateStore });
  registerPlannerIpc({ api, client });
}

function deactivate() {
  activeState = null;
}

module.exports = { activate, deactivate, _getState: () => activeState };
