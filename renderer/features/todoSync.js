// Opt-in Canvas To-Do & Planner Notes <-> PolyKit Tasks sync.
// Invariant I-6: checking off a task in PolyKit NEVER submits or mutates coursework.
// Only optional To-Do dismissal (ignore endpoint) and personal Planner Notes sync back to Canvas.
// Cleared Canvas items are marked complete in PolyKit — NEVER deleted — so linked notes/decks stay intact.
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
  const DEFAULT_CONFIG = Object.freeze({
    enabled: false,
    dismissOnComplete: false,
    syncPlannerNotes: false,
  });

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

  function todoKeyOf(item) {
    const type = String(item?.type || 'item');
    const id = item?.assignment?.id || item?.quiz?.id || item?.context_name || '';
    const ref = item?.html_url || item?.ignore || '';
    return `todo:${type}:${id}:${ref}`;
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

  function todoSpec(item, courses) {
    const key = todoKeyOf(item);
    const title = String(item?.assignment?.name || item?.quiz?.title || item?.title || 'Canvas item').trim();
    const courseCode = courseCodeFor(item, courses);
    const dueIso = item?.assignment?.due_at || item?.quiz?.due_at || item?.due_at || '';
    const { dueDate, dueTime } = toDateAndTime(dueIso);
    const url = String(item?.html_url || '').trim();
    const ignoreUrl = String(item?.ignore || '').trim();
    const notes = [`[Canvas To-Do] ${courseCode}`, url].filter(Boolean).join('\n');
    return {
      key,
      title,
      courseCode,
      dueDate,
      dueTime,
      notes,
      ignoreUrl,
      assignmentId: item?.assignment?.id || null,
      isExam: item?.type === 'quiz' || Boolean(item?.quiz),
    };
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

  function init({ api, getCache, getAuth }) {
    let reconciling = false;
    let lastStatus = '';
    let settingsCard = null;

    const getConfig = () => ({ ...DEFAULT_CONFIG, ...(readStorage(api, CONFIG_KEY, {}) || {}) });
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
        todos: raw && typeof raw.todos === 'object' && raw.todos ? { ...raw.todos } : {},
        plannerNotes: raw && typeof raw.plannerNotes === 'object' && raw.plannerNotes ? { ...raw.plannerNotes } : {},
      };
    };
    const saveMap = (map) => writeStorage(api, mapKey(), map);
    /** Up to 1.2.1 there was one list, and it doesn't say whose. An account takes from it only what Canvas lists for it. */
    const fromOldList = (part, key) => (readStorage(api, mapKey(), null) ? undefined : readStorage(api, MAP_KEY, null)?.[part]?.[key]);

    const setStatus = (msg) => {
      lastStatus = msg;
      const el = settingsCard?.querySelector('#canvas-todo-sync-status');
      if (el) el.textContent = msg;
    };

    const updateControls = () => {
      if (!settingsCard) return;
      const cfg = getConfig();
      const enabledEl = settingsCard.querySelector('#canvas-sync-todos-enabled');
      const dismissEl = settingsCard.querySelector('#canvas-sync-todos-dismiss');
      const notesEl = settingsCard.querySelector('#canvas-sync-planner-notes');
      const syncBtn = settingsCard.querySelector('#canvas-sync-todos-now');
      if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
      if (dismissEl) {
        dismissEl.checked = Boolean(cfg.dismissOnComplete);
        dismissEl.disabled = !cfg.enabled;
      }
      if (notesEl) {
        notesEl.checked = Boolean(cfg.syncPlannerNotes);
        notesEl.disabled = !cfg.enabled;
      }
      if (syncBtn) syncBtn.disabled = !cfg.enabled || !getAuth()?.authenticated;
    };

    const reconcile = async (cacheInput = null) => {
      const cfg = getConfig();
      if (!cfg.enabled || !api.tasks?.createAs || !api.tasks?.read || !api.tasks?.update) {
        return { skipped: true, created: 0, updated: 0, completed: 0 };
      }
      if (reconciling) return { skipped: true, busy: true };
      reconciling = true;
      let created = 0;
      let updated = 0;
      let completed = 0;
      try {
        const cache = cacheInput || getCache() || {};
        const courses = Array.isArray(cache.courses) ? cache.courses : [];
        const todos = Array.isArray(cache.todo) ? cache.todo : [];
        const plannerNotes = Array.isArray(cache.plannerNotes) ? cache.plannerNotes : [];
        const map = getMap();

        // 1. Sync Canvas To-Dos (one-way Canvas -> PolyKit for coursework status).
        const seenTodoKeys = new Set();
        for (const item of todos) {
          const spec = todoSpec(item, courses);
          seenTodoKeys.add(spec.key);
          const entry = map.todos[spec.key] || (map.todos[spec.key] = fromOldList('todos', spec.key));
          if (entry?.taskId) {
            const existing = await api.tasks.read(entry.taskId).catch(() => null);
            if (existing) {
              const patch = {};
              if (existing.title !== spec.title) patch.title = spec.title;
              if (spec.dueDate && existing.dueDate !== spec.dueDate) patch.dueDate = spec.dueDate;
              if (spec.dueTime && existing.dueTime !== spec.dueTime) patch.dueTime = spec.dueTime;
              if (existing.courseCode !== spec.courseCode) patch.courseCode = spec.courseCode;
              if (Object.keys(patch).length) {
                await api.tasks.update(existing.id, patch, { expectedRevision: existing.rev || 0 }).catch(() => null);
                updated += 1;
              }
              entry.ignoreUrl = spec.ignoreUrl || entry.ignoreUrl || '';
              entry.title = spec.title;
              entry.courseCode = spec.courseCode;
              continue;
            }
          }
          const createdTask = await createOnce(spec.key, {
            title: spec.title,
            courseCode: spec.courseCode,
            dueDate: spec.dueDate,
            dueTime: spec.dueTime,
            notes: spec.notes,
            isExam: spec.isExam,
            assignmentId: spec.assignmentId,
            ext: { kind: 'todo', todoKey: spec.key, ignoreUrl: spec.ignoreUrl },
          });
          if (createdTask?.id) {
            map.todos[spec.key] = {
              taskId: createdTask.id,
              ignoreUrl: spec.ignoreUrl,
              courseCode: spec.courseCode,
              title: spec.title,
              dismissed: false,
            };
            created += 1;
          }
        }

        // Mark cleared Canvas To-Dos complete (NEVER delete so linked notes/decks stay intact).
        for (const [key, entry] of Object.entries(map.todos)) {
          if (seenTodoKeys.has(key) || !entry?.taskId) continue;
          const existing = await api.tasks.read(entry.taskId).catch(() => null);
          if (existing && !existing.completed) {
            await api.tasks.update(existing.id, { completed: true }, { expectedRevision: existing.rev || 0 }).catch(() => null);
            completed += 1;
          }
        }

        // 2. Sync personal Canvas Planner Notes (two-way when syncPlannerNotes is enabled).
        if (cfg.syncPlannerNotes) {
          const seenNoteIds = new Set();
          for (const note of plannerNotes) {
            if (!note?.id || note.workflow_state === 'deleted') continue;
            const spec = plannerNoteSpec(note, courses);
            seenNoteIds.add(spec.noteId);
            const entry = map.plannerNotes[spec.noteId] || (map.plannerNotes[spec.noteId] = fromOldList('plannerNotes', spec.noteId));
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
        setStatus(`Last sync: ${created} added, ${updated} updated, ${completed} completed.`);
        return { skipped: false, created, updated, completed };
      } finally {
        reconciling = false;
      }
    };

    // React to PolyKit task changes (never submits coursework; I-6).
    const handleTaskChange = async (record) => {
      if (!record || record.origin === 'addon:canvas' || record.kind !== 'updated') return;
      const cfg = getConfig();
      if (!cfg.enabled || !api.tasks?.read) return;
      const map = getMap();

      const todoEntry = Object.values(map.todos).find((e) => e?.taskId === record.id);
      if (todoEntry) {
        if (!cfg.dismissOnComplete || !todoEntry.ignoreUrl || todoEntry.dismissed) return;
        const task = await api.tasks.read(record.id).catch(() => null);
        if (task?.completed) {
          const res = await api.invoke('dismissTodo', { ignoreUrl: todoEntry.ignoreUrl }).catch(() => null);
          if (res?.success) {
            todoEntry.dismissed = true;
            saveMap(map);
            api.toast('Cleared from your Canvas To-Do list. Nothing was submitted.');
          }
        }
        return;
      }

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
        title: 'Canvas To-Do & Tasks Sync',
        section: 'addons',
        html: `
          <div class="canvas-sync-settings">
            <label class="canvas-sync-option">
              <input type="checkbox" id="canvas-sync-todos-enabled" />
              <span>
                <strong>Sync Canvas To-Dos to Tasks</strong>
                <span class="canvas-sync-desc">Copies your Canvas To-Do items into Tasks, tagged by course. Items you finish in Canvas are ticked off in Tasks, never deleted.</span>
              </span>
            </label>
            <label class="canvas-sync-option">
              <input type="checkbox" id="canvas-sync-todos-dismiss" />
              <span>
                <strong>Clear Canvas To-Dos you tick off in Tasks</strong>
                <span class="canvas-sync-desc">Removes the item from your Canvas To-Do list only. It never submits an assignment or quiz.</span>
              </span>
            </label>
            <label class="canvas-sync-option">
              <input type="checkbox" id="canvas-sync-planner-notes" />
              <span>
                <strong>Sync Canvas planner notes both ways</strong>
                <span class="canvas-sync-desc">Your Canvas planner notes become tasks, and changes you make to those tasks go back to Canvas.</span>
              </span>
            </label>
            <div class="canvas-sync-actions">
              <button type="button" class="btn btn-sm" id="canvas-sync-todos-now">Sync Now</button>
              <span class="pk-muted-text" id="canvas-todo-sync-status">${lastStatus || 'Sync is off by default.'}</span>
            </div>
          </div>`,
      });
      settingsCard.querySelector('#canvas-sync-todos-enabled')?.addEventListener('change', async (e) => {
        const next = saveConfig({ ...getConfig(), enabled: e.target.checked });
        if (next.enabled) await reconcile();
        else setStatus('Sync paused. Existing synced tasks remain untouched.');
      });
      settingsCard.querySelector('#canvas-sync-todos-dismiss')?.addEventListener('change', (e) => {
        saveConfig({ ...getConfig(), dismissOnComplete: e.target.checked });
      });
      settingsCard.querySelector('#canvas-sync-planner-notes')?.addEventListener('change', async (e) => {
        const next = saveConfig({ ...getConfig(), syncPlannerNotes: e.target.checked });
        if (next.enabled && next.syncPlannerNotes) await reconcile();
      });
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
      revealSettings: () => (settingsCard ? api.settings?.reveal?.(settingsCard) : null),
      handleTaskChange,
    };
  }

  pkRoot.CanvasTodoSync = { init, todoKeyOf, todoSpec, plannerNoteSpec };
})(typeof window !== 'undefined' ? window : globalThis);
