// Canvas and PolyKit's Tasks. Assignments and quizzes are in Tasks by themselves (the coursework provider in main.js), so
// nothing is copied. Two things can be switched on: work ticked off in Tasks leaves the Canvas To-Do list too, and personal
// planner notes and tasks follow each other.
// Invariant I-6: ticking a task off NEVER submits or changes coursework. A planner note that is gone from Canvas finishes
// its task, it never deletes it.
(function attachCanvasTodoSync(pkRoot) {
  'use strict';

  const CONFIG_KEY = 'todoSyncConfig';
  const MAP_KEY = 'todoSyncMap';
  /** 53 bits of a text, as letters and digits (cyrb53). */
  function shortHash(text) {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
  const DEFAULT_CONFIG = Object.freeze({ dismissOnComplete: false, syncPlannerNotes: false });
  const UNDO_MS = 12000; // a tick can be taken back this long before Canvas hears of it

  const pad2 = (n) => String(n).padStart(2, '0');
  const toDateAndTime = (iso) => {
    if (!iso) return { dueDate: '', dueTime: '' };
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { dueDate: '', dueTime: '' };
    return {
      dueDate: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
      dueTime: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
    };
  };

  /** The assignment or quiz a Canvas To-Do item is about, as PolyKit's tasks name it: { kind, id }, or null. */
  function workOf(item, assessments = []) {
    const graded = item?.assignment?.id && assessments.find((q) => String(q.assignment_id || '') === String(item.assignment.id));
    const quiz = item?.quiz?.id || item?.assignment?.quiz_id || graded?.id;
    if (quiz) return { kind: 'assessments', id: String(quiz) };
    return item?.assignment?.id ? { kind: 'assignments', id: String(item.assignment.id) } : null;
  }

  function courseCodeFor(item, courses = []) {
    const cid = String(item?.course_id || item?.assignment?.course_id || item?.quiz?.course_id || '');
    if (cid) {
      const match = courses.find((c) => String(c.id) === cid);
      if (match?.code) return String(match.code).trim().toUpperCase();
    }
    const raw = String(item?.context_name || '').trim();
    if (!raw) return 'CANVAS';
    return raw.split(/[\s—:-]+/)[0].slice(0, 12).toUpperCase() || 'CANVAS';
  }

  function plannerNoteSpec(note, courses) {
    const noteId = String(note?.id || '').trim();
    const title = String(note?.title || 'Canvas Planner Note').trim();
    const courseCode = note?.course_id ? courseCodeFor({ course_id: note.course_id }, courses) : 'CANVAS';
    const { dueDate, dueTime } = toDateAndTime(note?.todo_date || '');
    const details = String(note?.details || '').trim();
    const notes = details ? `[Canvas Planner]\n${details}` : '[Canvas Planner]';
    return { noteId, title, courseCode, dueDate, dueTime, details, notes };
  }

  function readStorage(api, key, fallback) {
    try {
      const val = api.storage?.get?.(key);
      return val === undefined || val === null ? fallback : val;
    } catch {
      return fallback;
    }
  }

  function writeStorage(api, key, value) {
    try {
      api.storage?.set?.(key, value);
    } catch {
      /* storage unavailable */
    }
  }

  function init({ api, getCache, getAuth, onCleared = () => {}, wait = UNDO_MS }) {
    let reconciling = false;
    let lastStatus = '';
    let settingsCard = null;
    let clearing = null;

    /** Up to 1.2.1 one switch (`enabled`) copied the To-Do list and the other two depended on it. */
    const getConfig = () => {
      const { enabled, dismissOnComplete, syncPlannerNotes } = readStorage(api, CONFIG_KEY, {}) || {};
      const on = enabled !== false;
      return { dismissOnComplete: on && Boolean(dismissOnComplete), syncPlannerNotes: on && Boolean(syncPlannerNotes) };
    };
    const saveConfig = (next) => {
      const cfg = { ...DEFAULT_CONFIG, ...next };
      writeStorage(api, CONFIG_KEY, cfg);
      updateControls();
      return cfg;
    };
    // Tasks and this list may come from the person's other computer. Each Canvas account has a list of its own, so the
    // items of another account are never taken for cleared, and the same item has the same task id on both computers.
    const account = () => { const { baseUrl = '', userInfo } = getAuth() || {}; return shortHash(`${baseUrl}|${userInfo?.id ?? ''}`); };
    const mapKey = () => `${MAP_KEY}:${account()}`;
    const createOnce = async (key, spec) => {
      const id = `canvas_${account()}_${shortHash(key)}`;
      try {
        return await api.tasks.createAs(id, spec);
      } catch {
        // Here already: it came from the other computer.
        return api.tasks.read(id).catch(() => null);
      }
    };
    const getMap = () => {
      const raw = readStorage(api, mapKey(), null);
      return {
        dismissed: Array.isArray(raw?.dismissed) ? [...raw.dismissed] : [],
        plannerNotes: raw && typeof raw.plannerNotes === 'object' && raw.plannerNotes ? { ...raw.plannerNotes } : {},
      };
    };
    const saveMap = (map) => writeStorage(api, mapKey(), map);
    /** Up to 1.2.1 there was one list, and it doesn't say whose. An account takes from it only what Canvas lists for it. */
    const fromOldList = (key) => (readStorage(api, mapKey(), null) ? undefined : readStorage(api, MAP_KEY, null)?.plannerNotes?.[key]);

    const setStatus = (msg) => {
      lastStatus = msg;
      const el = settingsCard?.querySelector('#canvas-todo-sync-status');
      if (el) el.textContent = msg;
    };

    const updateControls = () => {
      if (!settingsCard) return;
      const cfg = getConfig();
      settingsCard.querySelector('#canvas-sync-todos-dismiss').checked = cfg.dismissOnComplete;
      settingsCard.querySelector('#canvas-sync-planner-notes').checked = cfg.syncPlannerNotes;
      settingsCard.querySelector('#canvas-sync-todos-now').disabled = !(cfg.dismissOnComplete || cfg.syncPlannerNotes) || !getAuth()?.authenticated;
    };

    /** Takes work that is ticked off in Tasks, and not handed in, off the Canvas To-Do list. → how many */
    const clearDone = async (cache) => {
      const done = new Set(api.tasks.list().filter((t) => t.completed && t.coursework?.provider === 'canvas').map((t) => `${t.coursework.kind}:${t.coursework.id}`));
      const map = getMap();
      let cleared = 0;
      for (const item of Array.isArray(cache.todo) ? cache.todo : []) {
        const work = workOf(item, cache.assessments || []);
        if (!work || !item.ignore || !done.has(`${work.kind}:${work.id}`) || map.dismissed.includes(item.ignore)) continue;
        const res = await api.invoke('dismissTodo', { ignoreUrl: item.ignore }).catch(() => null);
        if (!res?.success) continue;
        map.dismissed = [item.ignore, ...map.dismissed].slice(0, 200);
        cleared += 1;
      }
      if (cleared) {
        cache.todo = cache.todo.filter((item) => !map.dismissed.includes(item.ignore));
        saveMap(map);
        onCleared();
        api.toast(cleared === 1 ? 'Cleared from your Canvas To-Do list. Nothing was submitted.' : `Cleared ${cleared} from your Canvas To-Do list. Nothing was submitted.`);
      }
      return cleared;
    };

    const reconcile = async (cacheInput = null) => {
      const cfg = getConfig();
      if (!cfg.dismissOnComplete && !cfg.syncPlannerNotes) return { skipped: true, created: 0, updated: 0, completed: 0, cleared: 0 };
      if (reconciling) return { skipped: true, busy: true };
      reconciling = true;
      let created = 0;
      let updated = 0;
      let completed = 0;
      let cleared = 0;
      try {
        const cache = cacheInput || getCache() || {};
        const courses = Array.isArray(cache.courses) ? cache.courses : [];
        const plannerNotes = Array.isArray(cache.plannerNotes) ? cache.plannerNotes : [];
        if (cfg.dismissOnComplete) cleared = await clearDone(cache);

        // Personal planner notes, both ways.
        const map = getMap();
        if (cfg.syncPlannerNotes) {
          const seenNoteIds = new Set();
          for (const note of plannerNotes) {
            if (!note?.id || note.workflow_state === 'deleted') continue;
            const spec = plannerNoteSpec(note, courses);
            seenNoteIds.add(spec.noteId);
            const entry = map.plannerNotes[spec.noteId] || (map.plannerNotes[spec.noteId] = fromOldList(spec.noteId));
            if (entry?.taskId) {
              const existing = await api.tasks.read(entry.taskId).catch(() => null);
              if (existing) {
                const patch = {};
                if (existing.title !== spec.title) patch.title = spec.title;
                if (existing.dueDate !== spec.dueDate) patch.dueDate = spec.dueDate;
                if (existing.courseCode !== spec.courseCode) patch.courseCode = spec.courseCode;
                if (existing.notes !== spec.notes) patch.notes = spec.notes;
                if (Object.keys(patch).length) {
                  await api.tasks.update(existing.id, patch, { expectedRevision: existing.rev || 0 }).catch(() => null);
                  updated += 1;
                }
                entry.title = spec.title;
                entry.dueDate = spec.dueDate;
                entry.details = spec.details;
                continue;
              }
            }
            const createdTask = await createOnce(`note:${spec.noteId}`, {
              title: spec.title,
              courseCode: spec.courseCode,
              dueDate: spec.dueDate,
              dueTime: spec.dueTime,
              notes: spec.notes,
              ext: { kind: 'planner_note', plannerNoteId: spec.noteId },
            });
            if (createdTask?.id) {
              map.plannerNotes[spec.noteId] = {
                taskId: createdTask.id,
                title: spec.title,
                dueDate: spec.dueDate,
                details: spec.details,
              };
              created += 1;
            }
          }
          for (const [noteId, entry] of Object.entries(map.plannerNotes)) {
            if (seenNoteIds.has(noteId) || !entry?.taskId) continue;
            const existing = await api.tasks.read(entry.taskId).catch(() => null);
            if (existing && !existing.completed) {
              await api.tasks.update(existing.id, { completed: true }, { expectedRevision: existing.rev || 0 }).catch(() => null);
              completed += 1;
            }
          }
        }

        saveMap(map);
        const said = [[created, 'added'], [updated, 'updated'], [completed, 'finished'], [cleared, 'cleared from Canvas']].filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
        setStatus(said.length ? `Done: ${said.join(', ')}.` : 'Everything is up to date.');
        return { skipped: false, created, updated, completed, cleared };
      } finally {
        reconciling = false;
      }
    };

    // React to PolyKit task changes (never submits coursework; I-6).
    const handleTaskChange = async (record) => {
      if (!record || record.origin === 'addon:canvas' || !['created', 'updated'].includes(record.kind)) return;
      const cfg = getConfig();
      if (cfg.dismissOnComplete) {
        const task = await api.tasks.read(record.id).catch(() => null);
        if (task?.completed && task.coursework?.provider === 'canvas') {
          clearTimeout(clearing);
          clearing = setTimeout(() => clearDone(getCache() || {}), wait);
          return;
        }
      }
      if (record.kind !== 'updated') return;
      const map = getMap();

      if (!cfg.syncPlannerNotes) return;
      const notePair = Object.entries(map.plannerNotes).find(([, e]) => e?.taskId === record.id);
      if (!notePair) return;
      const [noteId, entry] = notePair;
      const task = await api.tasks.read(record.id).catch(() => null);
      if (!task) return;
      const cleanDetails = String(task.notes || '').replace(/^\[Canvas Planner\]\s*/i, '').trim();
      const patch = {};
      if (task.title && task.title !== entry.title) patch.title = task.title;
      if ((task.dueDate || '') !== (entry.dueDate || '')) patch.todo_date = pkRoot.CanvasUi.endOfDay(task.dueDate) || null;
      if (cleanDetails !== (entry.details || '')) patch.details = cleanDetails;
      if (Object.keys(patch).length) {
        const res = await api.invoke('updatePlannerNote', { id: noteId, ...patch }).catch(() => null);
        if (res?.success) {
          if (patch.title !== undefined) entry.title = patch.title;
          if (patch.todo_date !== undefined) entry.dueDate = task.dueDate || '';
          if (patch.details !== undefined) entry.details = cleanDetails;
          saveMap(map);
        }
      }
      await api.invoke('setPlannerNoteComplete', { noteId, markedComplete: Boolean(task.completed) }).catch(() => null);
    };

    if (api.tasks?.onChange) {
      api.tasks.onChange(handleTaskChange);
    }

    // Settings card in Settings -> Addons.
    if (api.settings?.addSection) {
      settingsCard = api.settings.addSection({
        title: 'Canvas and Tasks',
        section: 'addons',
        html: `
          <div class="canvas-sync-settings">
            <p class="canvas-sync-desc">Your Canvas assignments and quizzes are in Tasks and the Calendar by themselves.</p>
            <label class="canvas-sync-option">
              <input type="checkbox" id="canvas-sync-todos-dismiss" />
              <span>
                <strong>Clear what I tick off from my Canvas To-Do list</strong>
                <span class="canvas-sync-desc">It only leaves the list on Canvas. Nothing is submitted.</span>
              </span>
            </label>
            <label class="canvas-sync-option">
              <input type="checkbox" id="canvas-sync-planner-notes" />
              <span>
                <strong>Keep my Canvas planner notes and Tasks the same</strong>
                <span class="canvas-sync-desc">Your Canvas planner notes become tasks, and changes you make to those tasks go back to Canvas.</span>
              </span>
            </label>
            <div class="canvas-sync-actions">
              <button type="button" class="btn btn-sm" id="canvas-sync-todos-now">Sync Now</button>
              <span class="pk-muted-text" id="canvas-todo-sync-status">${lastStatus}</span>
            </div>
          </div>`,
      });
      for (const [id, key] of [['#canvas-sync-todos-dismiss', 'dismissOnComplete'], ['#canvas-sync-planner-notes', 'syncPlannerNotes']]) {
        settingsCard.querySelector(id).addEventListener('change', async (e) => {
          saveConfig({ ...getConfig(), [key]: e.target.checked });
          if (e.target.checked) await reconcile();
        });
      }
      settingsCard.querySelector('#canvas-sync-todos-now')?.addEventListener('click', async () => {
        setStatus('Syncing…');
        await reconcile();
      });
      updateControls();
    }

    return {
      reconcile,
      getConfig,
      getMap,
      handleTaskChange,
    };
  }

  pkRoot.CanvasTodoSync = { init, workOf, plannerNoteSpec };
})(typeof window !== 'undefined' ? window : globalThis);
