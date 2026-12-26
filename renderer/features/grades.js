// Canvas Grades view: Assignment-group gradebook + local non-destructive What-If Score simulator.
(function attachCanvasGrades(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function renderOverview({ container, cache, openCourse }) {
    const courses = cache.courses || [];
    container.innerHTML = `<div class="canvas-stack">
      <div class="section-heading"><span>Grades Overview</span></div>
      ${courses.length ? courses.map((c) => {
        const g = [c.currentGrade, c.currentScore !== null && c.currentScore !== undefined ? `${c.currentScore}%` : ''].filter(Boolean).join(' · ') || 'No grade yet';
        return `<div class="canvas-row is-link" data-grade-row="${esc(c.id)}">
          <div><div class="mono" style="font-size:11px;color:var(--text-tertiary)">${esc(c.code)}</div><strong>${esc(c.title)}</strong></div>
          <div class="wrap-flex">
            <span class="pill ${g === 'No grade yet' ? 'pill-neutral' : 'pill-accent'} mono">${esc(g)}</span>
            <button type="button" class="btn btn-sm" data-grade-course="${esc(c.id)}" aria-label="Grades of ${esc(c.title)}">View Grades</button>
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

  const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

  /**
   * What is left of a group after its drop rules: Canvas drops the scores that lift (then lower) the group's
   * percentage most, which is not always the smallest number of points. Items: { id, score, points }.
   */
  function afterDrops(items, rules = {}) {
    const never = new Set((rules.never_drop || []).map(String));
    const keepBest = (list, drop, sign) => {
      const fixed = list.filter((i) => never.has(String(i.id)));
      const loose = list.filter((i) => !never.has(String(i.id)));
      const keep = Math.max(fixed.length ? 0 : 1, loose.length - drop);
      if (drop <= 0 || keep >= loose.length) return list;
      const ratio = (l) => l.reduce((t, i) => t + i.score, 0) / (l.reduce((t, i) => t + i.points, 0) || 1);
      let kept = list;
      for (let round = 0; round < 20; round += 1) {
        const q = ratio(kept);
        const next = [...fixed, ...loose.slice().sort((x, y) => sign * ((y.score - q * y.points) - (x.score - q * x.points))).slice(0, keep)];
        if (Math.abs(ratio(next) - q) < 1e-9 && kept !== list) return next;
        kept = next;
      }
      return kept;
    };
    return keepBest(keepBest(items, Number(rules.drop_lowest) || 0, 1), Number(rules.drop_highest) || 0, -1);
  }

  /**
   * The course total Canvas would show for these scores, or null with nothing graded yet.
   * `weighted`: the course counts each assignment group by its weight; groups without a score are left out.
   */
  function projectGrade(groups, { weighted = false, scoreOf = (a) => a.submission?.score } = {}) {
    let earned = 0;
    let possible = 0;
    let weightSum = 0;
    let weightedSum = 0;
    for (const g of groups) {
      const items = (g.assignments || [])
        .filter((a) => a.grading_type !== 'not_graded' && !a.omit_from_final_grade && !a.submission?.excused && isNum(a.points_possible) && isNum(scoreOf(a)))
        .map((a) => ({ id: a.id, score: Number(scoreOf(a)), points: Number(a.points_possible) }));
      const kept = afterDrops(items, g.rules);
      const e = kept.reduce((t, i) => t + i.score, 0);
      const p = kept.reduce((t, i) => t + i.points, 0);
      earned += e;
      possible += p;
      const weight = Number(g.group_weight) || 0;
      if (p > 0 && weight > 0) {
        weightSum += weight;
        weightedSum += weight * (e / p);
      }
    }
    // Canvas scales up while the graded groups cover less than 100%, never down: above 100 is extra credit.
    if (weighted) return weightSum > 0 ? { percent: (weightedSum / Math.min(weightSum, 100)) * 100 } : null;
    return possible > 0 ? { percent: (earned / possible) * 100, earned, possible } : null;
  }

  function renderCourseGrades({ container, groups = [], weighted = false }) {
    const whatIf = new Map();
    const items = groups.flatMap((g) => (g.assignments || [])
      .filter((a) => a.grading_type !== 'not_graded' && isNum(a.points_possible))
      .map((a) => ({ ...a, _group: g.name })));
    const scoreOf = (a) => (whatIf.has(String(a.id)) ? whatIf.get(String(a.id)) : a.submission?.score);
    const round = (n) => Math.round(n * 100) / 100;

    const total = () => {
      const g = projectGrade(groups, { weighted, scoreOf });
      if (!g) return '—';
      return g.possible ? `${round(g.percent)}% (${round(g.earned)} / ${round(g.possible)})` : `${round(g.percent)}%`;
    };
    const showTotal = () => {
      container.querySelector('#canvas-whatif-total').textContent = total();
      container.querySelector('#canvas-whatif-label').textContent = whatIf.size ? 'Projected Grade' : 'Grade So Far';
      container.querySelector('#canvas-whatif-reset').classList.toggle('hidden', !whatIf.size);
    };
    const statusOf = (a) => {
      const sub = a.submission || {};
      if (a.omit_from_final_grade) return 'Not counted';
      if (sub.excused) return 'Excused';
      if (sub.missing) return 'Missing';
      if (sub.late) return 'Late';
      return { graded: 'Graded', submitted: 'Submitted', pending_review: 'Being graded' }[sub.workflow_state] || '';
    };

    if (!items.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No graded items in this course yet.</p></div>';
      return;
    }
    const draw = () => {
      container.innerHTML = `<div class="canvas-stack">
        <div class="canvas-section-head">
          <div><strong id="canvas-whatif-label"></strong> <span class="pill pill-accent mono" id="canvas-whatif-total" role="status"></span></div>
          <button type="button" class="btn btn-sm hidden" id="canvas-whatif-reset">Reset Scores</button>
        </div>
        <p class="pk-muted-text">Change any score to see what it does to your grade. Nothing is sent to Canvas.${weighted ? ' Assignment groups count by their weight.' : ''}</p>
        <div class="canvas-table-scroll"><table class="canvas-rich-table">
          <thead><tr><th>Assignment</th><th>Group</th><th>Status</th><th>Score</th></tr></thead>
          <tbody>${items.map((a) => `<tr>
              <td><strong>${esc(a.name)}</strong></td>
              <td>${esc(a._group)}</td>
              <td>${esc(statusOf(a))}</td>
              <td class="canvas-score-cell"><input class="input" type="number" min="0" step="any" aria-label="Score for ${esc(a.name)}" data-whatif-id="${esc(a.id)}" value="${esc(scoreOf(a) ?? '')}" placeholder="—"${a.submission?.excused || a.omit_from_final_grade ? ' disabled' : ''} /> / ${esc(a.points_possible)}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </div>`;
      container.querySelector('#canvas-whatif-reset').addEventListener('click', () => { whatIf.clear(); draw(); });
      container.querySelectorAll('[data-whatif-id]').forEach((input) => {
        input.addEventListener('input', () => {
          const real = items.find((a) => String(a.id) === input.dataset.whatifId)?.submission?.score;
          // An emptied box leaves the assignment out; the real score typed again is no longer a what-if.
          if (isNum(input.value) && isNum(real) && Number(input.value) === Number(real)) whatIf.delete(input.dataset.whatifId);
          else if (input.value === '' && !isNum(real)) whatIf.delete(input.dataset.whatifId);
          else whatIf.set(input.dataset.whatifId, input.value === '' ? null : Number(input.value));
          showTotal();
        });
      });
      showTotal();
    };
    draw();
  }

  pkRoot.CanvasGradesView = { renderOverview, renderCourseGrades, projectGrade };
})(typeof window !== 'undefined' ? window : globalThis);
