'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let cheerio = null;
for (const candidate of ['cheerio', path.resolve(__dirname, '../../polykit/node_modules/cheerio')]) {
  try {
    cheerio = require(candidate);
    break;
  } catch { /* optional in zero-dep CI */ }
}

let PolyKitStudyWidgets = null;
try {
  const widgetsPath = path.resolve(__dirname, '../../polykit/src/renderer/studyQuestionWidgets.js');
  if (fs.existsSync(widgetsPath)) PolyKitStudyWidgets = require(widgetsPath);
} catch { /* optional in zero-dep CI */ }

const { sanitizeCanvasHtml, setHtmlParser } = require('../main/services/canvasHtmlSanitizer');
const {
  parseCanvasNumber,
  indexSubmissionData,
  mapClassicQuestion,
  parseHistoryHtml,
  parseNewQuizItems,
} = require('../main/services/canvasQuizParsers');
const categorization = require('../renderer/questionTypes/categorization');

const parse = cheerio ? (html) => cheerio.load(html) : null;
if (parse) setHtmlParser(parse);

test('parseCanvasNumber strips localized commas', () => {
  assert.equal(parseCanvasNumber('3,000'), 3000);
  assert.equal(parseCanvasNumber('-11.7'), -11.7);
});

test('Classic quiz parser handles all 13 types including submission_data, distractors, and calculated formula', () => {
  const subMap = indexSubmissionData([
    null, // Canvas can include null slots in submission_history!
    {
      attempt: 6,
      submission_data: [
        { question_id: 14, correct: true, answer_9174: '4338', answer_3899: '7635' },
        { question_id: 19, correct: true, answer_id: 604 },
      ],
    },
  ]);

  const matchCard = mapClassicQuestion({
    id: 14,
    question_type: 'matching_question',
    question_text: '<p>Match extensions</p>',
    points_possible: 2,
    answers: [{ id: 9174, text: '.pdf' }, { id: 3899, text: '.csv' }],
    matches: [
      { match_id: 4338, text: 'Portable Document Format' },
      { match_id: 7635, text: 'Comma-separated values' },
      { match_id: 2280, text: 'Plain Text' },
    ],
  }, { submissionData: subMap.get('14') });
  assert.equal(matchCard.type, 'match');
  assert.equal(matchCard.pairs.length, 2);
  assert.equal(matchCard.pairs[0].match, 'Portable Document Format');
  assert.match(matchCard.explanation, /Plain Text/);

  const calcCard = mapClassicQuestion({
    id: 18,
    question_type: 'calculated_question',
    question_text: '<p>5 + x - y</p>',
    formulas: [{ formula: '5 + x - y' }],
    variables: [{ name: 'x', min: 2, max: 7, scale: 2 }, { name: 'y', min: 17, max: 23, scale: 0 }],
    answer_tolerance: 0.02,
  });
  assert.equal(calcCard.type, 'calculated');
  assert.equal(calcCard.formula, '5 + x - y');
  assert.equal(calcCard.tolerance, 0.02);

  const mcqCard = mapClassicQuestion({
    id: 19,
    question_type: 'multiple_choice_question',
    question_text: '<p>API?</p>',
    answers: [{ id: 604, text: 'Canvas REST v1' }, { id: 4074, text: 'SOAP XML' }],
  }, { submissionData: subMap.get('19') });
  assert.equal(mcqCard.type, 'mcq');
  assert.deepEqual(mcqCard.correctIndices, [0]);

  const textOnly = mapClassicQuestion({ id: 13, question_type: 'text_only_question', question_text: '<p>Passage</p>' });
  assert.equal(textOnly.skipped, true);
  assert.equal(textOnly.reason, 'text_only');

  const upload = mapClassicQuestion({ id: 12, question_type: 'file_upload_question', question_text: '<p>Upload file</p>' });
  assert.equal(upload.type, 'essay');
  assert.equal(mapClassicQuestion({ id: 12, question_type: 'file_upload_question' }, { skipFileUpload: true }).skipped, true);

  const missing = mapClassicQuestion({
    id: 10,
    question_type: 'missing_word_question',
    question_text: '<p>Prefix is</p>',
    text_after_answers: '.',
    answers: [{ text: '/api/v1', weight: 100 }, { text: '/ws', weight: 0 }],
  });
  assert.equal(missing.type, 'gapselect');
  assert.equal(missing.gaps[0].answer, '/api/v1');
});

test('parseHistoryHtml extracts exact, range, and precision numerical answers with Arabic labels & commas', { skip: !parse }, () => {
  const html = `
    <div id="question_15" class="question numerical_question">
      <span class="question_type">numerical_question</span>
      <div class="answers_wrapper">
        <div class="answer correct_answer">
          <div class="numerical_exact_answer"><span class="answer_exact">3,000</span><span class="answer_error_margin">5</span></div>
          <div class="numerical_precision_answer" style="display:none;"><span class="answer_approximate">0</span><span class="answer_precision">10</span></div>
        </div>
      </div>
    </div>
    <div id="question_16" class="question numerical_question">
      <span class="question_type">numerical_question</span>
      <div class="answers_wrapper">
        <div class="answer correct_answer">
          <div class="numerical_exact_answer" style="display:none;"></div>
          <div class="numerical_precision_answer" style="display:none;"></div>
          <div class="numerical_range_answer"><span class="answer_range_start">10</span><span class="answer_range_end">20</span></div>
        </div>
      </div>
    </div>`;
  const parsed = parseHistoryHtml(html, parse);
  const q15 = mapClassicQuestion({ id: 15, question_type: 'numerical_question', question_text: 'Port?' }, { historyData: parsed.get('15') });
  assert.equal(q15.numericAnswer, 3000);
  assert.equal(q15.tolerance, 5);
  const q16 = mapClassicQuestion({ id: 16, question_type: 'numerical_question', question_text: 'Range?' }, { historyData: parsed.get('16') });
  assert.equal(q16.numericAnswer, 15);
  assert.equal(q16.tolerance, 5);
});

test('New Quizzes API v1 fixture parses ordering, hot-spot, categorization, and stimulus prefix', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/newQuizzesV1.json'), 'utf8'));
  const { cards, skipped } = parseNewQuizItems(fixture, { baseUrl: 'https://canvas.example.edu' });
  assert.equal(skipped, 1); // stimulus itself is not a standalone card
  assert.equal(cards.length, 4);

  const ord = cards.find((c) => c.type === 'ordering');
  assert.equal(ord.items.length, 3);
  assert.match(ord.promptHtml, /class="canvas-stimulus"/);

  const hs = cards.find((c) => c.type === 'ddmarker');
  assert.ok(hs, 'hot-spot should map to core ddmarker');
  assert.equal(hs.backgroundImage, 'https://canvas.example.edu/images/http-header.png');
  assert.equal(hs.markers.length, 1);
  assert.equal(hs.markers[0].id, 'marker_1');
  assert.equal(hs.markers[0].count, 1);
  assert.equal(hs.dropzones.length, 1);
  assert.equal(hs.dropzones[0].shape, 'rect');
  assert.equal(hs.dropzones[0].coords, '20,20;40,30');
  assert.equal(hs.dropzones[0].markerId, 'marker_1');
  if (PolyKitStudyWidgets) {
    assert.equal(PolyKitStudyWidgets.gradeExamType(hs, new Map([[hs.id, [{ markerId: 'marker_1', label: 'Target', x: 35, y: 35 }]]]), new Map()).kind, 'correct');
    assert.equal(PolyKitStudyWidgets.gradeExamType(hs, new Map([[hs.id, [{ markerId: 'marker_1', label: 'Target', x: 5, y: 5 }]]]), new Map()).kind, 'wrong');
  }

  const circleRes = parseNewQuizItems([
    {
      id: 'nq-hs-circle',
      entry_type: 'Item',
      points_possible: 1,
      entry: {
        interaction_type_slug: 'hot-spot',
        item_body: '<p>Click the circle</p>',
        interaction_data: { image_url: 'https://canvas.example.edu/images/circle.png' },
        scoring_data: { value: [{ id: 'c1', type: 'oval', coordinates: { x: 0.8, y: 0.7, rx: 0.1, ry: 0.1 } }] },
      },
    },
    {
      id: 'nq-hs-poly',
      entry_type: 'Item',
      points_possible: 1,
      entry: {
        interaction_type_slug: 'hot-spot',
        item_body: '<p>Click the triangle</p>',
        interaction_data: { image_url: 'https://canvas.example.edu/images/tri.png' },
        scoring_data: {
          value: [{
            id: 'p1',
            type: 'polygon',
            coordinates: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.1 }, { x: 0.3, y: 0.6 }],
          }],
        },
      },
    },
  ], { baseUrl: 'https://canvas.example.edu' });
  const circleCard = circleRes.cards[0];
  assert.equal(circleCard.type, 'ddmarker');
  assert.equal(circleCard.dropzones[0].shape, 'circle');
  assert.equal(circleCard.dropzones[0].coords, '80,70;10');
  if (PolyKitStudyWidgets) {
    assert.equal(PolyKitStudyWidgets.gradeExamType(circleCard, new Map([[circleCard.id, [{ markerId: 'marker_1', label: 'Target', x: 80, y: 70 }]]]), new Map()).kind, 'correct');
    assert.equal(PolyKitStudyWidgets.gradeExamType(circleCard, new Map([[circleCard.id, [{ markerId: 'marker_1', label: 'Target', x: 10, y: 10 }]]]), new Map()).kind, 'wrong');
  }

  const polyCard = circleRes.cards[1];
  assert.equal(polyCard.type, 'ddmarker');
  assert.equal(polyCard.dropzones[0].shape, 'polygon');
  assert.equal(polyCard.dropzones[0].coords, '10,10;50,10;30,60');
  if (PolyKitStudyWidgets) {
    assert.equal(PolyKitStudyWidgets.gradeExamType(polyCard, new Map([[polyCard.id, [{ markerId: 'marker_1', label: 'Target', x: 30, y: 25 }]]]), new Map()).kind, 'correct');
    assert.equal(PolyKitStudyWidgets.gradeExamType(polyCard, new Map([[polyCard.id, [{ markerId: 'marker_1', label: 'Target', x: 80, y: 80 }]]]), new Map()).kind, 'wrong');
  }

  const cat = cards.find((c) => c.type === 'canvas:categorization');
  assert.equal(cat.data.categories.length, 2);
  assert.equal(cat.data.distractors.length, 1);
  assert.equal(categorization.gradeCategorization(cat, { d1: 'cat-get', d2: 'cat-get', d3: 'cat-post' }).kind, 'correct');
  assert.equal(categorization.gradeCategorization(cat, { d1: 'cat-get', d2: 'cat-get', d3: 'cat-post', d4: 'cat-post' }).kind, 'wrong');
});

test('HTML sanitizer preserves formatting samples, RTL, tables, proxies images, and strips scripts', { skip: !parse }, () => {
  const sample = [
    '<h2>Rich formatting</h2>',
    '<p dir="rtl">مرحبا بالعالم — نص عربي مع <strong>تنسيق</strong>.</p>',
    '<table><thead><tr><th>Col A</th><th>Col B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    '<p><img src="/interop-diagram.svg" alt="Diagram"></p>',
  ].join('\n');
  const clean = sanitizeCanvasHtml(
    `${sample}<script>alert(1)</script><iframe src="https://player.vimeo.com/video/123" title="Lecture 1"></iframe>`,
    { baseUrl: 'http://localhost:3000', parse }
  );
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.match(clean, /canvas-embed-card/);
  assert.match(clean, /canvas-table-scroll/);
  assert.match(clean, /dir="rtl"/);
  assert.match(clean, /data-canvas-img-src="http:\/\/localhost:3000\/interop-diagram\.svg"/);
});

test('options without words keep their place, so the key still points at the right one', () => {
  const answers = [{ id: 1, html: '<img src="a.png">', weight: 0 }, { id: 2, text: 'Mitosis', weight: 0 }, { id: 3, text: 'Meiosis', weight: 100 }];
  for (const question_type of ['multiple_choice_question', 'multiple_answers_question']) {
    const card = mapClassicQuestion({ id: 1, question_type, question_text: 'Which?', answers });
    assert.deepEqual([card.options, card.correctIndices], [['Option 1', 'Mitosis', 'Meiosis'], [2]]);
  }
});

test('only the blanks of a question are blanks, not every word in brackets', () => {
  const card = mapClassicQuestion({ id: 1, question_type: 'fill_in_multiple_blanks_question', question_text: 'As in [1], water is [liquid].', answers: [{ blank_id: 'liquid', text: 'H2O', weight: 100 }] });
  assert.equal(card.template, 'As in [1], water is {{1}}.');
  assert.deepEqual(card.blanks.map((b) => b.answer), ['H2O']);
});

test('New Quizzes: an order without its key is not marked, and blanks read as blanks', () => {
  const { cards } = parseNewQuizItems([
    { id: '1', entry: { interaction_type_slug: 'ordering', item_body: 'Order', interaction_data: { choices: { a: { item_body: 'One' }, b: { item_body: 'Two' } } } } },
    { id: '2', entry: { interaction_type_slug: 'rich-fill-blank', item_body: 'Water is `5f0c-11`.', interaction_data: { blanks: [{ id: '5f0c-11', answer_type: 'openEntry' }] }, scoring_data: { value: [{ id: '5f0c-11', scoring_data: { value: 'H2O' } }] } } },
  ]);
  assert.equal(cards[0].answerKnown, false);
  assert.equal(cards[1].prompt, 'Water is {{1}}.');
});
