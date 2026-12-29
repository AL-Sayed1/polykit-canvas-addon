'use strict';

// Settings and saved files can come from the person's other computer (PolyKit Sync), where another account may be
// signed in, maybe at another school. Nothing of that account may show here, and this one's sign-in keeps working.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mainMod = require('../main/index');

const CACHE = 'coursework_cache.json';
const folder = (dir) => ({
  dir,
  readJson: (f, fb = null) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return fb; } },
  writeJson: (f, v) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(v)); return true; },
  deleteFile: (f) => fs.rmSync(path.join(dir, f), { force: true }),
});

/** Canvas on one computer; `start()` is PolyKit starting there. */
function computer(first = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-canvas-two-'));
  const c = { data: folder(path.join(root, 'addon-data')), cache: folder(path.join(root, 'addon-cache')), settings: {}, secrets: new Map(), ...first };
  c.start = () => {
    const handlers = {};
    let signOut = null;
    mainMod.activate({
      id: 'canvas', dataDir: c.data.dir, data: c.data, cache: c.cache,
      settings: { get: () => structuredClone(c.settings), set: (v) => { c.settings = structuredClone(v); } },
      secrets: { get: (k) => c.secrets.get(k) || '', set: (k, v) => { if (v) c.secrets.set(k, v); else c.secrets.delete(k); }, clear: () => c.secrets.clear() },
      log: { redact() {}, info() {}, warn() {}, error() {} },
      emit() {}, onSignOut: (fn) => { signOut = fn; }, ipc: { handle: (name, fn) => { handlers[name] = fn; } },
      fileSources: { register() {} }, net: { addHeaderRule() {} }, notifier: { addSource() {} }, study: { addImportSource() {} }, capabilities: { provide() {} },
    });
    c.client = mainMod._getState().client;
    c.call = (name, ...args) => handlers[name](...args);
    c.signOut = () => signOut();
    c.signIn = (site, userid) => { mainMod._getState().stateStore.save({ baseUrl: site, token: `token-${userid}`, userInfo: { id: userid, name: `Student ${userid}` } }); c.client.reloadConfig(); };
    return c;
  };
  return c.start();
}
/** What PolyKit Sync does: settings and the data folder of one computer arrive on the other. Sign-ins stay. */
function arrive(from, to) {
  to.settings = structuredClone(from.settings);
  fs.rmSync(to.data.dir, { recursive: true, force: true });
  if (fs.existsSync(from.data.dir)) fs.cpSync(from.data.dir, to.data.dir, { recursive: true });
  return to.start();
}

for (const [where, siteB] of [['one site', 'https://a.example.edu'], ['two sites', 'https://b.example.edu']]) {
  test(`two accounts at ${where}: each computer keeps its own sign-in, courses and grades`, async () => {
    const a = computer();
    a.signIn('https://a.example.edu', 1);
    a.cache.writeJson(CACHE, { grades: ['A of 1'] });
    const b = computer();
    b.signIn(siteB, 2);
    b.cache.writeJson(CACHE, { grades: ['B of 2'] });
    for (let i = 0; i < 2; i += 1) { arrive(a, b); arrive(b, a); }
    a.start();
    const [sa, da] = [await a.call('status'), await a.call('cached')];
    assert.deepEqual([sa.authenticated, sa.baseUrl, sa.userInfo.id, a.client.baseUrl, a.client.token, da.data.grades], [true, 'https://a.example.edu', 1, 'https://a.example.edu', 'token-1', ['A of 1']]);
    b.start();
    const [sb, db] = [await b.call('status'), await b.call('cached')];
    assert.deepEqual([sb.authenticated, sb.baseUrl, sb.userInfo.id, b.client.baseUrl, b.client.token, db.data.grades], [true, siteB, 2, siteB, 'token-2', ['B of 2']]);
    // What travels holds no name, grade or token.
    const travels = JSON.stringify(a.settings) + (fs.existsSync(a.data.dir) ? fs.readdirSync(a.data.dir).join() : '');
    assert.ok(!/Student|token|grades|cache/.test(travels), travels);
    // Signing out on one leaves the other signed in.
    await a.start().signOut();
    arrive(a, b);
    assert.equal((await b.call('status')).userInfo.id, 2);
    mainMod.deactivate();
  });
}

test('a computer that is not signed in shows nothing of the other one, only which site to sign in to', async () => {
  const a = computer();
  a.signIn('https://a.example.edu', 1);
  a.cache.writeJson(CACHE, { grades: ['A of 1'] });
  const b = arrive(a, computer());
  assert.deepEqual([await b.call('status'), (await b.call('cached')).data], [{ success: true, authenticated: false, tokenExpired: false, baseUrl: 'https://a.example.edu', userInfo: null }, {}]);
  mainMod.deactivate();
});

test('coming from 1.2.1: the account and the saved copy move out of what travels, and nobody has to sign in again', async () => {
  const c = computer();
  c.settings = { baseUrl: 'https://a.example.edu', userInfo: { id: 1, name: 'Student 1' }, other: 1 };
  c.secrets.set('token', 'token-1');
  c.secrets.delete('account');
  c.data.writeJson(CACHE, { grades: ['A of 1'] });
  fs.mkdirSync(path.join(c.data.dir, 'dropped-files'));
  c.start();
  const s = await c.call('status');
  assert.deepEqual([s.authenticated, s.userInfo.id, (await c.call('cached')).data.grades], [true, 1, ['A of 1']]);
  assert.deepEqual([c.settings, fs.readdirSync(c.data.dir)], [{ baseUrl: 'https://a.example.edu', other: 1 }, []]);
  mainMod.deactivate();
});

/** Planner notes and tasks on one computer. Tasks and page storage are what Sync keeps alike, so both computers get the same. */
function planner(tasks, storage, auth, plannerNotes) {
  delete globalThis.CanvasTodoSync;
  delete require.cache[require.resolve('../renderer/features/todoSync')];
  require('../renderer/features/todoSync');
  const sync = globalThis.CanvasTodoSync.init({
    getAuth: () => auth, getCache: () => ({ courses: [], todo: [], plannerNotes }),
    api: {
      storage: { get: (k) => storage.get(k), set: (k, v) => storage.set(k, structuredClone(v)) },
      invoke: async () => ({ success: true }), toast() {},
      tasks: {
        list: () => [...tasks.values()],
        read: async (id) => tasks.get(id) || null,
        createAs: async (id, spec) => { if (tasks.has(id)) throw new Error('taken'); tasks.set(id, { id, rev: 1, completed: false, ...spec }); return tasks.get(id); },
        update: async (id, patch) => { Object.assign(tasks.get(id), patch); return tasks.get(id); },
        onChange() {},
      },
    },
  });
  delete globalThis.CanvasTodoSync;
  return sync;
}
const note = (id, title) => ({ id, title, todo_date: '2026-12-25T23:59:00Z' });
const ON = { dismissOnComplete: false, syncPlannerNotes: true };
const who = (id, baseUrl = 'https://a.example.edu') => ({ authenticated: true, baseUrl, userInfo: { id } });

test('one account on two computers: a planner note is one task, also when both add it before they meet', async () => {
  const sets = [new Map(), new Map()];
  for (const tasks of sets) {
    const storage = new Map([['todoSyncConfig', ON]]);
    await planner(tasks, storage, who(1), [note(99, 'Lab 1')]).reconcile();
  }
  assert.deepEqual([...sets[0].keys()], [...sets[1].keys()]);
  // The task arrived before this computer's own list knew of it.
  const storage = new Map([['todoSyncConfig', ON]]);
  await planner(sets[0], storage, who(1), [note(99, 'Lab 1')]).reconcile();
  assert.equal(sets[0].size, 1);
  await planner(sets[0], storage, who(1), []).reconcile();
  assert.equal([...sets[0].values()][0].completed, true, 'and once it is gone from Canvas, it is done');
});

test('two accounts: the notes of one are never ticked off by the other, and items with one number stay apart', async () => {
  const tasks = new Map();
  const storage = new Map([['todoSyncConfig', ON]]);
  await planner(tasks, storage, who(1), [note(99, 'Lab 1')]).reconcile();
  await planner(tasks, storage, who(2), []).reconcile();
  await planner(tasks, storage, who(1, 'https://b.example.edu'), [note(99, 'Essay')]).reconcile();
  await planner(tasks, storage, { authenticated: false }, []).reconcile();
  assert.deepEqual([tasks.size, [...tasks.values()].filter((t) => t.completed).length], [2, 0]);
});

test('coming from 1.2.1: the tasks made then are kept, and another account does not tick them off', async () => {
  const tasks = new Map([['t_1', { id: 't_1', rev: 1, title: 'Lab 1', completed: false }], ['t_2', { id: 't_2', rev: 1, title: 'Lab 2', completed: false }]]);
  const storage = new Map([['todoSyncConfig', ON]]);
  const probe = new Map();
  await planner(probe, storage, who(1), [note(99, 'Lab 1'), note(98, 'Lab 2')]).reconcile();
  const listKey = [...storage.keys()].find((k) => k.startsWith('todoSyncMap:'));
  const [k2, k1] = Object.keys(storage.get(listKey).plannerNotes);
  storage.delete(listKey);
  storage.set('todoSyncMap', { todos: {}, plannerNotes: { [k1]: { taskId: 't_1' }, [k2]: { taskId: 't_2' } } });
  await planner(tasks, storage, who(2), []).reconcile();
  assert.deepEqual([...tasks.values()].map((t) => t.completed), [false, false]);
  const mine = planner(tasks, storage, who(1), [note(99, 'Lab 1'), note(98, 'Lab 2')]);
  await mine.reconcile();
  assert.deepEqual([...tasks.keys()], ['t_1', 't_2']);
  await planner(tasks, storage, who(1), [note(98, 'Lab 2')]).reconcile();
  assert.deepEqual([...tasks.values()].map((t) => t.completed), [true, false]);
});

/** What the page gives PolyKit about whose work it is and how new it is. */
async function providerOf(c) {
  let init = null;
  let given = null;
  const any = () => new Proxy(function f() {}, { get: (_t, k) => (k === 'then' || k === Symbol.iterator ? undefined : any()), apply: () => any() });
  globalThis.PolyKitAddons = { register: (_id, fn) => { init = fn; } };
  const files = require('../addon.json').renderer.scripts.map((f) => path.join(__dirname, '..', f));
  for (const f of files) { delete require.cache[f]; require(f); }
  const api = { invoke: async (ch, ...args) => (ch === 'status' || ch === 'cached' ? c.call(ch, ...args) : { success: false }), coursework: { registerProvider: (d) => { given = d; } }, views: { add: () => ({ querySelector: () => null, querySelectorAll: () => [] }), show() {} }, ui: { sheet: async () => null } };
  await init(new Proxy(api, { get: (t, k) => (k in t ? t[k] : any()) }));
  return given;
}

test('PolyKit is told whose work this is and how new it is, so tasks of two accounts stay apart', async () => {
  const c = computer();
  assert.equal((await providerOf(c)).account(), null);
  c.signIn('https://a.example.edu', 7);
  assert.deepEqual((await providerOf(c)).account(), { site: 'https://a.example.edu', user: 7 });
  let essays = async () => [{ id: 4, name: 'Essay' }];
  const none = async () => [];
  Object.assign(c.client, { getCourses: async () => [{ id: 1, name: 'Course' }], getAssignments: (...a) => essays(...a), getTodo: none, getPlannerNotes: none, getCalendarEvents: none, getConversations: none, getQuizzes: none, getAnnouncements: none, getModules: none, getFolders: none, getFiles: none });
  const newness = async () => Date.parse((await providerOf(c)).syncedAt());
  assert.ok((await c.call('sync')).success);
  const first = await newness();
  assert.ok(Date.now() - first < 5000);
  // Canvas did not answer for the assignments: the kept ones are as old as they were.
  await new Promise((r) => setTimeout(r, 5));
  essays = async () => { throw new Error('no answer'); };
  assert.equal((await c.call('sync')).partial, true);
  assert.equal(await newness(), first);
  mainMod.deactivate();
});
