'use strict';

function registerPlannerIpc({ api, client }) {
  api.ipc.handle('plannerNotes', async () => {
    try {
      const notes = await client.getPlannerNotes();
      return { success: true, data: Array.isArray(notes) ? notes : [] };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load Canvas planner notes.' };
    }
  });

  api.ipc.handle('createPlannerNote', async (payload = {}) => {
    try {
      const note = await client.createPlannerNote(payload);
      return { success: true, data: note };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not create planner note.' };
    }
  });

  api.ipc.handle('updatePlannerNote', async ({ id, ...patch } = {}) => {
    try {
      const note = await client.updatePlannerNote(id, patch);
      return { success: true, data: note };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not update planner note.' };
    }
  });

  api.ipc.handle('deletePlannerNote', async ({ id } = {}) => {
    try {
      const res = await client.deletePlannerNote(id);
      return { success: true, data: res };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not delete planner note.' };
    }
  });

  api.ipc.handle('setPlannerNoteComplete', async ({ noteId, markedComplete } = {}) => {
    try {
      const res = await client.setPlannerNoteComplete(noteId, markedComplete);
      return { success: true, data: res };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not update planner note completion.' };
    }
  });

  // Safe To-Do dismissal only (calls self/todo ignore endpoint; never submits or mutates coursework).
  api.ipc.handle('dismissTodo', async ({ ignoreUrl } = {}) => {
    try {
      const res = await client.dismissTodo(ignoreUrl);
      return { success: true, data: res };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not dismiss Canvas To-Do item.' };
    }
  });
}

module.exports = { registerPlannerIpc };
