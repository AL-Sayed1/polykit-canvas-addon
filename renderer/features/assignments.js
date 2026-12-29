// Canvas Assignments view: Assignment Groups (with weights) or By Due Date, and handing work in.
// Every submission goes through api.ui.confirm and is sent with confirm: true (Invariant I-6).
(function attachCanvasAssignments(pkRoot) {
  'use strict';

  const UPLOAD = 'online_upload';
  const TEXT = 'online_text_entry';
  const LINK = 'online_url';
  const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const acceptedTypes = (a) => (a.allowed_extensions || []).filter(Boolean).map((e) => String(e).replace(/^\./, '').toLowerCase());
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

  function statusPill(a) {
    const { esc } = pkRoot.CanvasUi;
    const pill = (tone, label) => `<span class="pill pill-${tone}">${esc(label)}</span>`;
    const sub = a.submission || {};
    if (sub.excused) return pill('neutral', 'Excused');
    if (a.grading_type === 'not_graded') return pill('neutral', 'Not Graded');
    if (sub.workflow_state === 'graded') return pill('submitted', sub.grade ?? sub.score ?? 'Graded');
    if (sub.workflow_state === 'submitted' || sub.workflow_state === 'pending_review') return pill('submitted', 'Submitted');
    if (sub.missing) return pill('warning', 'Missing');
    if (a.due_at && Date.parse(a.due_at) < Date.now()) return pill('warning', 'Past Due');
    return pill('neutral', 'To Do');
  }

  function render({ container, courseId, groups = [], openId = '', api, onRoute, onPlan }) {
    const { esc, dayTime, plural, openWeb } = pkRoot.CanvasUi;
    let sortMode = 'groups';
    const allAssignments = groups.flatMap((g) => g.assignments || []);
    let selected = allAssignments.find((a) => String(a.id) === String(openId)) || null;
    const emptyDraft = () => ({ files: [], text: '', url: '' });
    let draft = emptyDraft();

    const submit = async (a, type) => {
      const value = type === TEXT ? draft.text.trim() : draft.url.trim();
      if (type === TEXT && !value) return api.toast('Write your response first.');
      if (type === LINK && !/^https?:\/\/[^\s/]+/i.test(value)) return api.toast('Enter the full web address, starting with https://');
      const what = type === UPLOAD
        ? `Submit ${draft.files.map((f) => f.name).join(', ')}`
        : type === LINK ? `Submit ${value}` : 'Submit your written response';
      const again = a.submission?.submitted_at ? ' This counts as another attempt.' : '';
      const sure = await api.ui.confirm({
        title: `Submit "${a.name}" to Canvas?`,
        text: `${what} for grading. PolyKit cannot take it back afterwards.${again}`,
        confirmLabel: 'Submit Assignment',
      });
      if (!sure) return undefined;
      const buttons = [...container.querySelectorAll('[data-submit]')];
      buttons.forEach((b) => { b.disabled = true; });
      const res = await api.invoke('submitAssignment', {
        courseId,
        assignmentId: a.id,
        submissionType: type,
        body: type === TEXT ? value : '',
        url: type === LINK ? value : '',
        filePaths: type === UPLOAD ? draft.files.map((f) => f.path) : [],
        confirm: true,
      }).catch((err) => ({ success: false, message: err?.message }));
      if (!res?.success) {
        buttons.forEach((b) => { b.disabled = false; });
        return api.toast(res?.message || 'Canvas did not accept the submission.');
      }
      a.submission = { ...(a.submission || {}), workflow_state: 'submitted', missing: false, submitted_at: new Date().toISOString(), ...(res.data || {}) };
      a.detail = null;
      draft = emptyDraft();
      api.toast('Submitted to Canvas.');
      if (selected === a) draw();
      return undefined;
    };

    const submitBox = (a, types) => {
      const accepted = acceptedTypes(a);
      return `<div class="canvas-side-card">
        <div class="section-heading"><span>${a.submission?.submitted_at ? 'Submit Again' : 'Submit Work'}</span></div>
        ${types.includes(UPLOAD) ? `<div class="canvas-stack">
          ${draft.files.map((f, i) => `<div class="canvas-file-row">
            <strong>${esc(f.name)}</strong><span class="pk-muted-text mono">${f.size ? esc(fileSize(f.size)) : ''}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-unpick="${i}" aria-label="Remove ${esc(f.name)}" title="Remove">&#10005;</button>
          </div>`).join('')}
          <div class="canvas-dropzone" id="canvas-dropzone">
            <button type="button" class="btn btn-sm" id="canvas-pick-files">Choose Files…</button>
            <span>or drop them anywhere on this page</span>
            ${accepted.length ? `<div class="pk-muted-text">Accepts ${esc(accepted.join(', '))}</div>` : ''}
          </div>
          <button type="button" class="btn btn-primary btn-sm canvas-align-start" data-submit="${UPLOAD}"${draft.files.length ? '' : ' disabled'}>Submit ${draft.files.length ? plural(draft.files.length, 'File') : 'Files'}…</button>
        </div>` : ''}
        ${types.includes(TEXT) ? `<div class="canvas-stack">
          <textarea class="input" id="canvas-submit-text" rows="5" aria-label="Your response" placeholder="Type your response…">${esc(draft.text)}</textarea>
          <button type="button" class="btn btn-primary btn-sm canvas-align-start" data-submit="${TEXT}">Submit Text…</button>
        </div>` : ''}
        ${types.includes(LINK) ? `<div class="wrap-flex">
          <input class="input canvas-grow" id="canvas-submit-url" type="url" aria-label="Web address to submit" placeholder="https://…" value="${esc(draft.url)}" />
          <button type="button" class="btn btn-primary btn-sm" data-submit="${LINK}">Submit Link…</button>
        </div>` : ''}
      </div>`;
    };

    /** Adds chosen or dropped files to what will be sent. A file replaces the one with its name. */
    const addFiles = (a, files) => {
      const names = new Set(files.map((f) => f.name));
      draft.files = [...draft.files.filter((f) => !names.has(f.name)), ...files];
      if (selected === a) drawDetail(a);
    };

    /** Files can be dropped anywhere on the open assignment. The box shows that they will be taken. */
    const wireDrop = (a, page) => {
      const zone = page.querySelector('#canvas-dropzone');
      if (!zone) return;
      const accepted = acceptedTypes(a);
      page.addEventListener('dragover', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        zone.classList.add('is-drag-over');
      });
      page.addEventListener('dragleave', (e) => { if (!page.contains(e.relatedTarget)) zone.classList.remove('is-drag-over'); });
      page.addEventListener('drop', async (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        zone.classList.remove('is-drag-over');
        const added = [];
        for (const file of [...e.dataTransfer.files]) { // copied: the list is emptied once this handler waits
          if (accepted.length && !accepted.includes(file.name.split('.').pop().toLowerCase())) {
            api.toast(`"${file.name}" is not accepted here. This assignment takes ${accepted.join(', ')}.`);
            continue;
          }
          const bytes = await file.arrayBuffer().catch(() => null); // a folder has no bytes
          const res = bytes ? await api.invoke('addDroppedFile', { name: file.name, bytes: new Uint8Array(bytes) }).catch(() => null) : null;
          if (res?.success) added.push(res.file);
          else api.toast(res?.message || `"${file.name}" could not be read. If it is a folder, drop the files inside it.`);
        }
        if (added.length) addFiles(a, added);
      });
    };

    /** What was handed in and what the teacher wrote back, asked for when the assignment is opened. */
    const loadDetail = async (a) => {
      const host = container.querySelector('#canvas-assign-detail');
      if (a.detail || !a.submission?.submitted_at && a.submission?.workflow_state !== 'graded') return;
      const res = await api.invoke('assignmentDetail', { courseId, assignmentId: a.id }).catch(() => null);
      if (res?.success) a.detail = res.data;
      if (!host?.isConnected) return;
      if (!a.detail) return pkRoot.CanvasUi.showError(host, 'Your submission and feedback could not be loaded.', () => loadDetail(a));
      host.innerHTML = detailBox(a);
      host.querySelectorAll('.canvas-rich-html').forEach((el) => pkRoot.CanvasPagesView?.hydrateRichHtml({ host: el, api, onRoute }));
      return undefined;
    };

    const detailBox = (a) => {
      const d = a.detail;
      if (!d) return '';
      const sent = [
        d.files.length ? `<div>${esc(d.files.join(', '))}</div>` : '',
        d.url ? `<div>${esc(d.url)}</div>` : '',
        d.bodyHtml ? `<div class="canvas-rich-html">${d.bodyHtml}</div>` : '',
      ].join('');
      return `${sent ? `<details class="canvas-side-card"><summary>Your Submission</summary>${sent}</details>` : ''}
        ${d.comments.length ? `<div class="canvas-side-card"><div class="section-heading"><span>Feedback</span></div>${d.comments.map((c) => `
          <div class="canvas-feedback"><div class="canvas-course-meta">${esc([c.author, dayTime(c.at)].filter(Boolean).join(' · '))}</div>
          <p dir="auto">${esc(c.text)}</p></div>`).join('')}</div>` : ''}`;
    };

    /** Where work goes when it cannot be handed in here. */
    const elsewhere = (a) => {
      const kinds = Array.isArray(a.submission_types) ? a.submission_types : [];
      const text = kinds.includes('on_paper') ? 'Hand this one in on paper.'
        : kinds.includes('external_tool') ? 'This one is done in another tool. Open it in Canvas.'
          : kinds.includes('media_recording') || kinds.includes('student_annotation') ? 'Hand this one in on the Canvas site.' : '';
      return text ? `<div class="canvas-inline-alert">${text}</div>` : '';
    };

    const drawDetail = (a) => {
      const score = a.submission?.score;
      const scored = score !== null && score !== undefined && a.points_possible ? `Score ${score} / ` : '';
      const limit = Number(a.allowed_attempts) > 0 ? Number(a.allowed_attempts) : 0;
      const used = Number(a.submission?.attempt) || 0;
      const attempts = limit ? ` · ${used} of ${plural(limit, 'attempt')} used` : '';
      const types = (Array.isArray(a.submission_types) ? a.submission_types : []).filter((t) => [UPLOAD, TEXT, LINK].includes(t));
      const pts = a.points_possible !== null && a.points_possible !== undefined ? `${plural(a.points_possible, 'point')} · ` : '';
      const handedIn = a.submission?.submitted_at ? ` · Submitted ${dayTime(a.submission.submitted_at)}` : '';
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-section-head">
          <button type="button" class="btn btn-sm" id="canvas-assign-back">&larr; Assignments</button>
          <div class="wrap-flex">${statusPill(a)}<button type="button" class="btn btn-sm" id="canvas-assign-plan" title="Choose a day to do it, set a reminder, add a checklist or notes">Plan It</button><button type="button" class="btn btn-ghost btn-sm" id="canvas-assign-ext">Open in Canvas &#8599;</button></div>
        </div>
        <h3 class="canvas-detail-title">${esc(a.name)}</h3>
        <div class="canvas-course-meta">${esc(scored)}${esc(pts)}${a.due_at ? `Due ${esc(dayTime(a.due_at))}` : 'No due date'}${esc(handedIn)}${esc(attempts)}</div>
        <div class="canvas-rich-html" id="canvas-assign-text">${a.sanitizedDescription || '<p class="pk-muted-text">No instructions provided.</p>'}</div>
        <div id="canvas-assign-detail" class="canvas-stack">${detailBox(a)}</div>
        ${a.locked_for_user
          ? `<div class="canvas-inline-alert">&#128274; ${Date.parse(a.unlock_at) > Date.now() ? `Opens ${esc(dayTime(a.unlock_at))}.` : 'This assignment is closed for submissions on Canvas.'}</div>`
          : limit && used >= limit ? '<div class="canvas-inline-alert">You have used every attempt for this assignment.</div>'
            : types.length ? submitBox(a, types) : elsewhere(a)}
      </div>`;
      const on = (sel, type, fn) => container.querySelector(sel)?.addEventListener(type, fn);
      on('#canvas-assign-back', 'click', async () => {
        if ((draft.text.trim() || draft.url.trim() || draft.files.length) && !await api.ui.confirm({
          title: 'Leave without submitting?', text: 'What you prepared for this assignment will be cleared.', confirmLabel: 'Leave', danger: true,
        })) return;
        selected = null;
        draft = emptyDraft();
        draw();
      });
      on('#canvas-assign-plan', 'click', () => onPlan?.('assignments', a.id));
      on('#canvas-assign-ext', 'click', () => openWeb(a.html_url));
      on('#canvas-submit-text', 'input', (e) => { draft.text = e.target.value; });
      on('#canvas-submit-url', 'input', (e) => { draft.url = e.target.value; });
      on('#canvas-pick-files', 'click', async () => {
        const res = await api.invoke('pickSubmissionFiles', { extensions: a.allowed_extensions || [] });
        if (res?.success && !res.canceled) addFiles(a, res.files || []);
        else if (res?.message) api.toast(res.message);
      });
      container.querySelectorAll('[data-unpick]').forEach((b) => b.addEventListener('click', () => {
        draft.files.splice(Number(b.dataset.unpick), 1);
        drawDetail(a);
      }));
      wireDrop(a, container.firstElementChild);
      container.querySelectorAll('[data-submit]').forEach((b) => b.addEventListener('click', () => submit(a, b.dataset.submit)));
      container.querySelectorAll('.canvas-rich-html').forEach((host) => pkRoot.CanvasPagesView?.hydrateRichHtml({ host, api, onRoute }));
      loadDetail(a);
    };

    const draw = () => {
      if (selected) return drawDetail(selected);
      if (!allAssignments.length) {
        container.innerHTML = '<div class="card"><p class="pk-muted-text">No assignments in this course yet.</p></div>';
        return undefined;
      }
      const due = (a) => (a.due_at ? Date.parse(a.due_at) : Infinity);
      const sections = sortMode === 'due'
        ? [
          { name: 'Upcoming', assignments: allAssignments.filter((a) => a.due_at && due(a) >= Date.now()).sort((a, b) => due(a) - due(b)) },
          { name: 'No Due Date', assignments: allAssignments.filter((a) => !a.due_at) },
          { name: 'Past', assignments: allAssignments.filter((a) => a.due_at && due(a) < Date.now()).sort((a, b) => due(b) - due(a)) },
        ].filter((s) => s.assignments.length)
        : groups.filter((g) => (g.assignments || []).length);

      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-section-head">
          <strong>Assignments (${allAssignments.length})</strong>
          <div class="segmented" role="group" aria-label="Sort assignments">
            <button type="button" class="${sortMode === 'groups' ? 'active' : ''}" aria-pressed="${sortMode === 'groups'}" data-asort="groups">By Group</button>
            <button type="button" class="${sortMode === 'due' ? 'active' : ''}" aria-pressed="${sortMode === 'due'}" data-asort="due">By Due Date</button>
          </div>
        </div>
        ${sections.map((g) => `<details class="canvas-module-card" open>
          <summary><span>${esc(g.name)}</span>${g.group_weight ? `<span class="pill pill-neutral mono">${esc(g.group_weight)}%</span>` : ''}</summary>
          <div class="canvas-module-items">${(g.assignments || []).map((a) => `<div class="canvas-mod-row">
            <div>
              <button type="button" class="canvas-mod-title" data-open-assign="${esc(a.id)}">${esc(a.name)}</button>
              <div class="canvas-course-meta">${a.due_at ? `Due ${esc(dayTime(a.due_at))}` : 'No due date'}${a.points_possible !== null && a.points_possible !== undefined ? ` · ${esc(plural(a.points_possible, 'point'))}` : ''}</div>
            </div>
            ${statusPill(a)}
          </div>`).join('')}</div>
        </details>`).join('')}
      </div>`;

      container.querySelectorAll('[data-asort]').forEach((b) => { b.addEventListener('click', () => { sortMode = b.dataset.asort; draw(); }); });
      container.querySelectorAll('[data-open-assign]').forEach((el) => {
        el.addEventListener('click', () => {
          selected = allAssignments.find((x) => String(x.id) === el.dataset.openAssign) || null;
          draw();
        });
      });
      return undefined;
    };

    draw();
  }

  pkRoot.CanvasAssignmentsView = { render, statusPill };
})(typeof window !== 'undefined' ? window : globalThis);
