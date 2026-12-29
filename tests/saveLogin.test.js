'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerCoreIpc } = require('../main/ipc/core');

function setup() {
  let saved = { baseUrl: 'https://canvas.example.test', token: 'old-token', userInfo: null };
  const handlers = new Map();
  const tried = [];
  registerCoreIpc({
    api: { ipc: { handle: (name, fn) => handlers.set(name, fn) }, emit() {}, cache: { readJson: () => ({}), deleteFile() {} }, log: { redact() {} } },
    stateStore: { get: () => ({ ...saved }), save: (patch) => { saved = { ...saved, ...patch }; }, clear() {} },
    client: {
      reloadConfig() {},
      getProfile: async () => { tried.push(saved.token); if (saved.token === 'bad-token') throw new Error('Invalid access token.'); return { name: 'Sample' }; },
    },
    webReview: {},
  });
  return { login: (args) => handlers.get('saveLogin')(args), state: () => saved, tried };
}

test('a blank token keeps the saved one, for its own site only', async () => {
  const { login, state, tried } = setup();
  assert.equal((await login({ baseUrl: 'https://canvas.example.test', token: '' })).success, true);
  assert.equal(state().token, 'old-token');
  const other = await login({ baseUrl: 'https://elsewhere.example.test', token: '' });
  assert.equal(other.success, false);
  assert.deepEqual(tried, ['old-token'], 'the saved token was never sent to another site');
});

test('a new token replaces the old one only when Canvas accepts it', async () => {
  const { login, state } = setup();
  assert.equal((await login({ baseUrl: 'https://canvas.example.test', token: 'bad-token' })).success, false);
  assert.equal(state().token, 'old-token');
  assert.equal((await login({ baseUrl: 'https://canvas.example.test', token: 'new-token' })).success, true);
  assert.equal(state().token, 'new-token');
});
