// Canvas Discussions & Announcements course view with threaded replies (immediate-post warning).
(function attachCanvasDiscussions(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render({ container, courseId, topics = [], title = 'Discussions', api }) {
    let openTopic = null;

    const drawList = () => {
      if (!topics.length) {
        container.innerHTML = `<div class="card"><p class="pk-muted-text">No ${esc(title.toLowerCase())} posted yet.</p></div>`;
        return;
      }
      container.innerHTML = `<div class="canvas-stack">${topics.map((t) => `<div class="canvas-row">
        <div>
          <div class="canvas-mod-title" data-disc-id="${esc(t.id)}">${t.pinned ? '&#128204; ' : ''}${esc(t.title)}</div>
          <div class="canvas-course-meta">${t.posted_at ? esc(new Date(t.posted_at).toLocaleDateString()) : ''}${t.discussion_subentry_count ? ` · ${t.discussion_subentry_count} replies` : ''}</div>
        </div>
        <div class="wrap-flex">
          ${t.locked_for_user ? '<span class="pill pill-neutral">Locked</span>' : ''}
          <button type="button" class="btn btn-sm" data-disc-id="${esc(t.id)}">Open</button>
        </div>
      </div>`).join('')}</div>`;
      container.querySelectorAll('[data-disc-id]').forEach((el) => {
        el.addEventListener('click', async () => {
          openTopic = topics.find((x) => String(x.id) === el.dataset.discId) || null;
          if (!openTopic) return;
          const v = await api.invoke('discussionView', { courseId, topicId: openTopic.id });
          drawThread(openTopic, v?.data?.view || []);
        });
      });
    };

    const drawThread = (t, entries) => {
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-topbar" style="padding:8px 10px;">
          <button type="button" class="btn btn-sm" id="canvas-disc-back">&larr; Back</button>
          <strong>${esc(t.title)}</strong>
        </div>
        <div class="canvas-rich-html">${t.sanitizedMessage || t.message || ''}</div>
        <div class="canvas-stack">${(entries || []).map((e) => `<div class="canvas-side-card"><div class="canvas-rich-html">${e.message || ''}</div></div>`).join('') || '<p class="pk-muted-text">No replies yet.</p>'}</div>
        ${!t.locked_for_user ? `<div class="canvas-stack">
          <textarea class="input" id="canvas-disc-reply" rows="3" placeholder="Write a reply (posts immediately to Canvas)…"></textarea>
          <button type="button" class="btn btn-primary btn-sm" id="canvas-disc-send" style="align-self:flex-start">Post Reply</button>
        </div>` : ''}
      </div>`;
      container.querySelector('#canvas-disc-back')?.addEventListener('click', drawList);
      container.querySelector('#canvas-disc-send')?.addEventListener('click', async () => {
        const msg = container.querySelector('#canvas-disc-reply')?.value?.trim();
        if (!msg) return;
        const r = await api.invoke('postDiscussionReply', { courseId, topicId: t.id, message: msg });
        if (r?.success) {
          api.toast('Reply posted.');
          const v = await api.invoke('discussionView', { courseId, topicId: t.id });
          drawThread(t, v?.data?.view || []);
        } else api.toast(r?.message || 'Could not post reply.');
      });
    };

    drawList();
  }

  pkRoot.CanvasDiscussionsView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
