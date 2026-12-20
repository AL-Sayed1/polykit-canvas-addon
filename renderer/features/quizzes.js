// Canvas Quizzes course tab: shows Classic & New Quizzes (badged) with 1-click Pull to Study Hub.
(function attachCanvasQuizzes(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render({ container, courseId, quizzes = [], onPullQuiz }) {
    if (!quizzes.length) {
      container.innerHTML = '<div class="card"><p class="pk-muted-text">No quizzes published in this course yet.</p></div>';
      return;
    }
    container.innerHTML = `<div class="canvas-stack">${quizzes.map((q) => {
      const badge = q.engine === 'new' ? 'New Quiz' : (q.quiz_type === 'practice_quiz' ? 'Practice' : 'Classic Quiz');
      const due = q.due_at ? `Due ${new Date(q.due_at).toLocaleDateString()}` : (q.lock_at ? `Closes ${new Date(q.lock_at).toLocaleDateString()}` : 'No close date');
      return `<div class="canvas-row">
        <div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="pill ${q.engine === 'new' ? 'pill-accent' : 'pill-neutral'}">${esc(badge)}</span>
            <strong>${esc(q.title)}</strong>
          </div>
          <div class="canvas-course-meta">${esc(due)}${q.question_count ? ` · ${q.question_count} questions` : ''}${q.points_possible ? ` · ${q.points_possible} pts` : ''}</div>
        </div>
        <div class="wrap-flex">
          <button type="button" class="btn btn-primary btn-sm" data-pull-quiz="${esc(q.id)}">+ Pull to Study Hub</button>
          ${q.html_url ? `<button type="button" class="btn btn-ghost btn-sm" data-ext-quiz="${esc(q.html_url)}">Open &#8599;</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    container.querySelectorAll('[data-pull-quiz]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const quiz = quizzes.find((x) => String(x.id) === btn.dataset.pullQuiz);
        if (quiz) onPullQuiz?.(courseId, quiz);
      });
    });
    container.querySelectorAll('[data-ext-quiz]').forEach((btn) => {
      btn.addEventListener('click', () => pkRoot.polykit?.window?.openExternal?.(btn.dataset.extQuiz));
    });
  }

  pkRoot.CanvasQuizzesView = { render };
})(typeof window !== 'undefined' ? window : globalThis);
