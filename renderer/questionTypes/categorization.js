// Canvas New Quizzes Categorization question type (canvas:categorization) for Study Hub.
// Students sort items into named category buckets (with optional distractors).
(function attachCanvasCategorizationQuestionType(pkRoot) {
  'use strict';

  function gradeCategorization(card, answer) {
    const data = card?.data || {};
    const items = Array.isArray(data.items) ? data.items : [];
    const cats = new Map((data.categories || []).map((c) => [String(c.id), c.title]));
    const placed = answer && typeof answer === 'object' ? answer : {};
    if (!items.length) return { kind: 'ungraded', userText: '—', correctText: 'No categories configured' };
    let right = 0;
    for (const it of items) {
      if (String(placed[it.id] || '') === String(it.categoryId)) right += 1;
    }
    const distractors = Array.isArray(data.distractors) ? data.distractors : [];
    const distractorWrong = distractors.some((d) => Boolean(placed[d.id]));
    const correct = right === items.length && !distractorWrong;
    const summary = items.map((it) => `${it.text} → ${cats.get(String(it.categoryId)) || it.categoryId}`).join(' · ');
    return {
      kind: correct ? 'correct' : 'wrong',
      userText: `${right}/${items.length} placed correctly${distractorWrong ? ' (included distractor)' : ''}`,
      correctText: summary,
    };
  }

  function isAnswered(card, answer) {
    if (!answer || typeof answer !== 'object') return false;
    return Object.values(answer).some((v) => Boolean(v));
  }

  function createDefinition() {
    return {
      name: 'categorization',
      label: 'Canvas Categorization',
      isAnswered,
      grade: gradeCategorization,
      render(q, deps) {
        const stage = q?.stage;
        const card = q?.card || q;
        const doc = pkRoot.document;
        if (!stage || !doc) return false;
        const isReview = Boolean(q.isReview || q.mode === 'review');
        const isExam = Boolean(q.isExam || q.mode === 'exam');
        const isPractice = Boolean(q.isPractice || q.mode === 'practice' || (!isReview && !isExam));
        const esc = deps?.esc || ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));

        stage.innerHTML = q.headerHtml || '';
        const wrap = doc.createElement('div');
        wrap.className = 'canvas-cat-widget';
        const data = card?.data || {};
        const categories = Array.isArray(data.categories) ? data.categories : [];
        const allItems = [
          ...(Array.isArray(data.items) ? data.items : []),
          ...(Array.isArray(data.distractors) ? data.distractors : []),
        ];
        const initialAns = isReview
          ? q.userAns
          : isExam
            ? q.examAnswers?.get(card.id)
            : null;
        const state = { ...(initialAns && typeof initialAns === 'object' ? initialAns : {}) };
        let selectedItemId = null;

        const tray = doc.createElement('div');
        tray.className = 'canvas-cat-tray';
        const grid = doc.createElement('div');
        grid.className = 'canvas-cat-grid';
        wrap.append(tray, grid);

        const feedbackEl = doc.createElement('div');
        feedbackEl.className = 'hidden study-feedback-box';
        const actionsWrap = doc.createElement('div');
        actionsWrap.className = 'wrap-flex';
        if (isPractice) {
          const checkBtn = doc.createElement('button');
          checkBtn.type = 'button';
          checkBtn.className = 'btn btn-primary btn-sm';
          checkBtn.textContent = 'Check Answer';
          checkBtn.addEventListener('click', () => {
            const res = gradeCategorization(card, state);
            feedbackEl.className = `study-feedback-box ${res.kind === 'correct' ? 'is-correct' : 'is-wrong'}`;
            feedbackEl.innerHTML = `<strong>${esc(res.kind === 'correct' ? 'Correct' : 'Not quite')}</strong> — ${esc(res.userText)}${res.correctText ? `<div style="margin-top:4px;">${esc(res.correctText)}</div>` : ''}`;
            q.helpers?.recordSessionAccuracy?.(res.kind === 'correct');
          });
          const revealBtn = doc.createElement('button');
          revealBtn.type = 'button';
          revealBtn.className = 'btn btn-sm';
          revealBtn.textContent = 'Show Answer';
          revealBtn.addEventListener('click', () => {
            q.helpers?.revealPracticeCard?.(card, 3);
          });
          actionsWrap.append(checkBtn, revealBtn);
          wrap.append(feedbackEl, actionsWrap);
        }

        const commit = () => {
          if (isExam && q.examAnswers && typeof q.examAnswers.set === 'function') {
            q.examAnswers.set(card.id, { ...state });
            q.updateExamProgress?.();
          }
          draw();
        };

        const draw = () => {
          tray.innerHTML = '';
          const unplaced = allItems.filter((it) => !state[it.id]);
          if (!unplaced.length) {
            const done = doc.createElement('span');
            done.className = 'pk-muted-text';
            done.textContent = allItems.length
              ? 'All items placed. Click an item inside a bucket to return it.'
              : 'No items configured for this categorization card.';
            tray.appendChild(done);
          } else {
            for (const it of unplaced) {
              const chip = doc.createElement('button');
              chip.type = 'button';
              chip.className = `canvas-cat-chip${selectedItemId === it.id ? ' is-selected' : ''}`;
              chip.textContent = it.text;
              chip.disabled = isReview;
              chip.addEventListener('click', () => {
                if (isReview) return;
                selectedItemId = selectedItemId === it.id ? null : it.id;
                draw();
              });
              tray.appendChild(chip);
            }
          }

          grid.innerHTML = '';
          for (const cat of categories) {
            const bucket = doc.createElement('div');
            bucket.className = `canvas-cat-bucket${selectedItemId ? ' is-target' : ''}`;
            const head = doc.createElement('div');
            head.className = 'canvas-cat-head';
            head.textContent = cat.title;
            bucket.appendChild(head);
            const body = doc.createElement('div');
            body.className = 'canvas-cat-body';
            for (const it of allItems.filter((x) => String(state[x.id] || '') === String(cat.id))) {
              const placed = doc.createElement('button');
              placed.type = 'button';
              placed.className = 'canvas-cat-chip is-placed';
              placed.textContent = it.text;
              placed.title = 'Click to remove from category';
              placed.disabled = isReview;
              placed.addEventListener('click', (e) => {
                e.stopPropagation();
                if (isReview) return;
                delete state[it.id];
                commit();
              });
              body.appendChild(placed);
            }
            bucket.addEventListener('click', () => {
              if (isReview || !selectedItemId) return;
              state[selectedItemId] = String(cat.id);
              selectedItemId = null;
              commit();
            });
            bucket.appendChild(body);
            grid.appendChild(bucket);
          }
        };

        draw();
        stage.appendChild(wrap);
        return true;
      },
      print(card) {
        const data = card?.data || {};
        const cats = Array.isArray(data.categories) ? data.categories : [];
        const items = Array.isArray(data.items) ? data.items : [];
        return {
          blocks: [
            { kind: 'text', text: `Sort into categories: ${cats.map((c) => c.title).join(', ')}` },
            { kind: 'bank', items: items.map((i) => i.text) },
          ],
          answer: cats.map((c) => `${c.title}: ${items.filter((i) => String(i.categoryId) === String(c.id)).map((i) => i.text).join(', ')}`).join(' · '),
        };
      },
    };
  }

  const exported = { gradeCategorization, isAnswered, createDefinition };
  pkRoot.CanvasCategorizationQuestionType = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})(typeof window !== 'undefined' ? window : globalThis);
