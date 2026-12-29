// Canvas LMS addon renderer entry for PolyKit 4.0+.
// Registers exclusively through PolyKit's standard LMS-agnostic hooks.
(function attachCanvasAddon(pkRoot) {
  'use strict';

  const HUB_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>';
  const PULL_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
  const { esc, day, dayTime, endOfDay, plural, showError, openWeb } = pkRoot.CanvasUi;

  pkRoot.PolyKitAddons.register('canvas', async (api) => {
    let auth = { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null };
    const emptyCache = () => ({ courses: [], assignments: [], assessments: [], grades: [], announcements: [], updates: [], messages: [], materials: [], todo: [], plannerNotes: [], calendarEvents: [] });
    let cache = emptyCache();
    let mode = 'dashboard'; // 'dashboard' | 'todo' | 'grades' | 'inbox' | 'course'
    let activeCourseId = '';
    let activeCourseTab = 'modules';
    let hubSection = null;
    let webLinkEl = null;
    let vaultStatus = { courses: {}, files: [] };

    // Register Canvas New Quizzes categorization question type (core has no multi-bucket sorting type).
    // New Quizzes hot-spot maps directly onto Study Hub's existing ddmarker type.
    if (pkRoot.CanvasCategorizationQuestionType?.createDefinition) {
      api.study.registerQuestionType(pkRoot.CanvasCategorizationQuestionType.createDefinition());
    }

    const statusRes = await api.invoke('status').catch(() => null);
    if (statusRes?.success) auth = statusRes;
    const cachedRes = await api.invoke('cached').catch(() => null);
    if (cachedRes?.success && cachedRes.data) cache = { ...cache, ...cachedRes.data };

    const updateWebLink = () => {
      if (webLinkEl) { webLinkEl.remove(); webLinkEl = null; }
      if (auth.authenticated && auth.baseUrl) {
        try {
          webLinkEl = api.links.add({
            label: 'Canvas Web',
            url: auth.baseUrl,
            title: 'Open Canvas LMS in browser',
          });
        } catch {}
      }
    };
    updateWebLink();

    const hydrateVault = async () => {
      if (!pkRoot.polykit?.vault?.status) return;
      const vs = await pkRoot.polykit.vault.status().catch(() => null);
      if (vs?.success) vaultStatus = { courses: vs.courses || {}, files: vs.files || [] };
    };
    await hydrateVault();
    if (pkRoot.polykit?.vault?.onUpdated) {
      pkRoot.polykit.vault.onUpdated((payload) => {
        if (payload?.status) {
          vaultStatus = { courses: payload.status.courses || {}, files: payload.status.files || [] };
          if (mode === 'dashboard' || (mode === 'course' && activeCourseTab === 'files')) redrawIfIdle();
          else if (mode === 'course') drawOfflineButton();
        }
      });
    }

    const todoSync = pkRoot.CanvasTodoSync?.init?.({
      api,
      getCache: () => cache,
      getAuth: () => auth,
      onCleared: () => { if (mode === 'todo' && isHubShown()) renderWorkspace(); },
    }) || null;

    /** Assignments and quizzes are in Tasks by themselves (PolyKit 4.4.0). This opens that task beside the page. */
    const plan = (kind, id) => {
      const quiz = kind === 'assignments' && (cache.assessments || []).find((q) => String(q.assignment_id || '') === String(id));
      const ref = quiz ? { kind: 'assessments', id: String(quiz.id) } : { kind, id: String(id) };
      if (!api.tasks.open(ref)) api.toast('Canvas has not sent this one yet. Sync and try again.');
    };

    const openConnect = () => pkRoot.CanvasConnectSheet?.open({
      api,
      auth,
      onConnected: async (res) => {
        auth = { authenticated: true, tokenExpired: false, baseUrl: res.baseUrl, userInfo: res.userInfo };
        updateWebLink();
        api.status.refresh();
        api.render();
        renderWorkspace();
        const problem = await syncNow();
        if (problem) api.toast(problem);
        renderWorkspace();
      },
    });

    /** Asks Canvas for everything again. Answers what went wrong, or ''. */
    const syncNow = async () => {
      const res = await api.invoke('sync').catch((err) => ({ success: false, message: err?.message }));
      if (!res?.success || !res.data) return res?.message || 'Canvas could not be synced.';
      cache = { ...cache, ...res.data };
      await todoSync?.reconcile?.(cache);
      return res.partial ? res.message : '';
    };

    const isHubShown = () => Boolean(hubSection && !hubSection.classList.contains('hidden'));
    /** True while something typed on the page would be lost by drawing it again. */
    const hasDraft = () => [...(hubSection?.querySelectorAll('#pk-canvas-body textarea, #pk-canvas-body input:not([type="checkbox"]):not([type="radio"])') || [])]
      .some((el) => el.value !== el.defaultValue);
    /** For changes that arrive on their own: never while someone is writing. */
    const redrawIfIdle = () => { if (isHubShown() && !hasDraft()) renderWorkspace(); };

    /** The assignment or quiz with this id in the last sync. */
    const findItem = (kind, id) => (cache[kind] || []).find((x) => String(x.id) === String(id));

    /** Opens a course, assignment, quiz or announcement given as PolyKit's coursework data has it. */
    const openItem = (item) => {
      const id = String(item?.id ?? '').replace(/^canvas:/, '');
      if (item?.kind === 'courses' && id) return openCourse(id, 'modules');
      const kind = ['assessments', 'announcements'].includes(item?.kind) ? item.kind : 'assignments';
      const courseId = item?.courseId || findItem(kind, id)?.courseId;
      const tab = { assessments: 'quizzes', announcements: 'announcements', assignments: 'assignments' }[kind];
      if (courseId) return openCourse(courseId, tab, id);
      mode = 'dashboard';
      api.views.show('canvas');
      return renderWorkspace();
    };

    const openQuizImport = (cid = '', quiz = null) => {
      if (!auth.authenticated) {
        api.toast('Connect Canvas first to pull quizzes.');
        return openConnect();
      }
      return pkRoot.CanvasQuizImportModal?.open({ api, cache, preCourseId: cid, preQuiz: quiz });
    };

    /** Draws one course page. `itemId`: the assignment, quiz, topic or page (by its address) to open on it. */
    const renderCourseBody = async (mainEl, cid, tab, itemId = '') => {
      const course = (cache.courses || []).find((c) => String(c.id) === String(cid)) || { id: cid, code: `C${cid}`, title: `Course ${cid}` };
      mainEl.innerHTML = '<div class="card"><p class="pk-muted-text">Loading…</p></div>';
      /** What Canvas answered, or null after saying on the page why there is nothing. */
      const ask = async (name, payload = { courseId: cid }) => {
        const res = await api.invoke(name, payload).catch((err) => ({ success: false, message: err?.message }));
        if (res?.success) return res.data ?? [];
        showError(mainEl, res?.message, res?.forbidden ? null : () => renderCourseBody(mainEl, cid, tab, itemId));
        return null;
      };
      const handleRoute = (route) => {
        const target = route?.courseId || cid;
        switch (route?.kind) {
          case 'course': return openCourse(target, 'modules');
          case 'page': return openCourse(target, 'pages', route.slug);
          case 'assignment': return openCourse(target, 'assignments', route.assignmentId);
          case 'quiz': return openCourse(target, 'quizzes', route.quizId);
          case 'discussion': return openCourse(target, 'discussions', route.topicId);
          case 'file': return pkRoot.CanvasFilesView.openById({ api, fileId: route.fileId, courseId: target })
            .then((opened) => { if (!opened) openWeb(route.url); });
          default: return undefined;
        }
      };
      const openPage = async (slug) => {
        const p = await ask('page', { courseId: cid, slug });
        if (!p) return;
        await pkRoot.CanvasPagesView.renderReader({
          container: mainEl, title: p.title || slug, html: p.sanitizedHtml || '', htmlUrl: p.html_url || '', api, onRoute: handleRoute,
          onBack: () => renderCourseBody(mainEl, cid, 'pages'),
        });
      };

      if (tab === 'modules') {
        const modules = await ask('modules');
        if (!modules) return;
        pkRoot.CanvasModulesView.render({
          container: mainEl,
          modules,
          canRead: (it) => Boolean(api.documents?.canOpen({ name: it.title })),
          onOpenItem: (it) => {
            if (it.type === 'Page' && it.page_url) return openCourse(cid, 'pages', it.page_url);
            if (it.type === 'Assignment') return openCourse(cid, 'assignments', it.content_id);
            if (it.type === 'Quiz') return openCourse(cid, 'quizzes', it.content_id);
            if (it.type === 'Discussion') return openCourse(cid, 'discussions', it.content_id);
            if (it.type === 'File' && it.content_id) {
              return pkRoot.CanvasFilesView.openById({ api, fileId: it.content_id, courseId: cid })
                .then((opened) => { if (!opened) openCourse(cid, 'files'); });
            }
            return openWeb(it.external_url || it.html_url);
          },
        });
      } else if (tab === 'syllabus') {
        const page = await ask('syllabus');
        if (page) await pkRoot.CanvasPagesView.renderReader({ container: mainEl, title: 'Syllabus', html: page.sanitizedHtml || '', htmlUrl: course.url ? `${course.url}/assignments/syllabus` : '', api, onRoute: handleRoute });
      } else if (tab === 'pages' && itemId) {
        await openPage(itemId);
      } else if (tab === 'pages') {
        const pages = await ask('pages');
        if (pages) pkRoot.CanvasPagesView.renderList({ container: mainEl, pages, onOpenPage: openPage });
      } else if (tab === 'files') {
        const [folders, files] = await Promise.all([api.invoke('folders', { courseId: cid }).catch(() => null), ask('files')]);
        if (!files) return;
        const vKey = `canvas:${String(cid).replace(/^canvas:/, '')}`;
        pkRoot.CanvasFilesView.render({
          container: mainEl,
          courseId: cid,
          folders: folders?.data || [],
          files,
          vaultEntry: vaultStatus.courses?.[vKey] || null,
          vaultFiles: (vaultStatus.files || []).filter((vf) => String(vf.courseId) === vKey),
          api,
        });
      } else if (tab === 'assignments') {
        const groups = await ask('assignmentGroups');
        if (groups) pkRoot.CanvasAssignmentsView.render({ container: mainEl, courseId: cid, groups, openId: itemId, api, onRoute: handleRoute, onPlan: plan });
      } else if (tab === 'quizzes') {
        const quizzes = await ask('quizzes');
        if (quizzes) pkRoot.CanvasQuizzesView.render({ container: mainEl, courseId: cid, quizzes, openId: itemId, onPullQuiz: (c, q) => openQuizImport(c, q), onPlan: plan });
      } else if (tab === 'grades') {
        const groups = await ask('assignmentGroups');
        if (groups) pkRoot.CanvasGradesView.renderCourseGrades({ container: mainEl, groups, weighted: Boolean(course.apply_assignment_group_weights) });
      } else if (tab === 'discussions' || tab === 'announcements') {
        const topics = await ask(tab);
        if (topics) pkRoot.CanvasDiscussionsView.render({ container: mainEl, courseId: cid, topics, title: tab === 'announcements' ? 'Announcements' : 'Discussions', openId: itemId, api, onRoute: handleRoute });
      } else if (tab === 'people') {
        const people = await ask('people');
        if (people) pkRoot.CanvasPeopleView.render({ container: mainEl, people, api });
      }
    };

    // The course menu changes rarely: kept, so switching tabs draws it at once instead of emptying it.
    const tabsByCourse = new Map();
    let renderSeq = 0; // a render that waited for Canvas gives up when a newer one has started

    let pendingItem = ''; // what to open on the next draw of a course page

    const openCourse = async (cid, tab = 'modules', itemId = '') => {
      mode = 'course';
      activeCourseId = String(cid);
      activeCourseTab = tab;
      pendingItem = String(itemId ?? '');
      // Showing the page draws it, unless it was open already.
      if (isHubShown()) await renderWorkspace();
      else api.views.show('canvas');
    };

    const renderWorkspace = async () => {
      const body = hubSection?.querySelector('#pk-canvas-body');
      const top = hubSection?.querySelector('#pk-canvas-top');
      if (!body || !top) return;
      const seq = ++renderSeq;
      const itemId = pendingItem;
      pendingItem = '';

      if (!auth.authenticated) {
        top.innerHTML = '';
        body.innerHTML = `<div class="card canvas-stack canvas-connect-card">
          <h2 class="canvas-detail-title">${auth.tokenExpired ? 'Reconnect Canvas LMS' : 'Connect your Canvas LMS'}</h2>
          <p class="pk-muted-text">${auth.tokenExpired ? 'Canvas no longer accepts your access token. Paste a new one to see your courses again; your offline files are still here.' : 'See your courses, deadlines and grades here, keep course files offline, and turn quizzes into Study Hub decks.'}</p>
          <div class="wrap-flex">
            <button type="button" class="btn btn-primary" id="canvas-empty-connect">${auth.tokenExpired ? 'Reconnect Canvas' : 'Connect Canvas'}</button>
            <button type="button" class="btn" id="canvas-empty-guide">How to get a token</button>
          </div>
        </div>`;
        body.querySelector('#canvas-empty-connect')?.addEventListener('click', openConnect);
        body.querySelector('#canvas-empty-guide')?.addEventListener('click', () => api.help?.open?.('canvas-token-guide'));
        return;
      }

      const courses = cache.courses || [];
      top.innerHTML = `<div class="hub-subbar canvas-subbar">
        <div class="segmented" role="tablist" aria-label="Canvas sections">
          ${[['dashboard', 'Dashboard'], ['todo', 'To Do'], ['grades', 'Grades Overview'], ['inbox', 'Inbox']].map(([id, label]) =>
            `<button type="button" class="${mode === id ? 'active' : ''}" data-cmode="${id}">${label}</button>`).join('')}
        </div>
        <div class="hub-subbar-actions">
          <select class="select canvas-course-picker" id="canvas-course-picker" aria-label="Jump to course">
            <option value="">Jump to course…</option>
            ${courses.map((c) => `<option value="${esc(c.id)}"${mode === 'course' && String(c.id) === activeCourseId ? ' selected' : ''}>${esc(c.code)} — ${esc(c.title)}</option>`).join('')}
          </select>
          ${auth.baseUrl ? `<button type="button" class="btn btn-ghost btn-sm" id="canvas-btn-web">Canvas Web &#8599;</button>` : ''}
        </div>
      </div>`;

      top.querySelectorAll('[data-cmode]').forEach((btn) => {
        btn.addEventListener('click', () => { mode = btn.dataset.cmode; renderWorkspace(); });
      });
      top.querySelector('#canvas-course-picker')?.addEventListener('change', (e) => {
        if (e.target.value) openCourse(e.target.value, 'modules');
      });
      top.querySelector('#canvas-btn-web')?.addEventListener('click', () => openWeb(auth.baseUrl));

      if (mode === 'dashboard') {
        pkRoot.CanvasDashboardView?.render({
          container: body,
          cache,
          vaultCourses: vaultStatus.courses || {},
          openCourse,
          openQuizImport: () => openQuizImport(),
          openInbox: () => { mode = 'inbox'; renderWorkspace(); },
        });
      } else if (mode === 'todo') {
        const todoItems = Array.isArray(cache.todo) && cache.todo.length
          ? cache.todo
          : [
            ...(cache.assignments || []).filter((a) => a.status === 'pending').sort((a, b) => (a.dueAt || 1e15) - (b.dueAt || 1e15)),
            ...(cache.assignments || []).filter((a) => a.status === 'overdue').sort((a, b) => b.dueAt - a.dueAt),
          ];
        const notes = (Array.isArray(cache.plannerNotes) ? cache.plannerNotes : []).filter((n) => n?.workflow_state !== 'deleted');
        body.innerHTML = `<div class="canvas-stack canvas-todo-page">
          <div class="canvas-section-head">
            <strong>To Do &amp; Upcoming (${todoItems.length})</strong>
            <button type="button" class="btn btn-ghost btn-sm" id="canvas-todo-tasks">Open Tasks</button>
          </div>
          ${todoItems.length ? todoItems.map((it) => {
            const isRaw = Boolean(it.assignment || it.quiz || it.ignore);
            const title = isRaw ? (it.assignment?.name || it.quiz?.title || it.title || 'Canvas item') : (it.title || 'Assignment');
            const sub = isRaw ? ((cache.courses || []).find((c) => c.id === String(it.course_id || it.assignment?.course_id || ''))?.code || it.context_name || 'Canvas') : (it.courseCode || 'Canvas');
            const cid = isRaw ? (it.course_id || it.assignment?.course_id || it.quiz?.course_id || '') : (it.courseId || '');
            const ignoreUrl = isRaw ? (it.ignore || '') : '';
            const quizId = isRaw ? (it.quiz?.id || it.assignment?.quiz_id || '') : (it.quiz_id || '');
            const tab = quizId ? 'quizzes' : 'assignments';
            const target = quizId || (isRaw ? it.assignment?.id : it.id) || '';
            const due = isRaw ? (it.assignment?.due_at || it.quiz?.due_at || '') : it.dueAt;
            return `<div class="canvas-row">
              <div class="canvas-row-text"><div class="canvas-rail-code mono">${esc(sub)}</div><strong>${esc(title)}</strong>${due ? `<div class="canvas-course-meta">${it.status === 'overdue' ? 'Missing, was due' : 'Due'} ${esc(dayTime(due))}</div>` : ''}</div>
              <div class="wrap-flex canvas-row-actions">
                ${ignoreUrl ? `<button type="button" class="btn btn-ghost btn-sm" data-todo-dismiss="${esc(ignoreUrl)}" title="Dismiss from Canvas To-Do (does not submit)">Dismiss</button>` : ''}
                ${target ? `<button type="button" class="btn btn-sm" data-todo-plan="${esc(target)}" data-plan-kind="${quizId ? 'assessments' : 'assignments'}" title="Choose a day to do it, set a reminder, add a checklist or notes">Plan It</button>` : ''}
                ${cid ? `<button type="button" class="btn btn-sm" data-todo-cid="${esc(cid)}" data-todo-tab="${tab}" data-todo-item="${esc(target)}">Open</button>` : ''}
              </div>
            </div>`;
          }).join('') : '<div class="card"><p class="pk-muted-text">Nothing left to do on Canvas.</p></div>'}
          <div class="canvas-section-head canvas-section-gap">
            <strong>Planner Notes (${notes.length})</strong>
          </div>
          <form class="canvas-planner-form" id="canvas-planner-create">
            <input type="text" class="input" name="title" placeholder="New personal planner note…" maxlength="200" required />
            <input type="date" class="input canvas-date-input" name="date" aria-label="Due date" />
            <button type="submit" class="btn btn-primary btn-sm">+ Add Note</button>
          </form>
          ${notes.length ? notes.map((n) => `<div class="canvas-row">
            <div>
              <strong>${esc(n.title || 'Note')}</strong>
              ${n.todo_date ? `<div class="canvas-course-meta">${esc(day(n.todo_date))}</div>` : ''}
              ${n.details ? `<div class="canvas-course-meta">${esc(n.details)}</div>` : ''}
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-note-del="${esc(n.id)}" title="Delete planner note">Delete</button>
          </div>`).join('') : '<div class="card"><p class="pk-muted-text">No personal planner notes yet.</p></div>'}
        </div>`;
        body.querySelector('#canvas-todo-tasks').addEventListener('click', () => api.views.show('tasks'));
        body.querySelectorAll('[data-todo-plan]').forEach((b) => b.addEventListener('click', () => plan(b.dataset.planKind, b.dataset.todoPlan)));
        body.querySelectorAll('[data-todo-cid]').forEach((b) => b.addEventListener('click', () => openCourse(b.dataset.todoCid, b.dataset.todoTab, b.dataset.todoItem)));
        body.querySelectorAll('[data-todo-dismiss]').forEach((b) => b.addEventListener('click', async () => {
          const ignoreUrl = b.dataset.todoDismiss;
          const res = await api.invoke('dismissTodo', { ignoreUrl }).catch((err) => ({ success: false, message: err?.message }));
          if (res?.success) {
            cache.todo = (cache.todo || []).filter((t) => (t.ignore || '') !== ignoreUrl);
            api.toast('Dismissed Canvas To-Do item (not submitted).');
            await todoSync?.reconcile?.(cache);
            api.render();
            renderWorkspace();
          } else api.toast(res?.message || 'Could not dismiss To-Do item.');
        }));
        body.querySelector('#canvas-planner-create')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const title = String(fd.get('title') || '').trim();
          const date = String(fd.get('date') || '').trim();
          if (!title) return;
          const res = await api.invoke('createPlannerNote', { title, todo_date: endOfDay(date) }).catch((err) => ({ success: false, message: err?.message }));
          if (res?.success && res.data) {
            cache.plannerNotes = [res.data, ...(cache.plannerNotes || [])];
            await todoSync?.reconcile?.(cache);
            api.render();
            renderWorkspace();
          } else api.toast(res?.message || 'Could not create planner note.');
        });
        body.querySelectorAll('[data-note-del]').forEach((b) => b.addEventListener('click', async () => {
          const id = b.dataset.noteDel;
          if (!await api.ui.confirm({ title: 'Delete this planner note?', text: 'It is removed from Canvas too.', confirmLabel: 'Delete', danger: true })) return;
          const res = await api.invoke('deletePlannerNote', { id }).catch((err) => ({ success: false, message: err?.message }));
          if (res?.success) {
            cache.plannerNotes = (cache.plannerNotes || []).filter((n) => String(n.id) !== String(id));
            await todoSync?.reconcile?.(cache);
            api.render();
            renderWorkspace();
          } else api.toast(res?.message || 'Could not delete planner note.');
        }));
      } else if (mode === 'grades') {
        pkRoot.CanvasGradesView?.renderOverview({ container: body, cache, openCourse });
      } else if (mode === 'inbox') {
        body.innerHTML = '<div class="card"><p class="pk-muted-text">Loading…</p></div>';
        const res = await api.invoke('conversations').catch((err) => ({ success: false, message: err?.message }));
        if (seq !== renderSeq) return;
        pkRoot.CanvasInboxView.render({
          container: body,
          conversations: (res?.success && res.data) || cache.messages || [],
          error: res?.success ? '' : (res?.message || 'Canvas did not answer.'),
          api,
          onRead: (id) => {
            cache.messages = (cache.messages || []).map((m) => (String(m.id) === id ? { ...m, workflow_state: 'read', unreadCount: 0 } : m));
            api.render();
          },
        });
      } else if (mode === 'course' && activeCourseId) {
        const course = courses.find((c) => String(c.id) === activeCourseId) || { id: activeCourseId, code: `C${activeCourseId}`, title: `Course ${activeCourseId}` };
        let courseTabs = tabsByCourse.get(activeCourseId);
        if (!courseTabs) {
          const res = await api.invoke('courseTabs', { courseId: activeCourseId }).catch(() => null);
          if (seq !== renderSeq) return;
          courseTabs = res?.data || [];
          if (res?.success) tabsByCourse.set(activeCourseId, courseTabs);
        }
        body.innerHTML = `<div class="split-view canvas-split-view">
          <aside class="split-list canvas-rail-pane" id="pk-canvas-rail-pane">
            <div id="pk-canvas-rail"></div>
            <div class="split-resizer" id="pk-canvas-rail-resizer" aria-hidden="true"></div>
          </aside>
          <div class="split-detail canvas-course-detail">
            <div class="course-ws-header canvas-ws-header">
              <div class="canvas-ws-head-left" style="min-width:0;">
                <div class="wrap-flex" style="gap:8px;align-items:center;">
                  <button type="button" class="btn btn-ghost btn-sm canvas-back-dash" id="canvas-ws-back-dash">&larr; Dashboard</button>
                  <span class="pill pill-accent mono">${esc(course.code)}</span>
                </div>
                <h2 class="canvas-ws-title">${esc(course.title)}</h2>
              </div>
              <div class="wrap-flex" style="gap:8px;align-items:center;">
                <span id="pk-canvas-offline-slot"></span>
                ${course.url ? `<button type="button" class="btn btn-ghost btn-sm" id="canvas-ws-open-web">Open in Canvas &#8599;</button>` : ''}
              </div>
            </div>
            <div class="canvas-course-main" id="pk-canvas-course-main"></div>
          </div>
        </div>`;
        const railPane = body.querySelector('#pk-canvas-rail-pane');
        const railResizer = body.querySelector('#pk-canvas-rail-resizer');
        if (railPane && railResizer && api.ui?.wireSplitSidebar) {
          api.ui.wireSplitSidebar({
            sidebar: railPane,
            resizer: railResizer,
            syncGroup: 'canvas',
            defaultWidth: 210,
            minWidth: 170,
            maxWidth: 340,
            keys: { width: 'polykit_canvas_rail_w', collapsed: 'polykit_canvas_rail_collapsed' },
          });
        }
        drawOfflineButton();
        body.querySelector('#canvas-ws-back-dash')?.addEventListener('click', () => { mode = 'dashboard'; renderWorkspace(); });
        body.querySelector('#canvas-ws-open-web')?.addEventListener('click', () => openWeb(course.url));
        pkRoot.CanvasCourseRail?.render({
          container: body.querySelector('#pk-canvas-rail'),
          tabs: courseTabs,
          activeTab: activeCourseTab,
          onSelect: (t) => { activeCourseTab = t; renderWorkspace(); },
        });
        const mainEl = body.querySelector('#pk-canvas-course-main');
        try {
          await renderCourseBody(mainEl, activeCourseId, activeCourseTab, itemId);
        } catch (err) {
          showError(mainEl, err?.message, () => renderWorkspace());
        }
      }
    };

    /** The Keep Offline button of the open course. Drawn on its own, so a finished download never redraws the page. */
    function drawOfflineButton() {
      const slot = hubSection?.querySelector('#pk-canvas-offline-slot');
      if (!slot) return;
      const course = (cache.courses || []).find((c) => String(c.id) === activeCourseId) || { id: activeCourseId, code: `C${activeCourseId}`, title: `Course ${activeCourseId}` };
      const key = `canvas:${String(course.id).replace(/^canvas:/, '')}`;
      const entry = vaultStatus.courses?.[key] || null;
      slot.innerHTML = pkRoot.CanvasOfflineButton.html(entry, key);
      pkRoot.CanvasOfflineButton.wire(slot.querySelector('#btn-canvas-ws-offline'), {
        entry,
        sync: async () => {
          const r = await pkRoot.polykit?.vault?.syncCourse?.(key, course.code, true, course.title, 'canvas');
          // vault.onUpdated draws the button again; this only says what happened.
          api.toast(r?.success ? `${plural(r.indexedFiles || 0, 'Canvas file')} kept offline.` : (r?.message || 'Offline sync failed.'));
        },
        searchFiles: api.spotlight.open ? () => api.spotlight.open(`in:${course.code} files: `) : null,
        openFolder: () => { if (entry?.courseDir) pkRoot.polykit?.vault?.openFolder?.(entry.courseDir); },
        remove: async () => {
          const ok = await api.ui.confirm({
            title: `Remove offline files for ${course.code}?`,
            text: 'The downloaded files of this course are deleted from this computer and leave Spotlight search. Canvas keeps them.',
            confirmLabel: 'Remove Files',
            danger: true,
          });
          if (!ok) return;
          const r = await pkRoot.polykit?.vault?.removeCourse?.(key);
          if (!r?.success) {
            api.toast(r?.message || 'Could not remove the files.');
            return;
          }
          vaultStatus = { courses: r.courses || {}, files: r.files || [] };
          api.toast(`Removed offline files for ${course.code}.`);
          drawOfflineButton();
          if (activeCourseTab === 'files') renderWorkspace();
        },
      });
    }

    hubSection = api.views.add({
      id: 'canvas',
      title: 'Canvas',
      navLabel: 'Canvas',
      layout: 'full',
      workspaceTab: true,
      role: 'coursework-hub',
      icon: HUB_ICON,
      spotlight: ['Dashboard', 'Modules', 'Assignments', 'Quizzes', 'Grades', 'Files', 'Inbox'].map((t) => ({ label: `Canvas ${t}`, run: () => openSection(t.toLowerCase()) })),
      html: '<div class="canvas-shell"><div id="pk-canvas-top"></div><div class="canvas-body" id="pk-canvas-body"></div></div>',
      onShow: () => renderWorkspace(),
    });

    // Whole-account pages, then pages that belong to a course (the open one, or the first).
    const openSection = (name) => {
      const inCourse = ['modules', 'assignments', 'quizzes', 'files'].includes(name);
      const courseId = activeCourseId || cache.courses?.[0]?.id;
      if (inCourse && courseId) return openCourse(courseId, name);
      mode = ['grades', 'inbox', 'todo'].includes(name) ? name : 'dashboard';
      api.views.show('canvas');
      return renderWorkspace();
    };

    // Sub-tab keys (addon.json `shortcuts`, live only on this page).
    const HUB_MODES = ['dashboard', 'todo', 'grades', 'inbox'];
    const openMode = (index) => {
      mode = HUB_MODES[(index + HUB_MODES.length) % HUB_MODES.length];
      renderWorkspace();
    };
    HUB_MODES.forEach((_, i) => api.shortcuts.on(`tab-${i + 1}`, () => openMode(i)));
    api.shortcuts.on('tab-prev', () => openMode(Math.max(0, HUB_MODES.indexOf(mode)) - 1));
    api.shortcuts.on('tab-next', () => openMode(Math.max(0, HUB_MODES.indexOf(mode)) + 1));

    api.capabilities.provide('coursework-hub', {
      id: 'canvas',
      label: 'Canvas',
      isConnected: () => Boolean(auth.authenticated),
      hasTab: (tab) => ['dashboard', 'todo', 'grades', 'inbox', 'announcements'].includes(tab),
      // Every course's announcements are listed on the dashboard.
      showTab: (tab) => openSection(tab),
      openItem,
      openConnect,
    });

    /** Canvas lists a graded quiz as an assignment too. PolyKit gets it once, as a quiz. */
    const plainAssignments = () => {
      const quizzes = new Set((cache.assessments || []).map((q) => String(q.assignment_id || '')));
      return (cache.assignments || []).filter((a) => !quizzes.has(String(a.id)));
    };

    api.coursework.registerProvider({
      id: 'canvas',
      label: 'Canvas',
      capabilities: ['courses', 'assignments', 'assessments', 'grades', 'announcements', 'messages', 'quizzes', 'materials'],
      getData: (kind) => (kind === 'assignments' ? plainAssignments() : Array.isArray(cache[kind]) ? cache[kind] : []),
      openItem,
      // Another computer may use another account: PolyKit keeps its tasks apart by this.
      account: () => (auth.baseUrl && auth.userInfo?.id ? { site: auth.baseUrl, user: auth.userInfo.id } : null),
      syncedAt: () => cache.workAt || cache.syncedAt || '',
    });

    api.accounts.register({
      id: 'canvas',
      label: 'Canvas',
      description: 'Connect any Canvas LMS site using a personal access token.',
      isConnected: () => Boolean(auth.authenticated),
      statusLabel: () => (auth.tokenExpired ? 'Token expired' : auth.authenticated ? 'Connected' : 'Not connected'),
      getUser: () => (auth.authenticated && auth.userInfo ? {
        displayName: auth.userInfo.name || auth.userInfo.short_name || '',
        username: auth.userInfo.login_id || auth.userInfo.primary_email || '',
        avatarUrl: auth.userInfo.avatar_url || '',
        siteUrl: auth.baseUrl || '',
      } : null),
      openConnect,
      signOut: async () => { await api.invoke('logout'); },
    });

    api.status.add({
      id: 'canvas',
      label: () => (auth.tokenExpired ? 'Canvas · Token expired' : 'Canvas'),
      isOnline: () => Boolean(auth.authenticated),
      title: 'Canvas LMS status — click to connect or open',
      onClick: () => (auth.authenticated ? api.views.show('canvas') : openConnect()),
    });

    const courseOfEvent = (e) => (cache.courses || []).find((c) => `course_${c.id}` === e.context_code);
    api.calendar.addLayer({
      id: 'canvas',
      label: 'Canvas',
      color: 'var(--course-c4)',
      items: () => [
        ...plainAssignments().filter((a) => a.dueAt).map((a) => ({
          start: new Date(a.dueAt * 1000),
          title: a.title,
          sub: a.courseCode || 'Canvas assignment',
          view: 'canvas',
          coursework: { kind: 'assignments', id: a.id },
          completed: a.status === 'submitted' || a.status === 'graded',
        })),
        ...(cache.assessments || []).filter((q) => q.closeAt).map((q) => ({
          start: new Date(q.closeAt * 1000),
          title: q.title,
          sub: q.courseCode || 'Canvas quiz',
          view: 'canvas',
          coursework: { kind: 'assessments', id: q.id },
          completed: q.status === 'submitted' || q.status === 'graded',
        })),
        ...(cache.calendarEvents || []).filter((e) => e.start_at && !e.hidden && e.workflow_state !== 'deleted').map((e) => ({
          start: e.all_day && e.all_day_date ? e.all_day_date : new Date(e.start_at),
          allDay: Boolean(e.all_day),
          title: e.title,
          sub: courseOfEvent(e)?.code || 'Canvas event',
          location: e.location_name || '',
          url: e.html_url || '',
        })),
      ],
    });

    api.study.addImportSource({
      id: 'canvas-quizzes',
      label: 'Canvas Quizzes',
      description: 'Import Canvas Classic and New Quizzes into a Study Hub deck.',
      open: () => openQuizImport(),
    });

    for (const [surface, id, label, order] of [
      ['study.sidebar.create', 'pull-quiz', 'Canvas Quiz', 25],
      ['study.ribbon.study', 'pull-quizzes', 'Canvas Quizzes', 35],
      ['study.overview.empty', 'pull-quiz-empty', 'Pull Canvas Quiz', 25],
      ['study.decks.empty', 'pull-canvas-quizzes', '+ Pull Canvas Quizzes', 25],
    ]) {
      api.surfaces.addAction({
        surface,
        id,
        label,
        title: 'Pull quiz questions from Canvas LMS',
        icon: PULL_ICON,
        order,
        run: () => openQuizImport(),
      });
    }

    for (const [id, aliases, label] of [
      ['assign', ['assignment', 'assignments', 'hw', 'homework'], 'Canvas Assignments'],
      ['quiz', ['quizzes'], 'Canvas Quizzes'],
      ['course', ['courses'], 'Canvas Courses'],
    ]) {
      api.spotlight.addScope({
        id,
        aliases,
        label,
        description: `Search ${label}.`,
        search: (query) => {
          const q = String(query || '').toLowerCase();
          const bucket = id === 'course' ? cache.courses : id === 'quiz' ? cache.assessments : cache.assignments;
          return (bucket || [])
            .filter((item) => !q || String(item.title || item.code || '').toLowerCase().includes(q))
            .slice(0, 12)
            .map((item) => ({
              label: item.title || item.code || 'Untitled',
              sub: item.courseCode || 'Canvas',
              badge: label,
              action: () => openItem({ kind: id === 'course' ? 'courses' : id === 'quiz' ? 'assessments' : 'assignments', id: item.id, courseId: item.courseId }),
            }));
        },
      });
    }
    api.spotlight.addScope({
      id: 'materials',
      aliases: ['material'],
      label: 'Canvas Material',
      description: 'Search Canvas course files.',
      search: (query) => {
        const q = String(query || '').toLowerCase();
        return (cache.materials || [])
          .filter((m) => !q || [m.name, m.courseCode, m.section].filter(Boolean).join(' ').toLowerCase().includes(q))
          .slice(0, 12)
          .map((m) => ({
            label: m.name,
            sub: `Canvas · ${m.courseCode || 'Course'}`,
            badge: 'Canvas Material',
            action: () => openCourse(m.courseId, 'files'),
          }));
      },
    });
    api.spotlight.addCourseProvider(() =>
      (cache.courses || []).map((c) => ({ code: c.code || '', title: c.title || '', id: String(c.id || '') }))
    );

    // Illustrated step-by-step Canvas token generation guide (real screenshots captured from localhost:3000).
    api.help.addPages([{
      id: 'canvas-token-guide',
      after: 'setup',
      title: 'Canvas access token guide',
      kicker: 'Canvas LMS setup',
      icon: 'key',
      summary: 'Step-by-step guide to creating a personal access token in Canvas LMS so PolyKit can sync your courses, files, assignments, and quizzes securely.',
      keywords: ['canvas', 'token', 'access token', 'approved integrations', 'settings', 'connect', 'sign in', 'api'],
      sections: [
        {
          id: 'step-1',
          title: '1. Open Account → Settings',
          blocks: [
            ['p', 'Sign in to your Canvas website in your browser. Click **Account** at the top left of the global navigation bar, then select **Settings**.'],
            ['figure', 'polykit-addon://canvas/assets/docs/canvas-token-step1-account.png', 'Canvas global navigation bar with the Account menu open and Settings highlighted', 'Open Account from the left sidebar, then choose Settings.'],
          ],
        },
        {
          id: 'step-2',
          title: '2. Scroll to Approved Integrations',
          blocks: [
            ['p', 'On your Canvas User Settings page, scroll down to the **Approved Integrations** section and click **+ New Access Token**.'],
            ['figure', 'polykit-addon://canvas/assets/docs/canvas-token-step2-integrations.png', 'Canvas User Settings page showing Approved Integrations and the + New Access Token button', 'Click + New Access Token under Approved Integrations.'],
          ],
        },
        {
          id: 'step-3',
          title: '3. Name the token, set its expiration, and generate it',
          blocks: [
            ['p', 'In the dialog, enter `PolyKit` as the **Purpose**, then fill in the **required** **Expiration date \\*** and **Expiration time \\*** fields (Canvas enforces a maximum of **120 days**). Click **Generate Token**.'],
            ['figure', 'polykit-addon://canvas/assets/docs/canvas-token-step3-modal.png', 'Canvas New Access Token modal with Purpose set to PolyKit and required Expiration date and Expiration time fields', 'Enter PolyKit as the Purpose, set the required Expiration date * and Expiration time * (max 120 days), and click Generate Token.'],
          ],
        },
        {
          id: 'step-4',
          title: '4. Copy the token into PolyKit',
          blocks: [
            ['p', 'Canvas displays your new token **only once**. Copy it right away, return to PolyKit, open **Settings → Accounts → Canvas LMS**, and paste it into the **Access Token** field.'],
            ['figure', 'polykit-addon://canvas/assets/docs/canvas-token-step4-copy.png', 'Canvas generated token dialog with the token value masked', 'Copy the token immediately (token masked here for safety).'],
            ['tip', 'Your token is stored locally using your operating system’s encrypted keychain and is never sent to anyone except your own Canvas server.'],
            ['open', 'settings', 'Open Settings → Accounts'],
          ],
        },
      ],
      related: ['setup', 'privacy'],
    }]);

    api.sync.onHydrate(async () => {
      const res = await api.invoke('cached').catch(() => null);
      if (res?.success && res.data) cache = { ...cache, ...res.data };
    });
    api.sync.register(async () => {
      if (!auth.authenticated) return;
      // PolyKit shows the message when the person pressed Refresh.
      const problem = await syncNow();
      if (problem) throw new Error(problem);
    });

    api.on('auth-changed', (next) => {
      tabsByCourse.clear();
      const last = auth;
      auth = next || { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null };
      // Signed out, or someone else signed in: the last account's courses go. An expired token keeps them.
      const samePerson = last.baseUrl === auth.baseUrl && String(last.userInfo?.id ?? '') === String(auth.userInfo?.id ?? '');
      if (!samePerson) {
        cache = emptyCache();
        mode = 'dashboard';
        activeCourseId = '';
      }
      updateWebLink();
      api.status.refresh();
      api.render();
      renderWorkspace();
    });
    api.on('coursework-updated', (next) => {
      if (next && typeof next === 'object') {
        tabsByCourse.clear();
        cache = { ...cache, ...next };
        todoSync?.reconcile?.(cache);
        api.render();
        // Not a course or the Inbox: drawing those again closes the assignment or conversation being read.
        if (mode !== 'course' && mode !== 'inbox') redrawIfIdle();
      }
    });

    // Canvas-specific Today Bento widgets (shelf-only by default; autoAdd: false).
    pkRoot.CanvasTodayWidgets?.register?.({
      api,
      getAuth: () => auth,
      getCache: () => cache,
      setCache: (patch) => { cache = { ...cache, ...patch }; api.render(); },
      openConnect,
      openCourse,
      openMode: (m) => { mode = m; api.views.show('canvas'); renderWorkspace(); },
      onPlannerChanged: () => { todoSync?.reconcile?.(cache); },
    });

    for (const [name, description] of [
      ['polykit_canvas_courses', 'Courses, dashboard To Do, announcements and inbox (read-only)'],
      ['polykit_canvas_assignments', 'Assignments, rubrics and submission status (read-only)'],
      ['polykit_canvas_materials', 'List and search synced Canvas course files (read-only)'],
      ['polykit_canvas_assessments', 'Classic & New Quizzes and grades (read-only)'],
    ]) {
      api.mcp.addToolCard({ name, description });
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
