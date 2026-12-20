// Queries, architecture rules and impact of a diff: graph functions, CLI and the copy inside the viewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkRules, diffImpact, generateHtml, isQuery, parseDiff, parseRules, queryGraph, rulesMarkdown, rulesSarif, scanProject } from '../dist/sdk/index.js';
import { matchesPattern } from '../dist/graph/query-language.js';
import { ROOT, EXAMPLES, makeRepo, scanExample, tmpDir } from './helpers.mjs';

const scan = (files) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false });
const names = (r) => { assert.equal(r.error, undefined); return r.nodes.map((n) => (n.kind === 'file' ? n.path : n.name)); };
const run = (args, input) => spawnSync(process.execPath, [path.join(ROOT, 'dist/cli/index.js'), ...args, '--quiet', '--no-cache'], { encoding: 'utf8', timeout: 120_000, input });

const APP = {
  'package.json': '{"name":"app","dependencies":{"axios":"1.0.0"}}',
  'src/ui/page.js': "import { load } from '../services/load.js';\nexport function page() { return load(); }\n",
  'src/services/load.js': "import { query } from '../db/query.js';\nimport axios from 'axios';\nexport async function load(a, b) { if (a && b) { return axios.get('/x'); } return query(); }\nfunction unused() {}\n",
  'src/db/query.js': "import http from 'node:http';\nexport function query() { return http; }\nexport const LIMIT = 5;\n",
  'tests/query.test.js': "import { query } from '../src/db/query.js';\ntest('q', () => query());\n",
};

// ---------------------------------------------------------------- queries

test('queries: fields, comparisons, boolean logic, links and shape', async () => {
  const g = await scan(APP);
  const q = (text) => names(queryGraph(g, text)).sort();
  assert.deepEqual(q('kind:file path:src/'), ['src/db/query.js', 'src/services/load.js', 'src/ui/page.js']);
  assert.deepEqual(q('type:function complexity>1'), ['load']);
  assert.deepEqual(q('type:function complexity > 1'), ['load'], 'spaces around an operator');
  assert.deepEqual(q('kind:file (path:ui OR path:db) -is:test'), ['src/db/query.js', 'src/ui/page.js']);
  assert.deepEqual(q('kind:file path:src/ NOT path:ui,db'), ['src/services/load.js'], 'a comma means either');
  assert.deepEqual(q('kind:file uses:query path:src/'), ['src/services/load.js']);
  assert.deepEqual(q('kind:file reaches:query path:src/'), ['src/services/load.js', 'src/ui/page.js']);
  assert.deepEqual(q('type:package usedby:load'), ['axios']);
  assert.deepEqual(q('kind:file imports:node:*'), ['src/db/query.js'], 'built-in modules are found by their import');
  assert.deepEqual(q('kind:file tests>0'), ['src/db/query.js']);
  assert.deepEqual(q('type:function is:exported async'), [], 'a plain word looks at names');
  assert.deepEqual(q('type:function is:async'), ['load']);
  assert.deepEqual(q('type:function -is:exported path:src'), ['unused']);
  const longest = queryGraph(g, 'kind:file path:src/ sort:loc limit:1');
  assert.deepEqual([names(longest), longest.total], [['src/services/load.js'], 3]);
});

test('queries: mistakes are explained, never thrown and never an empty success', async () => {
  const g = await scan(APP);
  for (const [text, message] of [
    ['colour:red', /no field "colour".*complexity/], ['complexity>many', /needs a number/], ['name>3', /is text/], ['(a', /not closed/], ['a)', /without a "\("/],
    ['', /empty/], ['a OR', /after "OR"/], ['a "b', /quote/], ['is:fast', /cannot be "fast"/], ['limit:0', /whole number/], ['sort:colour', /Cannot sort/],
    ['('.repeat(500) + 'a', /nested/], ['a'.repeat(5000), /longer/],
  ]) {
    const r = queryGraph(g, text);
    assert.match(r.error ?? 'no error', message, text.slice(0, 30));
    assert.equal(r.nodes.length, 0);
  }
});

test('queries: patterns match whole texts in linear time', () => {
  for (const [pattern, text, expected] of [['a*c', 'ABC', true], ['a*a', 'a', false], ['*', '', true], ['*.ts', 'x.tsx', false], ['a*b*c', 'a-b-b-c', true], ['a.c', 'abc', false]]) assert.equal(matchesPattern(pattern, text), expected, `${pattern} ~ ${text}`);
  const t = Date.now();
  matchesPattern('*a'.repeat(900) + 'b', 'a'.repeat(100_000));
  assert.ok(Date.now() - t < 1000);
  assert.ok(isQuery('type:route') && isQuery('a complexity > 3') && !isQuery('GET /users') && !isQuery('https://x.dev') && !isQuery('user service'));
});

test('queries: the viewer carries the same code', async () => {
  const g = await scanExample('laravel-app');
  const src = generateHtml(g).match(/const \{ queryGraph, isQuery \} = [\s\S]*?\n\}\)\(\);/)[0];
  const inViewer = new Function(`${src}\nreturn queryGraph;`)();
  for (const q of ['type:method complexity>1 sort:complexity', 'reaches:User', 'is:cyclic OR issues>0', 'bad:field']) assert.equal(JSON.stringify(inViewer(g, q)), JSON.stringify(queryGraph(g, q)), q);
});

// ---------------------------------------------------------------- rules

const check = (g, ...rules) => checkRules(g, parseRules({ rules: rules.map((r, i) => ({ name: `r${i}`, ...r })) }));

test('rules: forbidden, indirect and exclusive dependencies', async () => {
  const g = await scan(APP);
  const direct = { from: 'path:src/ui/', mustNotUse: 'path:src/db/' };
  assert.equal(check(g, direct).passed, true, 'the page only uses the database through a service');
  const [far] = check(g, { ...direct, indirect: true }).violations;
  assert.equal(far.evidence, 'src/ui/page.js → src/services/load.js → src/db/query.js');
  const near = check(g, { from: 'path:src/services/', mustNotUse: 'path:src/db/' });
  assert.equal(near.errors, 1, 'one violation per pair of files, however many links');
  assert.deepEqual([near.violations[0].path, near.violations[0].line, near.violations[0].certainty], ['src/services/load.js', 1, 'confirmed']);
  assert.equal(check(g, { from: 'path:src/services/', mustNotUse: 'name:axios' }).errors, 1, 'packages count too');
  assert.equal(check(g, { target: 'path:src/db/', onlyUsedBy: 'path:src/services/' }).passed, true, 'tests are left out');
  assert.equal(check(g, { target: 'path:src/db/', onlyUsedBy: 'path:src/services/', tests: true }).errors, 1, 'unless the rule asks for them');
  assert.equal(check(g, { target: 'path:src/db/', onlyUsedBy: 'path:src/ui/' }).errors, 1);
});

test('rules: forbidden code, cycles, health, severity and accepted violations', async () => {
  const g = await scan({ ...APP, 'src/a.js': "import './b.js';\nexport const a = 1;\n", 'src/b.js': "import './a.js';\nexport const b = 1;\n" });
  assert.match(check(g, { noCycles: true }).violations[0].message, /src\/a\.js → src\/b\.js → src\/a\.js/);
  assert.equal(check(g, { minHealth: 100 }).passed, g.health.score === 100);
  assert.equal(check(g, { minHealth: 0 }).passed, true);
  const warned = check(g, { forbid: 'imports:node:http', severity: 'warning' });
  assert.deepEqual([warned.passed, warned.errors, warned.warnings], [true, 0, 1]);
  const rules = parseRules([{ name: 'x', noCycles: true }]);
  const before = checkRules(g, rules);
  const after = checkRules(g, rules, { accepted: before.violations.map((v) => v.id) });
  assert.deepEqual([before.passed, after.passed, after.accepted], [false, true, 1]);
  const cut = checkRules(g, parseRules([{ name: 'all', forbid: 'kind:symbol' }]), { limit: 1 });
  assert.ok(cut.errors > 1 && cut.violations.length === 1, 'counts cover violations that are not listed');
});

test('rules: a link that is only inferred cannot fail the check', async () => {
  const g = structuredClone(await scan(APP));
  for (const e of g.edges) e.certainty = 'inferred';
  const r = check(g, { from: 'path:src/services/', mustNotUse: 'path:src/db/' });
  assert.deepEqual([r.passed, r.warnings], [true, 1]);
});

test('rules: one that finds no code says so', async () => {
  const g = await scan(APP);
  assert.match(check(g, { from: 'domain:Databse', mustNotUse: 'path:src/' }).rules[0].note, /"domain:Databse" matches no code/);
  assert.equal(check(g, { from: 'path:src/ui/', mustNotUse: 'path:src/db/' }).rules[0].note, undefined);
});

test('rules: mistakes name the rule', async () => {
  for (const [content, message] of [
    [null, /"rules"/], [{ rules: [{ noCycles: true }] }, /Rule 1: "name"/], [[{ name: 'a' }], /"a"\): it needs one of/], [[{ name: 'a', from: 'x' }], /"mustNotUse" must be a query/],
    [[{ name: 'a', noCycles: true, mustnotuse: 'x' }], /"mustnotuse" is not known/], [[{ name: 'a', minHealth: 101 }], /0 to 100/], [[{ name: 'a', noCycles: true, severity: 'fatal' }], /"severity"/],
    [[{ name: 'a', noCycles: true }, { name: 'a', noCycles: true }], /Two rules/], [[7], /must be an object/],
  ]) assert.throws(() => parseRules(content), message);
  const g = await scan(APP);
  assert.throws(() => check(g, { forbid: 'colour:red' }), /Rule "r0".*no field "colour"/);
});

test('rules: a project file is checked on every scan and shown in all outputs', async () => {
  const rules = { rules: [{ name: 'a|b <script>', reason: 'because', from: 'path:src/services/', mustNotUse: 'path:src/db/' }] };
  const g = await scan({ ...APP, 'universe.rules.json': JSON.stringify(rules) });
  assert.equal(g.rules.errors, 1);
  assert.ok(generateHtml(g).includes('a|b \\u003cscript\\u003e'));
  assert.ok(rulesMarkdown(g.rules).includes('a\\|b \\<script\\>'), 'Markdown is escaped');
  const [result] = JSON.parse(rulesSarif(g.rules, g.tool)).runs[0].results;
  assert.deepEqual([result.level, result.locations[0].physicalLocation.artifactLocation.uri, result.locations[0].physicalLocation.region.startLine], ['error', 'src/services/load.js', 1]);
  assert.equal((await scan(APP)).rules, undefined);
  const broken = await scan({ ...APP, 'universe.rules.json': '{ "password": hunter2-secret' });
  assert.ok(broken.warnings.some((w) => /not valid JSON/.test(w)));
  assert.ok(!JSON.stringify(broken).includes('hunter2-secret'), 'the content of a broken file is not quoted');
});

test('rules: a rules file that links outside the project is not read', async (t) => {
  const dir = makeRepo(APP), outside = makeRepo({ 'r.json': '[{"name":"outside","noCycles":true}]' });
  try { fs.symlinkSync(path.join(outside, 'r.json'), path.join(dir, 'universe.rules.json')); } catch { t.skip('symlinks not permitted here'); return; }
  const g = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });
  assert.equal(g.rules, undefined);
  assert.ok(g.warnings.some((w) => /Architecture rules were not checked/.test(w)));
});

test('CLI check: exit codes, SARIF, baseline', () => {
  const dir = makeRepo({ ...APP, 'universe.rules.json': JSON.stringify({ rules: [{ name: 'no-db', from: 'path:src/services/', mustNotUse: 'path:src/db/' }] }) });
  const out = tmpDir();
  const failed = run(['check', dir]);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout, /✗ no-db \(1\)[\s\S]*src\/services\/load\.js:1[\s\S]*failed: 1 rule, 1 error/);
  assert.equal(run(['check', dir, '--format', 'sarif', '--out', path.join(out, 'r.sarif')]).status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'r.sarif'), 'utf8')).version, '2.1.0');
  const baseline = path.join(out, 'accepted.json');
  assert.equal(run(['check', dir, '--save-baseline', baseline]).status, 0);
  const accepted = run(['check', dir, '--baseline', baseline]);
  assert.equal(accepted.status, 0);
  assert.match(accepted.stdout, /1 accepted/);
  assert.equal(run(['check', makeRepo(APP)]).status, 2, 'no rules is a usage error, not a pass');
  assert.equal(run(['check', dir, '--baseline', path.join(out, 'missing.json')]).status, 1);
});

test('CLI query', () => {
  const dir = makeRepo(APP);
  const ok = run(['query', dir, 'type:function complexity>1']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /load {2}\(src\/services\/load\.js:3\)[\s\S]*1 match\n/);
  assert.equal(run(['query', dir, 'colour:red']).status, 2);
});

// ---------------------------------------------------------------- diffs

const diffOf = (file, hunk, name = file) => `diff --git a/${file} b/${name}\nindex 1..2 100644\n--- a/${file}\n+++ b/${name}\n${hunk}\n`;

test('diffs: reading', () => {
  const read = (d) => parseDiff(d).map((f) => [f.path, f.status, f.lines.map((l) => l.line).join()]);
  assert.deepEqual(read(diffOf('a.js', '@@ -1,3 +1,4 @@ fn\n x\n-y\n+y2\n+y3\n z')), [['a.js', 'modified', '2,2,3']]);
  assert.deepEqual(read(diffOf('a.sql', '@@ -1,2 +1,2 @@\n--- old comment\n+++ new comment\n x')), [['a.sql', 'modified', '1,1']], 'changed lines that look like file headers');
  assert.deepEqual(read('--- /dev/null\n+++ b/n.js\n@@ -0,0 +1 @@\n+x\n\\ No newline at end of file\n--- a/o.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n'), [['n.js', 'added', '1'], ['o.js', 'deleted', '1']]);
  assert.deepEqual(read('diff --git a/x.js b/y.js\nsimilarity index 100%\nrename from x.js\nrename to y.js\n'), [['y.js', 'renamed', '']]);
  assert.deepEqual(read('rename from x.js\nrename to y.js\n' + diffOf('x.js', '@@ -2 +2 @@\n-a\n+b', 'y.js').split('\n').slice(2).join('\n')), [['y.js', 'renamed', '2,3']].map((r) => [r[0], r[1], '2,2']));
  assert.deepEqual(read('--- "a/caf\\303\\251.js"\n+++ "b/caf\\303\\251.js"\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n'), [['café.js', 'modified', '1,1']]);
  assert.deepEqual(read('not a diff'), []);
});

test('diffs: impact follows the functions that changed', async () => {
  const g = await scan(APP);
  const r = diffImpact(g, diffOf('src/db/query.js', '@@ -2 +2 @@\n-export function query() { return 1; }\n+export function query() { return http; }'));
  assert.deepEqual(r.changed, [{ path: 'src/db/query.js', status: 'modified', symbols: ['sym:src/db/query.js#query'], wholeFile: false }]);
  assert.deepEqual(r.files.map((f) => f.path), ['src/services/load.js', 'src/ui/page.js']);
  assert.deepEqual(r.tests.map((t) => t.path), ['tests/query.test.js']);
  assert.deepEqual(diffImpact(g, diffOf('src/db/query.js', '@@ -3 +3 @@\n-export const LIMIT = 4;\n+export const LIMIT = 5;')).changed[0].symbols, ['sym:src/db/query.js#LIMIT'], 'constants count');
  assert.equal(diffImpact(g, diffOf('src/db/query.js', '@@ -4 +3,0 @@\n-start();')).changed[0].wholeFile, true, 'removed code does not belong to the constant before it');
  const block = diffImpact(g, diffOf('src/services/load.js', '@@ -3,3 +3,2 @@\n export async function load(a, b) {}\n-function gone() {}\n function unused() {}'));
  assert.deepEqual([block.changed[0].symbols, block.changed[0].wholeFile], [[], true], 'nor to the one after it');
  assert.equal(diffImpact(g, diffOf('src/db/query.js', '@@ -3,0 +4 @@\n+start();')).changed[0].wholeFile, true, 'code outside all of them');
  assert.equal(diffImpact(g, diffOf('src/db/query.js', '@@ -1,0 +1 @@\n+// note')).targets.length, 0, 'a comment has no effect');
  const gone = diffImpact(g, '--- a/src/old.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n');
  assert.deepEqual(gone.notInProject, [{ path: 'src/old.js', status: 'deleted' }], 'files the scan does not know are reported');
});

test('diffs: of a repository of which only one folder was scanned', async () => {
  const g = await scan(APP);
  const hunk = '@@ -2 +2 @@\n-a\n+b';
  const r = diffImpact(g, diffOf('packages/web/src/ui/page.js', hunk) + diffOf('packages/web/src/db/query.js', hunk) + diffOf('packages/other/src/db/query.js', hunk));
  assert.deepEqual(r.changed.map((f) => f.path), ['src/ui/page.js', 'src/db/query.js']);
  assert.deepEqual(r.notInProject.map((f) => f.path), ['packages/other/src/db/query.js'], 'a file of the same name elsewhere is not mixed up');
});

test('CLI impact --diff: file, stdin, and the UTF-16 that PowerShell writes', () => {
  const project = path.join(EXAMPLES, 'node-backend');
  const diff = diffOf('src/services/userService.js', '@@ -20 +20 @@\n-async function list() {}\n+async function list() { }');
  const viaStdin = run(['impact', project, '--diff', '-'], diff);
  assert.equal(viaStdin.status, 0, viaStdin.stderr);
  assert.match(viaStdin.stdout, /userService\.js {2}\[modified\] {2}list\n[\s\S]*Routes \(\d+\)/);
  const file = path.join(tmpDir(), 'x.diff');
  fs.writeFileSync(file, Buffer.from('\ufeff' + diff, 'utf16le'));
  assert.equal(run(['impact', project, '--diff', file]).stdout, viaStdin.stdout);
  assert.equal(run(['impact', project, 'src/app.js', '--diff', file]).status, 2);
});
