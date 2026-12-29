'use strict';

const fs = require('fs');
const path = require('path');
const { sanitizeCanvasHtml } = require('../services/canvasHtmlSanitizer');

const DROPPED_DIR = 'dropped-files';
const DROPPED_MAX_BYTES = 250 * 1024 * 1024;

function registerAssignmentsIpc({ api, client, onSubmitted = () => {} }) {
  const clean = (html) => sanitizeCanvasHtml(html || '', { baseUrl: client.baseUrl, parse: api.html?.parse });
  // Files the person picked in the system dialog or dropped. Nothing else can be submitted.
  const pickedFiles = new Set();
  const droppedDir = api.cache?.dir ? path.join(api.cache.dir, DROPPED_DIR) : '';
  /** Removes a dropped file's copy. A file another program holds open stays until the next start. */
  const removeCopy = (target) => {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch (err) { api.log?.warn?.('dropped files', err.message); }
  };
  if (droppedDir) removeCopy(droppedDir); // copies left from the last run
  const describe = (fp) => {
    pickedFiles.add(fp);
    return { name: path.basename(fp), path: fp, size: fs.statSync(fp, { throwIfNoEntry: false })?.size || 0 };
  };

  api.ipc.handle('assignmentGroups', async ({ courseId } = {}) => {
    try {
      const groups = await client.getAssignmentGroups(courseId);
      return {
        success: true,
        data: (groups || []).map((g) => ({
          ...g,
          assignments: (g.assignments || []).map(({ description, ...a }) => ({ ...a, sanitizedDescription: clean(description) })),
        })),
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load assignment groups.' };
    }
  });

  api.ipc.handle('assignments', async ({ courseId } = {}) => {
    try {
      const list = await client.getAssignments(courseId);
      return {
        success: true,
        data: (list || []).map((a) => ({
          ...a,
          sanitizedDescription: clean(a.description),
        })),
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load assignments.' };
    }
  });

  api.ipc.handle('assignmentDetail', async ({ courseId, assignmentId } = {}) => {
    try {
      const sub = await client.getAssignmentSubmission(courseId, assignmentId) || {};
      return {
        success: true,
        data: {
          bodyHtml: clean(sub.body),
          url: /^https?:\/\//i.test(sub.url || '') ? sub.url : '',
          files: (sub.attachments || []).map((f) => f.display_name || f.filename).filter(Boolean),
          comments: (sub.submission_comments || []).map((c) => ({
            author: c.author?.display_name || c.author_name || '', at: c.created_at || '', text: String(c.comment || ''),
          })).filter((c) => c.text),
        },
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load submission.' };
    }
  });

  api.ipc.handle('pickSubmissionFiles', async ({ extensions = [] } = {}) => {
    const dialog = api?.electron?.dialog;
    if (!dialog?.showOpenDialog) return { success: false, message: 'File picker unavailable.' };
    const allowed = (Array.isArray(extensions) ? extensions : []).map((e) => String(e).replace(/^\./, '')).filter((e) => /^[a-z0-9]{1,12}$/i.test(e));
    const res = await dialog.showOpenDialog({
      title: 'Choose files to submit',
      properties: ['openFile', 'multiSelections'],
      ...(allowed.length ? { filters: [{ name: 'Accepted files', extensions: allowed }] } : {}),
    });
    return { success: true, canceled: res.canceled, files: (res.filePaths || []).map(describe) };
  });

  // A dropped file arrives as its bytes: a page has no path to read it from.
  api.ipc.handle('addDroppedFile', async ({ name, bytes } = {}) => {
    const base = path.basename(String(name || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
    if (!droppedDir || !base || !(bytes instanceof Uint8Array || bytes instanceof ArrayBuffer)) return { success: false, message: 'That file could not be read.' };
    if (bytes.byteLength > DROPPED_MAX_BYTES) return { success: false, message: `"${base}" is too large to drop here. Use Choose Files instead.` };
    try {
      fs.mkdirSync(droppedDir, { recursive: true });
      const fp = path.join(fs.mkdtempSync(path.join(droppedDir, 'f-')), base); // its own folder, so two files may share a name
      fs.writeFileSync(fp, Buffer.from(bytes));
      return { success: true, file: describe(fp) };
    } catch (err) {
      return { success: false, message: `"${base}" could not be kept (${err.code || err.message}).` };
    }
  });

  // Guarded submission: ALWAYS requires explicit confirm === true (Invariant I-6).
  api.ipc.handle('submitAssignment', async (payload = {}) => {
    if (payload.confirm !== true) {
      return { success: false, message: 'Explicit confirmation is required before submitting to Canvas.' };
    }
    const filePaths = Array.isArray(payload.filePaths) ? payload.filePaths : [];
    if (filePaths.some((p) => !pickedFiles.has(p))) {
      return { success: false, message: 'Choose the files again before submitting.' };
    }
    let result;
    try {
      result = await client.submitAssignment({ ...payload, filePaths });
    } catch (err) {
      return { success: false, message: err?.message || 'Submission failed.' };
    }
    // Canvas has the work from here on: nothing below may be told as a failed submission.
    for (const p of filePaths) {
      pickedFiles.delete(p);
      if (droppedDir && p.startsWith(droppedDir + path.sep)) removeCopy(path.dirname(p));
    }
    try { onSubmitted(payload.assignmentId, result); } catch (err) { api.log?.warn?.('submitted work', err.message); }
    return { success: true, data: result };
  });
}

module.exports = { registerAssignmentsIpc };
