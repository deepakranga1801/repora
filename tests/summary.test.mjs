// The summary that a page opens on: plain words about the project, each leading to the place it is about.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, scanExample } from './helpers.mjs';
import { openPage } from './page.mjs';
import { scanProject, generateHtml, makeSnapshot } from '../dist/sdk/index.js';

const shown = (p) => !p.$('#home').classList.contains('hidden');
const page = async (name, { hash, ...options } = {}) => { const g = await scanExample(name); return { g, p: openPage(generateHtml(g, options), { hash }) }; };
const door = (p, text) => p.named('#home button', text);
const part = (p, title) => p.all('.home-part').find((s) => s.querySelector('h3').textContent === title);
const tab = (p) => p.all('.tab.active').map((t) => t.textContent);
const BROKEN = /undefined|\bnull\b|NaN|\[object/;

test('summary: a page opens on it, unless a view or a place was asked for', async () => {
  const { g, p } = await page('node-backend');
  assert.ok(shown(p));
  assert.deepEqual(tab(p), ['Summary']);
  assert.equal(p.text('#home h2'), g.project.name);
  assert.ok(!shown((await page('node-backend', { view: 'health' })).p), 'made with --view');
  assert.ok(!shown((await page('node-backend', { hash: '#view=orbital' })).p), 'a link to a view');
  const { p: q } = await page('node-backend', { hash: `#view=neural&at=${encodeURIComponent('file:src/app.js')}` });
  assert.ok(!shown(q) && q.text('#insp-name') === 'app.js', 'a link to code');
  assert.ok(shown((await page('node-backend', { hash: '#view=neural&summary=yes' })).p), 'a link to the summary');
});

test('summary: says what each example is, from its scan and in whole sentences', async () => {
  for (const name of ['node-backend', 'react-ts-app', 'nextjs-app', 'laravel-app', 'fastapi-app', 'monorepo']) {
    const { g, p } = await page(name), text = p.text('#home');
    assert.doesNotMatch(text, BROKEN, name);
    assert.match(text, new RegExp(`Health ${Math.round(g.health.score)} of 100`), name);
    const areas = g.nodes.filter((n) => n.kind === 'domain');
    assert.equal(p.all('.home-arc').length, areas.length, name);
    while (p.all('#home .more').length) p.$('#home .more').click();
    assert.deepEqual(p.all('.home-area b').map((b) => b.textContent).sort(), areas.map((a) => a.name).sort(), name);
    assert.ok(p.all('.home-stops li').length, name);
  }
});

test('summary: the findings it counts are those of the scan', async () => {
  const { g, p } = await page('node-backend');
  const grave = g.health.issues.filter((i) => ['critical', 'high', 'medium'].includes(i.severity));
  const rows = p.all('.home-care button').map((b) => b.textContent);
  assert.ok(rows.length > 0 && rows.length <= 3);
  assert.match(rows[0], /^1place handles a secret/, 'the gravest comes first');
  assert.ok(rows.some((r) => r.startsWith(String(g.health.cycles.length)) && /circle/.test(r)) === grave.some((i) => i.category === 'cycles'));
  p.$('.home-care button').click(); p.wait(1000);
  assert.ok(!shown(p));
  assert.deepEqual(tab(p), ['Health']);
  assert.match(p.text('#chips'), /security/);
});

test('summary: every way in leads to its place', async () => {
  const go = async (act) => { const { g, p } = await page('node-backend'); act(p, g); p.wait(1000); assert.ok(!shown(p)); return p; };
  assert.match((await go((p) => door(p, 'Take the tour').click())).text('#side-panel h3'), /Start here/);
  assert.match((await go((p) => door(p, 'Plan a change').click())).text('#side-panel h3'), /Plan a change/);
  assert.deepEqual(tab(await go((p) => door(p, 'Open the chart').click())), ['Map']);
  assert.deepEqual(tab(await go((p) => p.press('Escape'))), ['Map']);
  assert.match((await go((p) => p.press('g'))).text('#side-panel h3'), /Start here/);
  assert.deepEqual(tab(await go((p) => p.press('2'))), ['Flows']);
  const area = await go((p) => p.$('.home-area').click());
  assert.ok(area.text('.tour-name').length);
  const stop = await go((p) => p.$('.home-stops button').click());
  assert.match(stop.text('#side-panel .stop.active'), /src\//);
  const step = await go((p) => part(p, 'How one request travels').querySelector('.home-steps button').click());
  assert.match(step.text('#insp-name'), /^[A-Z]+ \//, 'a request address');
  const flow = await go((p) => door(p, 'See all requests').click());
  assert.deepEqual(tab(flow), ['Flows']);
  assert.match(decodeURIComponent(flow.globals.location.hash), /flow=/);
  const found = await go((p) => { p.press('k', { ctrlKey: true }); p.type('#palette-input', 'src/app.js'); p.press('Enter', { on: p.$('#palette-input') }); });
  assert.equal(found.text('#insp-name'), 'app.js');
});

test('summary: keys that move the chart do nothing under it, and it can be opened again', async () => {
  const { p } = await page('node-backend');
  for (const key of ['a', 'f', 'r', '+', 'ArrowDown', ' ', 'c']) p.press(key);
  assert.ok(shown(p));
  assert.equal(p.$('#activity-btn').getAttribute('aria-pressed'), 'false');
  p.named('#map-shapes button', 'Circle').click(); p.wait(1000);
  assert.equal(p.globals.location.hash, '#view=universe');
  p.press('0');
  assert.ok(shown(p));
  assert.equal(p.globals.location.hash, '#view=universe&summary=yes');
  p.$('#home-tab').click();
  p.press('Escape'); p.wait(1000);
  assert.deepEqual(tab(p), ['Map'], 'back to the view that was open');
});

test('summary: pointing at a part shows its share, and tests come after what they test', async () => {
  const files = { 'package.json': '{"name":"shop"}', 'src/cart/a.ts': 'export const a = 1;', 'src/cart/b.ts': "import { a } from './a';\nexport const b = a;" };
  for (let i = 0; i < 6; i++) files[`tests/t${i}.test.ts`] = "import { b } from '../src/cart/b';\nb;";
  const g = await scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false });
  const p = openPage(generateHtml(g)), rows = p.all('.home-area');
  assert.match(rows[rows.length - 1].textContent, /Testing/);
  assert.match(p.text('.home-dial text'), new RegExp(`^${g.project.totals.files} files`));
  p.send(rows[rows.length - 1], 'pointerenter');
  assert.equal(p.text('.home-dial text'), '6 files');
  assert.equal(p.all('.home-arc.lit').length, 1);
  p.send(rows[rows.length - 1], 'pointerleave');
  assert.equal(p.all('.lit').length, 0);
  assert.equal(part(p, 'How one request travels'), undefined, 'a project without requests has no such part');
});

test('summary: several projects can be chosen between, and an earlier scan is compared with', async () => {
  const a = await scanExample('node-backend'), b = await scanExample('react-ts-app'), p = openPage(generateHtml([a, b]));
  assert.equal(p.text('#home h2'), a.project.name);
  const pick = p.$('.home-projects select');
  pick.value = '1'; p.send(pick, 'change');
  assert.ok(shown(p));
  assert.equal(p.text('#home h2'), b.project.name);

  const now = makeSnapshot(a), before = { ...structuredClone(now), id: 'earlier', createdAt: '2026-01-01T00:00:00.000Z', score: 50 };
  const [first] = Object.keys(before.files);
  delete before.files[first];
  const q = openPage(generateHtml({ ...a, history: { snapshots: [before, now], currentId: now.id } }));
  assert.match(part(q, 'Since the scan before').textContent, new RegExp(`Files: 1 added since .*2026.*Health went from 50 to ${a.health.score}`));
  door(q, 'See what changed').click(); q.wait(1000);
  assert.deepEqual(tab(q), ['Changes']);
  assert.equal(part(openPage(generateHtml({ ...a, history: { snapshots: [now], currentId: now.id } })), 'Since the scan before'), undefined);
});
