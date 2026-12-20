// End-to-end Canvas -> Study Hub Quiz Importer modal.
// Supports Classic (Tier 1 REST + graded submission_data, plus optional Tier 2 Canvas Web /history enrichment)
// and New Quizzes (ordering, hot-spot -> ddmarker, canvas:categorization, stimulus).
(function attachCanvasQuizImportModal(pkRoot) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  async function open({ api, cache, preCourseId = '', preQuiz = null }) {
    const courses = cache.courses || [];
    if (!courses.length) {
      api.toast('Sync your Canvas courses first.');
      return;
    }
    const decksRes = await pkRoot.polykit?.study?.listDecks?.().catch(() => null);
    const decks = decksRes?.decks || [];
    const defaultCid = preCourseId || String(courses[0].id);

    await api.ui.sheet({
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
          <div id="pk-qi-list" class="canvas-stack"><p class="pk-muted-text">Click "Load Quizzes" to browse available quizzes and attempts.</p></div>
          <div class="canvas-stack">
            <label><input type="checkbox" id="pk-qi-web" /> Enrich hidden student answer keys using Canvas Web review session</label>
            <label><input type="checkbox" id="pk-qi-attach-text" checked /> Attach text-only dividers as passage headers</label>
            <label><input type="checkbox" id="pk-qi-skip-upload" /> Skip file-upload prompts</label>
          </div>
          <label class="canvas-field">
            <span class="field-label">Target Study Hub Deck</span>
            <select class="select" id="pk-qi-deck">
              <option value="__new__">+ Create a new deck from quiz title</option>
              ${decks.map((d) => `<option value="${esc(d.id)}">${esc(d.title)}</option>`).join('')}
            </select>
          </label>
        </div>`,
      buttons: [
        { label: 'Close', value: null },
        {
          label: 'Import Selected',
          primary: true,
          value: async () => {
            const root = pkRoot.document?.getElementById('pk-canvas-qi-root');
            if (!root) return null;
            const picked = root.querySelector('input[name="pk-qi-pick"]:checked');
            if (!picked) {
              api.toast('Select a quiz or attempt first.');
              return undefined;
            }
            const meta = JSON.parse(picked.value);
            const res = await api.invoke('pullQuizAttempt', {
              ...meta,
              useWebReview: Boolean(root.querySelector('#pk-qi-web')?.checked),
              attachTextOnly: Boolean(root.querySelector('#pk-qi-attach-text')?.checked),
              skipFileUpload: Boolean(root.querySelector('#pk-qi-skip-upload')?.checked),
            });
            if (!res?.success) {
              api.toast(res?.message || 'Could not import quiz.');
              return undefined;
            }
            const cards = res.cards || [];
            if (!cards.length) {
              api.toast('No importable questions found in that attempt.');
              return undefined;
            }
            const deckChoice = root.querySelector('#pk-qi-deck')?.value || '__new__';
            const course = courses.find((c) => String(c.id) === String(meta.courseId));
            let targetDeckId = deckChoice;
            if (deckChoice === '__new__') {
              const created = await pkRoot.polykit?.study?.createDeck?.({
                title: meta.title || 'Canvas Quiz Deck',
                courseCode: course?.code || 'CANVAS',
                tags: ['canvas', meta.engine === 'new' ? 'new-quiz' : 'classic-quiz'],
              });
              targetDeckId = created?.deck?.id || '';
            }
            if (targetDeckId && pkRoot.polykit?.study?.addCards) {
              await pkRoot.polykit.study.addCards(targetDeckId, cards);
            } else if (targetDeckId && pkRoot.polykit?.study?.createCard) {
              for (const c of cards) await pkRoot.polykit.study.createCard(targetDeckId, c);
            }
            const note = res.unknownKeys ? ` (${res.unknownKeys} hidden key(s) — enable Canvas Web review for full keys)` : '';
            api.toast(`Imported ${cards.length} question(s) from ${res.tier}${note}.`);
            pkRoot.polykit?.window?.focus?.();
            return true;
          },
        },
      ],
    });

    pkRoot.setTimeout(() => {
      const root = pkRoot.document?.getElementById('pk-canvas-qi-root');
      if (!root) return;
      const listEl = root.querySelector('#pk-qi-list');
      const loadQuizzes = async () => {
        const cid = root.querySelector('#pk-qi-course')?.value;
        listEl.innerHTML = '<p class="pk-muted-text">Loading quizzes & attempts…</p>';
        const qRes = await api.invoke('quizzes', { courseId: cid });
        if (!qRes?.success) {
          listEl.innerHTML = `<div class="canvas-inline-alert">${esc(qRes?.message || 'Failed to load quizzes.')}</div>`;
          return;
        }
        const quizzes = qRes.data || [];
        if (!quizzes.length) {
          listEl.innerHTML = '<p class="pk-muted-text">No quizzes found in this course.</p>';
          return;
        }
        const rows = [];
        for (const q of quizzes) {
          const isPre = preQuiz && String(preQuiz.id) === String(q.id);
          if (q.engine === 'new') {
            const payload = JSON.stringify({ courseId: cid, quizId: q.id, assignmentId: q.assignment_id, engine: 'new', title: q.title });
            rows.push(`<label class="canvas-row"><span style="display:flex;gap:8px;align-items:center;"><input type="radio" name="pk-qi-pick" value="${esc(payload)}"${isPre ? ' checked' : ''} /> <strong>${esc(q.title)}</strong></span><span class="pill pill-accent">New Quiz</span></label>`);
            continue;
          }
          const sRes = await api.invoke('quizSubmissions', { courseId: cid, quizId: q.id }).catch(() => null);
          const subs = (sRes?.data || []).filter((s) => s.workflow_state !== 'untaken');
          if (!subs.length) {
            const payload = JSON.stringify({ courseId: cid, quizId: q.id, assignmentId: q.assignment_id, engine: 'classic', title: q.title });
            rows.push(`<label class="canvas-row"><span style="display:flex;gap:8px;align-items:center;"><input type="radio" name="pk-qi-pick" value="${esc(payload)}"${isPre ? ' checked' : ''} /> <strong>${esc(q.title)}</strong></span><span class="pill pill-neutral">Quiz</span></label>`);
          } else {
            for (const s of subs) {
              const payload = JSON.stringify({ courseId: cid, quizId: q.id, assignmentId: q.assignment_id, engine: 'classic', quizSubmissionId: s.id, version: s.attempt, title: `${q.title} (Attempt ${s.attempt})` });
              rows.push(`<label class="canvas-row"><span style="display:flex;gap:8px;align-items:center;"><input type="radio" name="pk-qi-pick" value="${esc(payload)}"${isPre && s === subs[subs.length - 1] ? ' checked' : ''} /> <span><strong>${esc(q.title)}</strong> · Attempt ${s.attempt}</span></span><span class="pill pill-neutral mono">${s.score ?? '—'}/${s.quiz_points_possible ?? '—'}</span></label>`);
            }
          }
        }
        listEl.innerHTML = rows.join('');
      };
      root.querySelector('#pk-qi-load')?.addEventListener('click', loadQuizzes);
      root.querySelector('#pk-qi-weblogin')?.addEventListener('click', () => api.invoke('webLogin'));
      if (preQuiz) loadQuizzes();
    }, 30);
  }

  pkRoot.CanvasQuizImportModal = { open };
})(typeof window !== 'undefined' ? window : globalThis);
