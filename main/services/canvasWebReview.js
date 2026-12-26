'use strict';

// Optional Tier 2 Canvas web review helper (mirrors Moodle's persist:moodle-web Activity Window).
// Opens an isolated sandboxed BrowserWindow (contextIsolation: true, nodeIntegration: false)
// so students can sign in via normal login or campus SSO/SAML, then fetches
// /courses/:cid/quizzes/:qid/history?quiz_submission_id=:sid&version=:attempt to recover
// instructor-released answer keys stripped from Canvas's student REST API.
const { isSameOrigin } = require('./canvasUrl');

const PARTITION = 'persist:canvas-web';

function createCanvasWebReview({ api }) {
  let loginWin = null;

  async function openWebLogin(baseUrl) {
    const BrowserWindow = api?.electron?.BrowserWindow;
    if (!BrowserWindow) throw new Error('BrowserWindow is unavailable in this environment.');
    if (!baseUrl) throw new Error('Connect Canvas with your site URL first.');
    if (loginWin && !loginWin.isDestroyed()) {
      loginWin.focus();
      return { success: true, alreadyOpen: true };
    }
    return new Promise((resolve) => {
      loginWin = new BrowserWindow({
        width: 980,
        height: 720,
        title: 'Sign in to Canvas Web (Quiz Review Keys)',
        webPreferences: {
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      loginWin.on('closed', () => {
        loginWin = null;
        resolve({ success: true });
      });
      loginWin.loadURL(`${baseUrl}/login`).catch(() => loginWin?.loadURL(baseUrl));
    });
  }

  async function fetchHistoryHtml({ baseUrl, courseId, quizId, quizSubmissionId, version = 1 }) {
    const electronSession = api?.electron?.session;
    if (!electronSession?.fromPartition) {
      return { success: false, message: 'Electron session API unavailable.' };
    }
    const url = `${baseUrl}/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(quizId)}/history?quiz_submission_id=${encodeURIComponent(quizSubmissionId)}&version=${encodeURIComponent(version)}`;
    if (!isSameOrigin(url, baseUrl)) {
      return { success: false, message: 'Refusing cross-origin quiz history fetch.' };
    }
    const ses = electronSession.fromPartition(PARTITION);
    const cookies = await ses.cookies.get({ url: baseUrl }).catch(() => []);
    if (!cookies.length) {
      return { success: false, needsLogin: true, message: 'Sign in to Canvas Web first to load full answer keys.' };
    }
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const res = await fetch(url, {
      headers: { Cookie: cookieHeader, Accept: 'text/html' },
      redirect: 'manual',
    });
    if ((res.status >= 300 && res.status < 400) || res.status === 401) {
      return { success: false, needsLogin: true, message: 'Canvas Web session expired. Please sign in again.' };
    }
    if (!res.ok) {
      return { success: false, message: `Canvas returned HTTP ${res.status} for quiz history.` };
    }
    const html = await res.text();
    return { success: true, html };
  }

  /** Signs the web review window out too. */
  async function clear() {
    if (loginWin && !loginWin.isDestroyed()) loginWin.close();
    await api?.electron?.session?.fromPartition?.(PARTITION)?.clearStorageData?.();
  }

  return { openWebLogin, fetchHistoryHtml, clear, PARTITION };
}

module.exports = { createCanvasWebReview, PARTITION };
