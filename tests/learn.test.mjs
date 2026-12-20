// Plain explanations, the first tour, and predictions of a planned change.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, EXAMPLES, scanExample, makeRepo, node } from './helpers.mjs';
import { scanProject, explainNode, guideProject, planChange, planFor, planText, explainText, guideText, generateHtml } from '../dist/sdk/index.js';

const scan = (files) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false });
const fileId = (g, p) => node(g, (n) => n.kind === 'file' && n.path === p).id;

test('explain: the author\'s own comment is used in every language that has one', async () => {
  const g = await scan({
    'a.ts': '/** Turns cents into a price tag. */\nexport function price(c: number) { return c / 100; }\n',
    'b.py': 'def total(xs):\n    """Adds up the order lines."""\n    return sum(xs)\n',
    'c/c.go': 'package c\n\n// Round cuts a number to whole cents.\nfunc Round(x int) int { return x }\n',
    'D.java': '/** Keeps the opening hours. */\npublic class D { }\n',
    'e.rb': '# Sends the weekly letter.\ndef send_letter\n  1\nend\n',
  });
  for (const [name, words] of [['price', /cents into a price tag/], ['total', /Adds up the order lines/], ['Round', /whole cents/], ['D', /opening hours/], ['send_letter', /weekly letter/]]) {
    const x = explainNode(g, node(g, (n) => n.kind === 'symbol' && n.name === name).id);
    assert.match(x.summary, words, name);
    assert.equal(x.basis, 'comment', name);
  }
});

test('explain: licences, directives and commented-out code are not taken for explanations', async () => {
  const g = await scan({
    'a.js': '/* Copyright 2020 Someone. Licensed under the MIT License. */\n\n// eslint-disable-next-line no-unused-vars\nfunction one() { return 1; }\n\n// const old = one();\nfunction two() { return 2; }\nmodule.exports = { one, two };\n',
  });
  for (const n of g.nodes.filter((x) => x.kind === 'file' || x.kind === 'symbol')) {
    const x = explainNode(g, n.id);
    assert.equal(x.basis, 'code', n.name);
    assert.doesNotMatch(x.summary, /Copyright|Licensed|eslint|const old/);
  }
});

test('explain: every node gets a sentence, and every name in it leads to real code', async () => {
  for (const name of ['node-backend', 'laravel-app', 'nextjs-app', 'fastapi-app']) {
    const g = await scanExample(name), ids = new Set(g.nodes.map((n) => n.id));
    for (const n of g.nodes) {
      const x = explainNode(g, n.id);
      if (!x) continue;
      assert.ok(x.summary.trim(), n.id);
      assert.doesNotMatch(JSON.stringify(x), /undefined|NaN|\[object/, n.id);
      for (const p of x.points) for (const r of p.refs) assert.ok(ids.has(r.id), `${n.id} → ${r.id}`);
    }
    assert.ok(g.nodes.filter((n) => n.kind === 'file' || n.kind === 'symbol').every((n) => explainNode(g, n.id)), name);
  }
});

test('explain: a route names its handler, and an unknown id gives nothing', async () => {
  const g = await scanExample('node-backend');
  const x = explainNode(g, node(g, (n) => n.type === 'route' && n.name === 'GET /api/projects').id);
  assert.match(x.summary, /GET \/api\/projects/);
  assert.match(x.summary, /projectController\.list/);
  assert.match(explainText(x), /Relies on/);
  assert.equal(explainNode(g, 'file:nope'), undefined);
});

test('guide: starts at the entry point, follows one request in order, and names only real code', async () => {
  const g = await scanExample('node-backend'), guide = guideProject(g), ids = new Set(g.nodes.map((n) => n.id));
  assert.ok(guide.chapters[0].stops.some((s) => s.path === 'src/server.js'));
  const request = guide.chapters.find((c) => /request/i.test(c.title)).stops.map((s) => s.path);
  const order = ['src/routes/', 'src/controllers/', 'src/services/'].map((p) => request.findIndex((x) => x.startsWith(p)));
  assert.ok(order.every((at, i) => at >= 0 && (!i || at > order[i - 1])), request.join(' → '));
  const stops = guide.chapters.flatMap((c) => c.stops);
  for (const s of stops) assert.ok(ids.has(s.id) && s.why && s.summary, s.name);
  assert.equal(new Set(stops.map((s) => s.id)).size, stops.length, 'nothing is visited twice');
  assert.match(guideText(guide), /Where it starts/);
});

test('guide: an area has a reading order of its own, about that area', async () => {
  const files = { 'src/app.js': "import { total } from './utils/total.js';\nimport { label } from './components/Label.jsx';\nconsole.log(total([1]), label);\n", 'src/components/Label.jsx': "import { total } from '../utils/total.js';\nexport const label = () => <b>{total([2])}</b>;\n", 'src/utils/total.js': "import { add } from './add.js';\nexport const total = (list) => list.reduce(add, 0);\n", 'src/utils/mean.js': "import { add } from './add.js';\nexport const mean = (a, b) => add(a, b) / 2;\n", 'src/utils/add.js': 'export const add = (a, b) => a + b;\n', ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`config/set${i}.json`, '{"a": 1}'])) };
  const g = await scan(files), whole = guideProject(g), area = whole.areas.find((a) => a.name === 'Utilities'), guide = guideProject(g, 'utilities');
  assert.match(whole.about, /code files and 30 settings or data files/);
  assert.notEqual(whole.areas[0].name, 'Configuration', 'code comes first, however many settings there are');
  assert.equal(guide.area, area.id);
  assert.deepEqual(guide, guideProject(g, area.id), 'by name or by id');
  assert.ok(guide.chapters.find((c) => c.title === 'What others use of it').stops.some((s) => s.path === 'src/utils/total.js'));
  assert.ok(guide.chapters.find((c) => c.title === 'What the area itself leans on').stops.some((s) => s.path === 'src/utils/add.js'));
  assert.ok(!guide.areas.some((a) => a.id === area.id));
  assert.match(guideText(guide), /^Utilities\n[\s\S]*Other areas/);
  assert.throws(() => guideProject(g, 'Nowhere'), /no area called "Nowhere".*Utilities/);
});

test('plan: something new goes beside its siblings, when there is a series of them', async () => {
  const page = (name) => `export function ${name}Page() { return <p>${name}</p>; }\n`, names = ['Alert', 'Report', 'Setting'];
  const g = await scan({ 'index.html': '<title>x</title>', 'src/App.jsx': `${names.map((n) => `import { ${n}Page } from './${n}Page.jsx';\n`).join('')}export const App = () => <div>${names.map((n) => `<${n}Page />`).join('')}</div>;\n`, ...Object.fromEntries(names.map((n) => [`src/${n}Page.jsx`, page(n)])) });
  const r = planChange(g, { text: 'add a page for invoices' });
  assert.ok(r.steps.some((s) => s.action === 'create' && s.path === 'src/InvoicePage.jsx'), JSON.stringify(r.steps));
  assert.ok(r.steps.some((s) => s.action === 'change' && s.path === 'src/App.jsx'), 'the file that loads the others');
});

test('guide: an empty project is described without inventing anything', async () => {
  const guide = guideProject(await scan({ 'notes.txt': 'hello' }));
  assert.ok(guide.about);
  assert.equal(guide.chapters.flatMap((c) => c.stops).length, 0);
});

test('plan: a new endpoint follows the files of the closest existing one', async () => {
  const g = await scanExample('node-backend'), r = planChange(g, { text: 'add an endpoint to list invoices' });
  assert.equal(r.change, 'add');
  const created = r.steps.filter((s) => s.action === 'create');
  assert.ok(created.some((s) => s.path === 'src/routes/invoices.js') && created.some((s) => s.path === 'src/controllers/invoiceController.js'));
  for (const s of created) { assert.equal(s.certainty, 'suggested'); assert.ok(!g.nodes.some((n) => n.path === s.path), `${s.path} is new`); }
  assert.ok(r.steps.some((s) => s.action === 'change' && s.path === 'src/app.js'));
  assert.ok(r.example.steps.every((s) => g.nodes.some((n) => n.id === s.id)));
  assert.deepEqual(r.understood.unknown, ['invoice']);
});

test('plan: a request that matches nothing says so, with unknown risk', async () => {
  const r = planChange(await scanExample('node-backend'), { text: 'remove the zeppelin' });
  assert.equal(r.steps.length, 0);
  assert.equal(r.risk.level, 'unknown');
});

test('plan: removing imported middleware breaks the files whose routes name it', async () => {
  const r = planChange(await scanExample('node-backend'), { text: 'remove requireAuth' });
  for (const p of ['src/routes/users.js', 'src/routes/projects.js']) {
    const step = r.steps.find((s) => s.path === p);
    assert.equal(step.action, 'change', p);
    assert.equal(step.certainty, 'confirmed', p);
  }
  assert.match(r.steps.find((s) => s.path === 'src/routes/projects.js').why, /GET \/api\/projects.*POST \/api\/projects/);
});

test('plan: changing shared code reaches its users, and a signature change is riskier than an edit', async () => {
  const g = await scanExample('node-backend'), targets = [fileId(g, 'src/services/userService.js')];
  const edit = planChange(g, { targets, change: 'edit' }), signature = planChange(g, { targets, change: 'signature' });
  assert.ok(edit.reach.files.some((f) => f.path === 'src/controllers/userController.js'));
  assert.ok(signature.steps.some((s) => s.action === 'change' && s.path === 'src/controllers/userController.js'));
  const rank = ['low', 'medium', 'high'];
  assert.ok(rank.indexOf(signature.risk.level) >= rank.indexOf(edit.risk.level));
});

test('plan: a new dependency is checked for circles and broken rules, one warning per rule', async () => {
  const g = await scan({
    'repora.rules.json': JSON.stringify({ rules: [{ name: 'db-knows-no-ui', from: 'path:db/', mustNotUse: 'path:ui/', indirect: true }] }),
    'db/store.js': "export const store = () => 1;\n",
    'db/more.js': "import { store } from './store.js';\nexport const more = () => store();\n",
    'ui/page.js': "import { more } from '../db/more.js';\nexport const page = () => more();\n",
  });
  const r = planFor(g, { targets: ['db/store.js'], uses: 'ui/page.js', change: 'connect' });
  assert.equal(r.warnings.filter((w) => /db-knows-no-ui/.test(w)).length, 1);
  assert.ok(r.warnings.some((w) => /circle/.test(w) && w.includes('ui/page.js')));
  assert.equal(r.risk.level, 'high');
  const fine = planFor(g, { targets: ['ui/page.js'], uses: 'db/store.js', change: 'connect' });
  assert.deepEqual(fine.warnings, []);
  assert.deepEqual(planFor(g, { targets: ['nope.js'], change: 'edit' }).unresolved, ['nope.js']);
});

test('plan: predicting leaves the graph as it was', async () => {
  const g = await scanExample('node-backend'), before = JSON.stringify(g);
  planFor(g, { targets: ['src/repositories/userRepository.js'], uses: 'src/controllers/userController.js', change: 'connect' });
  planChange(g, { text: 'remove requireAuth' });
  guideProject(g);
  assert.equal(JSON.stringify(g), before);
});

test('viewer: carries the same explanations, tour and predictions as the SDK', async () => {
  const g = await scanExample('node-backend');
  const script = [...generateHtml(g).matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("'use strict'"));
  const shared = script.slice(script.indexOf("'use strict'"), script.indexOf('/* Repora viewer'));
  const viewer = new Function(`${shared}\nreturn { explainNode, guideProject, planChange };`)();
  const request = { text: 'add an endpoint to list invoices' }, id = fileId(g, 'src/app.js');
  assert.deepEqual(viewer.explainNode(g, id), explainNode(g, id));
  assert.deepEqual(viewer.guideProject(g), guideProject(g));
  assert.deepEqual(viewer.planChange(g, request), planChange(g, request));
});

test('CLI: guide, explain and plan', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'dist/cli/index.js'), ...args, '--quiet', '--no-cache'], { encoding: 'utf8' });
  const app = path.join(EXAMPLES, 'node-backend');
  assert.match(run('guide', app).stdout, /Where it starts/);
  assert.match(run('guide', app, '--area', 'backend').stdout, /^Backend\n[\s\S]*Other areas/);
  const wrong = run('guide', app, '--area', 'nowhere');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /no area called "nowhere"/);
  assert.match(run('explain', app, 'requireAuth').stdout, /src\/middleware\/auth\.js:3/);
  assert.equal(run('explain', app, 'noSuchThing').status, 1);
  const plan = JSON.parse(run('plan', app, 'add an endpoint to list invoices', '--format', 'json').stdout);
  assert.ok(plan.steps.length);
  assert.match(planText(plan), /src\/routes\/invoices\.js/);
  assert.equal(run('plan', app).status, 2);
  assert.equal(run('plan', app, '--target', 'src/app.js', '--change', 'sideways').status, 2);
  assert.ok(!fs.existsSync(path.join(app, 'src/routes/invoices.js')), 'a plan writes nothing');
});

test('explain: a file is described by the function that leads the others, and not called a helper without reason', async () => {
  const g = await scan({
    'package.json': '{"name":"kinds"}',
    'src/engine.ts': 'export function tiny(a: string) { return a; }\nexport function small(a: string) { return tiny(a); }\nexport function runEverything() { return small("a") + tiny("b"); }\n',
    'src/utils/text.ts': 'export function shout(a: string) { return a.toUpperCase(); }\n',
    'src/notes.ts': 'export function authorDoc(a: string) { return a; }\nexport function useDeclaration(a: string) { return a; }\n',
    'src/auth.ts': 'export function authUser(req: any, res: any, next: any) { next(); }\n',
    'src/useThing.ts': "import { useState } from 'react';\nexport function useThing() { return useState(1); }\n",
  });
  const file = (p) => explainNode(g, `file:${p}`), type = (name) => node(g, (n) => n.kind === 'symbol' && n.name === name).type;
  assert.equal(file('src/engine.ts').what, 'Code file');
  assert.match(file('src/engine.ts').summary, /with runEverything,/);
  assert.equal(file('src/utils/text.ts').what, 'Helper file');
  assert.deepEqual(['authorDoc', 'useDeclaration', 'authUser', 'useThing'].map(type), ['function', 'function', 'middleware', 'hook']);
  assert.equal(file('src/notes.ts').what, 'Code file');
});

test('explain: a test that gets there through other code counts, and says through what', async () => {
  const g = await scan({
    'package.json': '{"name":"reach"}',
    'src/deep.ts': 'export function deep() { return 1; }\n',
    'src/entry.ts': "import { deep } from './deep.js';\nexport function entry() { return deep(); }\n",
    'src/alone.ts': 'export function alone() { return 1; }\n',
    'tests/entry.test.ts': "import { entry } from '../src/entry.js';\nfunction check() { return entry(); }\ncheck();\n",
  });
  const about = (p) => explainNode(g, `file:${p}`).cautions.filter((c) => /test/.test(c));
  assert.deepEqual(about('src/entry.ts'), []);
  assert.deepEqual(about('src/deep.ts'), ['No test uses this file directly. 1 test file reaches it through entry.']);
  assert.deepEqual(about('src/alone.ts'), ['No test was found that reaches this file.']);
});
