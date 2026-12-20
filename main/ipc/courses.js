'use strict';

const { sanitizeCanvasHtml } = require('../services/canvasHtmlSanitizer');

function registerCoursesIpc({ api, client }) {
  const safe = (fn) => async (payload) => {
    try {
      return { success: true, data: await fn(payload || {}) };
    } catch (err) {
      return { success: false, forbidden: Boolean(err?.forbidden), tokenExpired: Boolean(err?.tokenExpired), message: err?.message || 'Canvas request failed.' };
    }
  };

  api.ipc.handle('courseTabs', safe(({ courseId }) => client.getCourseTabs(courseId)));
  api.ipc.handle('modules', safe(({ courseId }) => client.getModules(courseId)));
  api.ipc.handle('pages', safe(({ courseId }) => client.getPages(courseId)));
  api.ipc.handle('page', safe(async ({ courseId, slug }) => {
    const page = await client.getPage(courseId, slug);
    return {
      ...page,
      sanitizedHtml: sanitizeCanvasHtml(page?.body || '', { baseUrl: client.baseUrl, parse: api.html?.parse }),
    };
  }));
  api.ipc.handle('syllabus', safe(async ({ courseId }) => {
    const cached = api.data.readJson('coursework_cache.json', {}) || {};
    const c = (cached.courses || []).find((x) => String(x.id) === String(courseId));
    return {
      courseId: String(courseId),
      sanitizedHtml: sanitizeCanvasHtml(c?.syllabus_body || '', { baseUrl: client.baseUrl, parse: api.html?.parse }),
    };
  }));
  api.ipc.handle('folders', safe(({ courseId }) => client.getFolders(courseId)));
  api.ipc.handle('files', safe(({ courseId }) => client.getFiles(courseId)));
  api.ipc.handle('filePublicUrl', safe(({ fileId }) => client.getFilePublicUrl(fileId)));
  api.ipc.handle('proxyImage', safe(async ({ url }) => {
    const dataUrl = await client.fetchInlineImageDataUrl(url);
    return { dataUrl };
  }));
  api.ipc.handle('people', safe(({ courseId }) => client.getPeople(courseId)));
  api.ipc.handle('enrollments', safe(({ courseId }) => client.getEnrollments(courseId)));
}

module.exports = { registerCoursesIpc };
