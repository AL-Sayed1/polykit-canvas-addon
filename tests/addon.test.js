'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('addon.json manifest satisfies PolyKit 4.0+ requirements and references existing files', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'addon.json'), 'utf8'));
  assert.equal(manifest.id, 'canvas');
  assert.equal(manifest.polykit, '>=4.0.0');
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
  const zStub = {
    string: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
  };
  mcp.register({
    server: {},
    z: zStub,
    data: { readJson: () => ({ courses: [{ id: '1', code: 'CS101' }], assignments: [], assessments: [], grades: [], materials: [] }) },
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
