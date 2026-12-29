// Canvas Global Dashboard: color-coded Course Cards grid + Coming Up / To Do / Announcements right rail.
(function attachCanvasDashboard(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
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

  function render({ container, cache, vaultCourses = {}, openCourse, openQuizImport, openInbox }) {
    const courses = cache.courses || [];
    const { day, soon } = pkRoot.CanvasUi;
    const upcoming = (cache.assignments || [])
      .filter((a) => a.status === 'pending')
      .sort((a, b) => (a.dueAt || 1e15) - (b.dueAt || 1e15));
    const announcements = (cache.announcements || []).slice(0, 5);
    const missing = (cache.assignments || []).filter((a) => a.status === 'overdue').sort((a, b) => b.dueAt - a.dueAt);
    /** One row of the side cards: the whole row is the button. */
    const railRow = (item, tab, right = '') => `<button type="button" class="canvas-row is-link" data-open-course="${esc(item.courseId)}" data-open-tab="${tab}" data-open-item="${esc(item.id)}">
          <span class="canvas-row-text"><span class="canvas-rail-code mono">${esc(item.courseCode)}</span><span class="canvas-rail-title">${esc(item.title)}</span></span>
          ${right}
        </button>`;
    const more = (list, max) => (list.length > max ? `<p class="pk-muted-text">and ${list.length - max} more</p>` : '');

    const cardsHtml = courses.length
      ? `<div class="canvas-card-grid">${courses.map((c) => {
          const score = c.currentGrade || (c.currentScore !== null && c.currentScore !== undefined ? `${c.currentScore}%` : '');
          const accent = colorFor(c.code || c.id);
          const vaultEntry = vaultCourses[`canvas:${c.id}`];
          return `<article class="canvas-course-card" data-cid="${esc(c.id)}" style="--course-color:${accent};">
            <div class="canvas-course-banner">
              <span class="canvas-course-code mono">${esc(c.code)}</span>
              <div class="wrap-flex" style="gap:4px;">
                ${vaultEntry?.fileCount ? `<span class="pill pill-submitted mono">Offline</span>` : ''}
                ${score ? `<span class="pill pill-accent mono">${esc(score)}</span>` : ''}
              </div>
            </div>
            <div class="canvas-course-body">
              <button type="button" class="canvas-course-title" data-open-course="${esc(c.id)}" data-open-tab="modules">${esc(c.title)}</button>
              ${c.term ? `<div class="canvas-course-meta">${esc(c.term)}</div>` : ''}
            </div>
            <div class="canvas-course-quick">
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="modules">Modules</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="assignments">Assignments</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="files">Files</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="grades">Grades</button>
            </div>
          </article>`;
        }).join('')}</div>`
      : `<div class="card"><p class="pk-muted-text">${cache.syncedAt ? 'Canvas lists no active courses for you.' : 'Your courses appear here after the first sync.'}</p></div>`;

    const railHtml = `<aside class="canvas-rail-stack">
      <div class="canvas-side-card">
        <div class="section-heading"><span>Coming Up</span><span class="pill pill-neutral mono">${upcoming.length}</span></div>
        ${upcoming.length ? upcoming.slice(0, 8).map((a) => railRow(a, 'assignments', `<span class="canvas-rail-when mono">${esc(soon(a.dueAt) || 'No date')}</span>`)).join('') + more(upcoming, 8) : '<p class="pk-muted-text">Nothing due right now.</p>'}
      </div>
      ${missing.length ? `<div class="canvas-side-card">
        <div class="section-heading"><span>Missing</span><span class="pill pill-warning mono">${missing.length}</span></div>
        ${missing.slice(0, 5).map((a) => railRow(a, 'assignments', `<span class="canvas-rail-when mono">${esc(soon(a.dueAt))}</span>`)).join('')}${more(missing, 5)}
      </div>` : ''}
      <div class="canvas-side-card">
        <div class="section-heading"><span>Announcements</span></div>
        ${announcements.length ? announcements.map((a) => railRow(a, 'announcements', `<span class="canvas-rail-when mono">${esc(day(a.postedAt))}</span>`)).join('') : '<p class="pk-muted-text">No recent announcements.</p>'}
      </div>
      <div class="canvas-side-card">
        <div class="section-heading"><span>Quick Actions</span></div>
        <button type="button" class="btn btn-primary btn-sm" id="canvas-dash-pull-quiz">Pull Quizzes to Study Hub</button>
        <button type="button" class="btn btn-sm" id="canvas-dash-inbox">Open Inbox</button>
      </div>
    </aside>`;

    container.innerHTML = `<div class="canvas-dash-grid"><div>${cardsHtml}</div>${railHtml}</div>`;
    container.querySelectorAll('[data-open-course]').forEach((el) => {
      el.addEventListener('click', () => openCourse(el.dataset.openCourse, el.dataset.openTab || 'modules', el.dataset.openItem || ''));
    });
    // The rest of a course card opens its modules too; the title button is what the keyboard reaches.
    container.querySelectorAll('.canvas-course-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (!e.target.closest('button')) openCourse(card.dataset.cid, 'modules');
      });
    });
    container.querySelector('#canvas-dash-pull-quiz')?.addEventListener('click', () => openQuizImport?.());
    container.querySelector('#canvas-dash-inbox')?.addEventListener('click', () => openInbox?.());
  }

  pkRoot.CanvasDashboardView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
