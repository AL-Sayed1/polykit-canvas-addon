// Canvas Grades view: Assignment-group gradebook + local non-destructive What-If Score simulator.
(function attachCanvasGrades(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function renderOverview({ container, cache, openCourse }) {
    const courses = cache.courses || [];
    container.innerHTML = `<div class="canvas-stack">
      <div class="section-heading"><span>Grades Overview</span></div>
      ${courses.length ? courses.map((c) => {
        const g = c.currentGrade || (c.currentScore !== null && c.currentScore !== undefined ? `${c.currentScore}%` : '—');
        return `<div class="canvas-row" data-grade-row="${esc(c.id)}">
          <div><div class="mono" style="font-size:11px;color:var(--text-tertiary)">${esc(c.code)}</div><strong>${esc(c.title)}</strong></div>
          <div class="wrap-flex">
            <span class="pill pill-accent mono">${esc(g)}</span>
            <button type="button" class="btn btn-sm" data-grade-course="${esc(c.id)}">What-If</button>
          </div>
        </div>`;
      }).join('') : '<div class="card"><p class="pk-muted-text">No courses synced yet.</p></div>'}
    </div>`;
    container.querySelectorAll('[data-grade-course]').forEach((b) => {
      b.addEventListener('click', () => openCourse(b.dataset.gradeCourse, 'grades'));
    });
    // The whole row opens the course's grades; the button is what the keyboard reaches.
    container.querySelectorAll('[data-grade-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (!e.target.closest('button')) openCourse(row.dataset.gradeRow, 'grades');
      });
    });
  }

  function renderCourseGrades({ container, groups = [] }) {
    const whatIf = new Map();
    const items = groups.flatMap((g) => (g.assignments || [])
      .filter((a) => a.grading_type !== 'not_graded' && Number(a.points_possible) > 0)
      .map((a) => ({ ...a, _group: g.name })));

    const compute = () => {
      let earned = 0; let possible = 0;
      for (const a of items) {
        const pts = Number(a.points_possible);
        const raw = whatIf.has(String(a.id)) ? whatIf.get(String(a.id)) : a.submission?.score;
        if (raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw))) continue;
        earned += Number(raw);
        possible += pts;
      }
      return possible > 0 ? `${((earned / possible) * 100).toFixed(2)}% (${earned.toFixed(1)} / ${possible.toFixed(1)})` : '—';
    };

    const draw = () => {
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-section-head">
          <div><strong>Projected Grade (What-If)</strong> <span class="pill pill-accent mono" id="canvas-whatif-total">${esc(compute())}</span></div>
          ${whatIf.size ? '<button type="button" class="btn btn-xs" id="canvas-whatif-reset">Reset What-If</button>' : ''}
        </div>
        ${items.length ? `<div class="canvas-table-scroll"><table class="canvas-rich-table">
          <thead><tr><th>Item</th><th>Group</th><th>Status</th><th>Score / Possible</th></tr></thead>
          <tbody>${items.map((a) => {
            const sub = a.submission || {};
            const val = whatIf.has(String(a.id)) ? whatIf.get(String(a.id)) : (sub.score ?? '');
            const tag = sub.excused ? 'Excused' : sub.missing ? 'Missing' : sub.late ? 'Late' : (sub.workflow_state || '');
            return `<tr>
              <td><strong>${esc(a.name)}</strong></td>
              <td>${esc(a._group)}</td>
              <td>${esc(tag)}</td>
              <td><input class="input" type="number" step="0.5" style="width:76px;display:inline-block" data-whatif-id="${esc(a.id)}" value="${esc(val)}" placeholder="—" /> / ${esc(a.points_possible)}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>` : '<div class="card"><p class="pk-muted-text">No graded items in this course yet.</p></div>'}
      </div>`;
      container.querySelector('#canvas-whatif-reset')?.addEventListener('click', () => { whatIf.clear(); draw(); });
      container.querySelectorAll('[data-whatif-id]').forEach((input) => {
        input.addEventListener('input', () => {
          if (input.value === '') whatIf.delete(input.dataset.whatifId);
          else whatIf.set(input.dataset.whatifId, Number(input.value));
          const tot = container.querySelector('#canvas-whatif-total');
          if (tot) tot.textContent = compute();
        });
      });
    };

    draw();
  }

  pkRoot.CanvasGradesView = { renderOverview, renderCourseGrades };
})(typeof window !== 'undefined' ? window : globalThis);
