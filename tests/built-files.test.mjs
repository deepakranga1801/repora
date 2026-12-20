// Imports of compiled output (dist/ and the like) lead to the source it was built from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.mjs';
import { scanProject, explainNode, changeImpact, planFor } from '../dist/sdk/index.js';

const scan = (files) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false });
const link = (g, from, to, type = 'imports') => g.edges.find((e) => e.source === `file:${from}` && e.target === `file:${to}` && e.type === type);
const tsconfig = (compilerOptions, more = {}) => JSON.stringify({ compilerOptions, ...more });
const ADD = 'export function add(a: number, b: number) { return a + b; }\n';

test('built files: outDir and rootDir of the tsconfig give a confirmed link, down to the function', async () => {
  const g = await scan({
    'tsconfig.json': tsconfig({ outDir: './build-out', rootDir: './source' }),
    'source/math/add.ts': ADD,
    'test/add.test.js': "import { add } from '../build-out/math/add.js';\nexport function check() { return add(1, 2); }\n",
  });
  for (const type of ['imports', 'tests']) assert.equal(link(g, 'test/add.test.js', 'source/math/add.ts', type)?.certainty, 'confirmed', type);
  assert.match(link(g, 'test/add.test.js', 'source/math/add.ts').evidence, /build output of tsconfig\.json/);
  assert.ok(g.edges.some((e) => e.type === 'calls' && e.target === 'sym:source/math/add.ts#add' && e.certainty === 'confirmed'));
  assert.ok(!explainNode(g, 'file:source/math/add.ts').cautions.some((c) => /No test/.test(c)));
  assert.ok(changeImpact(g, ['source/math/add.ts']).tests.some((t) => t.path === 'test/add.test.js'));
  assert.ok(planFor(g, { targets: ['source/math/add.ts'], change: 'edit' }).tests.some((t) => t.path === 'test/add.test.js'));
});

test('built files: an inherited outDir belongs to the config that declares it', async () => {
  const g = await scan({
    'base/tsconfig.json': tsconfig({ outDir: '../compiled', rootDir: '../src' }),
    'tsconfig.json': tsconfig({}, { extends: './base/tsconfig.json' }),
    'src/a.ts': ADD, 'test/a.test.js': "const { add } = require('../compiled/a');\nadd(1, 2);\n",
  });
  assert.equal(link(g, 'test/a.test.js', 'src/a.ts', 'requires')?.certainty, 'confirmed');
});

test('built files: without a config the usual folders are tried, as a guess, and so are the calls', async () => {
  const g = await scan({
    'src/a.js': 'export function add(a, b) { return a + b; }\n', 'src/index.js': "export { add } from './a.js';\n",
    'test/a.test.js': "import { add } from '../dist/esm/a.js';\nexport function check() { return add(1, 2); }\n",
    'test/b.test.js': "import * as lib from '../dist';\nexport function check() { return lib.add(1, 2); }\n",
  });
  for (const type of ['imports', 'tests']) assert.equal(link(g, 'test/a.test.js', 'src/a.js', type)?.certainty, 'inferred', type);
  assert.equal(link(g, 'test/b.test.js', 'src/index.js')?.certainty, 'inferred');
  const calls = g.edges.filter((e) => e.type === 'calls' && e.target === 'sym:src/a.js#add');
  assert.ok(calls.length && calls.every((e) => e.certainty === 'inferred'));
});

test('built files: a scanned file wins over a guess, and nothing is made up', async () => {
  const g = await scan({
    'lib/a.js': 'export const a = 1;\n', 'src/a.js': 'export const a = 2;\n',
    'test/a.test.js': "import { a } from '../lib/a.js';\nimport { gone } from '../dist/gone.js';\na; gone;\n",
  });
  assert.ok(link(g, 'test/a.test.js', 'lib/a.js'));
  assert.ok(!link(g, 'test/a.test.js', 'src/a.js'));
  assert.equal(g.edges.filter((e) => e.source === 'file:test/a.test.js' && e.type === 'imports').length, 1);
  assert.match(JSON.stringify(g), /could not be resolved/);
});

test('built files: require("..") opens the main file of the package', async () => {
  const g = await scan({
    'package.json': '{"name":"tool","main":"dist/main.js"}', 'tsconfig.json': tsconfig({ outDir: 'dist', rootDir: 'src' }),
    'src/main.ts': ADD, 'test/main.test.js': "const { add } = require('..');\nadd(1, 2);\n",
  });
  assert.equal(link(g, 'test/main.test.js', 'src/main.ts', 'requires')?.certainty, 'confirmed');
});

test('built files: a test covers what an index file passes on, and scripts it starts by path', async () => {
  const g = await scan({
    'package.json': '{"name":"tool"}', 'tsconfig.json': tsconfig({ outDir: 'dist', rootDir: 'src' }),
    'src/add.ts': ADD, 'src/other.ts': 'export const other = 1;\n', 'src/index.ts': "export { add } from './add.js';\nexport * from './other.js';\n",
    'src/cli.ts': 'console.log(1);\n', 'src/worker.ts': 'console.log(2);\n', 'src/idle.ts': 'console.log(3);\n',
    'test/all.test.js': "import path from 'node:path';\nimport { spawnSync } from 'node:child_process';\nimport { add } from '../dist/index.js';\nconst ROOT = process.cwd();\nadd(1, 2);\nspawnSync('node', [path.join(ROOT, 'dist', 'cli.js')]);\nnew Worker(new URL('../dist/worker.js', import.meta.url));\n",
  });
  assert.equal(link(g, 'test/all.test.js', 'src/add.ts', 'tests')?.certainty, 'confirmed');
  for (const p of ['src/cli.ts', 'src/worker.ts']) assert.equal(link(g, 'test/all.test.js', p, 'tests')?.certainty, 'inferred', p);
  for (const p of ['src/other.ts', 'src/idle.ts']) assert.ok(!link(g, 'test/all.test.js', p, 'tests'), `${p} is not used`);
});

test('built files: scripts read by name from a folder that the test names', async () => {
  const reader = "const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8');\n";
  const g = await scan({
    'src/parts/one.js': 'const one = 1;\n', 'src/parts/two.js': 'const two = 2;\n', 'src/parts/three.js': 'const three = 3;\n', 'src/parts/four.js': 'const four = 4;\n', 'src/one.js': 'const other = 1;\n',
    'test/built.test.js': `import fs from 'node:fs';\nconst dir = new URL('../dist/parts/', import.meta.url);\n${reader}read('one.js');\nconst made = { 'three.js': '' };\nread('missing.js');\n`,
    'test/source.test.js': "const fs = require('fs'), path = require('path');\nconst dir = path.join(__dirname, '..', 'src', 'parts');\nfor (const f of ['two.js']) fs.readFileSync(path.join(dir, f));\n",
    'test/unrelated.test.js': "const name = 'four.js';\n",
  });
  const covered = (p) => g.edges.filter((e) => e.type === 'tests' && e.target === `file:${p}`);
  assert.deepEqual(covered('src/parts/one.js').map((e) => [e.source, e.certainty]), [['file:test/built.test.js', 'inferred']]);
  assert.deepEqual(covered('src/parts/two.js').map((e) => e.source), ['file:test/source.test.js']);
  for (const p of ['src/parts/three.js', 'src/parts/four.js', 'src/one.js']) assert.deepEqual(covered(p), [], p);
});
