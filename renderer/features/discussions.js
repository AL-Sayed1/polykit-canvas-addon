// Canvas Discussions & Announcements of a course, with the replies under each one.
(function attachCanvasDiscussions(pkRoot) {
  'use strict';

  function render({ container, courseId, topics = [], title = 'Discussions', openId = '', api, onRoute }) {
    const { esc, day, dayTime, plural } = pkRoot.CanvasUi;
    let seq = 0;

    const hydrate = () => container.querySelectorAll('.canvas-rich-html').forEach((host) => {
      pkRoot.CanvasPagesView?.hydrateRichHtml({ host, api, onRoute });
    });

    const drawList = () => {
      seq += 1;
      if (!topics.length) {
        container.innerHTML = `<div class="card"><p class="pk-muted-text">No ${esc(title.toLowerCase())} posted yet.</p></div>`;
        return;
      }
      container.innerHTML = `<div class="canvas-stack">${topics.map((t) => `<div class="canvas-row">
        <div class="canvas-row-text">
          <button type="button" class="canvas-mod-title" data-disc-id="${esc(t.id)}">${t.pinned ? '&#128204; ' : ''}${esc(t.title)}</button>
          <div class="canvas-course-meta">${esc([
            t.author?.display_name || t.user_name || '',
            t.posted_at ? day(t.posted_at) : '',
            t.discussion_subentry_count ? plural(t.discussion_subentry_count, 'reply', 'replies') : '',
          ].filter(Boolean).join(' · '))}</div>
        </div>
        ${t.locked_for_user || t.locked ? '<span class="pill pill-neutral">Closed</span>' : ''}
      </div>`).join('')}</div>`;
      container.querySelectorAll('[data-disc-id]').forEach((el) => {
        el.addEventListener('click', () => openTopic(topics.find((x) => String(x.id) === el.dataset.discId)));
      });
    };

    const openTopic = async (t, typed = '') => {
      if (!t) return;
      const mine = ++seq;
      drawThread(t, null, '', typed);
      const v = await api.invoke('discussionView', { courseId, topicId: t.id }).catch((err) => ({ success: false, message: err?.message }));
      if (mine !== seq) return;
      const kept = container.querySelector('#canvas-disc-reply')?.value || typed;
      const problem = v?.success ? '' : (v?.forbidden && t.require_initial_post ? 'Post your own reply first. Canvas shows the others after that.' : (v?.message || 'Could not load the replies.'));
      drawThread(t, v?.data?.entries || [], problem, kept);
    };

    const replyHtml = (e) => `<div class="canvas-side-card canvas-reply" style="--reply-depth:${e.depth}">
      <div class="canvas-course-meta">${e.author ? `<strong>${esc(e.author)}</strong> · ` : ''}${esc(dayTime(e.createdAt))}</div>
      ${e.deleted ? '<p class="pk-muted-text">This reply was deleted.</p>' : `<div class="canvas-rich-html">${e.html}</div>`}
    </div>`;

    /** `entries` null: still loading. */
    const drawThread = (t, entries, problem = '', typed = '') => {
      const canReply = !t.locked_for_user && !t.locked;
      const replies = problem ? `<div class="canvas-inline-alert" role="status">${esc(problem)}</div>`
        : entries === null ? '<p class="pk-muted-text">Loading replies…</p>'
          : entries.length ? entries.map(replyHtml).join('') : '<p class="pk-muted-text">No replies yet.</p>';
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-section-head">
          <button type="button" class="btn btn-sm" id="canvas-disc-back">&larr; ${esc(title)}</button>
          ${t.html_url ? '<button type="button" class="btn btn-ghost btn-sm" id="canvas-disc-ext">Open in Canvas &#8599;</button>' : ''}
        </div>
        <h3 class="canvas-detail-title">${esc(t.title)}</h3>
        <div class="canvas-course-meta">${esc([t.author?.display_name || t.user_name || '', dayTime(t.posted_at)].filter(Boolean).join(' · '))}</div>
        <div class="canvas-rich-html">${t.sanitizedMessage || ''}</div>
        <div class="canvas-stack">${replies}</div>
        ${canReply ? `<div class="canvas-stack">
          <textarea class="input" id="canvas-disc-reply" rows="3" aria-label="Your reply" placeholder="Write a reply. Your class sees it as soon as you post it.">${esc(typed)}</textarea>
          <button type="button" class="btn btn-primary btn-sm canvas-align-start" id="canvas-disc-send">Post Reply</button>
        </div>` : ''}
      </div>`;
      hydrate();
      container.querySelector('#canvas-disc-back')?.addEventListener('click', drawList);
      container.querySelector('#canvas-disc-ext')?.addEventListener('click', () => pkRoot.CanvasUi.openWeb(t.html_url));
      container.querySelector('#canvas-disc-send')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const box = container.querySelector('#canvas-disc-reply');
        const msg = box?.value?.trim();
        if (!msg) return;
        btn.disabled = true;
        // Canvas reads a reply as HTML: typed text is escaped, and its line breaks are kept.
        const r = await api.invoke('postDiscussionReply', { courseId, topicId: t.id, message: esc(msg).replace(/\r?\n/g, '<br>') })
          .catch((err) => ({ success: false, message: err?.message }));
        if (!r?.success) {
          btn.disabled = false;
          api.toast(r?.message || 'Could not post your reply.');
          return;
        }
        box.value = '';
        api.toast('Reply posted.');
        openTopic(t);
      });
    };

    const wanted = openId ? topics.find((t) => String(t.id) === String(openId)) : null;
    if (wanted) openTopic(wanted);
    else drawList();
  }

  pkRoot.CanvasDiscussionsView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
