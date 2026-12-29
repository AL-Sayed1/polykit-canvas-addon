// Canvas Quizzes course tab: shows Classic & New Quizzes (badged) with 1-click Pull to Study Hub.
(function attachCanvasQuizzes(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render({ container, courseId, quizzes = [], openId = '', onPullQuiz, onPlan }) {
    const { dayTime, plural } = pkRoot.CanvasUi;
    if (!quizzes.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No quizzes published in this course yet.</p></div>';
      return;
    }
    container.innerHTML = `<div class="canvas-stack">${quizzes.map((q) => {
      const badge = q.engine === 'new' ? 'New Quiz' : (q.quiz_type === 'practice_quiz' ? 'Practice' : 'Classic Quiz');
      const due = q.due_at ? `Due ${dayTime(q.due_at)}` : (q.lock_at ? `Closes ${dayTime(q.lock_at)}` : 'No close date');
      return `<div class="canvas-row" data-quiz-row="${esc(q.id)}">
        <div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="pill ${q.engine === 'new' ? 'pill-accent' : 'pill-neutral'}">${esc(badge)}</span>
            <strong>${esc(q.title)}</strong>
          </div>
          <div class="canvas-course-meta">${esc(due)}${q.question_count ? ` · ${esc(plural(q.question_count, 'question'))}` : ''}${q.points_possible ? ` · ${esc(plural(q.points_possible, 'point'))}` : ''}</div>
        </div>
        <div class="wrap-flex">
          <button type="button" class="btn btn-sm" data-plan-quiz="${esc(q.id)}" title="Choose a day to prepare, set a reminder, add a checklist or notes">Plan It</button>
          ${q.html_url ? `<button type="button" class="btn btn-sm" data-ext-quiz="${esc(q.html_url)}">Open in Canvas &#8599;</button>` : ''}
          <button type="button" class="btn btn-sm" data-pull-quiz="${esc(q.id)}">+ Pull to Study Hub</button>
        </div>
      </div>`;
    }).join('')}</div>`;
    container.querySelectorAll('[data-pull-quiz]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const quiz = quizzes.find((x) => String(x.id) === btn.dataset.pullQuiz);
        if (quiz) onPullQuiz?.(courseId, quiz);
      });
    });
    container.querySelectorAll('[data-plan-quiz]').forEach((btn) => btn.addEventListener('click', () => onPlan?.('assessments', btn.dataset.planQuiz)));
    container.querySelectorAll('[data-ext-quiz]').forEach((btn) => {
      btn.addEventListener('click', () => pkRoot.CanvasUi.openWeb(btn.dataset.extQuiz));
    });
    const wanted = openId ? [...container.querySelectorAll('[data-quiz-row]')].find((row) => row.dataset.quizRow === String(openId)) : null;
    if (wanted) {
      wanted.classList.add('is-wanted');
      wanted.scrollIntoView({ block: 'center' });
    }
  }

  pkRoot.CanvasQuizzesView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
