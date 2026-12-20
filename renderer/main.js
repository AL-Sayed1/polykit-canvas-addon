// Canvas LMS addon renderer entry for PolyKit 4.0+.
// Registers exclusively through PolyKit's standard LMS-agnostic hooks.
(function attachCanvasAddon(pkRoot) {
  'use strict';

  const HUB_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>';
  const PULL_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  pkRoot.PolyKitAddons.register('canvas', async (api) => {
    let auth = { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null };
    let cache = { courses: [], assignments: [], assessments: [], grades: [], announcements: [], updates: [], messages: [], todo: [], calendarEvents: [] };
    let mode = 'dashboard'; // 'dashboard' | 'todo' | 'grades' | 'inbox' | 'course'
    let activeCourseId = '';
    let activeCourseTab = 'modules';
    let hubSection = null;

    // Register Canvas New Quizzes categorization question type (core has no multi-bucket sorting type).
    // New Quizzes hot-spot maps directly onto Study Hub's existing ddmarker type.
    if (pkRoot.CanvasCategorizationQuestionType?.createDefinition) {
      api.study.registerQuestionType(pkRoot.CanvasCategorizationQuestionType.createDefinition());
    }

    const statusRes = await api.invoke('status').catch(() => null);
    if (statusRes?.success) auth = statusRes;
    const cachedRes = await api.invoke('cached').catch(() => null);
    if (cachedRes?.success && cachedRes.data) cache = { ...cache, ...cachedRes.data };

    const openConnect = () => pkRoot.CanvasConnectSheet?.open({
      api,
      auth,
      onConnected: async (res) => {
        auth = { authenticated: true, tokenExpired: false, baseUrl: res.baseUrl, userInfo: res.userInfo };
        api.status.refresh();
        api.render();
        const synced = await api.invoke('sync').catch(() => null);
        if (synced?.success && synced.data) cache = { ...cache, ...synced.data };
        renderWorkspace();
      },
    });

    const openQuizImport = (cid = '', quiz = null) => {
      if (!auth.authenticated) {
        api.toast('Connect Canvas first to pull quizzes.');
        return openConnect();
      }
      return pkRoot.CanvasQuizImportModal?.open({ api, cache, preCourseId: cid, preQuiz: quiz });
    };

    const renderCourseBody = async (mainEl, cid, tab) => {
      const course = (cache.courses || []).find((c) => String(c.id) === String(cid)) || { id: cid, code: `C${cid}`, title: `Course ${cid}` };
      mainEl.innerHTML = '<div class="card"><p class="pk-muted-text">Loading…</p></div>';
      const handleRoute = (route) => {
        if (!route) return;
        if (route.kind === 'page') return openCourse(route.courseId || cid, 'pages', route.slug);
        if (route.kind === 'assignment') return openCourse(route.courseId || cid, 'assignments');
        if (route.kind === 'quiz') return openCourse(route.courseId || cid, 'quizzes');
        if (route.kind === 'discussion') return openCourse(route.courseId || cid, 'discussions');
        if (route.kind === 'file' && route.url) return pkRoot.polykit?.window?.openExternal?.(route.url);
      };

      if (tab === 'modules') {
        const res = await api.invoke('modules', { courseId: cid });
        pkRoot.CanvasModulesView?.render({
          container: mainEl,
          modules: res?.data || [],
          error: res?.success ? '' : (res?.message || 'Could not load modules.'),
          onOpenItem: (it) => {
            if (it.type === 'Page' && it.page_url) return openCourse(cid, 'pages', it.page_url);
            if (it.type === 'Assignment') return openCourse(cid, 'assignments');
            if (it.type === 'Quiz') return openCourse(cid, 'quizzes');
            if (it.type === 'Discussion') return openCourse(cid, 'discussions');
            if (it.type === 'File' && it.content_id) return openCourse(cid, 'files');
            if (it.external_url || it.html_url) pkRoot.polykit?.window?.openExternal?.(it.external_url || it.html_url);
          },
        });
      } else if (tab === 'syllabus') {
        const res = await api.invoke('syllabus', { courseId: cid });
        await pkRoot.CanvasPagesView?.renderReader({ container: mainEl, title: 'Syllabus', html: res?.data?.sanitizedHtml || '', htmlUrl: `${course.url}/assignments/syllabus`, api, onRoute: handleRoute });
      } else if (tab === 'pages') {
        const res = await api.invoke('pages', { courseId: cid });
        pkRoot.CanvasPagesView?.renderList({
          container: mainEl,
          pages: res?.data || [],
          error: res?.success ? '' : (res?.message || 'Could not load pages.'),
          onOpenPage: async (slug) => {
            const p = await api.invoke('page', { courseId: cid, slug });
            await pkRoot.CanvasPagesView?.renderReader({
              container: mainEl,
              title: p?.data?.title || slug,
              html: p?.data?.sanitizedHtml || '',
              htmlUrl: p?.data?.html_url || '',
              api,
              onBack: () => renderCourseBody(mainEl, cid, 'pages'),
              onRoute: handleRoute,
            });
          },
        });
      } else if (tab === 'files') {
        const [fo, fi] = await Promise.all([api.invoke('folders', { courseId: cid }), api.invoke('files', { courseId: cid })]);
        pkRoot.CanvasFilesView?.render({
          container: mainEl,
          courseId: cid,
          courseCode: course.code,
          courseTitle: course.title,
          folders: fo?.data || [],
          files: fi?.data || [],
          error: fi?.success ? '' : (fi?.message || 'Files unavailable.'),
          api,
        });
      } else if (tab === 'assignments') {
        const res = await api.invoke('assignmentGroups', { courseId: cid });
        pkRoot.CanvasAssignmentsView?.render({ container: mainEl, courseId: cid, groups: res?.data || [], api });
      } else if (tab === 'quizzes') {
        const res = await api.invoke('quizzes', { courseId: cid });
        pkRoot.CanvasQuizzesView?.render({ container: mainEl, courseId: cid, quizzes: res?.data || [], onPullQuiz: (c, q) => openQuizImport(c, q) });
      } else if (tab === 'grades') {
        const res = await api.invoke('assignmentGroups', { courseId: cid });
        pkRoot.CanvasGradesView?.renderCourseGrades({ container: mainEl, groups: res?.data || [] });
      } else if (tab === 'discussions' || tab === 'announcements') {
        const res = await api.invoke('discussions', { courseId: cid });
        const list = (res?.data || []).filter((d) => tab === 'announcements' ? d.is_announcement : !d.is_announcement);
        pkRoot.CanvasDiscussionsView?.render({ container: mainEl, courseId: cid, topics: list, title: tab === 'announcements' ? 'Announcements' : 'Discussions', api });
      } else if (tab === 'people') {
        const res = await api.invoke('people', { courseId: cid });
        pkRoot.CanvasPeopleView?.render({ container: mainEl, people: res?.data || [], error: res?.success ? '' : (res?.message || 'People hidden by instructor.'), api });
      }
    };

    const openCourse = async (cid, tab = 'modules', pageSlug = '') => {
      mode = 'course';
      activeCourseId = String(cid);
      activeCourseTab = tab;
      api.views.show('canvas');
      await renderWorkspace(pageSlug);
    };

    const renderWorkspace = async (initialPageSlug = '') => {
      const body = hubSection?.querySelector('#pk-canvas-body');
      const top = hubSection?.querySelector('#pk-canvas-top');
      if (!body || !top) return;

      if (!auth.authenticated) {
        top.innerHTML = '';
        body.innerHTML = `<div class="card canvas-stack" style="max-width:540px;margin:24px auto;">
          <h2 style="margin:0">${auth.tokenExpired ? 'Reconnect Canvas LMS' : 'Connect your Canvas LMS'}</h2>
          <p class="pk-muted-text">Browse courses in a Canvas-native layout (Modules, Assignment Groups, Files, What-If Grades), download files offline, and pull Classic &amp; New Quizzes into Study Hub.</p>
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
      top.innerHTML = `<div class="canvas-topbar">
        <div class="canvas-mode-tabs">
          ${[['dashboard', 'Dashboard'], ['todo', 'To Do'], ['grades', 'Grades Overview'], ['inbox', 'Inbox']].map(([id, label]) =>
            `<button type="button" class="canvas-mode-btn${mode === id ? ' active' : ''}" data-cmode="${id}">${label}</button>`).join('')}
        </div>
        <div class="canvas-topbar-right">
          <select class="select" id="canvas-course-picker" aria-label="Jump to course">
            <option value="">Jump to course…</option>
            ${courses.map((c) => `<option value="${esc(c.id)}"${mode === 'course' && String(c.id) === activeCourseId ? ' selected' : ''}>${esc(c.code)} — ${esc(c.title)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-sm" id="canvas-btn-sync">Sync</button>
          ${auth.baseUrl ? `<button type="button" class="btn btn-ghost btn-sm" id="canvas-btn-web">Canvas Web &#8599;</button>` : ''}
        </div>
      </div>`;

      top.querySelectorAll('[data-cmode]').forEach((btn) => {
        btn.addEventListener('click', () => { mode = btn.dataset.cmode; renderWorkspace(); });
      });
      top.querySelector('#canvas-course-picker')?.addEventListener('change', (e) => {
        if (e.target.value) openCourse(e.target.value, 'modules');
      });
      top.querySelector('#canvas-btn-sync')?.addEventListener('click', async () => {
        api.toast('Syncing Canvas…');
        const res = await api.invoke('sync');
        if (res?.success && res.data) { cache = { ...cache, ...res.data }; api.toast('Canvas synced.'); }
        else api.toast(res?.message || 'Sync failed.');
        renderWorkspace();
      });
      top.querySelector('#canvas-btn-web')?.addEventListener('click', () => pkRoot.polykit?.window?.openExternal?.(auth.baseUrl));

      if (mode === 'dashboard') {
        pkRoot.CanvasDashboardView?.render({
          container: body,
          cache,
          openCourse,
          openQuizImport: () => openQuizImport(),
          openInbox: () => { mode = 'inbox'; renderWorkspace(); },
        });
      } else if (mode === 'todo') {
        const todo = (cache.assignments || []).filter((a) => a.status === 'pending' || a.status === 'overdue');
        body.innerHTML = `<div class="canvas-stack">
          <div class="section-heading"><span>To Do &amp; Upcoming (${todo.length})</span></div>
          ${todo.length ? todo.map((a) => `<div class="canvas-row"><div><div class="mono" style="font-size:11px;color:var(--text-tertiary)">${esc(a.courseCode)}</div><strong>${esc(a.title)}</strong></div><button type="button" class="btn btn-sm" data-todo-cid="${esc(a.courseId)}">Open</button></div>`).join('') : '<div class="card"><p class="pk-muted-text">All caught up!</p></div>'}
        </div>`;
        body.querySelectorAll('[data-todo-cid]').forEach((b) => b.addEventListener('click', () => openCourse(b.dataset.todoCid, 'assignments')));
      } else if (mode === 'grades') {
        pkRoot.CanvasGradesView?.renderOverview({ container: body, cache, openCourse });
      } else if (mode === 'inbox') {
        const res = await api.invoke('conversations');
        pkRoot.CanvasInboxView?.render({ container: body, conversations: res?.data || cache.messages || [], api });
      } else if (mode === 'course' && activeCourseId) {
        body.innerHTML = '<div class="canvas-course-layout"><div id="pk-canvas-rail"></div><div class="canvas-course-main" id="pk-canvas-course-main"></div></div>';
        const tabsRes = await api.invoke('courseTabs', { courseId: activeCourseId }).catch(() => null);
        pkRoot.CanvasCourseRail?.render({
          container: body.querySelector('#pk-canvas-rail'),
          tabs: tabsRes?.data || [],
          activeTab: activeCourseTab,
          onSelect: (t) => { activeCourseTab = t; renderWorkspace(); },
        });
        const mainEl = body.querySelector('#pk-canvas-course-main');
        await renderCourseBody(mainEl, activeCourseId, activeCourseTab);
        if (initialPageSlug && activeCourseTab === 'pages') {
          const p = await api.invoke('page', { courseId: activeCourseId, slug: initialPageSlug });
          if (p?.success) await pkRoot.CanvasPagesView?.renderReader({ container: mainEl, title: p.data?.title, html: p.data?.sanitizedHtml, htmlUrl: p.data?.html_url, api, onBack: () => renderCourseBody(mainEl, activeCourseId, 'pages') });
        }
      }
    };

    hubSection = api.views.add({
      id: 'canvas',
      title: 'Canvas',
      navLabel: 'Canvas',
      layout: 'full',
      workspaceTab: true,
      role: 'coursework-hub',
      icon: HUB_ICON,
      spotlight: ['Dashboard', 'Modules', 'Assignments', 'Quizzes', 'Grades', 'Files', 'Inbox'].map((t) => ({ label: `Canvas ${t}` })),
      html: '<div class="canvas-shell"><div id="pk-canvas-top"></div><div class="canvas-body" id="pk-canvas-body"></div></div>',
      onShow: () => renderWorkspace(),
    });

    api.capabilities.provide('coursework-hub', {
      id: 'canvas',
      showTab: (tab) => {
        if (['dashboard', 'todo', 'grades', 'inbox'].includes(tab)) mode = tab;
        else if (tab === 'announcements' && cache.courses?.[0]) return openCourse(cache.courses[0].id, 'announcements');
        api.views.show('canvas');
        renderWorkspace();
      },
      openConnect,
    });

    api.coursework.registerProvider({
      id: 'canvas',
      label: 'Canvas LMS',
      capabilities: ['courses', 'assignments', 'assessments', 'grades', 'announcements', 'messages', 'quizzes'],
      getData: (kind) => (Array.isArray(cache[kind]) ? cache[kind] : []),
      openItem: (item) => {
        if (item?.kind === 'courses' && item.id) return openCourse(String(item.id).replace(/^canvas:/, ''), 'modules');
        if (item?.kind === 'announcements') return mode = 'dashboard', api.views.show('canvas'), renderWorkspace();
        if (item?.courseId) return openCourse(item.courseId, item.kind === 'assessments' ? 'quizzes' : 'assignments');
        api.views.show('canvas');
      },
    });

    api.accounts.register({
      id: 'canvas',
      label: 'Canvas LMS',
      description: 'Connect any Canvas LMS site using a personal access token.',
      isConnected: () => Boolean(auth.authenticated),
      statusLabel: () => (auth.tokenExpired ? 'Token expired' : auth.authenticated ? 'Connected' : 'Not connected'),
      openConnect,
      signOut: async () => { await api.invoke('logout'); },
    });

    api.status.add({
      id: 'canvas',
      label: (online) => (auth.tokenExpired ? 'Canvas · Token expired' : online ? 'Canvas · Connected' : 'Canvas · Not connected'),
      isOnline: () => Boolean(auth.authenticated),
      title: 'Canvas LMS status — click to connect or open',
      onClick: () => (auth.authenticated ? api.views.show('canvas') : openConnect()),
    });

    api.calendar.addLayer({
      id: 'canvas',
      label: 'Canvas',
      color: 'var(--accent)',
      items: () => [
        ...(cache.assignments || []).filter((a) => a.dueAt).map((a) => ({
          start: new Date(a.dueAt * 1000),
          title: a.title,
          sub: a.courseCode || 'Canvas Assignment',
          url: a.url,
          view: 'canvas',
        })),
        ...(cache.assessments || []).filter((q) => q.closeAt).map((q) => ({
          start: new Date(q.closeAt * 1000),
          title: q.title,
          sub: q.courseCode || 'Canvas Quiz',
          url: q.url,
          view: 'canvas',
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
      ['study.sidebar.create', 'pull-quiz', 'Pull Quiz', 25],
      ['study.ribbon.study', 'pull-quizzes', 'Pull Quizzes', 35],
      ['study.overview.empty', 'pull-quiz-empty', 'Pull Quiz', 25],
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
              action: () => (id === 'course' ? openCourse(item.id, 'modules') : openCourse(item.courseId, id === 'quiz' ? 'quizzes' : 'assignments')),
            }));
        },
      });
    }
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
          title: '3. Name the token and generate it',
          blocks: [
            ['p', 'In the dialog, enter `PolyKit` as the **Purpose** (optionally set an expiration date), then click **Generate Token**.'],
            ['figure', 'polykit-addon://canvas/assets/docs/canvas-token-step3-modal.png', 'Canvas New Access Token modal with Purpose set to PolyKit', 'Set Purpose to PolyKit and click Generate Token.'],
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
      const res = await api.invoke('sync').catch(() => null);
      if (res?.success && res.data) cache = { ...cache, ...res.data };
    });

    api.on('auth-changed', (next) => {
      auth = next || { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null };
      api.status.refresh();
      api.render();
      renderWorkspace();
    });
    api.on('coursework-updated', (next) => {
      if (next && typeof next === 'object') { cache = { ...cache, ...next }; api.render(); }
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
