'use strict';

const { sanitizeCanvasHtml } = require('../services/canvasHtmlSanitizer');

function registerAssignmentsIpc({ api, client }) {
  api.ipc.handle('assignmentGroups', async ({ courseId } = {}) => {
    try {
      const groups = await client.getAssignmentGroups(courseId);
      return { success: true, data: groups };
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
          sanitizedDescription: sanitizeCanvasHtml(a.description || '', { baseUrl: client.baseUrl, parse: api.html?.parse }),
        })),
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load assignments.' };
    }
  });

  api.ipc.handle('assignmentDetail', async ({ courseId, assignmentId } = {}) => {
    try {
      const sub = await client.getAssignmentSubmission(courseId, assignmentId).catch(() => null);
      return { success: true, data: { submission: sub } };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load submission.' };
    }
  });

  api.ipc.handle('pickSubmissionFiles', async () => {
    const dialog = api?.electron?.dialog;
    if (!dialog?.showOpenDialog) return { success: false, message: 'File picker unavailable.' };
    const res = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    return { success: true, canceled: res.canceled, filePaths: res.filePaths || [] };
  });

  // Guarded submission: ALWAYS requires explicit confirm === true (Invariant I-6).
  api.ipc.handle('submitAssignment', async (payload = {}) => {
    if (payload.confirm !== true) {
      return { success: false, message: 'Explicit confirmation is required before submitting to Canvas.' };
    }
    try {
      const result = await client.submitAssignment(payload);
      return { success: true, data: result };
    } catch (err) {
      return { success: false, message: err?.message || 'Submission failed.' };
    }
  });
}

module.exports = { registerAssignmentsIpc };
