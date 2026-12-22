'use strict';

// Strictly read-only MCP module for Canvas LMS.
// No submission, messaging, or discussion-posting tools are ever exposed to AI assistants (Invariant I-6).
// What the sync saved, made small enough for an assistant: HTML removed, long text cut, and access keys taken
// out of addresses (a course file's URL can carry one).
function compact(value, max, depth = 0) {
  if (typeof value === 'string') {
    const text = /^https?:\/\//i.test(value)
      ? value.replace(/([?&])(verifier|token|access_token|sf_verifier)=[^&#]*/gi, '$1').replace(/[?&]+(?=#|$)/, '')
      : value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }
  if (!value || typeof value !== 'object') return value;
  if (depth > 3) return undefined;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => compact(v, max, depth + 1));
  return Object.fromEntries(Object.entries(value)
    .map(([k, v]) => [k, compact(v, max, depth + 1)])
    .filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

/** One page of a list, with how many there are and where the next page starts. */
function page(key, list, { offset = 0, limit = 30 } = {}) {
  const next = offset + limit;
  return { total: list.length, nextOffset: next < list.length ? next : null, [key]: list.slice(offset, next).map((x) => compact(x, 300)) };
}

function register(opts) {
  const { server, z, data, registerTool, annotations } = opts;
  const readCache = () => data.readJson('coursework_cache.json', {}) || {};
  const ro = annotations?.READ_ONLY_ANNOTATIONS || { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
  const paging = ['offset', 'limit'];
  const paged = {
      offset: z.number().int().min(0).optional().describe('First item to return (list actions).'),
      limit: z.number().int().min(1).max(100).optional().describe('Items to return (list actions, default 30).'),
  };

  registerTool(server, {
    name: 'polykit_canvas_courses',
    description: 'Canvas courses, To Do items, announcements and inbox summaries as of the last sync in PolyKit (read-only). Actions: `list` (optional: course_id) → `{ courses }`; `dashboard` → `{ syncedAt, courseCount, todo }`; `announcements` (optional: course_id) → `{ announcements }`; `inbox` → `{ conversations }`. List actions take `offset` and `limit` (default 30, at most 100) and add `{ total, nextOffset }`; long text is cut.',
    shape: {
      ...paged,
      course_id: z.string().optional().describe('Optional Canvas course id.'),
    },
    actions: {
      list: { optional: ['course_id', ...paging], note: 'List active Canvas courses.' },
      dashboard: { optional: [], note: 'Return synced Canvas dashboard summary and To Do items.' },
      announcements: { optional: ['course_id', ...paging], note: 'List recent Canvas announcements.' },
      inbox: { optional: paging, note: 'List synced Canvas inbox conversation summaries.' },
    },
    annotations: ro,
    run: ({ action, course_id, offset, limit }) => {
      const cache = readCache();
      if (action === 'dashboard') {
        return { syncedAt: cache.syncedAt || null, courseCount: (cache.courses || []).length, todo: compact((cache.todo || []).slice(0, 20), 300) };
      }
      if (action === 'announcements') {
        const list = cache.announcements || [];
        return page('announcements', course_id ? list.filter((a) => String(a.courseId) === String(course_id)) : list, { offset, limit });
      }
      if (action === 'inbox') return page('conversations', cache.messages || [], { offset, limit });
      const courses = cache.courses || [];
      return page('courses', course_id ? courses.filter((c) => String(c.id) === String(course_id)) : courses, { offset, limit });
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_assignments',
    description: 'Canvas assignments as of the last sync (read-only; nothing can be submitted). Actions: `list` (optional: course_id) → `{ assignments }` with title, due time (`dueAt`, seconds) and `status` (pending, submitted, graded, overdue); `get` (required: assignment_id) → the one assignment with its instructions as plain text and its rubric. List actions take `offset` and `limit` (default 30, at most 100) and add `{ total, nextOffset }`; long text is cut.',
    shape: {
      ...paged,
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
      assignment_id: z.string().optional().describe('Canvas assignment id for action "get".'),
    },
    actions: {
      list: { optional: ['course_id', ...paging], note: 'List synced Canvas assignments.' },
      get: { required: ['assignment_id'], note: 'Get one synced Canvas assignment by id.' },
    },
    annotations: ro,
    run: ({ action, course_id, assignment_id, offset, limit }) => {
      const list = readCache().assignments || [];
      if (action === 'get') {
        const hit = list.find((a) => String(a.id) === String(assignment_id));
        return hit ? compact(hit, 4000) : { error: `Canvas assignment ${assignment_id} not found` };
      }
      return page('assignments', course_id ? list.filter((a) => String(a.courseId) === String(course_id)) : list, { offset, limit });
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_assessments',
    description: 'Canvas quizzes (Classic and New) and course grades as of the last sync (read-only). Actions: `quizzes` (optional: course_id) → `{ quizzes }` with open and close times (seconds); `grades` (optional: course_id) → `{ grades }`, one per course. List actions take `offset` and `limit` (default 30, at most 100) and add `{ total, nextOffset }`; long text is cut.',
    shape: {
      ...paged,
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
    },
    actions: {
      quizzes: { optional: ['course_id', ...paging], note: 'List synced Canvas quizzes.' },
      grades: { optional: ['course_id', ...paging], note: 'List synced Canvas course grade summaries.' },
    },
    annotations: ro,
    run: ({ action, course_id, offset, limit }) => {
      const cache = readCache();
      if (action === 'grades') {
        const list = cache.grades || [];
        return page('grades', course_id ? list.filter((g) => String(g.courseId) === String(course_id)) : list, { offset, limit });
      }
      const list = cache.assessments || [];
      return page('quizzes', course_id ? list.filter((q) => String(q.courseId) === String(course_id)) : list, { offset, limit });
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_materials',
    description: 'Course files of the first 12 Canvas courses, as of the last sync (read-only, names and links only, no file contents). Actions: `list` (optional: course_id) and `search` (required: query, matched against file names; optional: course_id) → `{ materials: [{ id, courseId, courseCode, section, name, files }] }`. List actions take `offset` and `limit` (default 30, at most 100) and add `{ total, nextOffset }`; long text is cut.',
    shape: {
      ...paged,
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
      query: z.string().optional().describe('Search text for action "search".'),
    },
    actions: {
      list: { optional: ['course_id', ...paging], note: 'List synced Canvas materials.' },
      search: { required: ['query'], optional: ['course_id', ...paging], note: 'Search synced Canvas materials by title or filename.' },
    },
    annotations: ro,
    run: ({ action, course_id, query, offset, limit }) => {
      let list = readCache().materials || [];
      if (course_id) list = list.filter((m) => String(m.courseId) === String(course_id));
      if (action === 'search') {
        const q = String(query || '').toLowerCase();
        list = list.filter((m) => String(m.name || m.filename || '').toLowerCase().includes(q));
      }
      return page('materials', list, { offset, limit });
    },
  });
}

module.exports = { register };
