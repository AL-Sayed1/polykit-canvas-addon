// End-to-end Canvas -> Study Hub Quiz Importer modal.
// Supports Classic (Tier 1 REST + graded submission_data, plus optional Tier 2 Canvas Web /history enrichment)
// and New Quizzes (ordering, hot-spot -> ddmarker, canvas:categorization, stimulus).
(function attachCanvasQuizImportModal(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const muted = (text) => `<p class="canvas-qi-note">${esc(text)}</p>`;
  const alertBox = (text) => `<div class="canvas-qi-note is-error" role="alert">${esc(text)}</div>`;

  /** api.invoke that always answers { success, message? }. */
  async function ask(api, name, payload) {
    try {
      return (await api.invoke(name, payload)) || { success: false, message: 'Canvas gave no answer.' };
    } catch (err) {
      return { success: false, message: err?.message || 'Canvas request failed.' };
    }
  }

  const points = (n) => (n === null || n === undefined ? '—' : Math.round(Number(n) * 100) / 100);

  function row(payload, label, badge, checked) {
    return `<label class="canvas-qi-row">
      <input type="radio" name="pk-qi-pick" value="${esc(JSON.stringify(payload))}"${checked ? ' checked' : ''} />
      <span class="canvas-qi-title">${label}</span>
      ${badge}
    </label>`;
  }

  /** One row per attempt, or one for a quiz without any. */
  async function quizRows(api, courseId, quiz, preQuiz) {
    const isPre = Boolean(preQuiz && String(preQuiz.id) === String(quiz.id));
    const base = { courseId, quizId: quiz.id, assignmentId: quiz.assignment_id, title: quiz.title };
    const name = `<strong>${esc(quiz.title)}</strong>`;
    if (quiz.engine === 'new') {
      return row({ ...base, engine: 'new' }, name, '<span class="pill pill-accent">New Quiz</span>', isPre);
    }
    const res = await ask(api, 'quizSubmissions', { courseId, quizId: quiz.id });
    const attempts = res.success ? (res.data || []).filter((s) => s.workflow_state !== 'untaken') : [];
    if (!attempts.length) {
      const why = res.success ? 'No finished attempt yet' : (res.message || 'Attempts unavailable');
      return row({ ...base, engine: 'classic' }, `${name}<span class="canvas-qi-sub">${esc(why)}</span>`, '<span class="pill pill-neutral">Quiz</span>', isPre);
    }
    return attempts.map((s, i) => row(
      { ...base, engine: 'classic', quizSubmissionId: s.id, version: s.attempt, title: `${quiz.title} (Attempt ${s.attempt})` },
      `${name} · Attempt ${esc(s.attempt)}`,
      `<span class="pill pill-neutral mono">${esc(points(s.score))}/${esc(points(s.quiz_points_possible))}</span>`,
      isPre && i === attempts.length - 1,
    )).join('');
  }

  async function open({ api, cache, preCourseId = '', preQuiz = null }) {
    const courses = cache.courses || [];
    if (!courses.length) {
      api.toast('Sync your Canvas courses first.');
      return;
    }
    let decks = [];
    try {
      const res = await pkRoot.polykit.study.listDecks();
      if (!res?.success) throw new Error(res?.message);
      decks = res.decks || [];
    } catch (err) {
      api.toast(`Could not read your Study Hub decks: ${err?.message || 'unknown error'}`);
    }
    const defaultCid = preCourseId || String(courses[0].id);
    let importing = false;
    let loadSeq = 0;

    async function importPicked() {
      const root = pkRoot.document.getElementById('pk-canvas-qi-root');
      if (!root || importing) return undefined;
      const picked = root.querySelector('input[name="pk-qi-pick"]:checked');
      if (!picked) {
        api.toast('Select a quiz or attempt first.');
        return undefined;
      }
      const meta = JSON.parse(picked.value);
      importing = true;
      try {
        const res = await ask(api, 'pullQuizAttempt', {
          ...meta,
          useWebReview: Boolean(root.querySelector('#pk-qi-web')?.checked),
          attachTextOnly: Boolean(root.querySelector('#pk-qi-attach-text')?.checked),
          skipFileUpload: Boolean(root.querySelector('#pk-qi-skip-upload')?.checked),
        });
        if (!res.success) {
          api.toast(res.message || 'Could not import quiz.');
          return undefined;
        }
        if (!res.cards?.length) {
          api.toast('No importable questions found in that attempt.');
          return undefined;
        }
        const deckId = root.querySelector('#pk-qi-deck')?.value || '';
        const course = courses.find((c) => String(c.id) === String(meta.courseId));
        const merged = await api.decks.importCards({
          ...(deckId ? { deckId } : { createNew: true }),
          title: meta.title || 'Canvas Quiz Deck',
          courseCode: course?.code || 'CANVAS',
          tags: ['canvas', meta.engine === 'new' ? 'new-quiz' : 'classic-quiz'],
          description: `Imported from the Canvas quiz "${meta.title || ''}"`,
          cards: res.cards,
        });
        const notes = [];
        if (merged.skippedDuplicates) notes.push(`${merged.skippedDuplicates} already there`);
        if (res.unknownKeys) notes.push(`${res.unknownKeys} without an answer key; Canvas Web review may show it`);
        api.toast(`Imported ${merged.added} question(s) into "${merged.deck.title}"${notes.length ? ` (${notes.join(', ')})` : ''}.`);
        return true;
      } catch (err) {
        api.toast(`Could not save the questions: ${err?.message || 'unknown error'}`);
        return undefined;
      } finally {
        importing = false;
      }
    }

    const closed = api.ui.sheet({
      title: 'Pull Canvas Quiz into Study Hub',
      text: 'Pick a course, quiz, and attempt to import questions into a Study Hub deck.',
      html: `
        <div class="canvas-login-form" id="pk-canvas-qi-root">
          <label class="canvas-field">
            <span class="field-label">Course</span>
            <select class="select" id="pk-qi-course">${courses.map((c) => `<option value="${esc(c.id)}"${String(c.id) === String(defaultCid) ? ' selected' : ''}>${esc(c.code)} — ${esc(c.title)}</option>`).join('')}</select>
          </label>
          <div class="wrap-flex">
            <button type="button" class="btn btn-sm" id="pk-qi-load">Load Quizzes</button>
            <button type="button" class="btn btn-sm" id="pk-qi-weblogin">Sign in to Canvas Web (Full Keys)</button>
          </div>
          <div id="pk-qi-list" class="canvas-qi-list">${muted('Click "Load Quizzes" to browse available quizzes and attempts.')}</div>
          <div class="canvas-qi-options">
            <label><input type="checkbox" id="pk-qi-web" /> <span>Enrich hidden student answer keys using Canvas Web review session</span></label>
            <label><input type="checkbox" id="pk-qi-attach-text" checked /> <span>Attach text-only dividers as passage headers</span></label>
            <label><input type="checkbox" id="pk-qi-skip-upload" /> <span>Skip file-upload prompts</span></label>
          </div>
          <label class="canvas-field">
            <span class="field-label">Target Study Hub Deck</span>
            <select class="select" id="pk-qi-deck">
              <option value="">+ Create a new deck from quiz title</option>
              ${decks.map((d) => `<option value="${esc(d.id)}">${esc(d.title)}</option>`).join('')}
            </select>
          </label>
        </div>`,
      buttons: [
        { label: 'Close', value: null },
        { label: 'Import Selected', primary: true, value: importPicked },
      ],
    });

    // The sheet is on the page now; its promise only settles when it closes.
    const root = pkRoot.document.getElementById('pk-canvas-qi-root');
    if (!root) throw new Error('The quiz importer could not be opened.');
    const listEl = root.querySelector('#pk-qi-list');
    const courseSel = root.querySelector('#pk-qi-course');
    const loadQuizzes = async () => {
      const seq = ++loadSeq;
      const cid = courseSel.value;
      listEl.innerHTML = muted('Loading quizzes & attempts…');
      const res = await ask(api, 'quizzes', { courseId: cid });
      let html;
      if (!res.success) html = alertBox(res.message || 'Failed to load quizzes.');
      else if (!(res.data || []).length) html = muted('No quizzes found in this course.');
      else html = (await Promise.all(res.data.map((q) => quizRows(api, cid, q, preQuiz)))).join('');
      if (seq === loadSeq) listEl.innerHTML = html; // a newer load wins
    };
    root.querySelector('#pk-qi-load').addEventListener('click', loadQuizzes);
    courseSel.addEventListener('change', loadQuizzes);
    root.querySelector('#pk-qi-weblogin').addEventListener('click', async () => {
      const res = await ask(api, 'webLogin');
      if (res.success === false) api.toast(res.message || 'Could not sign in to Canvas Web.');
    });
    if (preQuiz) await loadQuizzes();
    await closed;
  }

  pkRoot.CanvasQuizImportModal = { open };
})(typeof window !== 'undefined' ? window : globalThis);
