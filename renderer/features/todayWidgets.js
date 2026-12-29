// Canvas-specific Today Bento widgets (shelf-only by default; autoAdd: false).
// Complements PolyKit's shared Deadlines/Announcements/Updates cards without duplicating them:
//   1. canvas-grades: Per-course score & letter grade snapshot with jump-to-Grades.
//   2. canvas-inbox: Recent Canvas conversations with inline thread reader & quick reply.
//   3. canvas-planner: Live Canvas To-Do queue (safe Dismiss only, never submits) + Planner Notes.
(function attachCanvasTodayWidgets(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  // The colours and the order PolyKit itself uses, so a course looks the same in Tasks and on the Calendar.
  const COURSE_COLORS = [
    'var(--course-c0, #e09132)', 'var(--course-c1, #58b2ba)', 'var(--course-c2, #6f9ceb)',
    'var(--course-c3, #9c88ff)', 'var(--course-c4, #e17055)', 'var(--course-c5, #47b881)',
  ];
  const colorFor = (code) => {
    const s = String(code || 'POLY').toUpperCase().replace(/[^A-Z0-9]/g, '');
    let h = 0;
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return COURSE_COLORS[h % COURSE_COLORS.length];
  };

  function connectHtml(text) {
    return `<div class="canvas-w-empty">
      <div class="pk-muted-text">${esc(text)}</div>
      <button type="button" class="btn btn-primary btn-sm" data-cw="connect">Connect Canvas</button>
    </div>`;
  }

  function register({ api, getAuth, getCache, setCache, openConnect, openCourse, openMode, onPlannerChanged }) {
    // 1. Canvas Grades Snapshot
    api.widgets.register({
      id: 'canvas-grades',
      title: 'Canvas Grades',
      description: 'Live course scores and letter grades from Canvas with quick access to What-If.',
      order: 170,
      category: 'coursework',
      preview: [[8, 10, 60, 7, 0], [72, 10, 16, 7, 1], [8, 23, 60, 7, 0], [72, 23, 16, 7, 1], [8, 36, 60, 7, 0], [72, 36, 16, 7, 1]],
      fill: true,
      defaultSize: { w: 4, h: 6 },
      minSize: { w: 3, h: 4 },
      html: `<div class="card canvas-widget canvas-widget-grades">
          <div class="section-heading">
            <span class="canvas-w-head">Canvas Grades <span class="pill pill-accent mono hidden" data-cg-avg></span></span>
            <button type="button" class="btn btn-ghost btn-xs" data-cw="grades-overview">Overview</button>
          </div>
          <div class="canvas-w-body" data-cg-body></div>
        </div>`,
      mount(el, w) {
        if (!el) return;
        const draw = () => {
          const body = el.querySelector('[data-cg-body]');
          const avgPill = el.querySelector('[data-cg-avg]');
          if (!body) return;
          if (!getAuth()?.authenticated) {
            avgPill?.classList.add('hidden');
            body.innerHTML = connectHtml('Connect Canvas to see your live course scores here.');
            return;
          }
          const cache = getCache() || {};
          const courses = Array.isArray(cache.courses) ? cache.courses : [];
          const scored = courses.filter((c) => c.currentScore !== null && c.currentScore !== undefined && Number.isFinite(Number(c.currentScore)));
          if (avgPill) {
            if (scored.length) {
              const avg = scored.reduce((s, c) => s + Number(c.currentScore), 0) / scored.length;
              avgPill.textContent = `${avg.toFixed(1)}%`;
              avgPill.classList.remove('hidden');
            } else {
              avgPill.classList.add('hidden');
            }
          }
          body.innerHTML = courses.length
            ? `<div class="pk-list">${courses.map((c) => {
                const label = c.currentGrade || (c.currentScore !== null && c.currentScore !== undefined ? `${c.currentScore}%` : '—');
                return `<button type="button" class="pk-row canvas-w-grade-row" data-cg-cid="${esc(c.id)}">
                  <span class="canvas-w-grade-left">
                    <span class="canvas-w-dot" style="background:${colorFor(c.code || c.id)}"></span>
                    <span class="canvas-w-grade-text">
                      <span class="pk-row-main">${esc(c.code || c.title)}</span>
                      <span class="pk-row-sub">${esc(c.title || '')}</span>
                    </span>
                  </span>
                  <span class="pill ${c.currentScore != null ? 'pill-accent' : 'pill-neutral'} mono">${esc(label)}</span>
                </button>`;
              }).join('')}</div>`
            : '<div class="pk-muted-text">No Canvas courses synced yet.</div>';
        };
        el.addEventListener('click', (e) => {
          const row = e.target.closest('[data-cg-cid]');
          if (row) openCourse(row.dataset.cgCid, 'grades');
          else if (e.target.closest('[data-cw="grades-overview"]')) openMode('grades');
          else if (e.target.closest('[data-cw="connect"]')) openConnect();
        }, { signal: w.signal });
        el.__canvasDraw = draw;
        draw();
      },
      update(_data, w) {
        w.root?.__canvasDraw?.();
      },
    }, { autoAdd: false });

    // 2. Canvas Inbox
    const inboxThreads = new WeakMap();
    api.widgets.register({
      id: 'canvas-inbox',
      title: 'Canvas Inbox',
      description: 'Read and reply to Canvas conversations directly from Today.',
      order: 175,
      category: 'coursework',
      preview: [[8, 8, 52, 10, 0], [36, 22, 52, 10, 1], [8, 36, 46, 10, 0]],
      fill: true,
      defaultSize: { w: 4, h: 7 },
      minSize: { w: 3, h: 5 },
      html: `<div class="card canvas-widget canvas-widget-inbox">
          <div class="section-heading">
            <span class="canvas-w-head">
              <button type="button" class="btn btn-ghost btn-xs hidden" data-ci="back" aria-label="Back to inbox">←</button>
              <span class="canvas-w-title" data-ci-title>Canvas Inbox</span>
            </span>
            <span class="canvas-w-actions">
              <button type="button" class="btn btn-ghost btn-xs" data-ci="refresh">Refresh</button>
              <button type="button" class="btn btn-ghost btn-xs" data-ci="open">Open</button>
            </span>
          </div>
          <div class="canvas-w-body" data-ci-body></div>
        </div>`,
      mount(el, w) {
        if (!el) return;
        // Every sync brings the messages, so only Refresh asks Canvas. Saving an answer redraws Today, which draws this card again.
        const drawList = async (refresh = false) => {
          inboxThreads.delete(el);
          const body = el.querySelector('[data-ci-body]');
          const titleEl = el.querySelector('[data-ci-title]');
          const backBtn = el.querySelector('[data-ci="back"]');
          if (!body || !titleEl || !backBtn) return;
          titleEl.textContent = 'Canvas Inbox';
          backBtn.classList.add('hidden');
          if (!getAuth()?.authenticated) {
            body.innerHTML = connectHtml('Connect Canvas to view your Inbox conversations.');
            return;
          }
          let list = getCache()?.messages || [];
          if (refresh) {
            const res = await api.invoke('conversations').catch(() => null);
            if (!res?.success) api.toast(res?.message || 'Could not load inbox.');
            if (inboxThreads.has(el)) return;
            if (res?.success && Array.isArray(res.data)) {
              list = res.data;
              setCache({ messages: res.data.map((conv) => ({
                ...conv,
                id: String(conv.id),
                title: conv.subject || 'Conversation',
                unreadCount: conv.workflow_state === 'unread' ? 1 : 0,
                lastText: conv.last_message || '',
                updatedAt: conv.last_message_at ? Math.floor(Date.parse(conv.last_message_at) / 1000) : 0,
              })) });
            }
          }
          body.innerHTML = list.length
            ? `<div class="pk-list">${list.slice(0, 15).map((c) => {
                const unread = c.workflow_state === 'unread' || Number(c.unreadCount) > 0;
                return `<button type="button" class="pk-row" data-ci-conv="${esc(c.id)}">
                  <span class="pk-row-main">${esc(c.subject || c.title || 'Conversation')}${unread ? ' <span class="pill pill-accent mono">Unread</span>' : ''}</span>
                  <span class="pk-row-sub">${esc(c.last_message || c.lastText || 'No messages yet')}</span>
                </button>`;
              }).join('')}</div>`
            : '<div class="pk-muted-text">No conversations in your Canvas Inbox.</div>';
        };

        const openThread = async (convId) => {
          inboxThreads.set(el, convId);
          const body = el.querySelector('[data-ci-body]');
          const titleEl = el.querySelector('[data-ci-title]');
          const backBtn = el.querySelector('[data-ci="back"]');
          if (!body || !titleEl || !backBtn) return;
          backBtn.classList.remove('hidden');
          body.innerHTML = '<div class="pk-muted-text">Loading conversation…</div>';
          const res = await api.invoke('conversation', { id: convId }).catch(() => null);
          if (inboxThreads.get(el) !== convId) return;
          if (!res?.success || !res.data) {
            body.innerHTML = `<div class="pk-muted-text">${esc(res?.message || 'Could not load conversation.')}</div>`;
            return;
          }
          const detail = res.data;
          titleEl.textContent = detail.subject || 'Conversation';
          const names = new Map((detail.participants || []).map((p) => [String(p.id), p.full_name || p.name || '']));
          // Canvas sends the newest first; a conversation reads from the oldest down.
          const msgs = (Array.isArray(detail.messages) ? detail.messages : []).slice().reverse();
          body.innerHTML = `
            <div class="canvas-w-thread">${msgs.length
              ? msgs.map((m) => `<div class="canvas-w-msg"><div class="canvas-w-msg-meta">${esc([names.get(String(m.author_id)), pkRoot.CanvasUi.dayTime(m.created_at)].filter(Boolean).join(' · '))}</div><div>${esc(m.body || '')}</div></div>`).join('')
              : '<div class="pk-muted-text">No messages yet.</div>'}</div>
            <form class="canvas-w-compose">
              <input type="text" class="input" maxlength="2000" placeholder="Reply to Canvas…" aria-label="Reply" />
              <button type="submit" class="btn btn-primary btn-sm">Send</button>
            </form>`;
          const thread = body.querySelector('.canvas-w-thread');
          if (thread) thread.scrollTop = thread.scrollHeight;
        };

        el.addEventListener('click', (e) => {
          const conv = e.target.closest('[data-ci-conv]');
          if (conv) openThread(conv.dataset.ciConv);
          else if (e.target.closest('[data-ci="back"]')) drawList(false);
          else if (e.target.closest('[data-ci="refresh"]')) {
            const cid = inboxThreads.get(el);
            if (cid) openThread(cid);
            else drawList(true);
          } else if (e.target.closest('[data-ci="open"]')) openMode('inbox');
          else if (e.target.closest('[data-cw="connect"]')) openConnect();
        }, { signal: w.signal });

        el.addEventListener('submit', async (e) => {
          if (!e.target.closest('.canvas-w-compose')) return;
          e.preventDefault();
          const cid = inboxThreads.get(el);
          const input = e.target.querySelector('input');
          const btn = e.target.querySelector('button[type="submit"]');
          const body = input?.value?.trim();
          if (!body || !cid) return;
          if (btn) btn.disabled = true;
          const res = await api.invoke('replyConversation', { id: cid, body }).catch((err) => ({ success: false, message: err?.message }));
          if (btn) btn.disabled = false;
          if (!res?.success) {
            api.toast(res?.message || 'Could not send reply.');
            return;
          }
          if (input) input.value = '';
          await openThread(cid);
        }, { signal: w.signal });

        el.__canvasDraw = () => { if (!inboxThreads.has(el)) drawList(false); };
        drawList(false);
      },
      update(_data, w) {
        w.root?.__canvasDraw?.();
      },
    }, { autoAdd: false });

    // 3. Canvas Planner & To-Do (safe Dismiss + personal Planner Notes quick-add)
    api.widgets.register({
      id: 'canvas-planner',
      title: 'Canvas Planner & To-Do',
      description: 'Quickly dismiss Canvas To-Do items and add personal Canvas Planner Notes.',
      order: 180,
      category: 'coursework',
      preview: [[8, 9, 8, 8, 1], [20, 10, 68, 6, 0], [8, 22, 8, 8, 0], [20, 23, 68, 6, 0], [8, 36, 80, 9, 0]],
      fill: true,
      defaultSize: { w: 4, h: 7 },
      minSize: { w: 3, h: 5 },
      html: `<div class="card canvas-widget canvas-widget-planner">
          <div class="section-heading">
            <span class="canvas-w-head">Canvas Planner</span>
            <button type="button" class="btn btn-ghost btn-xs" data-cp="open">Open</button>
          </div>
          <div class="canvas-w-body" data-cp-body></div>
        </div>`,
      mount(el, w) {
        if (!el) return;
        const draw = () => {
          const body = el.querySelector('[data-cp-body]');
          if (!body) return;
          if (!getAuth()?.authenticated) {
            body.innerHTML = connectHtml('Connect Canvas to manage your To-Do queue and Planner Notes.');
            return;
          }
          const cache = getCache() || {};
          const todos = Array.isArray(cache.todo) ? cache.todo : [];
          const notes = (Array.isArray(cache.plannerNotes) ? cache.plannerNotes : []).filter((n) => n?.workflow_state !== 'deleted');
          body.innerHTML = `
            <form class="canvas-w-compose canvas-w-note-add">
              <input type="text" class="input" maxlength="200" placeholder="Add a Canvas planner note…" aria-label="New planner note" />
              <button type="submit" class="btn btn-primary btn-sm">Add</button>
            </form>
            <div class="canvas-w-section-label">To-Do (${todos.length})</div>
            ${todos.length ? `<div class="pk-list">${todos.slice(0, 6).map((t) => {
              const title = t.assignment?.name || t.quiz?.title || t.title || 'Canvas item';
              const sub = t.context_name || 'Canvas';
              const ignore = t.ignore || '';
              return `<div class="canvas-w-todo-row">
                <div class="canvas-w-todo-text">
                  <div class="pk-row-main">${esc(title)}</div>
                  <div class="pk-row-sub">${esc(sub)}</div>
                </div>
                ${ignore ? `<button type="button" class="btn btn-ghost btn-xs" data-cp-dismiss="${esc(ignore)}" title="Dismiss from To-Do (does not submit)">Dismiss</button>` : ''}
              </div>`;
            }).join('')}</div>` : '<div class="pk-muted-text">To-Do queue is clear.</div>'}
            <div class="canvas-w-section-label">Planner Notes (${notes.length})</div>
            ${notes.length ? `<div class="pk-list">${notes.slice(0, 6).map((n) => `<div class="canvas-w-todo-row">
              <div class="canvas-w-todo-text">
                <div class="pk-row-main">${esc(n.title || 'Note')}</div>
                ${n.todo_date ? `<div class="pk-row-sub mono">${esc(pkRoot.CanvasUi.day(n.todo_date))}</div>` : ''}
              </div>
              <button type="button" class="btn btn-ghost btn-xs" data-cp-del-note="${esc(n.id)}" title="Delete planner note">&times;</button>
            </div>`).join('')}</div>` : '<div class="pk-muted-text">No planner notes yet.</div>'}`;
        };

        el.addEventListener('click', async (e) => {
          const dismiss = e.target.closest('[data-cp-dismiss]');
          const del = e.target.closest('[data-cp-del-note]');
          if (dismiss) {
            const url = dismiss.dataset.cpDismiss;
            const res = await api.invoke('dismissTodo', { ignoreUrl: url }).catch((err) => ({ success: false, message: err?.message }));
            if (res?.success) {
              const cur = getCache()?.todo || [];
              setCache({ todo: cur.filter((t) => (t.ignore || '') !== url) });
              api.toast('Dismissed from Canvas To-Do (not submitted).');
              onPlannerChanged?.();
              draw();
            } else api.toast(res?.message || 'Could not dismiss To-Do item.');
          } else if (del) {
            const id = del.dataset.cpDelNote;
            if (!await api.ui.confirm({ title: 'Delete this planner note?', text: 'It is removed from Canvas too.', confirmLabel: 'Delete', danger: true })) return;
            const res = await api.invoke('deletePlannerNote', { id }).catch((err) => ({ success: false, message: err?.message }));
            if (res?.success) {
              const cur = getCache()?.plannerNotes || [];
              setCache({ plannerNotes: cur.filter((n) => String(n.id) !== String(id)) });
              onPlannerChanged?.();
              draw();
            } else api.toast(res?.message || 'Could not delete planner note.');
          } else if (e.target.closest('[data-cp="open"]')) openMode('todo');
          else if (e.target.closest('[data-cw="connect"]')) openConnect();
        }, { signal: w.signal });

        el.addEventListener('submit', async (e) => {
          if (!e.target.closest('.canvas-w-note-add')) return;
          e.preventDefault();
          const input = e.target.querySelector('input');
          const title = input?.value?.trim();
          if (!title) return;
          const res = await api.invoke('createPlannerNote', { title }).catch((err) => ({ success: false, message: err?.message }));
          if (res?.success && res.data) {
            const cur = Array.isArray(getCache()?.plannerNotes) ? getCache().plannerNotes : [];
            setCache({ plannerNotes: [res.data, ...cur] });
            if (input) input.value = '';
            onPlannerChanged?.();
            draw();
          } else api.toast(res?.message || 'Could not add planner note.');
        }, { signal: w.signal });

        el.__canvasDraw = draw;
        draw();
      },
      update(_data, w) {
        w.root?.__canvasDraw?.();
      },
    }, { autoAdd: false });
  }

  pkRoot.CanvasTodayWidgets = { register };
})(typeof window !== 'undefined' ? window : globalThis);
