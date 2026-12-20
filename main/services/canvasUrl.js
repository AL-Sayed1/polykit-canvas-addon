'use strict';

// Pure URL normalization & origin-confinement helpers for Canvas LMS.
const CANVAS_URL_HINT = 'Enter your Canvas site address, like https://canvas.youruniversity.edu (or http://localhost:3000 for local testing).';

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

function normalizeCanvasUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    const looksLoopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s);
    s = `${looksLoopback ? 'http' : 'https'}://${s}`;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) return '';
    // Keep clean origin (strips accidental /courses/123, /api/v1, /login, query strings, hashes).
    return u.origin;
  } catch {
    return '';
  }
}

function originOf(raw) {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

function isSameOrigin(targetUrl, baseUrl) {
  const t = originOf(targetUrl);
  const b = originOf(baseUrl);
  return Boolean(t && b && t === b);
}

function normalizeCanvasFileUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    // Strip transient Canvas signed/download query params so cache keys stay stable.
    for (const key of ['verifier', 'download_frd', 'wrap', 'access_token', 'token', 'signature', 'expires']) {
      u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return raw;
  }
}

function matchesCanvasFileUrl(rawUrl, baseUrl) {
  const raw = String(rawUrl || '');
  if (!raw) return false;
  if (baseUrl && !isSameOrigin(raw, baseUrl)) return false;
  return /\/(?:courses\/\d+\/)?files\/\d+(?:\/(?:download|preview))?(?:[?#]|$)/i.test(raw);
}

/**
 * Resolves a relative Canvas URL against baseUrl and identifies in-app routes
 * (/courses/:cid/pages/:slug, /files/:fid, /assignments/:aid, /quizzes/:qid, /discussion_topics/:did).
 */
function parseCanvasInternalRoute(href, baseUrl) {
  if (!href) return null;
  let u;
  try {
    u = new URL(href, baseUrl || 'http://localhost');
  } catch {
    return null;
  }
  if (baseUrl && !isSameOrigin(u.href, baseUrl)) return null;
  const p = u.pathname;
  let m;
  if ((m = p.match(/^\/courses\/(\d+)\/pages\/([^/?#]+)/i))) {
    return { kind: 'page', courseId: m[1], slug: decodeURIComponent(m[2]) };
  }
  if ((m = p.match(/^\/courses\/(\d+)\/assignments\/(\d+)/i))) {
    return { kind: 'assignment', courseId: m[1], assignmentId: m[2] };
  }
  if ((m = p.match(/^\/courses\/(\d+)\/quizzes\/(\d+)/i))) {
    return { kind: 'quiz', courseId: m[1], quizId: m[2] };
  }
  if ((m = p.match(/^\/courses\/(\d+)\/discussion_topics\/(\d+)/i))) {
    return { kind: 'discussion', courseId: m[1], topicId: m[2] };
  }
  if ((m = p.match(/^\/(?:courses\/(\d+)\/)?files\/(\d+)/i))) {
    return { kind: 'file', courseId: m[1] || '', fileId: m[2], url: u.href };
  }
  if ((m = p.match(/^\/courses\/(\d+)\/?$/i))) {
    return { kind: 'course', courseId: m[1] };
  }
  return null;
}

module.exports = {
  CANVAS_URL_HINT,
  isLoopbackHost,
  normalizeCanvasUrl,
  originOf,
  isSameOrigin,
  normalizeCanvasFileUrl,
  matchesCanvasFileUrl,
  parseCanvasInternalRoute,
};
