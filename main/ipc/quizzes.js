'use strict';

const { indexSubmissionData, mapClassicQuestion, parseHistoryHtml, parseNewQuizItems } = require('../services/canvasQuizParsers');

function registerQuizzesIpc({ api, client, webReview }) {
  api.ipc.handle('quizzes', async ({ courseId } = {}) => {
    try {
      const list = await client.getQuizzes(courseId);
      return { success: true, data: list };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load quizzes.' };
    }
  });

  api.ipc.handle('quizSubmissions', async ({ courseId, quizId } = {}) => {
    try {
      const subs = await client.getQuizSubmissions(courseId, quizId);
      return { success: true, data: subs };
    } catch (err) {
      return { success: false, message: err?.message || 'Could not load quiz attempts.' };
    }
  });

  /**
   * Pulls a Canvas Classic or New Quiz attempt into normalized Study Hub cards.
   * Tier 1: Admin REST (if allowed) OR Student REST + graded submission_history.submission_data.
   * Tier 2: Optional persist:canvas-web /history HTML enrichment for remaining hidden answer keys.
   */
  api.ipc.handle('pullQuizAttempt', async (payload = {}) => {
    const {
      courseId,
      quizId,
      assignmentId = null,
      engine = 'classic',
      quizSubmissionId = null,
      version = 1,
      skipFileUpload = false,
      attachTextOnly = true,
      useWebReview = false,
    } = payload;

    try {
      if (engine === 'new' || String(quizId || '').startsWith('lti-')) {
        const aid = assignmentId || String(quizId).replace(/^lti-/, '');
        const res = await client.getNewQuizItems(courseId, aid);
        if (!res.available) {
          return { success: false, newQuizzesUnavailable: true, message: res.reason || 'New Quizzes API unavailable on this Canvas instance.' };
        }
        const parsed = parseNewQuizItems(res.items, {
          baseUrl: client.baseUrl,
          skipFileUpload,
          sourceMeta: { courseId: String(courseId), quizId: String(quizId), attempt: version },
        });
        for (const card of parsed.cards) {
          if (card.type === 'ddmarker' && typeof card.backgroundImage === 'string' && /^https?:\/\//i.test(card.backgroundImage)) {
            const dataUrl = await client.fetchInlineImageDataUrl(card.backgroundImage).catch(() => '');
            if (dataUrl) card.backgroundImage = dataUrl;
          }
        }
        return { success: true, cards: parsed.cards, skipped: parsed.skipped, tier: 'new-quizzes-api' };
      }

      // Classic Quiz: try admin/teacher question endpoint first.
      let rawQuestions = null;
      let tier = 'admin-rest';
      try {
        rawQuestions = await client.getQuizQuestionsAdmin(courseId, quizId);
      } catch (err) {
        if (!err.forbidden && err.status !== 401 && err.status !== 403) throw err;
        rawQuestions = null;
      }

      let subDataMap = new Map();
      let historyMap = new Map();
      if (!rawQuestions) {
        tier = 'student-rest';
        if (!quizSubmissionId) {
          return { success: false, message: 'Pick a completed quiz attempt to import as a student.' };
        }
        rawQuestions = await client.getQuizSubmissionQuestions(quizSubmissionId);
        if (assignmentId) {
          const aSub = await client.getAssignmentSubmission(courseId, assignmentId).catch(() => null);
          if (aSub?.submission_history) subDataMap = indexSubmissionData(aSub.submission_history);
        }
        if (useWebReview) {
          const hr = await webReview.fetchHistoryHtml({
            baseUrl: client.baseUrl,
            courseId,
            quizId,
            quizSubmissionId,
            version,
          });
          if (hr.success && hr.html) {
            historyMap = parseHistoryHtml(hr.html, api.html?.parse);
            tier = 'student-rest+web-review';
          } else if (hr.needsLogin) {
            return { success: false, needsWebLogin: true, message: hr.message };
          }
        }
      }

      const cards = [];
      let skippedTextOnly = 0;
      let skippedFileUpload = 0;
      let unknownKeys = 0;
      let pendingContext = '';

      for (const q of rawQuestions || []) {
        const qid = String(q.id || '');
        const mapped = mapClassicQuestion(q, {
          baseUrl: client.baseUrl,
          skipFileUpload,
          attachTextOnly,
          pendingContext,
          submissionData: subDataMap.get(qid) || null,
          historyData: historyMap.get(qid) || null,
          sourceMeta: { courseId: String(courseId), quizId: String(quizId), attempt: version },
        });
        if (mapped.skipped) {
          if (mapped.reason === 'text_only') {
            skippedTextOnly += 1;
            if (mapped.contextHtml) pendingContext = pendingContext ? `${pendingContext}${mapped.contextHtml}` : mapped.contextHtml;
          } else if (mapped.reason === 'file_upload') {
            skippedFileUpload += 1;
          }
          continue;
        }
        pendingContext = '';
        if (mapped.answerKnown === false) unknownKeys += 1;
        cards.push(mapped);
      }

      return {
        success: true,
        cards,
        skippedTextOnly,
        skippedFileUpload,
        unknownKeys,
        tier,
      };
    } catch (err) {
      return { success: false, message: err?.message || 'Failed to pull Canvas quiz.' };
    }
  });
}

module.exports = { registerQuizzesIpc };
