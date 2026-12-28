'use strict';

// Complete Canvas Quiz question parsers:
//   - All 13 Classic Canvas question types (Admin REST, Student REST + graded submission_data, Web /history HTML)
//   - All Canvas New Quizzes (/api/quiz/v1/courses/:cid/quizzes/:aid/items) types:
//       ordering, hot-spot (core ddmarker), categorization (canvas:categorization), stimulus (collapsible prefix),
//       plus standard choice, true-false, multi-answer, rich-fill-blank, matching, numeric, formula, essay, file-upload.
const { sanitizeCanvasHtml, stripHtml } = require('./canvasHtmlSanitizer');

/** Parses localized numeric strings such as "3,000", "3,142", or "-11.7". */
function parseCanvasNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw).replace(/[\s,]+/g, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** Approximates tolerance from significant-figure count for Canvas precision_answer items. */
function sigFigTolerance(value, precision) {
  const num = Math.abs(parseCanvasNumber(value) || 0);
  const p = Math.max(1, Math.min(12, Math.round(parseCanvasNumber(precision) || 3)));
  if (num === 0) return 0.5 * Math.pow(10, -p);
  const exp = Math.floor(Math.log10(num));
  return 0.5 * Math.pow(10, exp - p + 1);
}

/** Cleans Canvas's malformed Ruby array dump inside multiple_dropdowns_question <select> HTML. */
function cleanCanvasDropdownHtml(html) {
  return String(html || '')
    .replace(/<select[^>]*class="[^"]*question_input[^"]*"[^>]*>[\s\S]*?<\/select>/gi, ' [BLANK] ')
    .replace(/<input[^>]*class="[^"]*question_input[^"]*"[^>]*>/gi, ' [BLANK] ');
}

function buildStimulusPrefix(stimulusHtml, title = 'Reading Passage', baseUrl = '') {
  const clean = sanitizeCanvasHtml(stimulusHtml, { baseUrl });
  if (!clean.trim()) return '';
  const safeTitle = stripHtml(title || 'Reading Passage') || 'Reading Passage';
  return `<details class="canvas-stimulus" open><summary>${safeTitle.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</summary>${clean}</details>`;
}

function prependContext(card, prefixHtml) {
  if (!prefixHtml) return card;
  const existing = card.promptHtml || `<p>${String(card.prompt || '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p>`;
  return {
    ...card,
    promptHtml: `${prefixHtml}${existing}`,
  };
}

/**
 * Indexes graded submission_history[].submission_data[] by question_id, preferring correct entries.
 * Filters out null history entries (verified live on Canvas localhost:3000!).
 */
function indexSubmissionData(submissionHistory) {
  const map = new Map(); // String(questionId) -> { correctEntry, anyEntry }
  for (const attempt of Array.isArray(submissionHistory) ? submissionHistory : []) {
    if (!attempt || !Array.isArray(attempt.submission_data)) continue;
    for (const d of attempt.submission_data) {
      if (!d || d.question_id === undefined) continue;
      const key = String(d.question_id);
      const cur = map.get(key) || { correctEntry: null, anyEntry: null };
      if (!cur.anyEntry) cur.anyEntry = d;
      if (d.correct === true) cur.correctEntry = d;
      map.set(key, cur);
    }
  }
  return map;
}

/** One text per option, in place, as the answer key counts them: a picture without words is "Option 2". */
const optionTexts = (list) => list.map((html, i) => stripHtml(html || '') || `Option ${i + 1}`);

/** Maps a single Classic Canvas question (REST admin or student + optional submissionData + historyData). */
function mapClassicQuestion(q = {}, opts = {}) {
  const {
    baseUrl = '',
    skipFileUpload = false,
    attachTextOnly = true,
    pendingContext = '',
    submissionData = null,
    historyData = null,
    sourceMeta = {},
  } = opts;

  const qType = String(q.question_type || '').toLowerCase();
  const points = Number(q.points_possible);
  const weight = Number.isFinite(points) && points > 0 ? points : 1;
  const rawHtml = q.question_text || '';
  const cleanedHtml = sanitizeCanvasHtml(rawHtml, { baseUrl });
  const promptText = stripHtml(cleanedHtml) || stripHtml(rawHtml) || q.question_name || 'Untitled question';
  const base = {
    weight,
    prompt: promptText,
    promptHtml: cleanedHtml,
    explanation: stripHtml(q.neutral_comments_html || q.neutral_comments || q.correct_comments || ''),
    source: { kind: 'canvas-quiz', questionId: String(q.id || ''), ...sourceMeta },
  };
  const finish = (card, note = '') => {
    const out = prependContext({ ...base, ...card }, pendingContext);
    if (note) out.explanation = [out.explanation, note].filter(Boolean).join('\n');
    return out;
  };

  if (qType === 'text_only_question') {
    return { skipped: true, reason: 'text_only', contextHtml: attachTextOnly ? cleanedHtml : '' };
  }

  if (qType === 'file_upload_question') {
    if (skipFileUpload) return { skipped: true, reason: 'file_upload' };
    return finish({
      type: 'essay',
      answerText: historyData?.explanation || '',
    }, 'Originally a Canvas file-upload prompt — practice outlining your submission.');
  }

  if (qType === 'essay_question') {
    return finish({
      type: 'essay',
      answerText: historyData?.explanation || '',
    });
  }

  if (qType === 'multiple_choice_question' || qType === 'true_false_question') {
    const rawAnswers = Array.isArray(q.answers) && q.answers.length ? q.answers : (historyData?.answers || []);
    const options = optionTexts(rawAnswers.map((a) => a.text || a.html));
    const correctIndices = [];
    rawAnswers.forEach((a, idx) => {
      if (Number(a.weight) > 0 || a.isCorrect) correctIndices.push(idx);
    });
    if (!correctIndices.length && historyData?.correctTexts?.length) {
      const want = new Set(historyData.correctTexts.map((t) => stripHtml(t).toLowerCase()));
      options.forEach((o, idx) => { if (want.has(o.toLowerCase())) correctIndices.push(idx); });
    }
    if (!correctIndices.length && submissionData?.correctEntry?.answer_id) {
      const aid = String(submissionData.correctEntry.answer_id);
      const idx = rawAnswers.findIndex((a) => String(a.id) === aid);
      if (idx >= 0) correctIndices.push(idx);
    }
    const isTf = qType === 'true_false_question';
    return finish({
      type: isTf ? 'truefalse' : 'mcq',
      multiSelect: false,
      options: isTf ? ['True', 'False'] : options,
      correctIndices: isTf && correctIndices.length
        ? [rawAnswers[correctIndices[0]] && /^false$/i.test(stripHtml(rawAnswers[correctIndices[0]].text)) ? 1 : 0]
        : correctIndices,
      answerKnown: correctIndices.length > 0,
    }, correctIndices.length ? '' : 'Answer key hidden by Canvas REST — sign in to Canvas Web for full review keys.');
  }

  if (qType === 'multiple_answers_question') {
    const rawAnswers = Array.isArray(q.answers) && q.answers.length ? q.answers : (historyData?.answers || []);
    const options = optionTexts(rawAnswers.map((a) => a.text || a.html));
    const correctIndices = [];
    rawAnswers.forEach((a, idx) => {
      if (Number(a.weight) > 0 || a.isCorrect) correctIndices.push(idx);
    });
    if (!correctIndices.length && historyData?.correctTexts?.length) {
      const want = new Set(historyData.correctTexts.map((t) => stripHtml(t).toLowerCase()));
      options.forEach((o, idx) => { if (want.has(o.toLowerCase())) correctIndices.push(idx); });
    }
    if (!correctIndices.length && submissionData?.correctEntry) {
      rawAnswers.forEach((a, idx) => {
        if (String(submissionData.correctEntry[`answer_${a.id}`]) === '1') correctIndices.push(idx);
      });
    }
    return finish({
      type: 'mcq',
      multiSelect: true,
      options,
      correctIndices,
      answerKnown: correctIndices.length > 0,
    }, correctIndices.length ? '' : 'Answer key hidden by Canvas REST — sign in to Canvas Web for full review keys.');
  }

  if (qType === 'short_answer_question') {
    let accepted = (q.answers || []).filter((a) => Number(a.weight ?? 100) > 0).map((a) => stripHtml(a.text)).filter(Boolean);
    if (!accepted.length && historyData?.correctTexts?.length) accepted = historyData.correctTexts.map(stripHtml).filter(Boolean);
    if (!accepted.length && submissionData?.correctEntry?.text) accepted = [String(submissionData.correctEntry.text)];
    return finish({
      type: 'shortanswer',
      acceptedAnswers: [...new Set(accepted)],
      answerText: accepted[0] || '',
      answerKnown: accepted.length > 0,
    }, accepted.length ? '' : 'Answer key hidden by Canvas REST — sign in to Canvas Web for full review keys.');
  }

  if (qType === 'fill_in_multiple_blanks_question') {
    // Extract blank order from [blank_id] or <input> placeholders in rawHtml.
    const blankIds = [];
    const seen = new Set();
    const own = new Set([...(q.answers || []).map((a) => a.blank_id), ...Object.keys(historyData?.blanks || {})].filter(Boolean));
    for (const m of String(rawHtml).matchAll(/\[([a-zA-Z0-9_-]+)\]/g)) {
      if (own.size && !own.has(m[1])) continue; // other words in brackets, such as [1]
      if (!seen.has(m[1])) { seen.add(m[1]); blankIds.push(m[1]); }
    }
    for (const a of q.answers || []) {
      if (a.blank_id && !seen.has(a.blank_id)) { seen.add(a.blank_id); blankIds.push(a.blank_id); }
    }
    for (const bid of Object.keys(historyData?.blanks || {})) {
      if (!seen.has(bid)) { seen.add(bid); blankIds.push(bid); }
    }
    let template = String(rawHtml);
    blankIds.forEach((bid, idx) => {
      template = template.replace(new RegExp(`\\[${bid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'g'), `{{${idx + 1}}}`);
    });
    let inputIdx = 0;
    template = template.replace(/<input[^>]*class="[^"]*question_input[^"]*"[^>]*>/gi, () => `{{${++inputIdx}}}`);
    const cleanTpl = sanitizeCanvasHtml(template, { baseUrl });
    const blanks = blankIds.map((bid, idx) => {
      let accepted = (q.answers || []).filter((a) => a.blank_id === bid && Number(a.weight ?? 100) > 0).map((a) => stripHtml(a.text)).filter(Boolean);
      if (!accepted.length && historyData?.blanks?.[bid]?.correct?.length) accepted = historyData.blanks[bid].correct.map(stripHtml).filter(Boolean);
      if (!accepted.length && submissionData?.correctEntry?.[`answer_for_${bid}`]) {
        accepted = [String(submissionData.correctEntry[`answer_for_${bid}`])];
      }
      return {
        index: idx + 1,
        kind: 'shortanswer',
        options: [],
        answer: accepted[0] || '',
        acceptedAnswers: [...new Set(accepted)],
        tolerance: 0,
      };
    });
    return finish({
      type: 'cloze',
      prompt: stripHtml(cleanTpl),
      template: stripHtml(cleanTpl),
      templateHtml: cleanTpl,
      blanks,
      answerKnown: blanks.some((b) => Boolean(b.answer)),
    });
  }

  if (qType === 'multiple_dropdowns_question') {
    const byBlank = new Map();
    for (const a of q.answers || []) {
      const bid = a.blank_id || 'blank_1';
      if (!byBlank.has(bid)) byBlank.set(bid, []);
      byBlank.get(bid).push(a);
    }
    const blankIds = [...byBlank.keys()];
    let template = cleanCanvasDropdownHtml(rawHtml);
    blankIds.forEach((bid, idx) => {
      template = template.replace(new RegExp(`\\[${bid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'g'), `{{${idx + 1}}}`);
    });
    let bIdx = 0;
    template = template.replace(/\[BLANK\]/g, () => `{{${++bIdx}}}`);
    const cleanTpl = sanitizeCanvasHtml(template, { baseUrl });
    const blanks = blankIds.map((bid, idx) => {
      const optsList = byBlank.get(bid) || [];
      const options = optsList.map((a) => stripHtml(a.text)).filter(Boolean);
      let ans = optsList.find((a) => Number(a.weight) > 0)?.text || '';
      if (!ans && historyData?.blanks?.[bid]?.correct?.length) ans = historyData.blanks[bid].correct[0];
      if (!ans && submissionData?.correctEntry?.[`answer_for_${bid}`]) {
        const hit = optsList.find((a) => String(a.id) === String(submissionData.correctEntry[`answer_for_${bid}`]));
        if (hit) ans = hit.text;
      }
      return {
        index: idx + 1,
        kind: 'mcq',
        options: [...new Set(options)],
        answer: stripHtml(ans),
        acceptedAnswers: ans ? [stripHtml(ans)] : [],
        tolerance: 0,
      };
    });
    return finish({
      type: 'cloze',
      prompt: stripHtml(cleanTpl),
      template: stripHtml(cleanTpl),
      templateHtml: cleanTpl,
      blanks,
      answerKnown: blanks.some((b) => Boolean(b.answer)),
    });
  }

  if (qType === 'matching_question') {
    const matchById = new Map((q.matches || []).map((m) => [String(m.match_id), stripHtml(m.text)]));
    const usedMatchIds = new Set();
    let pairs = [];
    for (const a of q.answers || []) {
      const left = stripHtml(a.left || a.answer_match_left || a.text || '');
      let right = stripHtml(a.right || a.answer_match_right || '');
      let mid = a.match_id !== undefined && a.match_id !== null ? String(a.match_id) : '';
      if (!right && mid && matchById.has(mid)) right = matchById.get(mid);
      if (!right && submissionData?.correctEntry?.[`answer_${a.id}`]) {
        mid = String(submissionData.correctEntry[`answer_${a.id}`]);
        right = matchById.get(mid) || '';
      }
      if (mid) usedMatchIds.add(mid);
      if (left || right) pairs.push({ prompt: left, match: right });
    }
    if ((!pairs.length || pairs.every((p) => !p.match)) && historyData?.pairs?.length) {
      pairs = historyData.pairs;
    }
    const distractors = (q.matches || [])
      .filter((m) => !usedMatchIds.has(String(m.match_id)))
      .map((m) => stripHtml(m.text))
      .filter(Boolean);
    const distractorNote = distractors.length ? `Canvas distractors: ${distractors.join(', ')}` : '';
    return finish({
      type: 'match',
      pairs,
      answerKnown: pairs.some((p) => Boolean(p.prompt && p.match)),
    }, distractorNote);
  }

  if (qType === 'numerical_question') {
    let numericAnswer = null;
    let tolerance = 0;
    let note = '';
    const first = (q.answers || []).find((a) => Number(a.weight ?? 100) > 0) || null;
    const h = historyData?.numerical || null;

    if (first) {
      const kind = first.numerical_answer_type || 'exact_answer';
      if (kind === 'range_answer') {
        const s = parseCanvasNumber(first.start ?? first.answer_range_start);
        const e = parseCanvasNumber(first.end ?? first.answer_range_end);
        if (s !== null && e !== null) {
          numericAnswer = (s + e) / 2;
          tolerance = Math.abs(e - s) / 2;
          note = `Accepted range: ${s} to ${e}`;
        }
      } else if (kind === 'precision_answer') {
        const approx = parseCanvasNumber(first.approximate ?? first.answer_approximate);
        const prec = parseCanvasNumber(first.precision ?? first.answer_precision) || 3;
        if (approx !== null) {
          numericAnswer = approx;
          tolerance = sigFigTolerance(approx, prec);
          note = `Canvas precision rule: ${prec} significant figures`;
        }
      } else {
        numericAnswer = parseCanvasNumber(first.exact ?? first.answer_exact);
        tolerance = Math.max(0, parseCanvasNumber(first.margin ?? first.answer_error_margin) || 0);
      }
    } else if (h) {
      if (h.kind === 'range_answer' && h.start !== null && h.end !== null) {
        numericAnswer = (h.start + h.end) / 2;
        tolerance = Math.abs(h.end - h.start) / 2;
        note = `Accepted range: ${h.start} to ${h.end}`;
      } else if (h.kind === 'precision_answer' && h.approximate !== null) {
        numericAnswer = h.approximate;
        tolerance = sigFigTolerance(h.approximate, h.precision || 3);
        note = `Canvas precision rule: ${h.precision || 3} significant figures`;
      } else if (h.exact !== null) {
        numericAnswer = h.exact;
        tolerance = Math.max(0, h.margin || 0);
      }
    } else if (submissionData?.correctEntry?.text !== undefined) {
      numericAnswer = parseCanvasNumber(submissionData.correctEntry.text);
    }

    return finish({
      type: 'numerical',
      numericAnswer,
      tolerance,
      answerText: numericAnswer !== null ? String(numericAnswer) : '',
      answerKnown: numericAnswer !== null,
    }, note || (numericAnswer === null ? 'Answer key hidden by Canvas REST — sign in to Canvas Web for full review keys.' : ''));
  }

  if (qType === 'calculated_question') {
    const rawFormula = String(q.formulas?.[0]?.formula ?? q.formulas?.[0] ?? '').trim();
    const vars = Array.isArray(q.variables)
      ? q.variables.map((v) => ({
          name: String(v.name || '').trim(),
          min: parseCanvasNumber(v.min) ?? 1,
          max: parseCanvasNumber(v.max) ?? 10,
          decimals: Math.max(0, Math.min(6, Math.round(parseCanvasNumber(v.scale) ?? 0))),
        })).filter((v) => v.name)
      : [];
    const tol = Math.max(0, parseCanvasNumber(q.answer_tolerance) ?? parseCanvasNumber(historyData?.numerical?.margin) ?? 0.01);
    if (rawFormula && vars.length) {
      return finish({
        type: 'calculated',
        formula: rawFormula,
        variables: vars,
        tolerance: tol,
        answerKnown: true,
      });
    }
    const inst = q.answers?.[0]?.answer ?? historyData?.numerical?.exact ?? submissionData?.correctEntry?.text;
    const val = parseCanvasNumber(inst);
    return finish({
      type: 'numerical',
      numericAnswer: val,
      tolerance: tol,
      answerText: val !== null ? String(val) : '',
      answerKnown: val !== null,
    }, 'Imported as numerical fallback because Canvas did not expose the formula.');
  }

  if (qType === 'missing_word_question') {
    const afterText = q.text_after_answers ? ` ${q.text_after_answers}` : '';
    const rawTpl = `${rawHtml} {{1}}${afterText}`;
    const cleanTpl = sanitizeCanvasHtml(rawTpl, { baseUrl });
    const rawAnswers = Array.isArray(q.answers) && q.answers.length ? q.answers : (historyData?.answers || []);
    const choices = rawAnswers.map((a) => ({ text: stripHtml(a.text), group: 1, infinite: false })).filter((c) => c.text);
    const right = rawAnswers.find((a) => Number(a.weight) > 0 || a.isCorrect)?.text
      || historyData?.correctTexts?.[0]
      || '';
    return finish({
      type: 'gapselect',
      prompt: stripHtml(cleanTpl),
      template: stripHtml(cleanTpl),
      templateHtml: cleanTpl,
      choices,
      gaps: [{ index: 1, group: 1, answer: stripHtml(right) }],
      answerKnown: Boolean(right),
    });
  }

  return finish({ type: 'flashcard', answerText: '', answerKnown: false }, `Unmapped Canvas question type: ${qType}`);
}

/**
 * Parses Canvas web review HTML (/courses/:cid/quizzes/:qid/history?quiz_submission_id=:sid&version=:attempt).
 * Locale-independent: relies only on Canvas CSS classes, inputs, and data structures.
 */
function parseHistoryHtml(html, parse) {
  const $ = parse(String(html || ''));
  const byId = new Map();

  $('.question').each((_, el) => {
    const $q = $(el);
    const idAttr = String($q.attr('id') || '');
    const m = idAttr.match(/^question_(\d+)$/);
    if (!m) return;
    const qid = m[1];
    const qType = $q.find('.question_type').text().trim().toLowerCase();

    const answers = [];
    const correctTexts = [];
    const blanks = {};
    const pairs = [];

    $q.find('.answers .answer, .answers_wrapper .answer').each((__, aEl) => {
      const $a = $(aEl);
      const cls = String($a.attr('class') || '');
      const isCorrect = /\bcorrect_answer\b/.test(cls);
      const blankMatch = cls.match(/\banswer_for_([^\s]+)/);
      const blankId = blankMatch ? blankMatch[1] : '';
      const txt = stripHtml($a.find('.answer_text').first().text() || '');

      if (qType === 'matching_question') {
        const left = stripHtml($a.find('.answer_match_left').first().text());
        const right = stripHtml($a.find('.answer_match_right select option[selected]').first().text())
          || stripHtml($a.find('.answer_match_right').first().text());
        if (left && right && isCorrect) pairs.push({ prompt: left, match: right });
        return;
      }

      if (blankId) {
        if (!blanks[blankId]) blanks[blankId] = { options: [], correct: [] };
        if (txt) {
          blanks[blankId].options.push(txt);
          if (isCorrect) blanks[blankId].correct.push(txt);
        }
      } else if (txt) {
        answers.push({ text: txt, isCorrect, weight: isCorrect ? 100 : 0 });
        if (isCorrect) correctTexts.push(txt);
      }
    });

    // Numerical / Calculated metadata inside .correct_answer block (hidden divs have display:none inline style).
    let numerical = null;
    if (qType === 'numerical_question' || qType === 'calculated_question') {
      const $ca = $q.find('.answers_wrapper .answer.correct_answer').first();
      if ($ca.length) {
        const isVisible = ($node) => $node.length > 0 && !/display\s*:\s*none/i.test(String($node.attr('style') || ''));
        const $exact = $ca.find('.numerical_exact_answer');
        const $prec = $ca.find('.numerical_precision_answer');
        const $range = $ca.find('.numerical_range_answer').first();
        if (isVisible($exact)) {
          numerical = {
            kind: 'exact_answer',
            exact: parseCanvasNumber($exact.find('.answer_exact').text()),
            margin: parseCanvasNumber($exact.find('.answer_error_margin').text()) || 0,
          };
        } else if (isVisible($prec)) {
          numerical = {
            kind: 'precision_answer',
            approximate: parseCanvasNumber($prec.find('.answer_approximate').text()),
            precision: parseCanvasNumber($prec.find('.answer_precision').text()) || 3,
          };
        } else if (isVisible($range)) {
          numerical = {
            kind: 'range_answer',
            start: parseCanvasNumber($range.find('.answer_range_start').text()),
            end: parseCanvasNumber($range.find('.answer_range_end').text()),
          };
        }
      }
    }

    byId.set(qid, {
      questionId: qid,
      questionType: qType,
      answers,
      correctTexts: [...new Set(correctTexts)],
      blanks,
      pairs,
      numerical,
    });
  });

  return byId;
}

/**
 * Parses official Instructure Canvas New Quizzes API v1 items:
 * GET /api/quiz/v1/courses/:course_id/quizzes/:assignment_id/items
 * Supports: choice, true-false, multi-answer, rich-fill-blank, matching, numeric, formula,
 *           essay, file-upload, ordering, hot-spot (core ddmarker), categorization (canvas:categorization),
 *           and stimulus (prepended as collapsible Reading Passage onto child cards).
 */
function parseNewQuizItems(items = [], opts = {}) {
  const { baseUrl = '', skipFileUpload = false, sourceMeta = {} } = opts;
  const stimulusById = new Map();
  for (const item of items) {
    const entry = item?.entry || item;
    if (entry?.type === 'stimulus' || item?.entry_type === 'Stimulus') {
      stimulusById.set(String(item.id), {
        title: entry.title || 'Reading Passage',
        html: entry.body || entry.item_body || '',
      });
    }
  }

  const cards = [];
  let skipped = 0;
  for (const item of items) {
    const entry = item?.entry || item;
    if (!entry) continue;
    const isStimulus = entry.type === 'stimulus' || item.entry_type === 'Stimulus';
    if (isStimulus) { skipped += 1; continue; }

    const stim = item.stimulus_quiz_entry_id ? stimulusById.get(String(item.stimulus_quiz_entry_id)) : null;
    const stimPrefix = stim ? buildStimulusPrefix(stim.html, stim.title, baseUrl) : '';
    const slug = String(entry.interaction_type_slug || entry.type || '').toLowerCase();
    const rawBody = entry.item_body || entry.title || '';
    const bodyHtml = sanitizeCanvasHtml(rawBody, { baseUrl });
    const prompt = stripHtml(bodyHtml) || stripHtml(entry.title) || 'Untitled question';
    const points = Number(item.points_possible);
    const weight = Number.isFinite(points) && points > 0 ? points : 1;
    const scoring = entry.scoring_data || {};
    const itData = entry.interaction_data || {};
    const meta = {
      weight,
      prompt,
      promptHtml: bodyHtml,
      source: { kind: 'canvas-new-quiz', itemId: String(item.id || ''), slug, ...sourceMeta },
    };

    const push = (card) => cards.push(prependContext({ ...meta, ...card }, stimPrefix));

    if (slug === 'ordering') {
      const choiceMap = new Map(Object.entries(itData.choices || {}).map(([k, v]) => [k, stripHtml(v?.item_body || v)]));
      const orderIds = Array.isArray(scoring.value) ? scoring.value : [...choiceMap.keys()];
      const ordered = orderIds.map((id) => choiceMap.get(String(id)) || String(id)).filter(Boolean);
      push({ type: 'ordering', items: ordered, gradingMode: 'absolute', answerKnown: ordered.length > 0 && Array.isArray(scoring.value) });
      continue;
    }

    if (slug === 'hot-spot' || slug === 'hotspot') {
      const rawImg = itData.image_url || entry.image_url || '';
      const toPct = (v) => Math.max(0, Math.min(100, Math.round((Number(v) || 0) * 10000) / 100));
      const rawShapes = Array.isArray(scoring.value)
        ? scoring.value
        : (scoring.value && typeof scoring.value === 'object' ? [scoring.value] : []);
      const markerId = 'marker_1';
      const markers = [{ id: markerId, label: 'Target', count: Math.max(1, rawShapes.length) }];
      const dropzones = rawShapes.map((s, idx) => {
        const id = s.id || `zone_${idx + 1}`;
        const label = s.label || `Zone ${idx + 1}`;
        if (s.type === 'oval' || s.type === 'circle') {
          const cx = toPct(s.coordinates?.x ?? 0.5);
          const cy = toPct(s.coordinates?.y ?? 0.5);
          const rRaw = s.coordinates?.r ?? s.coordinates?.radius ?? ((Number(s.coordinates?.rx ?? 0.1) + Number(s.coordinates?.ry ?? 0.1)) / 2);
          const r = Math.max(1, toPct(rRaw));
          return { id, label, markerId, shape: 'circle', x: cx, y: cy, coords: `${cx},${cy};${r}` };
        }
        if (s.type === 'rectangle' || s.type === 'rect') {
          const x = toPct(s.coordinates?.x ?? 0.25);
          const y = toPct(s.coordinates?.y ?? 0.25);
          const w = toPct(s.coordinates?.w ?? 0.25);
          const h = toPct(s.coordinates?.h ?? 0.25);
          const cx = Math.round((x + w / 2) * 100) / 100;
          const cy = Math.round((y + h / 2) * 100) / 100;
          return { id, label, markerId, shape: 'rect', x: cx, y: cy, coords: `${x},${y};${w},${h}` };
        }
        const pts = (Array.isArray(s.coordinates) ? s.coordinates : []).map((pt) => [toPct(pt.x), toPct(pt.y)]);
        const cx = pts.length ? Math.round((pts.reduce((a, p) => a + p[0], 0) / pts.length) * 100) / 100 : 50;
        const cy = pts.length ? Math.round((pts.reduce((a, p) => a + p[1], 0) / pts.length) * 100) / 100 : 50;
        return { id, label, markerId, shape: 'polygon', x: cx, y: cy, coords: pts.map(([px, py]) => `${px},${py}`).join(';') };
      });
      push({
        type: 'ddmarker',
        backgroundImage: rawImg,
        markers,
        dropzones,
        answerText: dropzones.map((z, i) => `Target → ${z.label || `Zone ${i + 1}`} (${z.shape})`).join('\n'),
        answerKnown: dropzones.length > 0,
      });
      continue;
    }

    if (slug === 'categorization') {
      const catEntries = Object.entries(itData.categories || {}).map(([id, c]) => ({
        id: String(id),
        title: stripHtml(c?.item_body || c?.title || id),
      }));
      const distractorMap = new Map(Object.entries(itData.distractors || {}).map(([id, d]) => [String(id), stripHtml(d?.item_body || d)]));
      const assignedIds = new Set();
      const catItems = [];
      for (const bucket of Array.isArray(scoring.value) ? scoring.value : []) {
        const cid = String(bucket.id || '');
        for (const did of bucket.scoring_data?.value || []) {
          const sid = String(did);
          assignedIds.add(sid);
          catItems.push({ id: sid, text: distractorMap.get(sid) || sid, categoryId: cid });
        }
      }
      const distractors = [...distractorMap.entries()]
        .filter(([id]) => !assignedIds.has(id))
        .map(([id, text]) => ({ id, text }));
      push({
        type: 'canvas:categorization',
        answerText: catEntries.map((c) => `${c.title}: ${catItems.filter((i) => i.categoryId === c.id).map((i) => i.text).join(', ')}`).join(' · '),
        data: { categories: catEntries, items: catItems, distractors },
        answerKnown: catItems.length > 0,
      });
      continue;
    }

    if (slug === 'choice' || slug === 'true-false') {
      const choices = Array.isArray(itData.choices) ? itData.choices : [];
      const options = optionTexts(choices.map((c) => c.item_body || c.text));
      const correctId = String(scoring.value || '');
      const correctIndices = choices.map((c, idx) => (String(c.id) === correctId ? idx : -1)).filter((i) => i >= 0);
      push({
        type: slug === 'true-false' ? 'truefalse' : 'mcq',
        multiSelect: false,
        options: slug === 'true-false' ? ['True', 'False'] : options,
        correctIndices,
        answerKnown: correctIndices.length > 0,
      });
      continue;
    }

    if (slug === 'multi-answer') {
      const choices = Array.isArray(itData.choices) ? itData.choices : [];
      const options = optionTexts(choices.map((c) => c.item_body || c.text));
      const want = new Set((Array.isArray(scoring.value) ? scoring.value : []).map(String));
      const correctIndices = choices.map((c, idx) => (want.has(String(c.id)) ? idx : -1)).filter((i) => i >= 0);
      push({ type: 'mcq', multiSelect: true, options, correctIndices, answerKnown: correctIndices.length > 0 });
      continue;
    }

    if (slug === 'matching') {
      const qs = itData.questions || [];
      const ansList = itData.answers || [];
      const matchMap = scoring.value || {};
      const pairs = qs.map((qItem) => {
        const right = matchMap[qItem.id] || '';
        return { prompt: stripHtml(qItem.item_body || ''), match: stripHtml(right) };
      }).filter((p) => p.prompt || p.match);
      const usedRight = new Set(pairs.map((p) => p.match));
      const distractors = ansList.map(stripHtml).filter((a) => a && !usedRight.has(a));
      push({
        type: 'match',
        pairs,
        explanation: distractors.length ? `Canvas distractors: ${distractors.join(', ')}` : '',
        answerKnown: pairs.some((p) => Boolean(p.match)),
      });
      continue;
    }

    if (slug === 'numeric') {
      const first = Array.isArray(scoring.value) ? scoring.value[0] : scoring.value;
      const val = parseCanvasNumber(first?.value);
      const tol = Math.max(0, parseCanvasNumber(first?.margin) || 0);
      push({ type: 'numerical', numericAnswer: val, tolerance: tol, answerText: val !== null ? String(val) : '', answerKnown: val !== null });
      continue;
    }

    if (slug === 'formula') {
      const formula = String(scoring.formula || entry.formula || '').trim();
      const vars = (Array.isArray(itData.variables) ? itData.variables : []).map((v) => ({
        name: String(v.name || '').trim(),
        min: parseCanvasNumber(v.min) ?? 1,
        max: parseCanvasNumber(v.max) ?? 10,
        decimals: Math.max(0, Math.min(6, Math.round(parseCanvasNumber(v.scale) ?? 0))),
      })).filter((v) => v.name);
      push({
        type: formula && vars.length ? 'calculated' : 'numerical',
        ...(formula && vars.length ? { formula, variables: vars, tolerance: Math.max(0, parseCanvasNumber(scoring.margin) ?? 0.01) } : { numericAnswer: null, tolerance: 0 }),
        answerKnown: Boolean(formula && vars.length),
      });
      continue;
    }

    if (slug === 'rich-fill-blank') {
      const blanksRaw = Array.isArray(itData.blanks) ? itData.blanks : [];
      const vals = Array.isArray(scoring.value) ? scoring.value : [];
      let tpl = rawBody;
      const blanks = blanksRaw.map((b, idx) => {
        tpl = tpl.replace(new RegExp(`\`${b.id}\``, 'g'), `{{${idx + 1}}}`);
        const sc = vals.find((v) => String(v.id) === String(b.id));
        const ans = sc?.scoring_data?.value || '';
        const isDropdown = b.answer_type === 'dropdown';
        const options = isDropdown ? (b.choices || []).map((c) => stripHtml(c.item_body || c)) : [];
        return {
          index: idx + 1,
          kind: isDropdown ? 'mcq' : 'shortanswer',
          options,
          answer: stripHtml(ans),
          acceptedAnswers: ans ? [stripHtml(ans)] : [],
          tolerance: 0,
        };
      });
      const cleanTpl = sanitizeCanvasHtml(tpl, { baseUrl });
      // The question as Canvas sends it has long ids where the blanks go.
      push({ type: 'cloze', prompt: stripHtml(cleanTpl), promptHtml: cleanTpl, template: stripHtml(cleanTpl), templateHtml: cleanTpl, blanks, answerKnown: blanks.some((b) => Boolean(b.answer)) });
      continue;
    }

    if (slug === 'file-upload') {
      if (skipFileUpload) { skipped += 1; continue; }
      push({ type: 'essay', explanation: 'Originally a Canvas New Quizzes file-upload prompt.' });
      continue;
    }

    if (slug === 'essay') {
      push({ type: 'essay' });
      continue;
    }

    push({ type: 'flashcard', explanation: `New Quizzes item type: ${slug}` });
  }

  return { cards, skipped };
}

module.exports = {
  parseCanvasNumber,
  sigFigTolerance,
  cleanCanvasDropdownHtml,
  indexSubmissionData,
  mapClassicQuestion,
  parseHistoryHtml,
  parseNewQuizItems,
  buildStimulusPrefix,
};
