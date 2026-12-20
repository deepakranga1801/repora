// Regression tests for flow analysis.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scanProject } from '../dist/sdk/index.js';
import { makeRepo } from './helpers.mjs';

const scan = (dir) => scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });

test('website tree survives mutually recursive functions called from a page', async () => {
  // ping → pong → ping used to recurse without bound while building the page's function tree
  const dir = makeRepo({
    'package.json': '{"name":"recursion","dependencies":{"next":"14","react":"18"}}',
    'pages/index.tsx': [
      'function ping(n: number): number { return n > 0 ? pong(n - 1) : 0; }',
      'function pong(n: number): number { return n > 0 ? ping(n - 1) : 1; }',
      'export default function Home() { ping(3); return <div>{pong(2)}</div>; }',
    ].join('\n'),
  });
  try {
    const g = await scan(dir);
    const page = g.flows.website.children.find((p) => p.route === '/');
    assert.ok(page, 'the index page is in the website tree');
    const labels = JSON.stringify(page).match(/"label":"[^"]+"/g) ?? [];
    assert.ok(labels.some((l) => l.includes('ping')), 'the recursive functions are still listed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('middleware of a route is named, one by one, whatever its arguments hold', async () => {
  const dir = makeRepo({
    'package.json': '{"name":"names","dependencies":{"express":"4","express-validator":"7"}}',
    'src/middleware/raw.js': 'exports.rawJsonBody = function rawJsonBody(req, res, next) { next(); };\n',
    'src/middleware/guard.js': "exports.requireUser = function requireUser(req, res, next) { next(); };\nexports.requireRole = function requireRole(plans) { return (req, res, next) => next(); };\n",
    'src/middleware/late.js': 'exports.late = function late(req, res, next) { next(); };\\n',
    'src/routes.js': [
      "const express = require('express');",
      "const { body, query } = require('express-validator');",
      "const { requireUser, requireRole } = require('./middleware/guard');",
      'const router = express.Router();',
      'const shared = [query("sort").isIn(["a", "b"])];',
      'function save(req, res) { res.json({}); }',
      "router.post('/save', requireUser, requireRole(['admin', 'editor']), [body('name').isString().isLength({ min: 1, max: 80 }), ...shared, body('role')",
      "  .isIn(['user', 'admin'])], (req, res, next) => next(), save);",
      "router.get('/list', [requireUser, save]);",
      "router.put('/inline', require('./middleware/late').late, save);",
      "router.delete('/all', require('./middleware/guard').requireUser, save);",
      'module.exports = router;',
    ].join('\n'),
  });
  try {
    const g = await scan(dir), route = (path) => g.flows.routes.find((r) => r.path === path), flow = (path) => g.flows.backend.find((f) => f.title.endsWith(' ' + path));
    assert.deepEqual(route('/save').middleware, ['requireUser', 'requireRole()', 'body("name")', 'shared', 'body("role")']);
    assert.equal(route('/save').handler, 'save');
    assert.deepEqual(flow('/save').nodes.filter((n) => n.layer === 'middleware').map((n) => n.label.split('.').pop()).sort(), ['body("name")', 'body("role")', 'requireRole', 'requireUser', 'shared']);
    assert.ok(!flow('/save').nodes.some((n) => n.label.includes('rawJsonBody')), 'a function of a package is not taken for one of the project');
    assert.deepEqual([route('/list').middleware, route('/list').handler], [['requireUser'], 'save']);
    assert.deepEqual(route('/all').middleware, ['requireUser']);
    assert.ok(flow('/inline').nodes.some((n) => n.nodeId === 'sym:src/middleware/late.js#late'), 'a middleware required in place is linked to its code');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
