'use strict';

const { sanitizeCanvasHtml } = require('../services/canvasHtmlSanitizer');

function registerSocialIpc({ api, client, stateStore = null }) {
  const clean = (html) => sanitizeCanvasHtml(html || '', { baseUrl: client.baseUrl, parse: api.html?.parse });

  /** Canvas builds the thread now and then, and lists what was written since beside it. */
  function withNewEntries(view) {
    const copy = (list) => (Array.isArray(list) ? list : []).map((e) => ({ ...e, replies: copy(e.replies) }));
    const tree = copy(view?.view);
    const byId = new Map();
    const index = (list) => list.forEach((e) => { byId.set(String(e.id), e); index(e.replies); });
    index(tree);
    for (const entry of copy(view?.new_entries)) {
      const known = byId.get(String(entry.id));
      if (known) {
        Object.assign(known, entry, { replies: known.replies }); // edited since
        continue;
      }
      byId.set(String(entry.id), entry);
      (byId.get(String(entry.parent_id))?.replies || tree).push(entry);
    }
    return tree;
  }

  /** Canvas nests replies in replies. This lists them in reading order, each with who wrote it and how deep it sits. */
  function flattenThread(view) {
    const names = new Map((view?.participants || []).map((p) => [String(p.id), p.display_name || p.name || '']));
    const me = stateStore?.get?.()?.userInfo;
    if (me?.id && !names.get(String(me.id))) names.set(String(me.id), me.short_name || me.name || '');
    const tree = withNewEntries(view);
    const out = [];
    const walk = (list, depth) => {
      for (const entry of Array.isArray(list) ? list : []) {
        const replies = entry.replies || [];
        if (!entry.deleted || replies.length) {
          out.push({
            id: String(entry.id),
            depth: Math.min(depth, 4),
            deleted: Boolean(entry.deleted),
            author: names.get(String(entry.user_id)) || entry.user_name || '',
            createdAt: entry.created_at || '',
            html: entry.deleted ? '' : clean(entry.message),
          });
        }
        walk(replies, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }

  const topicList = (read, failed) => async ({ courseId } = {}) => {
    try {
      const list = await read(courseId);
      return { success: true, data: (list || []).map((d) => ({ ...d, sanitizedMessage: clean(d.message) })) };
    } catch (err) {
      return { success: false, forbidden: Boolean(err?.forbidden), message: err?.message || failed };
    }
  };
  api.ipc.handle('discussions', topicList((id) => client.getDiscussions(id), 'Could not load discussions.'));
  api.ipc.handle('announcements', topicList((id) => client.getCourseAnnouncements(id), 'Could not load announcements.'));

  api.ipc.handle('discussionView', async ({ courseId, topicId } = {}) => {
    try {
      const view = await client.getDiscussionView(courseId, topicId);
      return { success: true, data: { entries: flattenThread(view) } };
    } catch (err) {
      return { success: false, forbidden: Boolean(err?.forbidden), message: err?.message || 'Could not load discussion thread.' };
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
