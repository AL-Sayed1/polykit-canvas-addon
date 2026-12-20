'use strict';

// Official Canvas LMS addon main module for PolyKit 4.0+.
// Wires Canvas capabilities strictly through PolyKit's standard LMS-agnostic hooks.
const { normalizeCanvasUrl, normalizeCanvasFileUrl, matchesCanvasFileUrl } = require('./services/canvasUrl');
const { setHtmlParser } = require('./services/canvasHtmlSanitizer');
const { CanvasClient } = require('./services/canvasClient');
const { createCanvasWebReview } = require('./services/canvasWebReview');
const { registerCoreIpc } = require('./ipc/core');
const { registerCoursesIpc } = require('./ipc/courses');
const { registerAssignmentsIpc } = require('./ipc/assignments');
const { registerQuizzesIpc } = require('./ipc/quizzes');
const { registerSocialIpc } = require('./ipc/social');
const { registerPlannerIpc } = require('./ipc/planner');

function createAddonStateStore(api) {
  return {
    get() {
      const settings = api.settings.get() || {};
      const token = api.secrets.get('token') || '';
      return {
        baseUrl: normalizeCanvasUrl(settings.baseUrl || ''),
        token,
        userInfo: settings.userInfo && typeof settings.userInfo === 'object' ? settings.userInfo : null,
      };
    },
    save({ baseUrl, token, userInfo } = {}) {
      const cur = api.settings.get() || {};
      const next = { ...cur };
      if (baseUrl !== undefined) next.baseUrl = normalizeCanvasUrl(baseUrl);
      if (userInfo !== undefined) next.userInfo = userInfo || null;
      api.settings.set(next);
      if (token !== undefined) {
        if (token) {
          api.secrets.set('token', String(token));
          api.log.redact(String(token));
        } else {
          api.secrets.set('token', '');
        }
      }
      return this.get();
    },
    clear() {
      api.secrets.clear();
      const cur = api.settings.get() || {};
      api.settings.set({ ...cur, userInfo: null });
    },
  };
}

let activeState = null;

function activate(api) {
  if (api.html && typeof api.html.parse === 'function') setHtmlParser(api.html.parse);

  const stateStore = createAddonStateStore(api);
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
  api.notifier.addSource({
    id: 'assignments',
    check: async ({ nowSec, thresholdsHours }) => {
      if (!client.isAuthenticated) return [];
      const cached = api.data.readJson('coursework_cache.json', {}) || {};
      const out = [];
      for (const a of Array.isArray(cached.assignments) ? cached.assignments : []) {
        const due = Number(a.dueAt || 0);
        if (!due || due <= nowSec || a.status === 'submitted' || a.status === 'graded') continue;
        const hoursLeft = (due - nowSec) / 3600;
        const match = thresholdsHours.find((th) => hoursLeft <= th);
        if (!match) continue;
        out.push({ key: `canvas:assign:${a.id}:${match}`, title: `Due in ${hoursLeft.toFixed(1)}h`, body: `${a.courseCode || 'Canvas'}: ${a.title || a.name}` });
      }
      return out;
    },
  });

  api.notifier.addSource({
    id: 'quizzes',
    check: async ({ nowSec, thresholdsHours }) => {
      if (!client.isAuthenticated) return [];
      const cached = api.data.readJson('coursework_cache.json', {}) || {};
      const out = [];
      for (const q of Array.isArray(cached.assessments) ? cached.assessments : []) {
        const close = Number(q.closeAt || 0);
        if (!close || close <= nowSec) continue;
        const hoursLeft = (close - nowSec) / 3600;
        const match = thresholdsHours.find((th) => hoursLeft <= th);
        if (!match) continue;
        out.push({ key: `canvas:quiz:${q.id}:${match}`, title: `Quiz closes in ${hoursLeft.toFixed(1)}h`, body: `${q.courseCode || 'Canvas'}: ${q.title}` });
      }
      return out;
    },
  });

  api.notifier.addSource({
    id: 'announcements',
    check: async () => {
      if (!client.isAuthenticated) return [];
      const cached = api.data.readJson('coursework_cache.json', {}) || {};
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

  api.onSignOut(() => {
    stateStore.clear();
    client.reloadConfig();
    api.data.deleteFile('coursework_cache.json');
    api.emit('auth-changed', { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null });
  });

  registerCoreIpc({ api, stateStore, client, webReview });
  registerCoursesIpc({ api, client });
  registerAssignmentsIpc({ api, client });
  registerQuizzesIpc({ api, client, webReview });
  registerSocialIpc({ api, client });
  registerPlannerIpc({ api, client });
}

function deactivate() {
  activeState = null;
}

module.exports = { activate, deactivate, _getState: () => activeState };
