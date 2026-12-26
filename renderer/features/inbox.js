// Canvas Inbox (/conversations): the list with an unread filter, and one conversation with a reply box.
(function attachCanvasInbox(pkRoot) {
  'use strict';

  function render({ container, conversations = [], error = '', api, onRead }) {
    const { esc, day, dayTime, showError } = pkRoot.CanvasUi;
    let unreadOnly = false;
    let seq = 0;

    /** Everyone in a conversation but you, as Canvas lists them. */
    const people = (c) => (c.participants || []).map((p) => p.full_name || p.name).filter(Boolean).slice(0, 4).join(', ');

    const drawList = () => {
      seq += 1;
      const shown = unreadOnly ? conversations.filter((c) => c.workflow_state === 'unread') : conversations;
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-section-head">
          <strong>Inbox (${shown.length})</strong>
          <label class="canvas-check"><input type="checkbox" id="canvas-inbox-unread"${unreadOnly ? ' checked' : ''} /> Unread only</label>
        </div>
        ${error ? `<div class="canvas-inline-alert" role="status">${esc(error)} Showing the last sync.</div>` : ''}
        ${shown.length ? shown.map((c) => `<div class="canvas-row">
          <div class="canvas-row-text">
            <button type="button" class="canvas-mod-title" data-conv-id="${esc(c.id)}">${esc(c.subject || 'Conversation')}</button>
            <div class="canvas-course-meta">${esc([people(c), c.last_message_at ? day(c.last_message_at) : ''].filter(Boolean).join(' · '))}</div>
            <div class="canvas-course-meta canvas-clip">${esc(c.last_message || '')}</div>
          </div>
          ${c.workflow_state === 'unread' ? '<span class="pill pill-accent">Unread</span>' : ''}
        </div>`).join('') : `<div class="card"><p class="pk-muted-text">${unreadOnly ? 'Nothing unread.' : 'No messages in your Canvas inbox.'}</p></div>`}
      </div>`;
      container.querySelector('#canvas-inbox-unread')?.addEventListener('change', (e) => { unreadOnly = e.target.checked; drawList(); });
      container.querySelectorAll('[data-conv-id]').forEach((el) => el.addEventListener('click', () => openThread(el.dataset.convId)));
    };

    const openThread = async (id) => {
      const mine = ++seq;
      container.innerHTML = '<div class="card"><p class="pk-muted-text">Loading conversation…</p></div>';
      const res = await api.invoke('conversation', { id }).catch((err) => ({ success: false, message: err?.message }));
      if (mine !== seq) return;
      if (!res?.success || !res.data) {
        showError(container, res?.message || 'Could not open this conversation.', () => openThread(id));
        const back = pkRoot.document.createElement('button');
        back.type = 'button';
        back.className = 'btn btn-sm';
        back.textContent = '← Inbox';
        back.addEventListener('click', drawList);
        container.prepend(back);
        return;
      }
      // Canvas marks it read when it is opened.
      const row = conversations.find((c) => String(c.id) === String(id));
      if (row?.workflow_state === 'unread') {
        row.workflow_state = 'read';
        onRead?.(String(id));
      }
      drawThread(res.data);
    };

    const drawThread = (conv) => {
      const names = new Map((conv.participants || []).map((p) => [String(p.id), p.full_name || p.name || '']));
      const messages = (conv.messages || []).slice().sort((a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0));
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-section-head">
          <button type="button" class="btn btn-sm" id="canvas-inbox-back">&larr; Inbox</button>
        </div>
        <h3 class="canvas-detail-title">${esc(conv.subject || 'Conversation')}</h3>
        <div class="canvas-stack">${messages.map((m) => `<div class="canvas-side-card">
          <div class="canvas-course-meta">${names.get(String(m.author_id)) ? `<strong>${esc(names.get(String(m.author_id)))}</strong> · ` : ''}${esc(dayTime(m.created_at))}</div>
          <div class="canvas-message-body">${esc(m.body || '')}</div>
        </div>`).join('')}</div>
        <div class="canvas-stack">
          <textarea class="input" id="canvas-inbox-reply" rows="3" aria-label="Your reply" placeholder="Write a reply. It is sent as soon as you press Send."></textarea>
          <button type="button" class="btn btn-primary btn-sm canvas-align-start" id="canvas-inbox-send">Send Reply</button>
        </div>
      </div>`;
      container.querySelector('#canvas-inbox-back')?.addEventListener('click', drawList);
      container.querySelector('#canvas-inbox-send')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const box = container.querySelector('#canvas-inbox-reply');
        const body = box?.value?.trim();
        if (!body) return;
        btn.disabled = true;
        const r = await api.invoke('replyConversation', { id: conv.id, body }).catch((err) => ({ success: false, message: err?.message }));
        if (r?.success) {
          box.value = '';
          api.toast('Message sent.');
          openThread(conv.id);
        } else {
          btn.disabled = false;
          api.toast(r?.message || 'Could not send your message.');
        }
      });
    };

    drawList();
  }

  pkRoot.CanvasInboxView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
