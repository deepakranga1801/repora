// "What breaks if I change this?": the walk itself, its certainty, and the copy that runs inside the viewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { changeImpact, generateHtml, scanProject } from '../dist/sdk/index.js';
import { analyzeImpact } from '../dist/graph/impact.js';
import { EXAMPLES, ROOT, makeRepo, scanExample } from './helpers.mjs';

const item = (r, id) => r.affected.find((a) => a.id === id);
async function scanFiles(files) {
  const dir = makeRepo(files);
  try { return await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('impact follows a repository function up to its route and tests', async () => {
  const r = changeImpact(await scanExample('node-backend'), 'src/repositories/userRepository.js#create');
  assert.equal(item(r, 'sym:src/services/userService.js#register').distance, 1);
  assert.equal(item(r, 'sym:src/controllers/userController.js#register').distance, 2);
  assert.deepEqual(r.routes.map((x) => x.name), ['POST /api/users/register']);
  assert.equal(r.routes[0].certainty, 'confirmed');
  assert.ok(!item(r, 'sym:src/services/userService.js#login'), 'callers of other functions in the file are left out');
  assert.deepEqual(r.tests.map((t) => t.path), ['tests/userService.test.js']);
  for (const a of r.affected) assert.ok(a.via.evidence && a.via.from, `${a.id} says why`);
});

test('every reported chain leads back to the change and confirmed chains hold no inferred link', async () => {
  for (const name of ['node-backend', 'laravel-app', 'fastapi-app', 'monorepo', 'nextjs-app', 'react-ts-app']) {
    const g = await scanExample(name);
    for (const f of g.nodes.filter((n) => n.kind === 'file' || n.kind === 'symbol')) {
      const r = analyzeImpact(g, [f.id]);
      const at = new Map(r.affected.map((a) => [a.id, a]));
      for (const a of r.affected) {
        const from = at.get(a.via.from);
        if (!from) continue; // the change itself, or a test file
        assert.equal(a.distance, from.distance + 1, `${name}: ${a.id} from ${f.id}`);
        if (a.certainty === 'confirmed') assert.equal(from.certainty, 'confirmed', `${name}: ${a.id}`);
      }
    }
  }
});

test('events carry impact from the sender to its listeners, not back', async () => {
  const g = await scanExample('node-backend');
  const sender = changeImpact(g, 'src/services/userService.js#register');
  assert.equal(item(sender, 'file:src/events/listeners.js').certainty, 'inferred');
  assert.ok(!item(sender, 'file:src/server.js'), 'loading the listeners is not depending on the event');
  assert.ok(!item(changeImpact(g, 'src/events/listeners.js'), 'sym:src/services/userService.js#register'));
});

test('impact crosses from the API into the pages that call it', async () => {
  const r = changeImpact(await scanExample('monorepo'), 'TaskService.list');
  assert.equal(r.targets[0].id, 'sym:apps/api/src/services/TaskService.ts#TaskService.list');
  assert.deepEqual(r.pages.map((p) => [p.route, p.certainty]), [['/', 'inferred']]);
});

test('types, unused imports and whole-module imports are told apart', async () => {
  const g = await scanFiles({
    'package.json': '{"name":"t"}',
    'src/shapes.ts': 'export interface Box { w: number }\nexport interface Dot { x: number }\n',
    'src/index.ts': "export * from './shapes';\n",
    'src/box.ts': "import type { Box } from './index';\nexport const area = (b: Box) => b.w;\n",
    'src/dot.ts': "import { Dot } from './shapes';\nexport const at = (d: Dot) => d.x;\n",
    'src/all.ts': "import * as shapes from './shapes';\nexport const all = shapes;\n",
  });
  const r = changeImpact(g, 'src/shapes.ts#Box');
  assert.deepEqual(r.files.map((f) => f.path), ['src/box.ts'], 'found through the re-export; dot.ts takes another name');
  assert.deepEqual(r.unresolvedImporters.map((f) => f.path), ['src/all.ts']);
});

test('a base class reaches the members of its subclasses, and cycles end', async () => {
  const g = await scanFiles({
    'package.json': '{"name":"t"}',
    'src/base.ts': 'export class Base { run() { return 1; } }\n',
    'src/sub.ts': "import { Base } from './base';\nexport class Sub extends Base { go() { return 2; } }\n",
    'src/a.ts': "import { b } from './b';\nexport function a(): number { return b(); }\n",
    'src/b.ts': "import { a } from './a';\nexport function b(): number { return a(); }\n",
  });
  assert.equal(item(changeImpact(g, 'src/base.ts#Base'), 'sym:src/sub.ts#Sub.go').via.type, 'inherits');
  assert.deepEqual(changeImpact(g, 'src/a.ts#a').affected.map((x) => x.id), ['sym:src/b.ts#b']);
});

test('references: distance limit, packages, ambiguous, similar and unknown names', async () => {
  const g = await scanExample('node-backend');
  const near = changeImpact(g, 'src/models/User.js', { maxDistance: 1 });
  assert.ok(near.affected.length && near.affected.every((a) => a.distance === 1));
  assert.ok(changeImpact(g, 'express').files.length > 0, 'packages can be targets');
  const create = changeImpact(g, 'create');
  assert.ok(create.ambiguous[0].others.length >= 1);
  assert.equal(changeImpact(g, 'userRepo').ambiguous[0].similarOnly, true);
  const none = changeImpact(g, 'zzqqx');
  assert.deepEqual([none.targets.length, none.affected.length, none.unresolved[0]], [0, 0, 'zzqqx']);
});

test('the viewer runs the same analysis as the CLI and MCP server', async () => {
  const g = await scanExample('laravel-app');
  const src = generateHtml(g).match(/const \{ analyzeImpact \} = [\s\S]*?\n\}\)\(\);/)[0];
  const inViewer = new Function(`${src}\nreturn analyzeImpact;`)();
  const plain = (x) => JSON.parse(JSON.stringify(x));
  for (const n of g.nodes.filter((x) => x.kind !== 'project')) assert.deepEqual(plain(inViewer(g, [n.id])), plain(analyzeImpact(g, [n.id])));
});

test('CLI impact prints the answer and fails on unknown names', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'dist/cli/index.js'), 'impact', path.join(EXAMPLES, 'node-backend'), ...args, '--quiet', '--no-cache'], { encoding: 'utf8', timeout: 120_000 });
  const ok = run('src/models/User.js');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Routes \(\d+\)/);
  assert.equal(JSON.parse(run('src/models/User.js', '--format', 'json').stdout).summary.tests, 1);
  assert.equal(run('zzqqx').status, 1);
  assert.equal(run().status, 2);
});
