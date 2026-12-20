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
  api.ipc.handle('downloadFile', async ({ fileId, fileUrl, filename } = {}) => {
    try {
      let targetUrl = String(fileUrl || '').trim();
      let safeName = String(filename || 'download').trim();
      if (!targetUrl && fileId) {
        const meta = await client.request(`/api/v1/files/${fileId}`);
        targetUrl = meta?.json?.url || '';
        safeName = safeName || meta?.json?.display_name || meta?.json?.filename || `file-${fileId}`;
      }
      if (!targetUrl) return { success: false, message: 'No download URL available for this file.' };
      if (!api.downloads?.available?.() || typeof api.downloads.saveWithDialog !== 'function') {
        const pub = fileId ? await client.getFilePublicUrl(fileId).catch(() => targetUrl) : targetUrl;
        return { success: true, fallbackUrl: pub };
      }
      return await api.downloads.saveWithDialog({
        sourceId: 'canvas',
        fileUrl: targetUrl,
        defaultFilename: safeName,
      });
    } catch (err) {
      return { success: false, message: err?.message || 'Download failed.' };
    }
  });
  api.ipc.handle('previewFile', async ({ fileId, fileUrl, filename, courseId } = {}) => {
    try {
      let targetUrl = String(fileUrl || '').trim();
      let safeName = String(filename || 'document').trim();
      if (!targetUrl && fileId) {
        const meta = await client.request(`/api/v1/files/${fileId}`);
        targetUrl = meta?.json?.url || '';
        safeName = safeName || meta?.json?.display_name || meta?.json?.filename || `file-${fileId}`;
      }
      if (!targetUrl) return { success: false, message: 'No file URL available.' };
      if (!api.downloads?.available?.() || typeof api.downloads.fetchToCache !== 'function') {
        return { success: false, message: 'Preview cache is unavailable.' };
      }
      const cached = await api.downloads.fetchToCache({
        sourceId: 'canvas',
        fileUrl: targetUrl,
        filename: safeName,
        courseId: courseId ? `canvas:${String(courseId).replace(/^canvas:/, '')}` : null,
      });
      return { success: true, ...cached, previewUrl: cached?.assetUrl || null, filename: safeName };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not preview file.' };
    }
  });
  api.ipc.handle('proxyImage', safe(async ({ url }) => {
    const dataUrl = await client.fetchInlineImageDataUrl(url);
    return { dataUrl };
  }));
  api.ipc.handle('people', safe(({ courseId }) => client.getPeople(courseId)));
  api.ipc.handle('enrollments', safe(({ courseId }) => client.getEnrollments(courseId)));
}

module.exports = { registerCoursesIpc };
