// Small answers, watching, the review of a change, the GitHub Action and the setup of AI tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EXAMPLES, ROOT, makeRepo, tmpDir } from './helpers.mjs';
import { openPage } from './page.mjs';
import { generateHtml, projectFingerprint, reviewChange, reviewMarkdown, scanProject, watchProject } from '../dist/sdk/index.js';
import { ToolRunner, TOOL_DEFINITIONS } from '../dist/mcp/tools.js';
import { DEFAULT_MAX_CHARS, fitAnswer } from '../dist/mcp/answers.js';
import { editJson, editToml } from '../dist/cli/setup.js';
import { baseOf, comment, review } from '../action/run.mjs';

const CLI = path.join(ROOT, 'dist', 'cli', 'index.js');
const scan = (projectPath) => scanProject({ projectPath, historyDir: false, cacheDir: false, workers: false });
const runnerFor = (root, log) => { const out = tmpDir(); return new ToolRunner({ allowedRoots: [root], outputDir: out, historyDir: path.join(out, 'h'), cacheDir: path.join(out, 'c'), log }); };
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ===================================================================== answers

test('answers: what does not fit is cut from the longest lists, counted, and never silently', () => {
  const many = Array.from({ length: 1000 }, (_, i) => ({ path: `src/file${i}.ts`, inside: [1, 2, 3] }));
  const r = fitAnswer({ name: 'x', files: many, few: [1, 2, 3] }, 2000, 'use "filter"');
  assert.ok(JSON.stringify(r).length <= 2000);
  assert.equal(r.files.length + r.omitted.files, 1000);
  assert.deepEqual(r.few, [1, 2, 3], 'short lists stay whole');
  assert.match(r.toSeeMore, /use "filter".*maxChars/);
  assert.deepEqual(fitAnswer({ a: [1, 2], gone: undefined }, 2000), { a: [1, 2] }, 'an answer that fits is left alone');
  const twice = fitAnswer({ omitted: { files: 5 }, files: many }, 2000);
  assert.equal(twice.files.length + twice.omitted.files, 1005, 'adds to what the tool itself left out');
  const deep = fitAnswer({ outline: { inside: many.map((m) => ({ ...m, inside: many.slice(0, 50) })) }, text: 'x'.repeat(50_000) }, 5000);
  assert.ok(JSON.stringify(deep).length <= 5000, 'also lists inside lists and long texts');
});

test('answers: every tool answers for a project of 3,000 files within the size', async () => {
  const files = { 'package.json': '{"name":"big","dependencies":{"express":"4"}}', 'repora.rules.json': '{"rules":[{"name":"no-hub","from":"path:src/","mustNotUse":"path:src/hub.js"}]}', 'src/hub.js': 'export function hub(x) { return x; }\n' };
  for (let i = 0; i < 3000; i++) files[`src/area${i % 60}/file${i}.js`] = `import { hub } from '../hub.js';\nimport express from 'express';\nconst router = express.Router();\nrouter.get('/item${i}', (req, res) => run${i}(res));\nexport function run${i}(a) { return hub(a); }\n`;
  const root = makeRepo(files), runner = runnerFor(root);
  const args = {
    search_project_symbols: { query: 'run' }, trace_dependency_path: { from: 'src/area1/file1.js', to: 'src/hub.js' }, analyze_change_impact: { targets: ['src/hub.js'], limit: 2000 },
    explain_code: { targets: ['src/hub.js'] }, plan_change: { targets: ['src/hub.js'], change: 'signature' }, query_code_graph: { query: 'type:function', limit: 1000 },
    check_architecture_rules: { limit: 5000 }, analyze_module_health: { limit: 5000 }, get_application_flow: { limit: 1000 }, get_project_architecture: { maxDepth: 4 },
  };
  for (const { name } of TOOL_DEFINITIONS) {
    const size = JSON.stringify(await runner.call(name, { projectPath: root, ...args[name] })).length;
    assert.ok(size <= DEFAULT_MAX_CHARS, `${name}: ${size}`);
  }
  const little = JSON.stringify(await runner.call('analyze_change_impact', { projectPath: root, targets: ['src/hub.js'], maxChars: 3000 }));
  assert.ok(little.length <= 3000 && /"directFiles":3000/.test(little), 'the totals stay');
  assert.ok(JSON.stringify(TOOL_DEFINITIONS).length < 20_000, 'the list of tools is read in every conversation');
});

// ===================================================================== staying up to date

test('MCP: an answer is of the files as they are now, and an unchanged project is scanned once', async () => {
  const root = makeRepo({ 'package.json': '{"name":"p"}', 'a.js': 'export function one() {}\n' }), scans = [];
  const runner = runnerFor(root, (m) => { if (/^scanning/.test(m)) scans.push(m); });
  const named = async (query) => (await runner.call('query_code_graph', { projectPath: root, query })).nodes.map((n) => n.name);
  assert.deepEqual(await named('type:function'), ['one']);
  await Promise.all([named('type:function'), named('kind:file')]);
  assert.equal(scans.length, 1);
  write(root, 'a.js', 'export function one() {}\nexport function two() {}\n');
  assert.deepEqual((await named('type:function')).sort(), ['one', 'two']);
  fs.rmSync(path.join(root, 'a.js'));
  assert.deepEqual(await named('type:function'), []);
  assert.equal(scans.length, 3);
});

test('watch: the fingerprint follows files that are scanned, and no others', () => {
  const root = makeRepo({ 'a.js': 'let a;\n', 'node_modules/x/i.js': 'x' }), now = () => projectFingerprint({ projectPath: root });
  const first = now();
  write(root, 'node_modules/x/j.js', 'y'); write(root, 'picture.bin', 'z');
  assert.equal(now(), first);
  write(root, '.gitignore', 'b.js\n');
  const ignoring = now();
  assert.notEqual(ignoring, first);
  write(root, 'b.js', 'let b;\n');
  assert.equal(now(), ignoring);
});

test('watch: scans again after a change, tells the earlier scan, and goes on after an error', async () => {
  const root = makeRepo({ 'a.js': 'export function one() {}\n' }), seen = [], errors = [];
  const functions = (g) => g?.nodes.filter((n) => n.type === 'function').length;
  const watcher = watchProject({
    projectPath: root, historyDir: false, cacheDir: false, workers: false, interval: 60, onError: (e) => { errors.push(e.message); },
    onScan: (g, earlier) => { seen.push([functions(g), functions(earlier)]); if (seen.length === 2) throw new Error('shown badly'); },
  });
  const scans = async (n) => { for (let i = 0; i < 200 && seen.length < n; i++) await pause(100); assert.equal(seen.length, n); };
  try {
    await watcher.ready;
    write(root, 'b.js', 'export function two() {}\n'); await scans(2);
    write(root, 'c.js', 'export function three() {}\n'); await scans(3);
    await pause(300);
    assert.deepEqual(seen, [[1, undefined], [2, 1], [3, 1]], 'what was not shown is still news the next time');
    assert.deepEqual(errors, ['shown badly']);
  } finally { watcher.close(); }
});

test('CLI watch: rewrites the page after a change, even when the page is inside the project', async () => {
  const root = makeRepo({ 'package.json': '{"name":"seen"}', 'a.js': 'export function one() {}\n' });
  const proc = spawn(process.execPath, [CLI, 'watch', root, '--out', root, '--output-dir', path.join(root, 'repora-output'), '--interval', '100', '--quiet']);
  let said = '';
  for (const stream of [proc.stdout, proc.stderr]) stream.on('data', (d) => { said += d; });
  const until = async (pattern) => { for (let i = 0; i < 300 && !pattern.test(said); i++) await pause(100); assert.match(said, pattern); };
  try {
    await until(/Watching for changes/);
    write(root, 'b.js', 'export function brandNew() {}\n');
    await until(/b\.js \(new\)/);
    assert.match(fs.readFileSync(path.join(root, 'seen.repora.html'), 'utf8'), /brandNew/);
    await pause(800);
    assert.equal(said.split('Press Ctrl+C to stop.')[1].trim().split('\n').length, 1, `its own files are no change: ${said}`);
  } finally { proc.kill(); }
});

test('viewer: a watched page reads its file again when the reader returns, and goes where they were', async () => {
  const g = await scan(path.join(EXAMPLES, 'node-backend')), html = generateHtml(g, { live: true });
  const reloads = (p) => { const r = { count: 0 }; p.globals.location.reload = () => { r.count++; }; return r; };
  const leaveFor = (p, ms) => { p.send(p.window, 'blur'); p.wait(ms); p.send(p.window, 'focus'); };
  const p = openPage(html), loads = reloads(p);
  p.named('#map-shapes button', 'Circle').click(); p.wait(1000);
  leaveFor(p, 200);
  assert.equal(loads.count, 0, 'a short look elsewhere is nothing');
  leaveFor(p, 5000);
  assert.equal(loads.count, 1);
  assert.match(p.globals.location.hash, /^view=universe/);
  const still = openPage(generateHtml(g)), none = reloads(still);
  leaveFor(still, 5000);
  assert.equal(none.count, 0, 'an ordinary page stays as it is');
  const again = openPage(html, { hash: `#view=universe&at=${encodeURIComponent('file:src/services/userService.js')}` });
  again.wait(1000);
  assert.match(again.text('#inspector'), /userService\.js/);
  assert.ok(openPage(html, { hash: '#view=universe&at=%E0%A4%A' }).all('.node').length, 'a broken address does no harm');
});

// ===================================================================== reviewing a change

const BEFORE = {
  'package.json': '{"name":"shop","dependencies":{"express":"4"}}',
  'repora.rules.json': '{"rules":[{"name":"ui-without-db","reason":"Go through the service.","from":"path:src/ui/","mustNotUse":"path:src/db/"}]}',
  'src/db/store.js': 'export function load(id) { return id; }\n',
  'src/service.js': "import { load } from './db/store.js';\nexport function find(id) { return load(id); }\n",
  'src/routes.js': "import express from 'express';\nimport { find } from './service.js';\nconst app = express();\napp.get('/orders/:id', (req, res) => res.json(find(req.params.id)));\n",
  'src/ui/view.js': 'export function view() { return 1; }\n',
  'tests/service.test.js': "import { find } from '../src/service.js';\ntest('find', () => { find(1); });\n",
};
/** A repository with a commit before and after a change that breaks a rule. */
function changedRepo() {
  const dir = makeRepo(BEFORE);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim() + '';
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('add', '.'); git('commit', '-qm', 'before');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'change');
  write(dir, 'src/db/store.js', 'export function load(id) { return { id }; }\n');
  write(dir, 'src/ui/view.js', "import { load } from '../db/store.js';\nexport function view() { return load(1); }\n");
  git('add', '.'); git('commit', '-qm', 'after');
  return { dir, base, git };
}

test('review: names what a change affects and only the rules it newly breaks', async () => {
  const { dir, base, git } = changedRepo(), before = makeRepo(BEFORE);
  const r = reviewChange(await scan(dir), git('diff', base), await scan(before));
  assert.deepEqual(r.rules.broken.map((v) => v.rule), ['ui-without-db']);
  const text = reviewMarkdown(r);
  assert.match(text, /Changes 2 files\. May affect/);
  assert.match(text, /breaks architecture rules \(1 new violation\)/);
  assert.match(text, /❌ \*\*ui-without-db\*\* in `src\/ui\/view\.js/);
  assert.match(text, /`GET \/orders\/:id`/);
  assert.match(text, /`tests\/service\.test\.js`/);
  assert.match(reviewMarkdown(reviewChange(await scan(dir), '', await scan(dir))), /contains no files[\s\S]*No architecture rule is newly broken/);
  assert.match(reviewMarkdown(reviewChange(await scan(before), '', await scan(dir))), /1 earlier violation fixed/);
});

test('review: names from the project cannot format the comment', async () => {
  const root = makeRepo({ 'a.js': 'export function f() {}\n' });
  const text = reviewMarkdown(reviewChange(await scan(root), '--- a/`x` @admin.js\n+++ b/`x` @admin.js\n@@ -1 +1 @@\n-a\n+b\n'));
  assert.match(text, /- `'x' @admin\.js` \(modified\)/, 'stays inside one code span, where "@" notifies nobody');
});

test('CLI review: exits with 1 for a newly broken rule, and 0 otherwise', () => {
  const { dir, base, git } = changedRepo(), out = tmpDir(), diff = path.join(out, 'd.diff');
  fs.writeFileSync(diff, git('diff', base));
  const run = (...args) => spawnSync(process.execPath, [CLI, 'review', dir, '--diff', diff, '--quiet', '--output-dir', out, ...args], { encoding: 'utf8' });
  assert.equal(run('--compare-to', makeRepo(BEFORE)).status, 1);
  const known = run('--compare-to', dir, '--format', 'json');
  assert.equal(known.status, 0, known.stderr);
  assert.equal(JSON.parse(known.stdout).rules.total, 1);
});

test('action: reviews a merge as GitHub checks it out, and leaves the repository as it was', () => {
  const { dir, base, git } = changedRepo();
  git('checkout', '-q', 'main'); write(dir, 'src/other.js', 'export const other = 1;\n'); git('add', '.'); git('commit', '-qm', 'meanwhile');
  const target = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach'); git('merge', '-q', '--no-ff', '-m', 'merge', 'change');
  assert.equal(baseOf(dir, base), target, 'the target branch as merged, not as it was when the pull request was opened');
  const r = review({ cwd: dir, baseSha: base, work: tmpDir() });
  assert.equal(r.broken, true);
  assert.match(r.text, /Changes 2 files/, 'the other commit is not part of the change');
  assert.equal(git('worktree', 'list').split('\n').length, 1);
  assert.equal(git('status', '--porcelain'), '');
  assert.throws(() => review({ cwd: dir, project: '../..', baseSha: base, work: tmpDir() }), /inside the repository/);

  const shallow = tmpDir();
  execFileSync('git', ['clone', '-q', '--depth=1', `file://${dir.replace(/\\/g, '/').replace(/^(?=\w:)/, '/')}`, shallow], { stdio: 'ignore' });
  assert.equal(baseOf(shallow, base), target, 'fetches the commit that a shallow checkout lacks');

  git('checkout', '-q', 'change');
  assert.equal(baseOf(dir, target), base, 'without a merge: where the branch began');
  assert.throws(() => baseOf(dir, '--upload-pack=x'), /unknown/);
});

test('action: writes one comment and updates it later, but never one of a person', async () => {
  const calls = [];
  const github = (comments) => async (url, { method, body, headers }) => {
    assert.equal(headers.authorization, 'Bearer t');
    calls.push([method, url.replace('https://api', ''), body && JSON.parse(body).body]);
    return { ok: true, json: async () => (method === 'GET' ? comments : {}) };
  };
  const about = { api: 'https://api', repo: 'o/r', pull: '7', token: 't', text: 'report' };
  await comment({ ...about, request: github([{ id: 1, user: { type: 'User' }, body: '<!-- repora-review -->\nfake' }]) });
  assert.deepEqual(calls.pop(), ['POST', '/repos/o/r/issues/7/comments', '<!-- repora-review -->\nreport']);
  await comment({ ...about, request: github([{ id: 5, user: { type: 'Bot' }, body: '<!-- repora-review -->\nold' }]) });
  assert.deepEqual(calls.pop().slice(0, 2), ['PATCH', '/repos/o/r/issues/comments/5']);
  await comment({ ...about, text: 'x'.repeat(100_000), request: github([]) });
  assert.ok(calls.pop()[2].length < 65_536);
  await assert.rejects(comment({ ...about, request: async () => ({ ok: false, status: 403 }) }), /403/);
});

// ===================================================================== setup

test('setup: adds one entry and leaves everything else in the settings alone', () => {
  const entry = { command: 'node', args: ['C:\\x\\index.js', 'mcp'] }, others = '{\n\t"theme": "dark",\n\t"mcpServers": {\n\t\t"other": { "command": "x" }\n\t}\n}\n';
  const added = editJson(others, 'mcpServers', entry);
  assert.deepEqual(JSON.parse(added), { theme: 'dark', mcpServers: { other: { command: 'x' }, repora: entry } });
  assert.match(added, /^\t"theme"/m, 'keeps the indentation');
  assert.equal(editJson(added, 'mcpServers', entry), undefined, 'a second time changes nothing');
  assert.deepEqual(JSON.parse(editJson(added, 'mcpServers', undefined)), JSON.parse(others));
  assert.throws(() => editJson('{ // note\n "a": 1 }', 'mcpServers', entry), /left alone/);
  assert.throws(() => editJson('{"mcpServers": []}', 'mcpServers', entry), /left alone/);

  const toml = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "y"\n';
  const withEntry = editToml(toml, entry);
  assert.ok(withEntry.startsWith(toml));
  assert.match(withEntry, /\[mcp_servers\.repora\]\ncommand = "node"\nargs = \["C:\\\\x\\\\index\.js", "mcp"\]\n$/);
  assert.equal(editToml(withEntry, entry), undefined);
  assert.equal(editToml(withEntry, undefined), toml);
});

test('CLI setup: previews, writes, repeats and undoes, and the entry starts a working server', async () => {
  const root = makeRepo({ 'a.js': 'export function one() {}\n', '.vscode/mcp.json': '{ // a comment\n}' });
  const run = (...args) => spawnSync(process.execPath, [CLI, 'setup', ...args, '--project', root], { encoding: 'utf8' });
  const file = path.join(root, '.mcp.json');
  assert.match(run('claude', '--dry-run').stdout, /would be created/);
  assert.ok(!fs.existsSync(file));
  assert.equal(run('claude', 'cursor', 'codex').status, 0);
  assert.ok(fs.existsSync(path.join(root, '.cursor/mcp.json')) && fs.existsSync(path.join(root, '.codex/config.toml')));
  assert.match(run('claude').stdout, /already set up/);
  const failed = run('vscode');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /left alone/);
  assert.equal(run('notatool').status, 2);
  const { command, args } = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.repora;
  assert.deepEqual(JSON.parse(run('--print').stdout).mcpServers.repora, { command, args });
  const proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_code_graph', arguments: { projectPath: root, query: 'type:function' } } })}\n`);
    const answer = JSON.parse(String(await new Promise((resolve) => { proc.stdout.once('data', resolve); })));
    assert.match(answer.result.content[0].text, /"one"/);
  } finally { proc.kill(); }
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' }, repora: { command, args } } }));
  assert.equal(run('claude', 'cursor', 'codex', '--remove').status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { mcpServers: { other: { command: 'x' } } });
  assert.ok(!fs.existsSync(path.join(root, '.cursor')) && !fs.existsSync(path.join(root, '.codex')), 'files that held nothing else go away');
  assert.match(run('claude', '--global').stdout, /claude mcp add --scope user repora --/);
});
