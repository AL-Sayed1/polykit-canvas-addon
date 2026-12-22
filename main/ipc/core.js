'use strict';

const { normalizeCanvasUrl, CANVAS_URL_HINT } = require('../services/canvasUrl');

const COURSES_AT_ONCE = 4;

function registerCoreIpc({ api, stateStore, client, webReview }) {
  api.ipc.handle('status', () => {
    const s = stateStore.get();
    return {
      success: true,
      authenticated: Boolean(s.baseUrl && s.token && !client.tokenExpired),
      tokenExpired: Boolean(client.tokenExpired),
      baseUrl: s.baseUrl,
      userInfo: s.userInfo,
    };
  });

  api.ipc.handle('saveLogin', async ({ baseUrl, token } = {}) => {
    const url = normalizeCanvasUrl(baseUrl);
    if (!url) return { success: false, message: CANVAS_URL_HINT };
    const prev = stateStore.get();
    // A blank token keeps the saved one, but only for the site it was saved for.
    const cleanToken = String(token || '').trim() || (url === prev.baseUrl ? prev.token : '');
    if (!cleanToken) return { success: false, message: 'Paste your Canvas access token (Account → Settings → Approved Integrations → + New Access Token).' };

    stateStore.save({ baseUrl: url, token: cleanToken });
    client.reloadConfig();
    try {
      const profile = await client.getProfile();
      stateStore.save({ baseUrl: url, token: cleanToken, userInfo: profile });
      client.reloadConfig();
      api.emit('auth-changed', { authenticated: true, tokenExpired: false, baseUrl: url, userInfo: profile });
      return { success: true, baseUrl: url, userInfo: profile };
    } catch (err) {
      // Restore previous credentials if verification failed.
      stateStore.save({ baseUrl: prev.baseUrl, token: prev.token, userInfo: prev.userInfo });
      client.reloadConfig();
      return { success: false, message: err?.message || 'Could not verify Canvas token.' };
    }
  });

  api.ipc.handle('logout', () => {
    stateStore.clear();
    client.reloadConfig();
    api.data.deleteFile('coursework_cache.json');
    api.emit('auth-changed', { authenticated: false, tokenExpired: false, baseUrl: '', userInfo: null });
    return { success: true };
  });

  api.ipc.handle('webLogin', async () => {
    const s = stateStore.get();
    if (!s.baseUrl) return { success: false, message: 'Connect Canvas with your site URL first.' };
    return webReview.openWebLogin(s.baseUrl);
  });

  api.ipc.handle('cached', () => ({
    success: true,
    data: api.data.readJson('coursework_cache.json', {}) || {},
  }));

  api.ipc.handle('sync', async () => {
    if (!client.isAuthenticated) {
      return { success: false, tokenExpired: Boolean(client.tokenExpired), message: client.tokenExpired ? 'Canvas token expired — reconnect to sync.' : 'Not signed in to Canvas.' };
    }
    try {
      const [courses, todo, plannerItems, plannerNotes, calendarEvents, conversations] = await Promise.all([
        client.getCourses().catch((err) => { if (err.tokenExpired) throw err; return []; }),
        client.getTodo().catch(() => []),
        client.getPlannerItems().catch(() => []),
        client.getPlannerNotes().catch(() => []),
        client.getCalendarEvents().catch(() => []),
        client.getConversations().catch(() => []),
      ]);
      const courseIds = (courses || []).map((c) => c.id).filter(Boolean);
      // Every course, a few at a time: asking for all of them at once runs into Canvas's rate limit.
      const readCourses = async () => {
        const out = [];
        for (let i = 0; i < courseIds.length; i += COURSES_AT_ONCE) {
          out.push(...await Promise.all(courseIds.slice(i, i + COURSES_AT_ONCE).map(async (cid) => {
            const [assignments, quizzes] = await Promise.all([
              client.getAssignments(cid).catch(() => []),
              client.getQuizzes(cid).catch(() => []),
            ]);
            return { cid, assignments, quizzes };
          })));
        }
        return out;
      };
      const [announcements, perCourse] = await Promise.all([
        client.getAnnouncements(courseIds).catch(() => []),
        readCourses(),
      ]);

      const courseById = new Map((courses || []).map((c) => [String(c.id), c]));
      const flatAssignments = [];
      const flatQuizzes = [];
      const grades = [];

      for (const c of courses || []) {
        const enr = (c.enrollments || []).find((e) => e.type === 'student') || c.enrollments?.[0] || null;
        if (enr && (enr.computed_current_score !== undefined || enr.computed_current_grade)) {
          grades.push({
            courseId: String(c.id),
            courseCode: c.course_code || c.name,
            totalFormatted: enr.computed_current_grade || (enr.computed_current_score !== null ? `${enr.computed_current_score}%` : ''),
            percentage: enr.computed_current_score !== null && enr.computed_current_score !== undefined ? `${enr.computed_current_score}%` : '',
            items: [],
          });
        }
      }

      for (const { cid, assignments, quizzes } of perCourse) {
        const c = courseById.get(String(cid)) || {};
        const code = c.course_code || c.name || `Course ${cid}`;
        for (const a of assignments || []) {
          const sub = a.submission || {};
          const wf = sub.workflow_state || 'unsubmitted';
          let status = 'pending';
          if (wf === 'graded') status = 'graded';
          else if (wf === 'submitted' || wf === 'pending_review') status = 'submitted';
          else if (sub.missing || (a.due_at && Date.parse(a.due_at) < Date.now() && a.grading_type !== 'not_graded')) status = 'overdue';
          flatAssignments.push({
            ...a,
            courseId: String(cid),
            courseCode: code,
            title: a.name,
            dueAt: a.due_at ? Math.floor(Date.parse(a.due_at) / 1000) : 0,
            status,
            url: a.html_url || '',
            hasFiles: Boolean((a.attachments || []).length),
          });
        }
        for (const q of quizzes || []) {
          flatQuizzes.push({
            ...q,
            courseId: String(cid),
            courseCode: code,
            title: q.title,
            kind: q.engine === 'new' ? 'new-quiz' : 'quiz',
            openAt: q.unlock_at ? Math.floor(Date.parse(q.unlock_at) / 1000) : 0,
            closeAt: q.due_at || q.lock_at ? Math.floor(Date.parse(q.due_at || q.lock_at) / 1000) : 0,
            graded: q.quiz_type === 'assignment' || q.engine === 'new',
            url: q.html_url || '',
          });
        }
      }

      const normCourses = (courses || []).map((c) => {
        const enr = (c.enrollments || []).find((e) => e.type === 'student') || c.enrollments?.[0] || {};
        return {
          ...c,
          id: String(c.id),
          code: c.course_code || c.name || `C${c.id}`,
          title: c.name || c.course_code || `Course ${c.id}`,
          term: c.term?.name || '',
          starred: Boolean(c.is_favorite),
          currentScore: enr.computed_current_score ?? null,
          currentGrade: enr.computed_current_grade || '',
          url: `${client.baseUrl}/courses/${c.id}`,
        };
      });

      const normAnnouncements = (announcements || []).map((a) => {
        const cid = String(a.context_code || '').replace(/^course_/, '');
        const c = courseById.get(cid) || {};
        return {
          ...a,
          courseId: cid,
          courseCode: c.course_code || c.name || 'Canvas',
          title: a.title,
          bodyText: String(a.message || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600),
          author: a.author?.display_name || a.user_name || '',
          postedAt: a.posted_at ? Math.floor(Date.parse(a.posted_at) / 1000) : 0,
          url: a.html_url || '',
        };
      });

      // File names of every course, for Spotlight's `materials:` and the materials AI tool. One course at a time.
      const materials = [];
      for (const c of normCourses) {
        const sections = await client.listCourseFilesForVault(c.id).catch(() => []);
        for (const section of sections) {
          for (const file of section.modules.flatMap((mod) => mod.files)) {
            materials.push({ id: file.id, courseId: c.id, courseCode: c.code, section: section.name, name: file.filename, files: [file] });
          }
        }
      }

      const payload = {
        syncedAt: new Date().toISOString(),
        courses: normCourses,
        assignments: flatAssignments,
        assessments: flatQuizzes,
        grades,
        announcements: normAnnouncements,
        updates: [],
        teachers: [],
        materials,
        todo: Array.isArray(todo) ? todo : [],
        plannerItems: Array.isArray(plannerItems) ? plannerItems : [],
        plannerNotes: Array.isArray(plannerNotes) ? plannerNotes : [],
        calendarEvents: Array.isArray(calendarEvents) ? calendarEvents : [],
        messages: (conversations || []).map((conv) => ({
          ...conv,
          id: String(conv.id),
          title: conv.subject || 'Conversation',
          unreadCount: conv.workflow_state === 'unread' ? 1 : 0,
          lastText: conv.last_message || '',
          updatedAt: conv.last_message_at ? Math.floor(Date.parse(conv.last_message_at) / 1000) : 0,
        })),
      };
      api.data.writeJson('coursework_cache.json', payload);
      api.emit('coursework-updated', payload);
      return { success: true, data: payload };
    } catch (err) {
      if (err?.tokenExpired) {
        api.emit('auth-changed', { authenticated: false, tokenExpired: true, baseUrl: client.baseUrl, userInfo: stateStore.get().userInfo });
      }
      return { success: false, tokenExpired: Boolean(err?.tokenExpired), message: err?.message || 'Canvas sync failed.' };
    }
  });
}

module.exports = { registerCoreIpc };
