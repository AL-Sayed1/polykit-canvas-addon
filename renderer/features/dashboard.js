// Canvas Global Dashboard: color-coded Course Cards grid + Coming Up / To Do / Announcements right rail.
(function attachCanvasDashboard(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const fmtDate = (isoOrSec) => {
    if (!isoOrSec) return '';
    const d = typeof isoOrSec === 'number' ? new Date(isoOrSec * 1000) : new Date(isoOrSec);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };

  function render({ container, cache, openCourse, openQuizImport, openInbox }) {
    const courses = cache.courses || [];
    const upcoming = (cache.assignments || [])
      .filter((a) => a.status === 'pending' || a.status === 'overdue')
      .sort((a, b) => (a.dueAt || 1e15) - (b.dueAt || 1e15))
      .slice(0, 8);
    const announcements = (cache.announcements || []).slice(0, 5);
    const missing = (cache.assignments || []).filter((a) => a.status === 'overdue').slice(0, 5);

    const cardsHtml = courses.length
      ? `<div class="canvas-card-grid">${courses.map((c) => {
          const score = c.currentGrade || (c.currentScore !== null && c.currentScore !== undefined ? `${c.currentScore}%` : '');
          return `<article class="canvas-course-card" data-cid="${esc(c.id)}">
            <div class="canvas-course-banner">
              <span class="canvas-course-code mono">${esc(c.code)}</span>
              ${score ? `<span class="pill pill-accent mono">${esc(score)}</span>` : ''}
            </div>
            <div class="canvas-course-body">
              <div class="canvas-course-title" data-open-course="${esc(c.id)}" data-open-tab="modules">${esc(c.title)}</div>
              <div class="canvas-course-meta">${esc(c.term || 'Active Course')}</div>
            </div>
            <div class="canvas-course-quick">
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="modules">Modules</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="assignments">Assignments</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="files">Files</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-course="${esc(c.id)}" data-open-tab="grades">Grades</button>
            </div>
          </article>`;
        }).join('')}</div>`
      : `<div class="card"><p class="pk-muted-text">No active Canvas courses synced yet. Press Sync to refresh.</p></div>`;

    const railHtml = `<aside class="canvas-rail-stack">
      <div class="canvas-side-card">
        <div class="section-heading"><span>Coming Up</span><span class="pill pill-neutral mono">${upcoming.length}</span></div>
        ${upcoming.length ? upcoming.map((a) => `<div class="canvas-row" data-open-course="${esc(a.courseId)}" data-open-tab="assignments">
          <div><div class="mono" style="font-size:10.5px;color:var(--text-tertiary)">${esc(a.courseCode)}</div><div style="font-weight:600;font-size:12.5px">${esc(a.title)}</div></div>
          <span class="mono" style="font-size:11px;color:var(--text-secondary)">${esc(fmtDate(a.dueAt) || 'No due')}</span>
        </div>`).join('') : '<p class="pk-muted-text">Nothing due right now.</p>'}
      </div>
      ${missing.length ? `<div class="canvas-side-card">
        <div class="section-heading"><span>Missing / Overdue</span><span class="pill pill-warning mono">${missing.length}</span></div>
        ${missing.map((a) => `<div class="canvas-row" data-open-course="${esc(a.courseId)}" data-open-tab="assignments"><strong>${esc(a.title)}</strong><span class="pill pill-warning">Past due</span></div>`).join('')}
      </div>` : ''}
      <div class="canvas-side-card">
        <div class="section-heading"><span>Announcements</span></div>
        ${announcements.length ? announcements.map((a) => `<div class="canvas-row" data-open-course="${esc(a.courseId)}" data-open-tab="announcements">
          <div><div class="mono" style="font-size:10.5px;color:var(--text-tertiary)">${esc(a.courseCode)}</div><div style="font-weight:600;font-size:12.5px">${esc(a.title)}</div></div>
        </div>`).join('') : '<p class="pk-muted-text">No recent announcements.</p>'}
      </div>
      <div class="canvas-side-card">
        <div class="section-heading"><span>Quick Actions</span></div>
        <button type="button" class="btn btn-primary btn-sm" id="canvas-dash-pull-quiz">Pull Quizzes to Study Hub</button>
        <button type="button" class="btn btn-sm" id="canvas-dash-inbox">Open Inbox</button>
      </div>
    </aside>`;

    container.innerHTML = `<div class="canvas-dash-grid"><div>${cardsHtml}</div>${railHtml}</div>`;
    container.querySelectorAll('[data-open-course]').forEach((el) => {
      el.addEventListener('click', () => openCourse(el.dataset.openCourse, el.dataset.openTab || 'modules'));
    });
    container.querySelector('#canvas-dash-pull-quiz')?.addEventListener('click', () => openQuizImport?.());
    container.querySelector('#canvas-dash-inbox')?.addEventListener('click', () => openInbox?.());
  }

  pkRoot.CanvasDashboardView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
