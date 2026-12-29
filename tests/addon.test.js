'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('addon.json manifest satisfies PolyKit 4.4+ requirements and references existing files', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'addon.json'), 'utf8'));
  assert.equal(manifest.id, 'canvas');
  assert.equal(manifest.polykit, '>=4.4.0');
  assert.ok(fs.existsSync(path.join(ROOT, manifest.main)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.mcp)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.logo)));
  for (const s of [...manifest.renderer.scripts, ...manifest.renderer.styles]) {
    assert.ok(fs.existsSync(path.join(ROOT, s)), `Missing renderer asset: ${s}`);
  }
  assert.ok(manifest.shortcuts.length >= 1);
  assert.ok(manifest.notifications.length >= 2);
});

test('MCP module registers strictly read-only Canvas tools', () => {
  const mcp = require('../mcp/index');
  const registered = [];
  const chain = () => new Proxy({}, { get: () => chain });
  const zStub = { string: chain, number: chain };
  mcp.register({
    server: {},
    z: zStub,
    cache: { readJson: () => ({ courses: [{ id: '1', code: 'CS101' }], assignments: [], assessments: [], grades: [], materials: [] }) },
    annotations: { READ_ONLY_ANNOTATIONS: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
    registerTool: (_srv, def) => registered.push(def),
  });
  assert.deepEqual(registered.map((r) => r.name).sort(), [
    'polykit_canvas_assessments',
    'polykit_canvas_assignments',
    'polykit_canvas_courses',
    'polykit_canvas_materials',
  ]);
  for (const tool of registered) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
  }
  const coursesRes = registered.find((r) => r.name === 'polykit_canvas_courses').run({ action: 'list' });
  assert.equal(coursesRes.courses.length, 1);
});

test('all 4 Canvas token guide screenshots exist and are non-empty PNGs', () => {
  const docsDir = path.join(ROOT, 'assets/docs');
  const expected = [
    'canvas-token-step1-account.png',
    'canvas-token-step2-integrations.png',
    'canvas-token-step3-modal.png',
    'canvas-token-step4-copy.png',
  ];
  for (const f of expected) {
    const p = path.join(docsDir, f);
    assert.ok(fs.existsSync(p), `Missing screenshot: ${f}`);
    const buf = fs.readFileSync(p);
    assert.ok(buf.length > 5000, `${f} looks unexpectedly tiny (${buf.length} bytes)`);
    assert.equal(buf[0], 0x89);
    assert.equal(buf[1], 0x50);
  }
});

test('Step 3 Canvas token guide documents required Expiration date/time (max 120 days)', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'renderer/main.js'), 'utf8');
  assert.match(mainSrc, /Expiration date/i);
  assert.match(mainSrc, /Expiration time/i);
  assert.match(mainSrc, /120 days/i);
  assert.doesNotMatch(mainSrc, /optionally set an expiration date/i);
  const connectSrc = fs.readFileSync(path.join(ROOT, 'renderer/features/connectSheet.js'), 'utf8');
  assert.match(connectSrc, /120 days/i);
});

test('listCourseFilesForVault falls back to Module File items and Assignment attachments when Files tab is 403', async () => {
  const { CanvasClient } = require('../main/services/canvasClient');
  const client = new CanvasClient({ store: { get: () => ({ baseUrl: 'https://canvas.example.edu', token: 'tok' }), save() {} } });
  client.getFolders = async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };
  client.getFiles = async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };
  client.getModules = async () => [{ name: 'Week 1', items: [{ type: 'File', content_id: 501 }] }];
  client.getAssignments = async () => [{ attachments: [{ id: 601, filename: 'rubric.pdf', url: 'https://canvas.example.edu/files/601/download', size: 2048, 'content-type': 'application/pdf' }] }];
  client.request = async (p) => {
    if (p === '/api/v1/files/501') {
      return { json: { id: 501, filename: 'slides.pdf', url: 'https://canvas.example.edu/files/501/download', size: 4096, 'content-type': 'application/pdf' } };
    }
    throw new Error(`unexpected ${p}`);
  };
  const sections = await client.listCourseFilesForVault('canvas:42');
  assert.equal(sections.length, 2);
  const allFiles = sections.flatMap((s) => s.modules.flatMap((m) => m.files));
  assert.deepEqual(allFiles.map((f) => f.filename).sort(), ['rubric.pdf', 'slides.pdf']);
});

test('dismissTodo strictly enforces same-origin /api/v1/users/self/todo path (I-6)', async () => {
  const { CanvasClient } = require('../main/services/canvasClient');
  const calls = [];
  const client = new CanvasClient({ store: { get: () => ({ baseUrl: 'https://canvas.example.edu', token: 'tok' }), save() {} } });
  client.request = async (p, opts) => { calls.push({ p, method: opts?.method }); return { json: { ok: true } }; };

  assert.throws(() => client.dismissTodo('https://evil.example.com/api/v1/users/self/todo?x=1'), /outside Canvas self\/todo/i);
  assert.throws(() => client.dismissTodo('https://canvas.example.edu/api/v1/courses/1/assignments/2/submissions'), /outside Canvas self\/todo/i);
  assert.equal(calls.length, 0);

  await client.dismissTodo('/api/v1/users/self/todo/assignment_42?ignore=true');
  assert.deepEqual(calls, [{ p: '/api/v1/users/self/todo/assignment_42?ignore=true', method: 'DELETE' }]);
});

test('CanvasTodoSync defaults OFF, creates mapped tasks without duplicates, marks cleared complete (never deletes), and never submits coursework', async () => {
  require('../renderer/features/todoSync');
  const TodoSync = globalThis.CanvasTodoSync;
  assert.ok(TodoSync);

  const memStorage = new Map();
  const tasks = new Map();
  const invokeCalls = [];
  const api = {
    storage: { get: (k) => memStorage.get(k), set: (k, v) => memStorage.set(k, structuredClone(v)) },
    invoke: async (ch, payload) => { invokeCalls.push({ ch, payload }); return { success: true }; },
    toast() {},
    tasks: {
      read: async (id) => (tasks.has(id) ? structuredClone(tasks.get(id)) : null),
      createAs: async (id, spec) => {
        if (tasks.has(id)) throw Object.assign(new Error('taken'), { code: 'ID_TAKEN' });
        const t = { id, rev: 1, completed: false, ...spec };
        tasks.set(id, t);
        return structuredClone(t);
      },
      update: async (id, patch) => {
        const cur = tasks.get(id);
        const next = { ...cur, ...patch, rev: cur.rev + 1 };
        tasks.set(id, next);
        return structuredClone(next);
      },
      remove: async () => { throw new Error('must never delete synced tasks'); },
      onChange() {},
    },
  };

  let cache = {
    courses: [{ id: '10', code: 'CS101' }],
    todo: [{ type: 'submitting', course_id: 10, assignment: { id: 99, name: 'Lab 1', due_at: '2026-12-25T23:59:00Z' }, html_url: 'https://canvas.example.edu/courses/10/assignments/99', ignore: '/api/v1/users/self/todo/assignment_99' }],
    plannerNotes: [],
  };
  const sync = TodoSync.init({ api, getCache: () => cache, getAuth: () => ({ authenticated: true }) });
  assert.equal(sync.getConfig().enabled, false, 'sync must default OFF');
  const skipped = await sync.reconcile(cache);
  assert.equal(skipped.skipped, true);
  assert.equal(tasks.size, 0);

  // Enable sync and reconcile twice -> only 1 task created.
  memStorage.set('todoSyncConfig', { enabled: true, dismissOnComplete: false, syncPlannerNotes: false });
  const r1 = await sync.reconcile(cache);
  assert.equal(r1.created, 1);
  const r2 = await sync.reconcile(cache);
  assert.equal(r2.created, 0);
  assert.equal(tasks.size, 1);

  // Clear from Canvas -> marks complete, NEVER deletes.
  cache = { ...cache, todo: [] };
  const r3 = await sync.reconcile(cache);
  assert.equal(r3.completed, 1);
  assert.equal(tasks.size, 1);
  assert.equal([...tasks.values()][0].completed, true);
  assert.equal(invokeCalls.length, 0, 'must never call submission or dismiss endpoint when dismissOnComplete is false');
  delete globalThis.CanvasTodoSync;
});

test('Canvas Today widgets register shelf-only (autoAdd: false)', () => {
  require('../renderer/features/todayWidgets');
  const registered = [];
  globalThis.CanvasTodayWidgets.register({
    api: {
      widgets: { register: (spec, opts) => registered.push({ id: spec.id, autoAdd: opts?.autoAdd, category: spec.category }) },
      invoke: async () => ({ success: true, data: [] }),
      toast() {},
    },
    getAuth: () => ({ authenticated: false }),
    getCache: () => ({}),
    setCache() {},
    openConnect() {},
    openCourse() {},
    openMode() {},
    onPlannerChanged() {},
  });
  assert.deepEqual(registered.map((r) => r.id).sort(), ['canvas-grades', 'canvas-inbox', 'canvas-planner']);
  for (const r of registered) {
    assert.equal(r.autoAdd, false);
    assert.equal(r.category, 'coursework');
  }
  delete globalThis.CanvasTodayWidgets;
});

test('a sync lists the files of every course, not only the first twelve', async () => {
  const { registerCoreIpc } = require('../main/ipc/core');
  const handlers = {};
  const written = {};
  const courses = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, course_code: `C${i + 1}` }));
  const known = {
    isAuthenticated: true,
    tokenExpired: false,
    baseUrl: 'https://canvas.example',
    getCourses: async () => courses,
    listCourseFilesForVault: async (id) => [{ name: 'Files', modules: [{ files: [{ id: `f${id}`, filename: `notes-${id}.pdf` }] }] }],
  };
  // Everything else the sync asks Canvas for comes back empty.
  const client = new Proxy(known, { get: (t, k) => (k in t ? t[k] : async () => []) });
  registerCoreIpc({
    api: { ipc: { handle: (name, fn) => { handlers[name] = fn; } }, cache: { writeJson: (f, v) => { written[f] = v; }, readJson: (_f, fb) => fb, deleteFile() {} }, emit() {}, sharedData: { update() {} }, log: { info() {}, warn() {}, error() {} } },
    stateStore: { get: () => ({ baseUrl: 'https://canvas.example', token: 't' }), save() {}, clear() {} },
    client,
    webReview: {},
  });
  const res = await handlers.sync({});
  assert.equal(res.success, true, res.message);
  const cache = written['coursework_cache.json'];
  assert.equal(cache.materials.length, 30);
  assert.equal(cache.materials.at(-1).courseCode, 'C30');
});

test('a sync reads the assignments and quizzes of every course, four courses at a time', async () => {
  const { registerCoreIpc } = require('../main/ipc/core');
  const handlers = {};
  const written = {};
  const courses = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, course_code: `C${i + 1}` }));
  let running = 0;
  let most = 0;
  const known = {
    isAuthenticated: true,
    tokenExpired: false,
    baseUrl: 'https://canvas.example',
    getCourses: async () => courses,
    getAssignments: async (id) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setImmediate(r));
      running -= 1;
      return [{ id: id * 10, name: `Essay ${id}` }];
    },
    getQuizzes: async (id) => [{ id: id * 10, title: `Quiz ${id}` }],
  };
  const client = new Proxy(known, { get: (t, k) => (k in t ? t[k] : async () => []) });
  registerCoreIpc({
    api: { ipc: { handle: (name, fn) => { handlers[name] = fn; } }, cache: { writeJson: (f, v) => { written[f] = v; }, readJson: (_f, fb) => fb, deleteFile() {} }, emit() {}, sharedData: { update() {} }, log: { info() {}, warn() {}, error() {} } },
    stateStore: { get: () => ({ baseUrl: 'https://canvas.example', token: 't' }), save() {}, clear() {} },
    client,
    webReview: {},
  });
  const res = await handlers.sync({});
  assert.equal(res.success, true, res.message);
  const cache = written['coursework_cache.json'];
  assert.equal(cache.assignments.length, 30);
  assert.equal(cache.assessments.length, 30);
  assert.equal(most, 4);
});

test('documents open in the reader when PolyKit has one, and as before when it does not', async () => {
  delete globalThis.CanvasFilesView;
  delete require.cache[require.resolve('../renderer/features/files')];
  require('../renderer/features/files');
  const { readable, openById } = globalThis.CanvasFilesView;
  const file = { id: 9, display_name: 'Week 1.pptx', url: 'https://canvas.example/files/9/download?verifier=x', size: 10, updated_at: '2026-01-02T00:00:00Z', 'content-type': 'application/vnd.ms-powerpoint' };
  const opened = [];
  const api = {
    invoke: async (name, payload) => { assert.equal(name, 'fileInfo'); return { success: true, data: { ...file, id: payload.fileId } }; },
    documents: { canOpen: ({ name }) => /\.(pdf|pptx)$/.test(name), open: async (doc) => { opened.push(doc); return true; } },
  };
  assert.equal(await openById({ api, fileId: 9, courseId: '5' }), true);
  assert.deepEqual(opened, [{ name: 'Week 1.pptx', mimetype: 'application/vnd.ms-powerpoint', fileurl: file.url, courseId: '5', size: 10, timemodified: 1767312000 }]);
  assert.equal(readable(api, { ...file, display_name: 'Marks.xlsx' }, '5'), null);
  assert.equal(readable(api, { ...file, locked_for_user: true }, '5'), null);
  assert.equal(readable({}, file, '5'), null, 'PolyKit before the reader');
  assert.equal(await openById({ api: {}, fileId: 9, courseId: '5' }), false);
  delete globalThis.CanvasFilesView;
});
