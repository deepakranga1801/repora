// Questions in everyday words: how they are read, the way that is found, and the answers in the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, scanExample } from './helpers.mjs';
import { openPage } from './page.mjs';
import { scanProject, generateHtml, readQuestion, routeBetween } from '../dist/sdk/index.js';

const page = async (name, hash) => { const g = await scanExample(name); return { g, p: openPage(generateHtml(g), { hash }) }; };
const ask = (p, text) => { if (!p.isShown('palette')) p.press('k', { ctrlKey: true }); p.type('#palette-input', text); return p.text('.ask-answer .lead'); };
const rows = (p) => p.all('#palette-results .pr').map((r) => r.querySelector('.nm').textContent);
const enter = (p) => { p.press('Enter', { on: p.$('#palette-input') }); p.wait(1500); };
const tab = (p) => p.all('.tab.active').map((t) => t.textContent);
const idOf = (g, end) => g.nodes.find((n) => n.id.endsWith(end)).id;
const repo = async (files) => scanProject({ projectPath: makeRepo({ 'package.json': '{"name":"t"}', ...files }), historyDir: false, cacheDir: false, workers: false });

test('ask: reads the same question in many wordings', () => {
  const route = { kind: 'route', about: 'login page', to: 'database' };
  for (const text of ['How does the login page reach the database?', 'how can the login page get to the database', 'does the login page use the database', 'how is the login page connected to the database',
    'show me the path from the login page to the database', 'from login page to database', 'what is the route from the login page to the database', 'login page -> database', '`login page` → "database"']) assert.deepEqual(readQuestion(text), route, text);
  const cases = {
    'what uses mailer.js?': ['used-by', 'mailer.js'], 'who calls send()': ['used-by', 'send'], 'where is the mailer used': ['used-by', 'mailer'], 'which files import src/a.ts': ['used-by', 'src/a.ts'],
    'what does the mailer depend on': ['uses', 'mailer'], 'What breaks if I change User': ['change', 'User'], 'what could break when the mailer changes': ['change', 'mailer'],
    'which tests cover userService': ['tests', 'userService'], 'how is login tested': ['tests', 'login'], 'what is requireAuth': ['about', 'requireAuth'], 'how does the scanner work': ['about', 'scanner'], 'what does send do': ['about', 'send'],
  };
  for (const [text, [kind, about]] of Object.entries(cases)) assert.deepEqual(readQuestion(text), { kind, about, to: undefined }, text);
  assert.equal(readQuestion('how does GET /api/users/:id reach User').about, 'GET /api/users/:id');
});

test('ask: names, queries and unfinished questions are not taken for a question', () => {
  for (const text of ['', '?', 'user service', 'type:function complexity>10', 'orders route', 'how does', 'how does login', 'what uses', 'what uses the', 'usesOrder', 'a -> ', 'fromTo']) assert.equal(readQuestion(text), null, text);
  const began = performance.now();
  readQuestion(`how does ${'use '.repeat(50_000)}`); readQuestion(`from ${' to'.repeat(50_000)}`); readQuestion(`${'- '.repeat(50_000)}`);
  assert.ok(performance.now() - began < 500, 'long text is not followed forever');
});

test('route: follows what runs, step by step, and each step is a link of the scan', async () => {
  for (const [name, from, to, kinds] of [['node-backend', 'DELETE /api/users/:id@10', 'db:Mongoose datastore', /^routes-to,calls,calls,/], ['nextjs-app', '#CheckoutPage', 'db:Prisma datastore', /^renders,http-call,routes-to,calls,/]]) {
    const g = await scanExample(name), a = idOf(g, from), b = idOf(g, to), r = routeBetween(g, [a], [b]);
    assert.equal(r.how, 'runs'); assert.equal(r.backwards, false);
    assert.equal(r.steps[0].id, a); assert.equal(r.steps.at(-1).id, b);
    assert.match(r.steps.slice(1).map((s) => s.link.type).join(), kinds);
    const parent = new Map(g.nodes.map((n) => [n.id, n.parent]));
    const within = (id, up) => { for (let x = id; x; x = parent.get(x)) if (x === up) return true; return false; };
    r.steps.slice(1).forEach((s, i) => assert.ok(g.edges.some((e) => e.target === s.id && e.type === s.link.type && e.evidence === s.link.evidence && within(e.source, r.steps[i].id)), `${r.steps[i].id} to ${s.id}`));
  }
});

test('route: says when only files are linked, when it is the other way round, and when nothing links them', async () => {
  const g = await repo({
    'src/a.js': "import { b } from './b.js';\nexport function a() { return b(); }\nexport function idle() { return 1; }",
    'src/b.js': "export function b() { return 2; }\nexport function other() { return 3; }", 'src/alone.js': 'export function alone() { return 4; }',
    'tests/all.test.js': "import { a } from '../src/a.js';\nimport { alone } from '../src/alone.js';\na(); alone();",
  });
  const way = (from, to) => { const r = routeBetween(g, [idOf(g, from)], [idOf(g, to)]); return [r.how, r.backwards, r.steps.length]; };
  assert.deepEqual(way('#a', '#b'), ['runs', false, 2]);
  assert.deepEqual(way('#idle', '#other'), ['files', false, 2], 'idle calls nothing, but its file uses the other');
  assert.deepEqual(way('#b', '#a'), ['runs', true, 2]);
  assert.deepEqual(way('src/a.js', '#a'), ['same', false, 0]);
  assert.deepEqual(way('#alone', '#a'), ['none', false, 0], 'a test that uses both is no way between them');
  assert.deepEqual(way('all.test.js', '#b').slice(0, 2), ['files', false], 'a test that is asked about may be followed');
  const r = routeBetween(g, [idOf(g, '#alone'), idOf(g, '#a')], [idOf(g, '#b')]);
  assert.equal(r.from, idOf(g, '#a'), 'the next candidate is taken when the first leads nowhere');
});

test('ask: "how does A reach B" lists the steps, and Enter draws them in Flows', async () => {
  const { g, p } = await page('node-backend');
  assert.equal(ask(p, 'How does DELETE /api/users/:id reach the database?'), 'DELETE /api/users/:id reaches Mongoose datastore in 5 steps.');
  assert.deepEqual(rows(p).slice(0, 5), ['Show this way in Flows', 'DELETE /api/users/:id', 'userController.remove', 'userService.remove', 'userRepository.remove']);
  assert.match(p.all('#palette-results .pth')[2].textContent, /^1\. answers the request, in src\/controllers\/userController\.js:\d+$/);
  assert.ok(!p.isShown('palette-narrow'));
  enter(p);
  assert.ok(!p.isShown('palette'));
  assert.deepEqual(tab(p), ['Flows']);
  assert.equal(p.all('.lane-bg').length > 2, true);
  assert.match(p.text('#stage'), /userRepository\.remove/);
  assert.match(p.text('#side-panel .list-item.active'), /How DELETE \/api\/users\/:id reaches Mongoose datastore/);
  const hash = p.globals.location.hash;
  assert.match(decodeURIComponent(hash), /asked=route:.*\|db:Mongoose datastore/);
  const again = openPage(generateHtml(g), { hash });
  assert.deepEqual(tab(again), ['Flows']);
  assert.match(again.text('#side-panel .list-item.active'), /^How DELETE/, 'the link opens the same answer');
  assert.ok(openPage(generateHtml(g), { hash: '#view=flow&asked=gone%7Calso%20gone' }).all('.lane-bg').length, 'an address that names nothing shows another flow');
});

test('ask: a step leads to its code, and Flows has a way to ask', async () => {
  const { p } = await page('node-backend', '#view=flow');
  p.$('.ask-how').click();
  assert.equal(p.$('#palette-input').value, 'How does ');
  assert.match(p.text('#palette-results'), /Go on: name the code/);
  ask(p, 'how does DELETE /api/users/:id reach the database');
  p.all('#palette-results .pr')[3].click(); p.wait(1500);
  assert.equal(p.text('#insp-name'), 'remove');
});

test('ask: what uses, is used, breaks and tests come from the links of the scan', async () => {
  const { g, p } = await page('node-backend');
  const users = new Set(g.edges.filter((e) => e.target.startsWith('file:src/config.js') || e.target.startsWith('sym:src/config.js')).map((e) => e.source.replace(/^\w+:/, '').replace(/#.*/, '')).filter((x) => x !== 'src/config.js'));
  assert.equal(ask(p, 'what uses config.js'), `config.js is used in ${users.size} places.`);
  assert.match(rows(p)[0], /^Show all/);
  assert.equal(rows(p).length, users.size + 1);
  assert.match(ask(p, 'what does userService.js use'), /^userService\.js uses code in \d+ places\.$/);
  assert.ok(rows(p).includes('userRepository.js'));
  assert.equal(ask(p, 'which tests cover userService.js'), '1 test file reaches userService.js.');
  assert.match(ask(p, 'which tests cover projects.js'), /^No test was found that reaches projects\.js\.$/);
  assert.match(ask(p, 'what is requireAuth'), /^Middleware used by/);
  assert.match(ask(p, 'what breaks if I change bus.js'), /^Changing bus\.js may affect 6 other files\.$/);
  enter(p);
  assert.match(p.text('#side-panel h3'), /Plan a change/);
  assert.match(p.text('#side-panel'), /bus\.js/);
});

test('ask: a name with several meanings can be chosen, and an unknown one is said to be unknown', async () => {
  const p = openPage(generateHtml(await repo({ 'src/one/save.js': 'export function save() { return 1; }', 'src/two/save.js': 'export function save() { return 2; }', 'src/use.js': "import { save } from './two/save.js';\nexport function go() { return save(); }" })));
  ask(p, 'how does go reach save');
  const menu = p.$('.ask-names select');
  assert.match(menu.value, /src\/two\/save\.js#save$/, 'the one that is reached');
  const other = menu.querySelectorAll('option').map((o) => o.value).find((v) => v.endsWith('src/one/save.js#save'));
  menu.value = other; p.send(menu, 'change');
  assert.match(p.text('.ask-answer .lead'), /^No way was found between go and /);
  assert.equal(p.$('.ask-names select').value, other, 'the choice stays');
  ask(p, 'what uses save');
  assert.notEqual(p.$('.ask-names select').value, '', 'a new question starts afresh');
  assert.equal(ask(p, 'how does zzqq reach save'), 'Nothing here is called “zzqq”.');
  assert.doesNotMatch(p.text('#palette-results'), /undefined|null|NaN/);
});

test('ask: every example question offered for a project has an answer', async () => {
  for (const name of ['node-backend', 'react-ts-app', 'nextjs-app', 'laravel-app', 'fastapi-app', 'monorepo']) {
    const { p } = await page(name);
    p.press('k', { ctrlKey: true });
    const offered = rows(p).filter((r) => r.endsWith('?'));
    assert.ok(offered.length >= 2, name);
    for (const q of offered) {
      p.type('#palette-input', '');
      p.named('#palette-results .nm', q).parentNode.parentNode.click();
      assert.doesNotMatch(p.text('.ask-answer .lead'), /^No|undefined/, `${name}: ${q}`);
      assert.ok(rows(p).length, `${name}: ${q}`);
    }
  }
});
