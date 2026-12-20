// Canvas Assignments view: Assignment Groups (with weights) or By Due Date + Guarded Submission Workspace.
// Every submission requires PolyKitSheet.confirm with explicit checkbox + confirm: true (Invariant I-6).
(function attachCanvasAssignments(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function statusPill(a) {
    if (a.grading_type === 'not_graded') return '<span class="pill pill-neutral">Not Graded</span>';
    const sub = a.submission || {};
    if (sub.workflow_state === 'graded') return `<span class="pill pill-submitted">${esc(sub.grade || sub.score || 'Graded')}</span>`;
    if (sub.workflow_state === 'submitted' || sub.workflow_state === 'pending_review') return '<span class="pill pill-submitted">Submitted</span>';
    if (sub.missing) return '<span class="pill pill-warning">Missing</span>';
    if (a.due_at && Date.parse(a.due_at) < Date.now()) return '<span class="pill pill-warning">Past Due</span>';
    return '<span class="pill pill-neutral">To Do</span>';
  }

  function render({ container, courseId, groups = [], api }) {
    let sortMode = 'groups';
    let selected = null;
    let stagedFiles = [];

    const allAssignments = groups.flatMap((g) => (g.assignments || []).map((a) => ({ ...a, _group: g.name })));

    const openSubmitConfirm = async (a, mode, bodyOrUrl) => {
      const sure = await api.ui.confirm({
        title: `Submit "${a.name}" to Canvas?`,
        text: mode === 'online_upload'
          ? `Upload ${stagedFiles.length} file(s) and submit for grading on Canvas. This cannot be undone from PolyKit.`
          : `Submit your ${mode === 'online_url' ? 'URL' : 'text response'} for grading on Canvas.`,
        confirmLabel: 'Submit Assignment',
        danger: false,
      });
      if (!sure) return;
      const res = await api.invoke('submitAssignment', {
        courseId,
        assignmentId: a.id,
        submissionType: mode,
        body: mode === 'online_text_entry' ? bodyOrUrl : '',
        url: mode === 'online_url' ? bodyOrUrl : '',
        filePaths: mode === 'online_upload' ? stagedFiles : [],
        confirm: true,
      });
      if (!res?.success) {
        api.toast(res?.message || 'Submission failed.');
        return;
      }
      stagedFiles = [];
      api.toast('Submitted to Canvas.');
      draw();
    };

    const drawDetail = (a) => {
      const types = Array.isArray(a.submission_types) ? a.submission_types : [];
      const canSubmit = types.some((t) => ['online_upload', 'online_text_entry', 'online_url'].includes(t)) && !a.locked_for_user;
      container.innerHTML = `<div class="card canvas-stack">
        <div class="canvas-topbar" style="padding:8px 10px;">
          <button type="button" class="btn btn-sm" id="canvas-assign-back">&larr; Assignments</button>
          <div class="wrap-flex">${statusPill(a)}<button type="button" class="btn btn-ghost btn-sm" id="canvas-assign-ext">Open in Canvas &#8599;</button></div>
        </div>
        <h3 style="margin:0">${esc(a.name)}</h3>
        <div class="canvas-course-meta">${a.points_possible !== null && a.points_possible !== undefined ? `${esc(a.points_possible)} pts` : 'Ungraded'}${a.due_at ? ` · Due ${esc(new Date(a.due_at).toLocaleString())}` : ' · No due date'}</div>
        <div class="canvas-rich-html">${a.sanitizedDescription || a.description || '<p class="pk-muted-text">No instructions provided.</p>'}</div>
        ${canSubmit ? `<div class="canvas-side-card">
          <div class="section-heading"><span>Submit Work (Guarded)</span></div>
          ${types.includes('online_upload') ? `<div class="wrap-flex">
            <button type="button" class="btn btn-sm" id="canvas-pick-files">Choose Files…</button>
            <span class="pk-muted-text">${stagedFiles.length ? `${stagedFiles.length} file(s) staged` : 'No files selected'}</span>
            <button type="button" class="btn btn-primary btn-sm" id="canvas-submit-files" ${stagedFiles.length ? '' : 'disabled'}>Submit Files…</button>
          </div>` : ''}
          ${types.includes('online_text_entry') ? `<div class="canvas-stack">
            <textarea class="input" id="canvas-submit-text" rows="4" placeholder="Type your response…"></textarea>
            <button type="button" class="btn btn-primary btn-sm" id="canvas-submit-text-btn" style="align-self:flex-start">Submit Text…</button>
          </div>` : ''}
          ${types.includes('online_url') ? `<div class="wrap-flex">
            <input class="input" id="canvas-submit-url" type="url" placeholder="https://…" style="flex:1" />
            <button type="button" class="btn btn-primary btn-sm" id="canvas-submit-url-btn">Submit URL…</button>
          </div>` : ''}
        </div>` : ''}
      </div>`;
      container.querySelector('#canvas-assign-back')?.addEventListener('click', () => { selected = null; stagedFiles = []; draw(); });
      container.querySelector('#canvas-assign-ext')?.addEventListener('click', () => pkRoot.polykit?.window?.openExternal?.(a.html_url));
      container.querySelector('#canvas-pick-files')?.addEventListener('click', async () => {
        const res = await api.invoke('pickSubmissionFiles');
        if (res?.success && !res.canceled) { stagedFiles = res.filePaths || []; drawDetail(a); }
      });
      container.querySelector('#canvas-submit-files')?.addEventListener('click', () => openSubmitConfirm(a, 'online_upload', ''));
      container.querySelector('#canvas-submit-text-btn')?.addEventListener('click', () => openSubmitConfirm(a, 'online_text_entry', container.querySelector('#canvas-submit-text')?.value || ''));
      container.querySelector('#canvas-submit-url-btn')?.addEventListener('click', () => openSubmitConfirm(a, 'online_url', container.querySelector('#canvas-submit-url')?.value || ''));
    };

    const draw = () => {
      if (selected) return drawDetail(selected);
      if (!allAssignments.length) {
        container.innerHTML = '<div class="card"><p class="pk-muted-text">No assignments in this course yet.</p></div>';
        return;
      }
      const sections = sortMode === 'due'
        ? [{ name: 'By Due Date', assignments: allAssignments.slice().sort((a, b) => (a.due_at ? Date.parse(a.due_at) : 1e15) - (b.due_at ? Date.parse(b.due_at) : 1e15)) }]
        : groups.filter((g) => (g.assignments || []).length);

      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-topbar" style="padding:8px 12px;">
          <strong>Assignments (${allAssignments.length})</strong>
          <div class="wrap-flex">
            <button type="button" class="btn btn-xs${sortMode === 'groups' ? ' btn-primary' : ''}" data-asort="groups">By Group</button>
            <button type="button" class="btn btn-xs${sortMode === 'due' ? ' btn-primary' : ''}" data-asort="due">By Due Date</button>
          </div>
        </div>
        ${sections.map((g) => `<details class="canvas-module-card" open>
          <summary><span>${esc(g.name)}</span>${g.group_weight ? `<span class="pill pill-neutral mono">${esc(g.group_weight)}%</span>` : ''}</summary>
          <div class="canvas-module-items">${(g.assignments || []).map((a) => `<div class="canvas-mod-row">
            <div>
              <div class="canvas-mod-title" data-open-assign="${esc(a.id)}">${esc(a.name)}</div>
              <div class="canvas-course-meta">${a.due_at ? `Due ${esc(new Date(a.due_at).toLocaleDateString())}` : 'No due date'} · ${a.points_possible ?? '—'} pts</div>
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
    };

    draw();
  }

  pkRoot.CanvasAssignmentsView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
