'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CanvasClient } = require('../main/services/canvasClient');
const { registerCoreIpc, assignmentStatus, markSubmitted } = require('../main/ipc/core');
const { registerAssignmentsIpc } = require('../main/ipc/assignments');
const { registerSocialIpc } = require('../main/ipc/social');

/** This folder's own cheerio, or PolyKit's beside it. */
function loadCheerio() {
  try { return require('cheerio'); } catch { return require(path.resolve(__dirname, '../../polykit/node_modules/cheerio')); }
}

const BASE = 'https://canvas.example.edu';
const store = { get: () => ({ baseUrl: BASE, token: 'tok' }) };
const answer = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const clientWith = (fetchImpl) => new CanvasClient({ store, minSpacingMs: 0, fetchImpl });

function coreIpc(client, saved = {}) {
  const handlers = {};
  const files = { 'coursework_cache.json': saved };
  registerCoreIpc({
    api: {
      ipc: { handle: (name, fn) => { handlers[name] = fn; } },
      cache: { writeJson: (f, v) => { files[f] = v; }, readJson: (f, fb) => files[f] || fb, deleteFile: (f) => { delete files[f]; } },
      emit() {},
    },
    stateStore: { get: () => ({ baseUrl: BASE, token: 't', userInfo: null }), save() {}, clear() {} },
    client,
    webReview: {},
  });
  return { handlers, files };
}

test('a page Canvas keeps from you is not a sign-out; a refused token is', async () => {
  const closed = clientWith(async () => answer({ status: 'unauthorized', errors: [{ message: 'user not authorized to perform that action' }] }, 401));
  await assert.rejects(() => closed.getQuizQuestionsAdmin(1, 2), (err) => err.forbidden === true && !err.tokenExpired);
  assert.equal(closed.tokenExpired, false);
  assert.equal(closed.isAuthenticated, true);

  const refused = clientWith(async () => answer({ errors: [{ message: 'Invalid access token.' }] }, 401, { 'www-authenticate': 'Bearer realm="canvas-lms"' }));
  await assert.rejects(() => refused.getProfile(), (err) => err.tokenExpired === true);
  assert.equal(refused.tokenExpired, true);
});

test('being offline reads as being offline', async () => {
  const client = clientWith(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(() => client.getCourses(), /Could not reach Canvas/);
});

test('requests started together still go out one after another', async () => {
  const at = [];
  const client = new CanvasClient({ store, minSpacingMs: 25, fetchImpl: async () => { at.push(Date.now()); return answer([]); } });
  await Promise.all([client.getTodo(), client.getTodo(), client.getTodo()]);
  assert.ok(at[1] - at[0] >= 15 && at[2] - at[1] >= 15, `gaps: ${at[1] - at[0]}, ${at[2] - at[1]}`);
});

test('a file list that could not be read throws, so PolyKit keeps the offline copies', async () => {
  const offline = clientWith(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(() => offline.listCourseFilesForVault('canvas:7'), /Could not reach Canvas/);
  const hidden = clientWith(async (url) => (/\/(files|folders)/.test(url) ? answer({ status: 'unauthorized' }, 403) : answer([])));
  assert.deepEqual(await hidden.listCourseFilesForVault('canvas:7'), []);
});

test('a sync without the course list fails and leaves the last one alone', async () => {
  const saved = { courses: [{ id: '1' }], assignments: [{ id: 5, courseId: '1' }] };
  const { handlers, files } = coreIpc({ isAuthenticated: true, tokenExpired: false, baseUrl: BASE, getCourses: async () => { throw new Error('Could not reach Canvas.'); } }, saved);
  const res = await handlers.sync({});
  assert.equal(res.success, false);
  assert.equal(files['coursework_cache.json'], saved);
});

test('a part of a sync that fails keeps what was there; a part that is closed is empty', async () => {
  const saved = {
    assignments: [{ id: 5, courseId: '1', title: 'Kept' }, { id: 6, courseId: '2', title: 'Old' }],
    todo: [{ id: 'kept' }],
    materials: [{ id: 'f1', courseId: '1' }],
  };
  const down = async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); };
  const closed = async () => { throw Object.assign(new Error('closed'), { status: 403, forbidden: true }); };
  const client = new Proxy({
    isAuthenticated: true, tokenExpired: false, baseUrl: BASE,
    getCourses: async () => [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }],
    getAssignments: async (id) => (id === 1 ? down() : [{ id: 60, name: 'New' }]),
    getConversations: closed,
    getTodo: down,
    listCourseFilesForVault: down,
  }, { get: (t, k) => (k in t ? t[k] : async () => []) });
  const { handlers, files } = coreIpc(client, saved);
  const res = await handlers.sync({});
  assert.equal(res.success, true, res.message);
  assert.equal(res.partial, true);
  const cache = files['coursework_cache.json'];
  assert.deepEqual(cache.assignments.map((a) => a.title), ['Kept', 'New']);
  assert.deepEqual(cache.todo, [{ id: 'kept' }]);
  assert.deepEqual(cache.materials, [{ id: 'f1', courseId: '1' }]);
  assert.deepEqual(cache.messages, []);
});

test('an assignment is late only when Canvas expects something handed in online', () => {
  const past = '2020-01-01T00:00:00Z';
  assert.equal(assignmentStatus({ due_at: past, submission_types: ['online_upload'] }), 'overdue');
  assert.equal(assignmentStatus({ due_at: past, submission_types: ['on_paper'] }), 'unknown');
  assert.equal(assignmentStatus({ due_at: past, submission_types: ['on_paper'], submission: { missing: true } }), 'overdue');
  assert.equal(assignmentStatus({ due_at: past, submission_types: ['online_upload'], submission: { excused: true } }), 'graded');
  assert.equal(assignmentStatus({ submission_types: ['online_upload'] }), 'pending');
});

test('an upload Canvas does not confirm stops the submission; one it confirms by address is counted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-canvas-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const essay = path.join(dir, 'essay.txt');
  fs.writeFileSync(essay, 'hello');
  const seen = [];
  const make = (confirmed) => clientWith(async (url, init) => {
    seen.push({ url, auth: init.headers?.Authorization || null, body: init.body });
    if (url.endsWith('/submissions/self/files')) return answer({ upload_url: 'https://storage.example.net/up', upload_params: { key: 'k' } });
    if (url.startsWith('https://storage.example.net')) return answer('', 303, { location: `${BASE}/api/v1/files/9/create_success` });
    if (url.endsWith('/create_success')) return answer(confirmed ? { id: 9 } : {});
    return answer({ id: 1, workflow_state: 'submitted' });
  });
  const args = { courseId: 1, assignmentId: 2, submissionType: 'online_upload', filePaths: [essay], confirm: true };

  await assert.rejects(() => make(false).submitAssignment(args), /essay\.txt.*Nothing was submitted/);
  assert.ok(!seen.some((c) => c.url.endsWith('/assignments/2/submissions')), 'nothing was handed in');

  seen.length = 0;
  await make(true).submitAssignment(args);
  assert.equal(seen.find((c) => c.url.startsWith('https://storage')).auth, null, 'the storage host never sees the token');
  assert.deepEqual(JSON.parse(seen.at(-1).body).submission.file_ids, [9]);
  await assert.rejects(() => make(true).submitAssignment({ ...args, submissionType: 'online_text_entry', body: '  ' }), /Write your response/);
});

test('only files picked in the dialog can be submitted', async () => {
  const handlers = {};
  const sent = [];
  registerAssignmentsIpc({
    api: { ipc: { handle: (n, fn) => { handlers[n] = fn; } }, electron: { dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['C:/work/essay.pdf'] }) } } },
    client: { baseUrl: BASE, submitAssignment: async (p) => { sent.push(p.filePaths); return {}; } },
  });
  const args = { submissionType: 'online_upload', confirm: true };
  assert.equal((await handlers.submitAssignment({ ...args, filePaths: ['C:/Users/me/secret.txt'] })).success, false);
  await handlers.pickSubmissionFiles({});
  assert.equal((await handlers.submitAssignment({ ...args, filePaths: ['C:/work/essay.pdf'] })).success, true);
  assert.deepEqual(sent, [['C:/work/essay.pdf']]);
});

test('a dropped file is kept under its own name, can be submitted, and its copy is removed afterwards', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-canvas-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const left = path.join(dataDir, 'dropped-files', 'old.txt');
  fs.mkdirSync(path.dirname(left));
  fs.writeFileSync(left, 'from the last run');
  const handlers = {};
  const sent = [];
  registerAssignmentsIpc({
    api: { cache: { dir: dataDir }, ipc: { handle: (n, fn) => { handlers[n] = fn; } } },
    client: { baseUrl: BASE, submitAssignment: async (p) => { sent.push(fs.readFileSync(p.filePaths[0], 'utf8')); return {}; } },
  });
  assert.equal(fs.existsSync(left), false);
  const { file } = await handlers.addDroppedFile({ name: '../../essay.txt', bytes: new TextEncoder().encode('hello') });
  assert.equal(file.name, 'essay.txt');
  assert.equal(file.size, 5);
  assert.ok(file.path.startsWith(path.join(dataDir, 'dropped-files') + path.sep));
  assert.equal((await handlers.addDroppedFile({ name: 'a.txt', bytes: 'C:/secret.txt' })).success, false, 'only bytes, never a path');
  assert.equal((await handlers.submitAssignment({ submissionType: 'online_upload', confirm: true, filePaths: [file.path] })).success, true);
  assert.deepEqual(sent, ['hello']);
  assert.equal(fs.existsSync(file.path), false);
});

test('work Canvas accepted is never told as failed, and a copy that cannot be removed does not stop the addon', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-canvas-'));
  const realRm = fs.rmSync;
  t.after(() => { fs.rmSync = realRm; realRm(dataDir, { recursive: true, force: true }); });
  fs.rmSync = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
  const handlers = {};
  registerAssignmentsIpc({
    api: { cache: { dir: dataDir }, ipc: { handle: (n, fn) => { handlers[n] = fn; } } },
    client: { baseUrl: BASE, submitAssignment: async () => ({ id: 1 }) },
    onSubmitted: () => { throw new Error('the saved copy could not be written'); },
  });
  const { file } = await handlers.addDroppedFile({ name: 'essay.txt', bytes: new TextEncoder().encode('hello') });
  assert.deepEqual(await handlers.submitAssignment({ submissionType: 'online_upload', confirm: true, filePaths: [file.path] }), { success: true, data: { id: 1 } });
});

test('a graded quiz is announced whichever Canvas alert is on, and only once with both', async () => {
  const now = Math.floor(Date.now() / 1000);
  const cache = {
    assignments: [{ id: 5, title: 'Essay', courseCode: 'BIO', dueAt: now + 3600, status: 'pending' }, { id: 6, title: 'Quiz 1', courseCode: 'BIO', dueAt: now + 3600, status: 'pending' }],
    assessments: [{ id: 90, assignment_id: 6, title: 'Quiz 1', courseCode: 'BIO', closeAt: now + 3600, status: 'pending' }, { id: 91, title: 'Practice', courseCode: 'BIO', closeAt: now + 3600, status: 'unknown' }],
  };
  const sources = {};
  const any = () => new Proxy(function anything() {}, { get: (_, k) => (k === 'then' ? undefined : any()), apply: () => undefined });
  const addon = require('../main/index.js');
  addon.activate(new Proxy({
    dataDir: '',
    settings: { get: () => ({ baseUrl: BASE }), set() {} },
    secrets: { get: () => 'tok', set() {} },
    cache: { readJson: () => cache, writeJson() {}, deleteFile() {} },
    data: { readJson: () => null, writeJson() {}, deleteFile() {} },
    notifier: { addSource: (s) => { sources[s.id] = s; } },
  }, { get: (o, k) => (k in o ? o[k] : any()) }));
  const ask = { nowSec: now, thresholdsHours: [2, 24] };
  const assignments = await sources.assignments.check(ask);
  const quizzes = await sources.quizzes.check(ask);
  assert.deepEqual(assignments.map((a) => a.key), ['canvas:assign:5:2', 'canvas:quiz:90:2']);
  assert.deepEqual(quizzes.map((a) => a.key), ['canvas:quiz:90:2', 'canvas:quiz:91:2']);
  assert.deepEqual(assignments[1], quizzes[0], 'the same alert, which PolyKit sends once');
  addon.deactivate();
});

test('one closed course does not empty the calendar', async () => {
  const asked = [];
  const client = clientWith(async (url) => {
    const ids = [...new URL(url).searchParams.getAll('context_codes[]')].map((c) => c.replace('course_', ''));
    asked.push(ids.join());
    if (ids.includes('2')) return answer({ errors: [{ message: 'not allowed' }] }, 403);
    return answer(ids.length ? ids.map((id) => ({ id: `event-${id}` })) : [{ id: 'mine' }]);
  });
  assert.deepEqual((await client.getCalendarEvents([1, 2, 3])).map((e) => e.id), ['mine', 'event-1', 'event-3']);
  assert.deepEqual(asked, ['', '1,2,3', '1', '2', '3']);
  const down = clientWith(async (url) => (String(url).includes('context_codes') ? answer({}, 500) : answer([])));
  await assert.rejects(() => down.getCalendarEvents([1, 2]), 'a server error is still an error');
});

test('discussion replies arrive cleaned, in reading order, with their authors', async () => {
  const cheerio = loadCheerio();
  const handlers = {};
  registerSocialIpc({
    api: { ipc: { handle: (n, fn) => { handlers[n] = fn; } }, html: { parse: (h) => cheerio.load(h) } },
    client: {
      baseUrl: BASE,
      getDiscussionView: async () => ({
        participants: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Lin' }],
        view: [{ id: 10, user_id: 1, message: '<p>Hi<img src=x onerror=alert(1)></p><script>bad()</script>', replies: [{ id: 11, user_id: 2, message: 'Hello' }] }, { id: 12, deleted: true }],
      }),
    },
  });
  const { data } = await handlers.discussionView({ courseId: 1, topicId: 2 });
  assert.deepEqual(data.entries.map((e) => [e.author, e.depth]), [['Ada', 0], ['Lin', 1]]);
  assert.doesNotMatch(data.entries[0].html, /onerror|script/);
});

test('the projected grade follows group weights and drop rules', () => {
  globalThis.CanvasUi = globalThis.CanvasUi || {};
  require('../renderer/features/grades');
  const { projectGrade } = globalThis.CanvasGradesView;
  const a = (id, score, points) => ({ id, points_possible: points, submission: { score } });
  const groups = [
    { group_weight: 20, assignments: [a(1, 10, 10), a(2, 0, 10)] },
    { group_weight: 80, assignments: [a(3, 50, 100)] },
  ];
  assert.equal(Math.round(projectGrade(groups).percent), 50);
  assert.equal(Math.round(projectGrade(groups, { weighted: true }).percent), 50);
  groups[0].rules = { drop_lowest: 1 };
  assert.equal(Math.round(projectGrade(groups, { weighted: true }).percent), 60);
  assert.equal(projectGrade([{ group_weight: 100, assignments: [a(1, null, 10)] }], { weighted: true }), null, 'nothing graded yet');
  // Weights above 100% are extra credit: 90 × 1.0 + 10 of 10 more is 100%, not 90.9%.
  assert.equal(Math.round(projectGrade([{ group_weight: 100, assignments: [a(1, 90, 100)] }, { group_weight: 10, assignments: [a(2, 10, 10)] }], { weighted: true }).percent), 100);
  assert.equal(Math.round(projectGrade([{ group_weight: 40, assignments: [a(1, 90, 100)] }], { weighted: true }).percent), 90, 'below 100% it scales up');
  // The most harmful score is dropped, not the one with fewest points: 1/2 stays, 40/100 goes.
  assert.equal(Math.round(projectGrade([{ rules: { drop_lowest: 1 }, assignments: [a(1, 1, 2), a(2, 40, 100), a(3, 9, 10)] }]).percent), 83);
});

test('dates read the way people say them, and a picked day ends in the local time zone', () => {
  delete globalThis.CanvasUi;
  delete require.cache[require.resolve('../renderer/features/ui')];
  require('../renderer/features/ui');
  const { day, endOfDay } = globalThis.CanvasUi;
  const now = new Date(2026, 11, 26, 10, 0);
  assert.equal(day(new Date(2026, 11, 26, 23, 59).toISOString(), now), 'Today');
  assert.equal(day(new Date(2026, 11, 27, 0, 1).toISOString(), now), 'Tomorrow');
  assert.equal(day('', now), '');
  const end = new Date(endOfDay('2026-12-30'));
  assert.deepEqual([end.getDate(), end.getHours(), end.getMinutes()], [30, 23, 59]);
  assert.equal(endOfDay('soon'), '');
});

test('an opened assignment brings the teacher comments and a clean copy of what was handed in', async () => {
  const handlers = {};
  registerAssignmentsIpc({
    api: { ipc: { handle: (name, fn) => { handlers[name] = fn; } }, html: { parse: (h) => loadCheerio().load(h) } },
    client: {
      baseUrl: 'https://canvas.example.edu',
      getAssignmentSubmission: async () => ({
        body: '<p>Mine</p><script>bad()</script>',
        url: 'javascript:bad()',
        attachments: [{ display_name: 'lab.pdf' }],
        submission_comments: [{ author: { display_name: 'Ada' }, created_at: '2026-12-20T10:00:00Z', comment: 'Clear <3' }, { comment: '' }],
      }),
    },
  });
  const res = await handlers.assignmentDetail({ courseId: 1, assignmentId: 2 });
  assert.equal(res.success, true);
  assert.deepEqual(res.data.comments, [{ author: 'Ada', at: '2026-12-20T10:00:00Z', text: 'Clear <3' }]);
  assert.deepEqual(res.data.files, ['lab.pdf']);
  assert.equal(res.data.url, '');
  assert.doesNotMatch(res.data.bodyHtml, /script|bad/);
});

test('work handed in from PolyKit stops being due at once', () => {
  const files = { 'coursework_cache.json': { assignments: [{ id: 5, status: 'pending', submission: { missing: true } }, { id: 6, status: 'pending' }], todo: [{ assignment: { id: 5 } }, { assignment: { id: 6 } }] } };
  const sent = [];
  const api = { cache: { readJson: (f) => files[f], writeJson: (f, v) => { files[f] = v; } }, emit: (name, v) => sent.push([name, v]) };
  markSubmitted(api, '5', { workflow_state: 'submitted', attempt: 1 });
  const cache = files['coursework_cache.json'];
  assert.deepEqual(cache.assignments.map((a) => a.status), ['submitted', 'pending']);
  assert.deepEqual(cache.assignments[0].submission, { missing: false, workflow_state: 'submitted', attempt: 1 });
  assert.deepEqual(cache.todo.map((t) => t.assignment.id), [6]);
  assert.equal(sent[0][0], 'coursework-updated');
  markSubmitted(api, '99', {});
  assert.equal(sent.length, 1);
});

test('replies Canvas lists beside the thread are put in their place, with your own name', async () => {
  const handlers = {};
  registerSocialIpc({
    api: { ipc: { handle: (n, fn) => { handlers[n] = fn; } }, html: { parse: (h) => loadCheerio().load(h) } },
    stateStore: { get: () => ({ userInfo: { id: 3, name: 'Demo Student' } }) },
    client: {
      baseUrl: BASE,
      getDiscussionView: async () => ({
        participants: [{ id: 2, display_name: 'Ada' }],
        view: [{ id: 1, user_id: 2, message: 'First', replies: [{ id: 2, user_id: 2, message: 'Old text' }] }],
        new_entries: [{ id: 2, user_id: 2, message: 'Edited' }, { id: 3, user_id: 3, message: 'Mine' }, { id: 4, user_id: 3, parent_id: 1, message: 'Nested' }],
      }),
    },
  });
  const { data } = await handlers.discussionView({ courseId: 1, topicId: 1 });
  assert.deepEqual(data.entries.map((e) => [e.id, e.depth, e.author, e.html]), [
    ['1', 0, 'Ada', 'First'], ['2', 1, 'Ada', 'Edited'], ['4', 1, 'Demo Student', 'Nested'], ['3', 0, 'Demo Student', 'Mine'],
  ]);
});

test('announcement text is plain words, with written-out characters read once', () => {
  const { stripHtml } = require('../main/services/canvasHtmlSanitizer');
  assert.equal(stripHtml('<p>Room&nbsp;B12 &amp; lab</p><p>It&#39;s &ldquo;open&rdquo; &#8211; see you</p>'), 'Room B12 & lab It\'s \u201copen\u201d \u2013 see you');
  assert.equal(stripHtml('Write &amp;lt;b&amp;gt; and &#0; &unknown;'), 'Write &lt;b&gt; and &#0; &unknown;');
});

test('drawing the Inbox card never asks Canvas, so an empty inbox cannot redraw Today for ever', async (t) => {
  require('../renderer/features/todayWidgets');
  t.after(() => { delete globalThis.CanvasTodayWidgets; });
  const parts = {};
  const part = () => ({ innerHTML: '', textContent: '', classList: { add() {}, remove() {} } });
  const clicks = [];
  const card = { querySelector: (sel) => (parts[sel] ||= part()), addEventListener: (type, fn) => { if (type === 'click') clicks.push(fn); } };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  let spec = null;
  let asked = 0;
  let redraws = 0;
  let cache = { messages: [] };
  const w = { root: card };
  globalThis.CanvasTodayWidgets.register({
    api: { widgets: { register: (s) => { if (s.id === 'canvas-inbox') spec = s; } }, invoke: async () => { asked += 1; return { success: true, data: [] }; }, toast() {} },
    getAuth: () => ({ authenticated: true }),
    getCache: () => cache,
    setCache: (patch) => { cache = { ...cache, ...patch }; redraws += 1; if (redraws < 20) spec.update(null, w); }, // as Today does
    openConnect() {}, openCourse() {}, openMode() {}, onPlannerChanged() {},
  });
  spec.mount(card, w);
  spec.update(null, w);
  for (let i = 0; i < 30; i += 1) await settle();
  assert.deepEqual([asked, redraws], [0, 0]);
  assert.match(parts['[data-ci-body]'].innerHTML, /No conversations/);

  // Refresh asks once.
  clicks[0]({ target: { closest: (sel) => (sel === '[data-ci="refresh"]' ? {} : null) } });
  for (let i = 0; i < 30; i += 1) await settle();
  assert.deepEqual([asked, redraws], [1, 1]);
});
