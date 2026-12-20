// Canvas People view (Instructors/TAs pinned at top, respects Canvas 403 hidden tab rules).
(function attachCanvasPeople(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render({ container, people = [], error = '', api }) {
    if (error) {
      container.innerHTML = `<div class="canvas-inline-alert">${esc(error)}</div>`;
      return;
    }
    if (!people.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No people visible in this course.</p></div>';
      return;
    }
    const roleOf = (u) => {
      const roles = (u.enrollments || []).map((e) => e.type || e.role || '');
      if (roles.some((r) => /teacher/i.test(r))) return 'Teacher';
      if (roles.some((r) => /ta/i.test(r))) return 'TA';
      return 'Student';
    };
    const sorted = people.slice().sort((a, b) => {
      const rank = { Teacher: 0, TA: 1, Student: 2 };
      return (rank[roleOf(a)] ?? 9) - (rank[roleOf(b)] ?? 9) || String(a.name).localeCompare(String(b.name));
    });
    container.innerHTML = `<div class="canvas-stack">${sorted.map((u) => {
      const role = roleOf(u);
      return `<div class="canvas-row">
        <div>
          <div style="font-weight:600;">${esc(u.name)}</div>
          <div class="canvas-course-meta">${esc(u.email || role)}</div>
        </div>
        <div class="wrap-flex">
          <span class="pill ${role === 'Student' ? 'pill-neutral' : 'pill-accent'}">${esc(role)}</span>
          ${u.email ? `<button type="button" class="btn btn-xs" data-copy-email="${esc(u.email)}">Copy Email</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    container.querySelectorAll('[data-copy-email]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pkRoot.navigator?.clipboard?.writeText?.(btn.dataset.copyEmail);
        api.toast('Email copied.');
      });
    });
  }

  pkRoot.CanvasPeopleView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
