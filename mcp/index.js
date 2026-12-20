'use strict';

// Strictly read-only MCP module for Canvas LMS.
// No submission, messaging, or discussion-posting tools are ever exposed to AI assistants (Invariant I-6).
function register(opts) {
  const { server, z, data, registerTool, annotations } = opts;
  const readCache = () => data.readJson('coursework_cache.json', {}) || {};
  const ro = annotations?.READ_ONLY_ANNOTATIONS || { readOnlyHint: true, destructiveHint: false, idempotentHint: true };

  registerTool(server, {
    name: 'polykit_canvas_courses',
    description: 'Read-only access to Canvas courses, dashboard To Do items, announcements, and inbox conversations from the synced Canvas cache.',
    shape: {
      course_id: z.string().optional().describe('Optional Canvas course id.'),
    },
    actions: {
      list: { optional: ['course_id'], note: 'List active Canvas courses.' },
      dashboard: { optional: [], note: 'Return synced Canvas dashboard summary and To Do items.' },
      announcements: { optional: ['course_id'], note: 'List recent Canvas announcements.' },
      inbox: { optional: [], note: 'List synced Canvas inbox conversation summaries.' },
    },
    annotations: ro,
    run: ({ action, course_id }) => {
      const cache = readCache();
      if (action === 'dashboard') {
        return { syncedAt: cache.syncedAt || null, courseCount: (cache.courses || []).length, todo: cache.todo || [] };
      }
      if (action === 'announcements') {
        const list = cache.announcements || [];
        return { announcements: course_id ? list.filter((a) => String(a.courseId) === String(course_id)) : list };
      }
      if (action === 'inbox') return { conversations: cache.messages || [] };
      const courses = cache.courses || [];
      return { courses: course_id ? courses.filter((c) => String(c.id) === String(course_id)) : courses };
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_assignments',
    description: 'Read-only access to Canvas assignments, due dates, rubrics, and submission statuses.',
    shape: {
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
      assignment_id: z.string().optional().describe('Canvas assignment id for action "get".'),
    },
    actions: {
      list: { optional: ['course_id'], note: 'List synced Canvas assignments.' },
      get: { required: ['assignment_id'], note: 'Get one synced Canvas assignment by id.' },
    },
    annotations: ro,
    run: ({ action, course_id, assignment_id }) => {
      const list = readCache().assignments || [];
      if (action === 'get') {
        return list.find((a) => String(a.id) === String(assignment_id)) || { error: `Canvas assignment ${assignment_id} not found` };
      }
      return { assignments: course_id ? list.filter((a) => String(a.courseId) === String(course_id)) : list };
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_assessments',
    description: 'Read-only access to Canvas Classic & New Quizzes and course grades.',
    shape: {
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
    },
    actions: {
      quizzes: { optional: ['course_id'], note: 'List synced Canvas quizzes.' },
      grades: { optional: ['course_id'], note: 'List synced Canvas course grade summaries.' },
    },
    annotations: ro,
    run: ({ action, course_id }) => {
      const cache = readCache();
      if (action === 'grades') {
        const list = cache.grades || [];
        return { grades: course_id ? list.filter((g) => String(g.courseId) === String(course_id)) : list };
      }
      const list = cache.assessments || [];
      return { quizzes: course_id ? list.filter((q) => String(q.courseId) === String(course_id)) : list };
    },
  });

  registerTool(server, {
    name: 'polykit_canvas_materials',
    description: 'Read-only access to synced Canvas course files and materials.',
    shape: {
      course_id: z.string().optional().describe('Optional Canvas course id filter.'),
      query: z.string().optional().describe('Search text for action "search".'),
    },
    actions: {
      list: { optional: ['course_id'], note: 'List synced Canvas materials.' },
      search: { required: ['query'], optional: ['course_id'], note: 'Search synced Canvas materials by title or filename.' },
    },
    annotations: ro,
    run: ({ action, course_id, query }) => {
      let list = readCache().materials || [];
      if (course_id) list = list.filter((m) => String(m.courseId) === String(course_id));
      if (action === 'search') {
        const q = String(query || '').toLowerCase();
        list = list.filter((m) => String(m.name || m.filename || '').toLowerCase().includes(q));
      }
      return { materials: list };
    },
  });
}

module.exports = { register };
