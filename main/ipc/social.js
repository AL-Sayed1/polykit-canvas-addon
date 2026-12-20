'use strict';

const { sanitizeCanvasHtml } = require('../services/canvasHtmlSanitizer');

function registerSocialIpc({ api, client }) {
  api.ipc.handle('discussions', async ({ courseId } = {}) => {
    try {
      const list = await client.getDiscussions(courseId);
      return {
        success: true,
        data: (list || []).map((d) => ({
          ...d,
          sanitizedMessage: sanitizeCanvasHtml(d.message || '', { baseUrl: client.baseUrl, parse: api.html?.parse }),
        })),
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load discussions.' };
    }
  });

  api.ipc.handle('discussionView', async ({ courseId, topicId } = {}) => {
    try {
      const view = await client.getDiscussionView(courseId, topicId);
      return { success: true, data: view };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load discussion thread.' };
    }
  });

  api.ipc.handle('postDiscussionReply', async ({ courseId, topicId, message, parentEntryId } = {}) => {
    try {
      const res = await client.postDiscussionReply(courseId, topicId, message, parentEntryId);
      return { success: true, data: res };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not post reply.' };
    }
  });

  api.ipc.handle('conversations', async () => {
    try {
      const list = await client.getConversations();
      return { success: true, data: list };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load inbox.' };
    }
  });

  api.ipc.handle('conversation', async ({ id } = {}) => {
    try {
      const detail = await client.getConversation(id);
      return { success: true, data: detail };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load conversation.' };
    }
  });

  api.ipc.handle('replyConversation', async ({ id, body } = {}) => {
    try {
      const res = await client.replyConversation(id, body);
      return { success: true, data: res };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not send message.' };
    }
  });
}

module.exports = { registerSocialIpc };
