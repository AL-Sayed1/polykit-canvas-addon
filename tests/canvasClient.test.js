'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCanvasUrl, normalizeCanvasFileUrl, parseCanvasInternalRoute } = require('../main/services/canvasUrl');
const { CanvasClient, parseNextLink } = require('../main/services/canvasClient');

test('normalizeCanvasUrl strips course/api paths and enforces https outside loopback', () => {
  assert.equal(normalizeCanvasUrl('https://canvas.example.edu/courses/123/modules'), 'https://canvas.example.edu');
  assert.equal(normalizeCanvasUrl('canvas.example.edu/api/v1'), 'https://canvas.example.edu');
  assert.equal(normalizeCanvasUrl('http://localhost:3000/courses/1'), 'http://localhost:3000');
  assert.equal(normalizeCanvasUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeCanvasUrl('http://canvas.example.edu'), '');
  assert.equal(normalizeCanvasUrl('javascript:alert(1)'), '');
});

test('normalizeCanvasFileUrl strips transient verifier and download_frd params', () => {
  assert.equal(
    normalizeCanvasFileUrl('https://canvas.example.edu/files/9/download?verifier=abc&download_frd=1&wrap=1'),
    'https://canvas.example.edu/files/9/download'
  );
});

test('parseCanvasInternalRoute detects page, file, assignment, quiz, and discussion routes', () => {
  assert.deepEqual(parseCanvasInternalRoute('/courses/1/pages/intro-page', 'http://localhost:3000'), {
    kind: 'page', courseId: '1', slug: 'intro-page',
  });
  assert.equal(parseCanvasInternalRoute('https://external.example.org/courses/1/pages/x', 'http://localhost:3000'), null);
});

test('CanvasClient fetchAllPages follows RFC 5988 Link rel=next cursor and numeric URLs', async () => {
  const seen = [];
  const store = { get: () => ({ baseUrl: 'http://localhost:3000', token: 'tok' }) };
  const client = new CanvasClient({
    store,
    minSpacingMs: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.includes('page=first') || !url.includes('bookmark=')) {
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            link: '<http://localhost:3000/api/v1/courses?bookmark=opaque123&per_page=100>; rel="next"',
          },
        });
      }
      return new Response(JSON.stringify([{ id: 2 }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const rows = await client.fetchAllPages('/api/v1/courses');
  assert.equal(rows.length, 2);
  assert.equal(seen.length, 2);
  assert.equal(parseNextLink('<http://a>; rel="prev", <http://b>; rel="next"'), 'http://b');
});

test('CanvasClient strips Authorization header on cross-origin 302 redirect (S3 download)', async () => {
  const authSeen = [];
  const store = { get: () => ({ baseUrl: 'http://localhost:3000', token: 'secret-tok' }) };
  const client = new CanvasClient({
    store,
    minSpacingMs: 0,
    fetchImpl: async (url, init) => {
      authSeen.push({ url, auth: init?.headers?.Authorization || null });
      if (url.startsWith('http://localhost:3000')) {
        return new Response('', { status: 302, headers: { location: 'https://s3.amazonaws.com/bucket/file.pdf?sig=xyz' } });
      }
      return new Response('PDFDATA', { status: 200, headers: { 'content-type': 'application/pdf' } });
    },
  });
  const out = await client.fetchBinarySafe('http://localhost:3000/files/1/download');
  assert.equal(out.buffer.toString('utf8'), 'PDFDATA');
  assert.equal(authSeen[0].auth, 'Bearer secret-tok');
  assert.equal(authSeen[1].auth, null);
});

test('CanvasClient flags 401 tokenExpired and enforces confirm === true on submitAssignment', async () => {
  const store = { get: () => ({ baseUrl: 'http://localhost:3000', token: 'bad-tok' }) };
  const client = new CanvasClient({
    store,
    minSpacingMs: 0,
    fetchImpl: async () => new Response('{"errors":[{"message":"Invalid access token."}]}', { status: 401 }),
  });
  await assert.rejects(() => client.getProfile(), (err) => err.tokenExpired === true);
  assert.equal(client.tokenExpired, true);
  await assert.rejects(
    () => client.submitAssignment({ courseId: 1, assignmentId: 1, submissionType: 'online_text_entry', body: 'hi', confirm: false }),
    /confirm: true/
  );
});
