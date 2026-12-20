// Canvas Global Inbox (/conversations) view with unread filter & reply.
(function attachCanvasInbox(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render({ container, conversations = [], api }) {
    let unreadOnly = false;
    let active = null;

    const drawList = () => {
      const shown = unreadOnly ? conversations.filter((c) => c.workflow_state === 'unread') : conversations;
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-topbar" style="padding:8px 12px;">
          <strong>Inbox (${shown.length})</strong>
          <label><input type="checkbox" id="canvas-inbox-unread"${unreadOnly ? ' checked' : ''} /> Unread only</label>
        </div>
        ${shown.length ? shown.map((c) => `<div class="canvas-row">
          <div>
            <div class="canvas-mod-title" data-conv-id="${esc(c.id)}">${esc(c.subject || 'Conversation')}</div>
            <div class="canvas-course-meta">${esc(c.last_message || '')}</div>
          </div>
          ${c.workflow_state === 'unread' ? '<span class="pill pill-accent">Unread</span>' : ''}
        </div>`).join('') : '<div class="card"><p class="pk-muted-text">No messages in your Canvas inbox.</p></div>'}
      </div>`;
      container.querySelector('#canvas-inbox-unread')?.addEventListener('change', (e) => { unreadOnly = e.target.checked; drawList(); });
      container.querySelectorAll('[data-conv-id]').forEach((el) => {
        el.addEventListener('click', async () => {
          const res = await api.invoke('conversation', { id: el.dataset.convId });
          if (res?.success) { active = res.data; drawThread(); }
        });
      });
    };

    const drawThread = () => {
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-topbar" style="padding:8px 10px;">
          <button type="button" class="btn btn-sm" id="canvas-inbox-back">&larr; Inbox</button>
          <strong>${esc(active?.subject || 'Conversation')}</strong>
        </div>
        <div class="canvas-stack">${(active?.messages || []).map((m) => `<div class="canvas-side-card"><div class="canvas-course-meta">${m.created_at ? esc(new Date(m.created_at).toLocaleString()) : ''}</div><div>${esc(m.body || '')}</div></div>`).join('')}</div>
        <div class="canvas-stack">
          <textarea class="input" id="canvas-inbox-reply" rows="3" placeholder="Reply (sends immediately to Canvas)…"></textarea>
          <button type="button" class="btn btn-primary btn-sm" id="canvas-inbox-send" style="align-self:flex-start">Send Reply</button>
        </div>
      </div>`;
      container.querySelector('#canvas-inbox-back')?.addEventListener('click', () => { active = null; drawList(); });
      container.querySelector('#canvas-inbox-send')?.addEventListener('click', async () => {
        const body = container.querySelector('#canvas-inbox-reply')?.value?.trim();
        if (!body) return;
        const r = await api.invoke('replyConversation', { id: active.id, body });
        if (r?.success) {
          api.toast('Message sent.');
          const refreshed = await api.invoke('conversation', { id: active.id });
          if (refreshed?.success) active = refreshed.data;
          drawThread();
        } else api.toast(r?.message || 'Could not send message.');
      });
    };

    drawList();
  }

  pkRoot.CanvasInboxView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
