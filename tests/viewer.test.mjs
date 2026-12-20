// The viewer as a reader uses it: the real page script runs on a stand-in page (page.mjs), driven by clicks and keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeRepo, scanExample } from './helpers.mjs';
import { openPage } from './page.mjs';
import { scanProject, generateHtml, explainNode, guideProject, planChange, queryGraph, checkRules, makeSnapshot } from '../dist/sdk/index.js';

const open = async (...names) => { const graphs = await Promise.all(names.map(scanExample)); return { g: graphs[0], graphs, p: openPage(generateHtml(graphs.length > 1 ? graphs : graphs[0])) }; };
const drawn = (p) => p.all('.node').map((n) => n.getAttribute('data-id'));
const clickNode = (p, id, more) => p.$(`.node[data-id="${id}"]`).click(more);
/** Goes to a node by way of the search. */
const goTo = (p, text) => { p.press('k', { ctrlKey: true }); p.type('#palette-input', text); p.press('Enter', { on: p.$('#palette-input') }); p.wait(1000); };
const doubleClick = (p, id) => { p.send(p.$(`.node[data-id="${id}"]`), 'dblclick'); p.wait(1000); };
const scan = (files, options) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false, ...options });
const places = (p) => p.all('.node').map((n) => n.getAttribute('transform')).join();
const button = (p, text) => p.named('button', text);
const radio = (p, label) => p.named('#side-panel label', label).querySelector('input');
const box = (p, label) => p.all('label').find((l) => l.textContent.startsWith(label)).querySelector('input');
/** Text that shows a value was missing where the script expected one. */
const BROKEN = /undefined|\bnull\b|NaN|\[object/;

// ===================================================================== viewer.ui.js

test('viewer: the page carries the current version of every viewer script, in order', async () => {
  const html = generateHtml(await scanExample('react-ts-app')), dir = new URL('../src/templates/', import.meta.url);
  let at = 0;
  for (const name of ['viewer.core.js', 'viewer.theme.js', 'viewer.render.js', 'viewer.dial.js', 'viewer.inside.js', 'viewer.orbits.js', 'viewer.neural.js', 'viewer.columns.js', 'viewer.flows.js', 'viewer.links.js', 'viewer.learn.js', 'viewer.lists.js', 'viewer.health.js', 'viewer.changes.js', 'viewer.details.js', 'viewer.code.js', 'viewer.home.js', 'viewer.ask.js', 'viewer.search.js', 'viewer.keys.js', 'viewer.ui.js']) {
    const found = html.indexOf(fs.readFileSync(new URL(name, dir), 'utf8'), at);
    assert.ok(found > 0, name);
    at = found;
  }
});

test('viewer: every view opens by key and by tab, says so, and draws code of the project', async () => {
  for (const example of ['node-backend', 'react-ts-app', 'monorepo']) {
    const { g, p } = await open(example), ids = new Set(g.nodes.map((n) => n.id));
    assert.equal(p.text('#project-name'), g.project.name);
    const tabs = p.all('#view-tabs .tab').map((t) => t.textContent);
    assert.deepEqual(tabs, ['Summary', 'Map', 'Flows', 'Links', 'Health', 'Changes']);
    const ways = tabs.slice(1).flatMap((label, i) => [[label, () => p.press(String(i + 1))], [label, () => p.named('#view-tabs .tab', label).click()]]);
    for (const shape of p.all('#map-shapes button')) ways.push(['Map', () => shape.click()]);
    assert.equal(ways.length, 14);
    for (const [label, open] of ways) {
      open(); p.wait(1000);
      assert.deepEqual(p.all('.tab.active').map((t) => [t.textContent, t.getAttribute('aria-selected')]), [[label, 'true']], example);
      assert.doesNotMatch(p.text('#side-panel') + p.text('#legend') + p.text('#chips') + p.text('#layer-nodes'), BROKEN, `${example}: ${label}`);
      if (label === 'Flows') continue; // its steps have ids of their own
      const nodes = drawn(p);
      assert.ok(nodes.length > 1, `${example}: ${label} is not empty`);
      for (const id of nodes) assert.ok(ids.has(id) || /__external|cluster/.test(id), `${example}: ${label} drew ${id}`);
    }
  }
});

test('viewer: the map keeps its shape, M goes to the next one, and other views have none', async () => {
  const { p } = await open('node-backend'), shape = () => p.all('#map-shapes button').filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.textContent), onMap = () => p.$('#app').classList.contains('on-map');
  p.press('1');
  assert.deepEqual(shape(), ['Layers']);
  const seen = ['Circle', 'Orbits', 'Tree', 'Layers', 'Circle'].map(() => { p.press('m'); p.wait(1000); assert.ok(onMap() && drawn(p).length > 1); return shape()[0]; });
  assert.deepEqual(seen, ['Circle', 'Orbits', 'Tree', 'Layers', 'Circle']);
  p.press('3');
  assert.ok(!onMap());
  assert.deepEqual(shape(), []);
  p.press('1');
  assert.deepEqual(shape(), ['Circle'], 'the shape it had last');
  p.press('4'); p.press('m');
  assert.deepEqual(shape(), ['Circle'], 'M leads back to the map first');
  for (const key of ['6', '7', '8']) { p.press(key); assert.equal(p.text('.tab.active'), 'Map'); }
});

test('viewer: a page opens on a view by its everyday name or by the name it had before', async () => {
  const g = await scanExample('node-backend'), names = { map: 'neural', layers: 'neural', circle: 'universe', orbits: 'orbital', tree: 'hierarchy', flows: 'flow', links: 'deps', health: 'health', changes: 'change' };
  for (const [name, id] of Object.entries(names)) {
    for (const view of [name, id]) {
      const p = openPage(generateHtml(g, { view })), shape = p.all('#map-shapes button').find((b) => b.getAttribute('aria-checked') === 'true');
      assert.ok(p.$('#home').classList.contains('hidden'), view);
      assert.equal(shape ? shape.getAttribute('data-shape') : p.$('.tab.active').getAttribute('data-view'), id, view);
    }
    assert.ok(openPage(generateHtml(g), { hash: `#view=${id}` }).$('#home').classList.contains('hidden'), `an older link to ${id}`);
  }
  for (const view of ['nonsense', 'constructor']) assert.ok(!openPage(generateHtml(g, { view })).$('#home').classList.contains('hidden'), view);
});

test('viewer: more detail draws more, and reset goes back to the whole chart', async () => {
  const { p } = await open('node-backend');
  p.named('#map-shapes button', 'Circle').click();
  const counts = ['Overview', 'Standard', 'Detailed', 'Deep'].map((level) => { p.named('.density button', level).click(); p.wait(1000); return drawn(p).length; });
  assert.ok(counts.every((n, i) => !i || n >= counts[i - 1]) && counts[3] > counts[0], counts.join(' → '));
  goTo(p, 'src/services/userService.js');
  button(p, 'Isolate').click(); p.wait(1000);
  assert.ok(drawn(p).length < counts[3]);
  assert.match(p.text('#chips'), /^Only userService\.js and what it touches/);
  p.press('r'); p.wait(1000);
  assert.equal(drawn(p).length, counts[3]);
  assert.ok(!p.$('#inspector').classList.contains('open'));
});

test('viewer: the inspector describes every kind of node on every tab', async () => {
  const { g, p } = await open('node-backend');
  const picks = ['domain', 'module', 'file', 'symbol', 'external'].map((kind) => g.nodes.find((n) => n.kind === kind));
  picks.push(g.nodes.find((n) => n.type === 'route'), g.nodes.find((n) => n.type === 'model'));
  for (const n of picks) {
    p.press('k', { ctrlKey: true }); p.type('#palette-input', n.name);
    const row = p.all('#palette-results .pr').find((r) => r.querySelector('.nm').textContent.startsWith(n.name) && [n.kind, n.type].includes(r.querySelector('.k').textContent));
    assert.ok(row, `the search finds ${n.id}`);
    row.click(); p.wait(1000);
    assert.equal(p.text('#insp-name'), n.name);
    for (const tab of p.all('#insp-tabs button').map((b) => b.textContent)) {
      p.named('#insp-tabs button', tab).click();
      assert.equal(p.text('#insp-tabs .active'), tab);
      assert.ok(p.text('#insp-body').length > 10, `${n.id}: ${tab}`);
      assert.doesNotMatch(p.text('#insp-body'), BROKEN, `${n.id}: ${tab}`);
    }
    p.named('#insp-tabs button', 'Overview').click();
  }
});

test('viewer: the Impact tab lists who uses a file, and a row leads there', async () => {
  const { p } = await open('node-backend');
  goTo(p, 'src/services/userService.js');
  p.named('#insp-tabs button', 'Impact').click();
  assert.match(p.text('#insp-body .verdict'), /^Changing this may affect \d+ other files?, \d+ routes/);
  assert.match(p.text('#insp-body'), /Tests to run \(1\)/);
  const row = p.all('#insp-body .rel').find((r) => r.querySelector('.n').textContent.endsWith('in userController.js'));
  assert.ok(row);
  row.click(); p.wait(1000);
  assert.match(p.text('#insp-path'), /src\/controllers\/userController\.js/);
});

test('viewer: Shift adds to the selection, Remove takes away, Escape and the empty chart clear it', async () => {
  const { p } = await open('node-backend'), a = 'file:src/app.js', b = 'file:src/server.js';
  p.named('#map-shapes button', 'Layers').click();
  clickNode(p, a);
  assert.equal(p.text('#insp-name'), 'app.js');
  clickNode(p, b, { shiftKey: true });
  assert.equal(p.text('#insp-name'), '2 nodes selected');
  assert.match(p.text('#insp-body'), /server\.js → app\.js/);
  clickNode(p, a, { ctrlKey: true });
  assert.equal(p.text('#insp-name'), 'server.js', 'a second click with Ctrl takes the node out');
  clickNode(p, a, { ctrlKey: true });
  p.$('#insp-body .rel .btn').click();
  assert.equal(p.text('#insp-name'), 'app.js');
  p.press('Escape');
  assert.equal(p.$('#inspector').getAttribute('aria-hidden'), 'true');
  clickNode(p, a);
  p.$('#stage').click();
  assert.equal(p.$('#inspector').getAttribute('aria-hidden'), 'true');
});

test('viewer: search by name with the keyboard', async () => {
  const { p } = await open('node-backend');
  p.press('/');
  assert.ok(p.isShown('palette'));
  assert.equal(p.document.activeElement, p.$('#palette-input'));
  const input = p.type('#palette-input', 'userserv'), first = p.text('#palette-results .active .nm');
  assert.match(first, /^userServ/i);
  assert.match(p.text('#palette-results .active mark'), /^userserv$/i);
  p.press('ArrowDown', { on: input });
  const second = p.text('#palette-results .active .nm');
  assert.equal(p.all('#palette-results .active').length, 1);
  p.press('ArrowDown', { on: input }); p.press('ArrowUp', { on: input });
  assert.equal(p.text('#palette-results .active .nm'), second);
  p.press('ArrowUp', { on: input });
  assert.equal(p.text('#palette-results .active .nm'), first);
  p.press('ArrowDown', { on: input }); p.press('Enter', { on: input }); p.wait(1000);
  assert.ok(!p.isShown('palette'));
  assert.ok(second.startsWith(p.text('#insp-name')));
  p.press('/'); p.press('Escape', { on: p.$('#palette-input') });
  assert.ok(!p.isShown('palette'));
  assert.ok(p.$('#inspector').classList.contains('open'), 'Escape closes the search only');
  assert.equal(p.document.activeElement, p.$('#stage'), 'the keyboard goes back to the chart');
  p.press('/'); p.press('Enter', { on: p.type('#palette-input', 'mailer.js'), shiftKey: true }); p.wait(1000);
  assert.equal(p.text('#insp-name'), '2 nodes selected', 'Shift Enter adds to the selection');
});

test('viewer: search by query shows the same code as the graph, and says what is wrong with a bad one', async () => {
  const { g, p } = await open('node-backend'), query = 'type:controller kind:file', expected = queryGraph(g, query).nodes.map((n) => n.name).sort();
  assert.ok(expected.length > 1);
  p.press('/'); p.type('#palette-input', query);
  assert.deepEqual(p.all('#palette-results .pr').slice(1).map((r) => r.querySelector('.nm').textContent).sort(), expected);
  p.named('#palette-results .nm', `Show all ${expected.length} on the chart`).parentNode.parentNode.click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), `${expected.length} nodes selected`);
  p.press('/'); p.type('#palette-input', 'complexty>3');
  assert.match(p.text('#palette-results'), /complexty/);
  p.type('#palette-input', 'zzzqqq');
  assert.match(p.text('#palette-results'), /^No matches/);
  p.type('#palette-input', '');
  p.named('#palette-results .nm', 'Complex functions without tests').parentNode.parentNode.click();
  assert.match(p.$('#palette-input').value, /^type:function/, 'an example fills in its query');
});

test('viewer: keys do nothing while someone types', async () => {
  const { p } = await open('node-backend');
  p.press('p');
  const field = p.$('#side-panel textarea');
  for (const key of ['g', '2', 'Escape', '/']) p.press(key, { on: field });
  assert.equal(p.text('#side-panel h3'), 'Plan a change');
  assert.equal(p.text('.tab.active'), 'Map');
  assert.ok(!p.isShown('palette'));
  p.press('g', { ctrlKey: true });
  assert.equal(p.text('#side-panel h3'), 'Plan a change', 'shortcuts of the browser are left alone');
});

test('viewer: filters take code off the chart, and reset brings it back', async () => {
  const { g, p } = await open('node-backend');
  p.named('#map-shapes button', 'Circle').click(); p.$('#filters-btn').click(); p.wait(1000);
  const before = drawn(p), domain = g.nodes.find((n) => n.kind === 'domain' && before.filter((id) => id === n.id).length);
  const row = box(p, domain.name);
  row.click();
  assert.ok(!drawn(p).includes(domain.id));
  assert.equal(p.text('#side-panel h3'), 'Filters');
  row.click();
  assert.deepEqual(drawn(p).sort(), [...before].sort());
  const links = p.all('#layer-edges .edge').length;
  box(p, 'Confirmed').click();
  assert.ok(p.all('#layer-edges .edge').length < links);
  button(p, 'Reset filters').click();
  assert.equal(p.all('#layer-edges .edge').length, links);
  assert.ok(box(p, 'Confirmed').checked);
});

test('viewer: the flow list can be narrowed, and a flow draws its own steps', async () => {
  const { g, p } = await open('node-backend'), flow = g.flows.backend.find((f) => f.title === 'GET /api/projects');
  p.press('2');
  const rows = () => p.all('#side-panel .list-item'), all = rows().length;
  p.type('#side-panel input', 'api/projects');
  assert.ok(rows().length && rows().length < all);
  assert.ok(rows().every((r) => /api\/projects/i.test(r.textContent + r.getAttribute('title'))));
  rows().find((r) => r.querySelector('.lt').textContent === flow.title).click(); p.wait(1000);
  assert.deepEqual(drawn(p).sort(), flow.nodes.map((n) => n.id).sort());
  assert.equal(p.text('#side-panel .list-item.active .lt'), flow.title);
  assert.equal(p.$('#side-panel input').value, 'api/projects', 'the search stays while flows are tried');
  p.type('#side-panel input', 'no such thing');
  assert.match(p.text('#side-panel .empty'), /^No flow has that/);
});

/** An Express app with one route that calls `helpers` functions of one file and one of each of 30 others, and `more` small routes. */
const bigBackend = (helpers, more = 0) => {
  const many = Array.from({ length: helpers }, (_, i) => `many${i}`), few = Array.from({ length: 30 }, (_, i) => `few${i}`);
  return scan({
    'package.json': '{"name":"big","dependencies":{"express":"4"}}',
    'src/many.js': many.map((n) => `exports.${n} = function ${n}() { return 1; };`).join('\n'),
    ...Object.fromEntries(few.map((n) => [`src/${n}.js`, `exports.${n} = function ${n}() { return 2; };`])),
    'src/app.js': `const express = require('express');\nconst app = express();\nconst { ${many.join(', ')} } = require('./many');\n${few.map((n) => `const { ${n} } = require('./${n}');`).join('\n')}\nfunction small() { return 1; }\nfunction load(req, res) { ${[...many, ...few].slice(0, 36).map((n) => `${n}();`).join(' ')} res.json({}); }\napp.get('/big/data', load);\n${Array.from({ length: more }, (_, i) => `app.get('/api/${i < 40 ? `area${i % 4}` : 'bulk'}/r${i}', small);`).join('\n')}\n`,
  });
};
const openFlow = (p, title) => { p.type('#side-panel input', title); p.all('#side-panel .list-item').find((r) => r.querySelector('.lt').textContent === title).click(); p.wait(1000); };
const spot = (el) => el.getAttribute('transform').match(/translate\(([-\d.]+),([-\d.]+)\)/).slice(1).map(Number);

test('viewer: a big flow fits the window, and every step can be opened', async () => {
  const g = await bigBackend(25), p = openPage(generateHtml(g)), flow = g.flows.backend.find((f) => f.title === 'GET /big/data');
  assert.ok(flow.nodes.length > 30);
  p.press('2'); openFlow(p, flow.title);
  const label = (el) => el.querySelector('.lab').textContent, rows = () => p.all('.node'), bundles = () => p.all('.node.bundle');
  const height = () => { const ys = rows().map((r) => spot(r)[1]); return Math.max(...ys) - Math.min(...ys); };
  assert.ok(rows().length < flow.nodes.length && height() < 900, `${rows().length} rows, ${height()} high`);
  assert.ok(bundles().some((b) => /^many\.js25 steps/.test(label(b))), bundles().map(label).join());
  assert.ok(bundles().some((b) => /^\d+ morefrom \d+ other files/.test(label(b))));
  const route = rows().find((r) => r.getAttribute('data-id') === flow.nodes[0].id);
  assert.ok(rows().every((r) => r === route || spot(r)[0] > spot(route)[0]), 'what a route calls stands after it');
  // open the bundle and go through it
  const seen = new Set(), steps = () => drawn(p).filter((id) => id.includes('many.js'));
  bundles().find((b) => label(b).startsWith('many.js')).click(); p.wait(500);
  const x = spot(p.$(`.node[data-id="${steps().find((id) => !id.startsWith('b'))}"]`))[0];
  for (let i = 0; i < 12; i++) {
    for (const id of steps()) if (!id.startsWith('bundle')) seen.add(id);
    assert.ok(height() < 900);
    const down = bundles().find((b) => /^\d+ more$/.test(label(b)));
    if (!down) break;
    down.click(); p.wait(300);
  }
  assert.equal(seen.size, 25);
  assert.ok(bundles().some((b) => /^\d+ above$/.test(label(b))));
  const transform = p.$('#world').getAttribute('transform'), [, tx, k] = transform.match(/translate\(([-\d.]+),.*scale\(([\d.]+)/).map(Number);
  for (let i = 0; i < 30; i++) { p.send(p.$('#stage'), 'wheel', { deltaY: -100, clientX: tx + x * k, clientY: 300 }); p.wait(50); }
  assert.ok(!bundles().some((b) => / above$/.test(label(b))), 'the wheel goes back up');
  assert.equal(p.$('#world').getAttribute('transform'), transform, 'and does not zoom');
  bundles().find((b) => label(b).startsWith('Back')).click(); p.wait(500);
  assert.ok(bundles().some((b) => label(b).startsWith('many.js')));
  // everything at once is still possible
  const choice = p.$('#view-controls select');
  choice.value = 'all'; p.send(choice, 'change'); p.wait(1000);
  assert.deepEqual(drawn(p).sort(), flow.nodes.map((n) => n.id).sort());
});

test('viewer: links of steps that share a row are joined, and none is lost', async () => {
  const g = await bigBackend(25), p = openPage(generateHtml(g)), flow = g.flows.backend.find((f) => f.title === 'GET /big/data');
  p.press('2'); openFlow(p, flow.title);
  const load = flow.nodes.find((n) => n.label.endsWith('load')), into = new Set(flow.edges.filter((e) => e.from === load.id).map((e) => e.to));
  const alone = drawn(p).filter((id) => into.has(id)).length, bundles = p.all('.node.bundle').length;
  clickNode(p, load.id); p.wait(1000);
  assert.ok(p.all('.node.bundle').every((b) => b.classList.contains('hl')), 'the caller is linked to each bundle');
  assert.equal(p.all('.node.hl').length, alone + bundles + 2, 'itself, its route, and all it calls');
});

test('viewer: the search opens the bundle that holds a step', async () => {
  const g = await bigBackend(25), p = openPage(generateHtml(g)), step = g.nodes.find((n) => n.name === 'many24');
  p.press('2'); openFlow(p, 'GET /big/data');
  assert.ok(!drawn(p).includes(step.id));
  goTo(p, 'many24');
  assert.equal(p.text('.tab.active'), 'Flows');
  assert.ok(p.$(`.node[data-id="${step.id}"]`).classList.contains('selected'));
});

test('viewer: many flows are listed by area, and none is left out', async () => {
  const p = openPage(generateHtml(await bigBackend(3, 340)));
  p.press('2');
  const areas = () => p.all('#side-panel .area').map((a) => [a.querySelector('.area-name').textContent, a.querySelector('.count').textContent]);
  assert.deepEqual(areas(), [['/area0', '10'], ['/area1', '10'], ['/area2', '10'], ['/area3', '10'], ['/bulk', '300'], ['Everything else', '1']]);
  const rows = () => p.all('#side-panel .list-item').length, before = rows();
  p.all('#side-panel .area').find((a) => a.textContent.includes('/bulk')).click();
  assert.equal(rows(), before + 25);
  for (let more; (more = p.all('#side-panel .more-flows')[0]);) more.click();
  assert.equal(rows(), before + 300);
  p.type('#side-panel input', '/bulk/r339');
  assert.equal(rows(), 1, 'the search reaches the very last');
  p.type('#side-panel input', 'few2');
  assert.match(p.text('#side-panel .list-item .ls'), /^goes through .*few2/);
});

test('viewer: lanes follow what happens: a trigger first, and what an event sets off after it', async () => {
  const { g, p } = await open('node-backend');
  p.press('2');
  const x = (n) => spot(p.all('.node').find((el) => el.getAttribute('data-id') === n.id))[0];
  for (const flow of [...g.flows.jobs, ...g.flows.events]) {
    openFlow(p, flow.title);
    const first = flow.nodes[0];
    for (const n of flow.nodes) assert.ok(x(n) >= x(first), `${flow.title}: ${n.label}`);
    if (flow.kind !== 'event') continue;
    const channel = flow.nodes.find((n) => n.layer === 'event' || n.layer === 'queue');
    assert.ok(x(first) < x(channel));
    for (const e of flow.edges.filter((e) => e.from === channel.id)) assert.ok(x(channel) < x(flow.nodes.find((n) => n.id === e.to)), flow.title);
  }
});

test('viewer: the map of a big website opens one page at a time', async () => {
  const files = { 'package.json': '{"name":"site","dependencies":{"next":"14","react":"18"}}', 'components/Nav.tsx': 'export function Nav() { return <nav/>; }\n' };
  for (let i = 0; i < 60; i++) files[`app/p${i}/page.tsx`] = `import { Nav } from '../../components/Nav';\nexport default function P${i}() { return <Nav/>; }\n`;
  const p = openPage(generateHtml(await scan(files)));
  p.press('2'); p.wait(1000);
  assert.equal(p.all('.lane-title').map((t) => t.textContent)[0], 'Pages');
  assert.match(p.text('.column-count'), /^1–\d+ of 60$/);
  const page = p.all('.node').find((n) => n.querySelector('.lab').textContent === '/p10');
  page.click(); p.wait(1000);
  assert.deepEqual(p.all('#crumbs button').map((b) => b.textContent), ['site', '/p10']);
  assert.ok(p.all('.node').some((n) => n.querySelector('.lab').textContent === 'Nav'));
  p.press('ArrowRight'); p.wait(500);
  assert.equal(p.all('#crumbs button').at(-1).textContent, 'Nav');
  const choice = p.$('#view-controls select');
  choice.value = 'whole'; p.send(choice, 'change'); p.wait(1000);
  assert.match(p.text('#chips'), /20 parts left out here/);
  assert.equal(p.all('.node').length, 1 + 40 + 40);
});

/** Opens every group and presses every “Show more” in the findings, and gives the rows. */
const allFindings = (p) => {
  for (let i = 0; i < 400; i++) {
    const next = p.all('#findings .more')[0] || p.all('#findings .finding-group').find((b) => b.getAttribute('aria-expanded') === 'false');
    if (!next) break;
    next.click();
  }
  return p.all('#findings .finding');
};

test('viewer: every finding can be reached, by severity, topic, problem, file and name', async () => {
  const { g, p } = await open('laravel-app'), issues = g.health.issues, severity = issues[0].severity;
  p.press('4'); p.wait(1000);
  const select = (label) => p.all('#side-panel select').find((s) => s.getAttribute('aria-label') === label);
  assert.equal(allFindings(p).length, issues.length);
  p.choose(select('Grouped by'), 'file');
  assert.equal(allFindings(p).length, issues.length);
  p.choose(select('Severity'), severity);
  const rows = allFindings(p);
  assert.equal(rows.length, issues.filter((i) => i.severity === severity).length);
  assert.ok(rows.every((r) => r.querySelector('.sev').textContent === severity));
  const none = ['critical', 'high', 'medium', 'low', 'info'].find((s) => !issues.some((i) => i.severity === s));
  if (none) { p.choose(select('Severity'), none); assert.match(p.text('#findings'), /No findings in this selection/); }
  p.choose(select('Severity'), '');
  const one = issues.find((i) => i.path), name = one.path.split('/').pop();
  p.type('#side-panel input', name);
  assert.equal(allFindings(p).length, issues.filter((i) => `${i.title} ${i.message} ${i.path}`.includes(name)).length);
});

test('viewer: a health topic colours the chart, and the panel follows the reader into a part', async () => {
  const { g, p } = await open('node-backend'), issues = g.health.issues, topic = g.health.categories.find((c) => issues.some((i) => i.category === c.key));
  const about = issues.filter((i) => i.category === topic.key), colours = () => p.all('.node circle').map((c) => c.getAttribute('fill')).join();
  p.press('4'); p.wait(1000);
  const before = colours(), row = () => p.$(`[data-key="topic:${topic.key}"]`);
  row().click(); p.wait(1000);
  assert.notEqual(colours(), before);
  assert.equal(row().getAttribute('aria-expanded'), 'true');
  assert.match(p.text('#chips'), /^Coloured by findings/);
  assert.equal(allFindings(p).length, about.length);
  button(p, 'Show health').click(); p.wait(1000);
  assert.equal(colours(), before);
  const domainOf = (id) => { let n = g.nodes.find((x) => x.id === id); while (n && n.kind !== 'domain') n = g.nodes.find((x) => x.id === n.parent); return n && n.id; };
  const domain = g.nodes.find((n) => n.kind === 'domain' && drawn(p).includes(n.id) && issues.some((i) => domainOf(i.nodeId) === n.id)), inside = issues.filter((i) => domainOf(i.nodeId) === domain.id);
  doubleClick(p, domain.id);
  assert.equal(p.text('#side-panel .verdict'), trail(p).at(-1));
  const part = p.text('#side-panel .verdict');
  const rows = allFindings(p);
  assert.equal(rows.length, inside.length);
  rows[0].click(); p.wait(1000);
  assert.ok(p.$('#inspector').classList.contains('open'));
  assert.equal(p.text('#side-panel .verdict'), part, 'a click in the list does not change the list');
  button(p, 'Whole project').click();
  assert.equal(allFindings(p).length, issues.length);
});

test('viewer: a broken architecture rule leads to the code that breaks it', async () => {
  const g = structuredClone(await scanExample('node-backend'));
  g.rules = checkRules(g, [{ name: 'no-db-file', forbid: 'path:src/db.js kind:file' }, { name: 'no-cycles', noCycles: true }, { name: 'no-app-to-db', from: 'path:src/server.js kind:file', mustNotUse: 'path:src/app.js kind:file' }]);
  const p = openPage(generateHtml(g)), card = (rule) => p.all('#side-panel .issue').find((c) => c.querySelector('.h').textContent.endsWith(rule));
  p.press('4');
  assert.match(p.text('#side-panel'), /Architecture rules: 3 broken places/);
  card('no-db-file').click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), 'db.js');
  card('no-app-to-db').click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), '2 nodes selected');
});

test('viewer: exports hold the graph, the chart and the reports', async () => {
  const { g, p } = await open('node-backend');
  const take = (name) => { p.$('#export-btn').click(); p.all('.menu-item').find((b) => b.textContent.startsWith(name)).click(); assert.ok(!p.isShown('popover')); return p.lastFile(); };
  const graph = take('Architecture graph');
  assert.equal(graph.name, 'orbit-api.repora.json');
  assert.deepEqual(JSON.parse(graph.text), JSON.parse(JSON.stringify(g)));
  const svg = take('Current view');
  assert.match(svg.text, /^<\?xml[^>]*>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  for (const id of drawn(p)) assert.ok(svg.text.includes(`data-id="${id}"`), id);
  for (const [name, expected] of [['Architecture report', /## Domains/], ['Dependency report', /src\/config\.js/], ['Health report', /\*\*Score:\*\* \d+/], ['Flow report', /GET \/api\/projects/]]) {
    const { text } = take(name);
    assert.match(text, expected, name);
    assert.doesNotMatch(text, BROKEN, name);
  }
});

test('viewer: menus close on a second click, on Escape and on a click elsewhere', async () => {
  const { p } = await open('node-backend'), btn = p.$('#settings-btn');
  const closers = [() => btn.click(), () => p.press('Escape'), () => p.send(p.$('#stage'), 'pointerdown')];
  for (const close of closers) { btn.click(); assert.ok(p.isShown('popover')); close(); assert.ok(!p.isShown('popover')); }
  btn.click();
  box(p, 'Motion').click();
  assert.ok(p.$('#app').classList.contains('reduced'));
  button(p, 'Keyboard shortcuts').click();
  assert.match(p.text('#popover'), /Plan a change/);
});

/** The scan chosen to compare from, or to. */
const scanMenu = (p, label) => p.all('#side-panel .field').find((l) => l.textContent.startsWith(label)).querySelector('select');
/** A project with `n` files, and its history: an old scan of other code, then scans of the code as it is. */
const withHistory = async (n, changed, scans = 3) => {
  const g = await manyFiles(n), now = makeSnapshot(g), old = structuredClone(now);
  for (const path of changed) old.files[path][0] = 'other';
  const at = (s, day) => ({ ...structuredClone(s), id: `scan-${day}`, createdAt: `2026-01-0${day}T00:00:00.000Z` });
  g.history = { snapshots: [at(old, 1), ...Array.from({ length: scans }, (_, i) => at(now, i + 2))], currentId: `scan-${scans + 1}` };
  return g;
};

test('viewer: Changes of a big project starts with the latest scans that differ, and draws only what changed', async () => {
  const paths = Array.from({ length: 10 }, (_, i) => `src/utils/part${i + 5}.js`), g = await withHistory(200, paths), p = openPage(generateHtml(g));
  p.press('5'); p.wait(1000);
  assert.equal(p.text('.change-head .verdict'), `${paths.length} files changed`);
  assert.match(p.text('#scan-history'), /^2 scans without changes/);
  assert.deepEqual(filesDrawn(p).map((id) => id.replace(/^file:/, '')).sort(), [...paths].sort(), 'all of them, and nothing else');
  const order = p.all('#changed-files .change-row').map((r) => r.getAttribute('title'));
  assert.deepEqual([...order].sort(), [...paths].sort());
  p.type('#side-panel input', paths[0].split('/').pop());
  assert.deepEqual(p.all('#changed-files .change-row').map((r) => r.getAttribute('title')), [paths[0]]);
  detail(p, 'Detailed'); p.choose(p.$('#view-controls select'), 'all'); p.wait(1000);
  assert.ok(filesDrawn(p).length >= 200, 'Everything has the unchanged files too');
  p.choose(p.$('#view-controls select'), 'changed'); p.wait(1000);
  const other = g.nodes.find((n) => n.kind === 'file' && !paths.includes(n.path));
  goTo(p, other.path);
  assert.ok(drawn(p).includes(other.id), 'a search finds unchanged code as well');
  assert.notEqual(p.$('#view-controls select').value, 'changed');
});

test('viewer: scans of the same code say that nothing changed, and show the whole project', async () => {
  const p = openPage(generateHtml(await withHistory(30, [])));
  p.press('5'); p.wait(1000);
  assert.equal(p.text('.change-head .verdict'), 'Nothing changed');
  assert.match(p.text('.change-head'), /All 4 scans hold the same code/);
  assert.match(p.text('#chips'), /Nothing changed between these two scans/);
  assert.ok(drawn(p).length > 1);
});

test('viewer: loading files adds a project or a snapshot, and refuses anything else', async () => {
  const { g, p } = await open('node-backend'), other = await scanExample('fastapi-app');
  const load = async (text) => { const input = p.$('#file-input'); input.files = [{ size: text.length, text: async () => text }]; p.send(input, 'change'); await new Promise(setImmediate); p.wait(100); return p.text('#toast'); };
  assert.equal(await load('{ not json'), 'Not valid JSON');
  const huge = p.$('#file-input');
  huge.files = [{ size: 300 * 1024 * 1024, text: () => assert.fail('a file this large is not read') }];
  p.send(huge, 'change'); await new Promise(setImmediate);
  assert.equal(p.text('#toast'), 'File too large');
  assert.equal(await load('{"some":"thing"}'), 'No architecture graph found in that file');
  assert.equal(p.text('#project-name'), g.project.name);
  assert.equal(await load(JSON.stringify(other)), `Loaded ${other.project.name}`);
  assert.equal(p.text('#project-name'), other.project.name);
  p.choose(p.$('#project-select'), '0');
  assert.equal(p.text('#project-name'), g.project.name);

  const older = structuredClone(g);
  older.generatedAt = '2020-01-01T00:00:00.000Z';
  older.nodes = older.nodes.filter((n) => n.path !== 'src/jobs/cleanup.js');
  older.edges = older.edges.filter((e) => ![e.source, e.target].some((id) => id.includes('src/jobs/cleanup.js')));
  delete older.history;
  assert.match(await load(JSON.stringify(older)), /Added 1 snapshot/);
  p.wait(1000);
  assert.equal(p.text('.tab.active'), 'Changes');
  assert.equal(p.text('.change-head .verdict'), '1 file changed');
  assert.match(p.text('.change-head .sevs'), /^1 added$/);
  assert.ok(p.all('#changed-files .change-row').some((r) => r.getAttribute('title') === 'src/jobs/cleanup.js'));
  const choices = scanMenu(p, 'From').querySelectorAll('option').length;
  await load(JSON.stringify(older));
  assert.equal(scanMenu(p, 'From').querySelectorAll('option').length, choices, 'the same snapshot is not added twice');
  p.choose(scanMenu(p, 'From'), String(choices - 1)); p.choose(scanMenu(p, 'To'), '0');
  assert.match(p.text('.change-head .sevs'), /^1 removed$/, 'and the other way round');
});

test('viewer: a file that only an older scan had is named, but leads nowhere', async () => {
  const { g, p } = await open('node-backend'), older = structuredClone(g), file = older.nodes.find((n) => n.path === 'src/app.js' && n.kind === 'file');
  older.generatedAt = '2020-01-01T00:00:00.000Z';
  older.nodes.push({ ...file, id: 'file:src/gone.js', name: 'gone.js', path: 'src/gone.js' });
  delete older.history;
  const input = p.$('#file-input'), text = JSON.stringify(older);
  input.files = [{ size: text.length, text: async () => text }];
  p.send(input, 'change'); await new Promise(setImmediate); p.wait(1000);
  assert.ok(drawn(p).includes('ghost:src/gone.js'), 'it is drawn where it was');
  p.all('#changed-files .change-row').find((r) => r.getAttribute('title') === 'src/gone.js').click();
  assert.equal(p.text('#toast'), 'File no longer exists in the current scan');
  assert.equal(p.$('#inspector').getAttribute('aria-hidden'), 'true');
});

test('viewer: a file without a scan says what to do', async () => {
  const html = generateHtml(await scanExample('node-backend'));
  const p = openPage(html.replace(/(<script id="repora-data"[^>]*>)[\s\S]*?(<\/script>)/, '$1{ damaged$2'));
  assert.match(p.text('.notice'), /No scan in this file/);
  assert.ok(!p.isShown('tools'));
});

test('viewer: names from the scanned code stay text', async () => {
  const g = structuredClone(await scanExample('node-backend')), evil = '<img src=x onerror=alert(1)>';
  g.project.name = evil; g.project.description = evil;
  const file = g.nodes.find((n) => n.path === 'src/app.js');
  Object.assign(file, { name: evil, description: evil, meta: { ...file.meta, doc: evil } });
  for (const i of g.health.issues) i.message = `${evil} | a_b`;
  const p = openPage(generateHtml(g));
  for (const key of ['g', '1', '2', '4', '7']) { p.press(key); p.wait(1000); }
  goTo(p, 'src/app.js'); p.press('p');
  assert.equal(p.text('#project-name'), evil);
  assert.equal(p.text('#insp-name'), evil);
  assert.equal(p.all('img').length, 0);
  p.$('#export-btn').click(); p.all('.menu-item').find((b) => b.textContent.startsWith('Health report')).click();
  assert.ok(p.lastFile().text.includes('\\<img src=x onerror=alert(1)\\> \\| a\\_b'), 'nor do they become Markdown');
});

test('viewer: the controls of each view change what it draws', async () => {
  const { g, p } = await open('node-backend'), kindOf = (id) => g.nodes.find((n) => n.id === id)?.kind, select = () => p.$('#view-controls select');
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  p.choose(select(), 'h'); p.wait(1000);
  const lying = places(p);
  p.choose(select(), 'v'); p.wait(1000);
  assert.notEqual(places(p), lying, 'Hierarchy stands up');
  p.press('3'); p.wait(1000);
  for (const kind of ['domain', 'file']) {
    p.choose(select(), kind); p.wait(1000);
    assert.ok(drawn(p).some((id) => kindOf(id) === kind) && drawn(p).every((id) => [kind, 'external'].includes(kindOf(id))), kind);
  }
  box(p, 'Cycles only').click(); p.wait(1000);
  assert.deepEqual(drawn(p).sort(), [...new Set(g.health.cycles.flatMap((c) => c.path))].sort(), 'the same cycles as in the Health report');
  p.press('4'); p.wait(1000);
  const colours = () => p.all('.node circle').map((c) => c.getAttribute('fill')).join(), byHealth = colours();
  p.choose(select(), 'coupling'); p.wait(1000);
  assert.notEqual(colours(), byHealth);
  p.named('#map-shapes button', 'Layers').click(); p.wait(1000);
  clickNode(p, 'file:src/services/userService.js'); p.wait(1000);
  assert.match(p.text('#signal-chip'), /^The signal from userService\.js reaches/);
  p.choose(select(), 'users'); p.wait(1000);
  assert.match(p.text('#signal-chip'), /^A change to userService\.js can reach/);
});

// the Hierarchy view, one branch at a time
const trail = (p) => p.all('#crumbs button').map((b) => b.textContent);
const titles = (p) => p.all('.lane-title').map((t) => t.textContent);
const ranges = (p) => p.all('.column-count').map((t) => t.textContent);
const openRow = (p, id) => { clickNode(p, id); p.wait(1000); };
const bigProject = () => scan({
  ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`src/utils/part${i}.js`, `export function p${i}() { return ${i}; }\n`])),
  'src/components/Menu.jsx': 'export function Menu() { return <nav />; }\n', 'src/components/Bar.jsx': 'export function Bar() { return <nav />; }\n',
});

test('viewer: Hierarchy opens one branch at a time, and names the way', async () => {
  const { g, p } = await open('node-backend'), node = (id) => g.nodes.find((n) => n.id === id);
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  assert.deepEqual(titles(p), ['Domains', 'Modules', 'Files']);
  const start = trail(p);
  p.named('#map-shapes button', 'Layers').click(); goTo(p, 'src/services/userService.js'); p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  assert.equal(trail(p).at(-1), 'userService.js', 'it opens at what was selected before');
  p.press('r'); p.wait(1000);
  assert.deepEqual(trail(p), start);
  const file = node('file:src/services/userService.js'), module = node(file.parent), domain = node(module.parent);
  openRow(p, domain.id);
  assert.ok(!p.$('#inspector').classList.contains('open'), 'opening a part does not cover the chart');
  openRow(p, module.id);
  assert.deepEqual(trail(p).slice(0, 2), [g.project.name, domain.name]);
  const files = g.nodes.filter((n) => n.kind === 'file' && n.parent === module.id).map((n) => n.id);
  assert.deepEqual(drawn(p).filter((id) => id.startsWith('file:')).sort(), files.sort(), 'only the files of the open module');
  openRow(p, module.id);
  assert.ok(p.$('#inspector').classList.contains('open'), 'a second click explains the part');
  openRow(p, file.id);
  assert.equal(p.text('#insp-name'), 'userService.js');
  assert.equal(titles(p).at(-1), 'Functions and types');
  assert.equal(trail(p).at(-1), 'userService.js');
  assert.ok(p.all('.node .lab').every((l) => l.style.display !== 'none'), 'every name shows');
  p.named('#crumbs button', domain.name).click(); p.wait(1000);
  assert.deepEqual(trail(p), [g.project.name, domain.name]);
});

test('viewer: Hierarchy shows a long list in part, and scrolls through all of it', async () => {
  const g = await bigProject(), p = openPage(generateHtml(g)), file = g.nodes.find((n) => n.path === 'src/utils/part7.js' && n.kind === 'file');
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  openRow(p, g.nodes.find((n) => n.id === file.parent).parent); openRow(p, file.parent);
  const listed = () => drawn(p).filter((id) => id.startsWith('file:')), first = listed(), page = first.length;
  assert.ok(page > 5 && page < 40);
  assert.equal(ranges(p).at(-1), `1–${page} of 300`);
  assert.ok(Number(p.$('#world').getAttribute('transform').match(/scale\(([\d.]+)/)[1]) > 0.8, 'at a readable size');
  const seen = new Set(first);
  for (let i = 0; i < 60; i++) {
    const down = p.all('.node').find((n) => n.getAttribute('data-id').startsWith('more:down'));
    if (!down) break;
    down.click(); p.wait(500);
    for (const id of listed()) seen.add(id);
  }
  assert.equal(seen.size, 300, 'every file can be reached');
  assert.match(ranges(p).at(-1), /–300 of 300$/);
  const wheel = (deltaY, more) => { const [, x] = p.$('#world').getAttribute('transform').match(/translate\(([-\d.]+)/), k = p.$('#world').getAttribute('transform').match(/scale\(([\d.]+)/)[1]; p.send(p.$('#stage'), 'wheel', { deltaY, clientX: Number(x) + 700 * k, clientY: 300, ...more }); p.wait(300); };
  for (let i = 0; i < 120; i++) wheel(-100);
  assert.deepEqual(listed(), first, 'the wheel goes back up to the start');
  const before = p.$('#world').getAttribute('transform');
  wheel(-100, { ctrlKey: true });
  assert.notEqual(p.$('#world').getAttribute('transform'), before, 'with Ctrl it zooms');
});

test('viewer: Hierarchy follows the search, also deep into a long list', async () => {
  const g = await bigProject(), p = openPage(generateHtml(g));
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  goTo(p, 'part250.js');
  assert.equal(p.text('.tab.active'), 'Map');
  assert.equal(trail(p).at(-1), 'part250.js');
  assert.ok(p.$('.node[data-id="file:src/utils/part250.js"]').classList.contains('open'));
});

test('viewer: Hierarchy by folder is the folders on disk', async () => {
  const { g, p } = await open('node-backend');
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  p.choose(p.all('#view-controls select')[1], 'folder'); p.wait(1000);
  const paths = g.nodes.filter((n) => n.kind === 'file').map((n) => n.path), top = new Set(paths.map((x) => x.split('/')[0]));
  assert.deepEqual(p.all('.node .lab').map((l) => l.textContent).sort(), [...top].sort());
  openRow(p, 'folder:src');
  const inSrc = drawn(p).filter((id) => /^(folder|file):src\//.test(id)), firstFile = inSrc.findIndex((id) => id.startsWith('file:'));
  assert.ok(firstFile > 0 && inSrc.slice(firstFile).every((id) => id.startsWith('file:')), 'folders come before files');
  openRow(p, 'file:src/app.js'); openRow(p, 'folder:src/jobs');
  assert.ok(!p.$('#inspector').classList.contains('open'), 'a folder has no explanation, so that of the file goes');
  openRow(p, 'folder:src/services');
  assert.deepEqual(trail(p), [g.project.name, 'src', 'services']);
  assert.deepEqual(drawn(p).filter((id) => id.startsWith('file:src/services/')).sort(), paths.filter((x) => x.startsWith('src/services/')).map((x) => 'file:' + x).sort());
  openRow(p, 'file:src/services/userService.js');
  assert.equal(p.text('#insp-name'), 'userService.js');
  p.$('#insp-close').click(); p.wait(1000);
  openRow(p, 'folder:src/jobs');
  assert.ok(!p.$('#inspector').classList.contains('open'), 'a folder has no explanation of its own');
  openRow(p, 'folder:src/jobs');
  assert.deepEqual(trail(p), [g.project.name, 'src'], 'a second click closes a folder');
  const system = g.nodes.find((n) => n.kind === 'external' && n.type !== 'package');
  goTo(p, system.name);
  assert.equal(trail(p).at(-1), system.name, 'what is in no folder is shown by purpose');
  assert.equal(p.all('#view-controls select')[1].value, 'domain');
});

test('viewer: Hierarchy goes along with the arrow keys, the order and the filters', async () => {
  const { g, p } = await open('node-backend'), at = () => p.all('.node.open').at(-1)?.getAttribute('data-id'), arrow = (key) => { p.press(key); p.wait(1000); };
  p.named('#map-shapes button', 'Tree').click(); p.wait(1000);
  openRow(p, g.nodes.find((n) => n.kind === 'domain' && n.name === 'Services')?.id ?? g.nodes.find((n) => n.kind === 'domain').id);
  const domain = at();
  arrow('ArrowDown');
  assert.notEqual(at(), domain);
  arrow('ArrowUp');
  assert.equal(at(), domain);
  arrow('ArrowRight');
  assert.equal(g.nodes.find((n) => n.id === at()).parent, domain);
  arrow('ArrowLeft');
  assert.equal(at(), domain);
  p.choose(p.all('#view-controls select')[2], 'name'); p.wait(1000);
  const names = p.all('.node').filter((n) => n.getAttribute('data-id').startsWith('domain:')).map((n) => n.querySelector('.lab').textContent);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  p.$('#filters-btn').click(); p.wait(1000);
  assert.equal(titles(p).length, 2, 'next to a panel, only the columns that fit');
  box(p, g.nodes.find((n) => n.id === domain).name).click(); p.wait(1000);
  assert.ok(!drawn(p).includes(domain));
  p.$('#filters-btn').click(); p.press('r'); p.wait(1000);
  assert.deepEqual(titles(p), ['Domains', 'Modules', 'Files']);
});

test('viewer: a whole tree too long for the window starts at its beginning, readable', async () => {
  const p = openPage(generateHtml(await scan(Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`src/part${i % 6}/file${i}.js`, `export const p${i} = 1;\n`])))));
  p.named('#map-shapes button', 'Tree').click(); p.choose(p.$('#view-controls select'), 'h'); p.named('.density button', 'Detailed').click(); p.wait(1000);
  assert.match(p.text('#chips'), /Too long to fit/);
  const [, x, y, k] = p.$('#world').getAttribute('transform').match(/translate\(([-\d.]+),([-\d.]+)\) scale\(([\d.]+)/).map(Number);
  const [, nx, ny] = p.$('.node[data-id="project"]').getAttribute('transform').match(/translate\(([-\d.]+),([-\d.]+)/).map(Number);
  assert.ok(k >= 0.7 && x + nx * k > 0 && y + ny * k > 0 && y + ny * k < 300, 'the project is at the top left');
  assert.ok(!p.$('#app').classList.contains('columns') && p.$('#crumbs').classList.contains('hidden'));
});

test('viewer: the orbits move until Space stops them', async () => {
  const { p } = await open('node-backend'), moves = () => { const before = places(p); p.wait(500); return places(p) !== before; };
  p.named('#map-shapes button', 'Orbits').click(); p.wait(1000);
  assert.ok(moves());
  p.press(' ');
  assert.equal(p.text('#view-controls .btn'), 'Play');
  assert.ok(!moves());
  p.$('#view-controls .btn').click();
  assert.ok(moves());
});

test('viewer: a double click goes inside a part, looks closer, or goes to the code', async () => {
  const { g, p } = await open('node-backend');
  p.named('#map-shapes button', 'Circle').click(); p.wait(1000);
  const domain = g.nodes.find((n) => n.kind === 'domain' && drawn(p).includes(n.id) && g.nodes.some((k) => k.parent === n.id));
  p.named('#map-shapes button', 'Orbits').click(); p.wait(1000);
  doubleClick(p, domain.id); p.wait(1000);
  assert.equal(trail(p).at(-1), domain.name);
  p.press('Escape'); p.wait(1000);
  assert.ok(p.$('#crumbs').classList.contains('hidden'));
  p.press('3'); p.wait(1000);
  p.choose(p.$('#view-controls select'), 'file'); p.wait(1000);
  const all = drawn(p).length;
  doubleClick(p, 'file:src/jobs/cleanup.js');
  assert.match(p.text('#chips'), /Around cleanup\.js/);
  assert.ok(drawn(p).length < all);
  button(p, 'Show everything').click(); p.wait(1000);
  assert.equal(drawn(p).length, all);
  p.named('#map-shapes button', 'Layers').click(); p.wait(1000);
  doubleClick(p, 'file:src/app.js');
  assert.equal(p.text('.tab.active'), 'Map');
  assert.ok(drawn(p).includes('file:src/app.js'));
});

test('viewer: zoom, isolate and the workspace menu', async () => {
  const { g, p } = await open('monorepo'), scale = () => Number(p.$('#world').getAttribute('transform').match(/scale\(([\d.]+)/)[1]);
  p.named('#map-shapes button', 'Circle').click(); p.wait(1000);
  const start = scale();
  p.$('#zoom-in').click(); p.wait(1000);
  assert.ok(scale() > start);
  p.$('#zoom-out').click(); p.$('#zoom-out').click(); p.wait(1000);
  assert.ok(scale() < start, 'two quick clicks count as two');
  const all = drawn(p).length;
  goTo(p, 'TaskService.ts'); button(p, 'Isolate').click(); p.wait(1000);
  assert.ok(drawn(p).length < all);
  p.press('Escape'); p.press('Escape'); p.wait(1000);
  assert.ok(drawn(p).length >= all, 'the first Escape clears the selection, the second shows everything');
  p.named('.density button', 'Detailed').click(); p.wait(1000);
  p.choose(p.$('#workspace-select'), 'apps/web'); p.wait(1000);
  const files = drawn(p).map((id) => g.nodes.find((n) => n.id === id)).filter((n) => n?.kind === 'file');
  assert.ok(files.length && files.every((n) => n.workspace === 'apps/web'), files.map((n) => n.path).join());
});

test('viewer: simulated activity runs dots along the links, and stops', async () => {
  const { p } = await open('node-backend');
  p.named('#map-shapes button', 'Layers').click(); p.press('a'); p.wait(2000);
  assert.ok(p.all('.packet').length);
  assert.equal(p.$('#activity-btn').getAttribute('aria-pressed'), 'true');
  assert.match(p.text('#chips'), /Simulated activity/);
  p.press('a');
  assert.equal(p.all('.packet').length, 0);
  assert.doesNotMatch(p.text('#chips'), /Simulated activity/);
});

test('viewer: Trace execution follows a known flow, else the calls, else says there is nothing', async () => {
  const { g, p } = await open('node-backend'), trace = (name) => { p.named('#map-shapes button', 'Layers').click(); goTo(p, name); button(p, 'Trace execution').click(); p.wait(800); };
  trace('src/controllers/userController.js');
  assert.equal(p.text('.tab.active'), 'Flows');
  assert.ok(p.all('.packet').length, 'dots run along the flow');
  trace('sendWelcomeEmail');
  const calls = g.edges.filter((e) => e.source === 'sym:src/integrations/mailer.js#sendWelcomeEmail' && e.type === 'calls').map((e) => e.target);
  assert.ok(calls.length && calls.every((id) => drawn(p).includes(id)));
  trace('errorHandler');
  assert.equal(p.text('#toast'), 'No outgoing execution path found from static evidence');
  assert.equal(p.text('.tab.active'), 'Map');
});

test('viewer: test files can be hidden, and searching for one brings them back', async () => {
  const { p } = await open('node-backend'), id = 'file:tests/userService.test.js';
  assert.ok(drawn(p).includes(id));
  p.$('#filters-btn').click(); box(p, 'Hide test files').click(); p.wait(1000);
  assert.ok(!drawn(p).includes(id));
  p.named('#map-shapes button', 'Circle').click(); goTo(p, 'userService.test.js');
  assert.ok(drawn(p).includes(id));
});

const manyFiles = (n) => scan({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/utils/part${i}.js`, `export function p${i}() { return ${i}; }\n`])), 'src/components/Menu.jsx': "import { p7 } from '../utils/part7.js';\nexport function Menu() { return <nav>{p7()}</nav>; }\n" });
const filesDrawn = (p) => drawn(p).filter((id) => id.startsWith('file:'));
const detail = (p, level) => { p.named('.density button', level).click(); p.wait(1000); };

test('viewer: a crowded chart keeps to the names that fit, and every file can still be reached', async () => {
  const g = await manyFiles(300), p = openPage(generateHtml(g)), home = g.nodes.find((n) => n.id === 'file:src/utils/part7.js').parent;
  p.named('#map-shapes button', 'Circle').click(); detail(p, 'Detailed');
  assert.ok(filesDrawn(p).length > 20 && filesDrawn(p).length < 100);
  const hidden = 301 - filesDrawn(p).length;
  assert.match(p.text('#chips'), new RegExp(`^${hidden} more behind`));
  clickNode(p, 'cluster:' + home); p.wait(1000);
  assert.equal(trail(p).at(-1), g.nodes.find((n) => n.id === home).name, 'the rest opens the part it belongs to');
  const seen = new Set(filesDrawn(p));
  for (let i = 0; i < 20 && drawn(p).includes('cluster:' + home); i++) { clickNode(p, 'cluster:' + home); p.wait(1000); filesDrawn(p).forEach((id) => seen.add(id)); }
  assert.equal([...seen].filter((id) => id.startsWith('file:src/utils/')).length, 300);
  for (let i = 0; i < 20 && drawn(p).includes('cluster-before:' + home); i++) { clickNode(p, 'cluster-before:' + home); p.wait(1000); }
  assert.ok(!drawn(p).includes('cluster-before:' + home), 'and back to the first page');
  goTo(p, 'src/utils/part222.js');
  assert.ok(drawn(p).includes('file:src/utils/part222.js'), 'the search turns to the right page');
  p.press('r'); p.wait(1000);
  p.choose(p.all('#view-controls select').at(-1), 'all'); p.wait(1000);
  assert.equal(filesDrawn(p).length, 301, 'Everything leaves nothing out');
});

test('viewer: names in Orbits stay apart while they move, and every file can still be reached', async () => {
  const g = await manyFiles(300), p = openPage(generateHtml(g)), home = g.nodes.find((n) => n.id === 'file:src/utils/part7.js').parent;
  const named = () => p.all('.node').filter((el) => !el.classList.contains('moon') && el.getAttribute('data-id') !== 'project').map((el) => [el.getAttribute('data-id'), ...el.getAttribute('transform').match(/-?[\d.]+/g).map(Number)]);
  const apart = () => { const all = named(); all.forEach(([a, x, y], i) => all.slice(i + 1).forEach(([b, u, v]) => assert.ok(Math.abs(x - u) > 110 || Math.abs(y - v) > 28, `${a} is on ${b}`))); return all.length; };
  p.named('#map-shapes button', 'Orbits').click(); detail(p, 'Deep');
  assert.ok(apart() > 10);
  const before = places(p);
  for (let i = 0; i < 10; i++) { p.wait(3000); apart(); }
  assert.notEqual(places(p), before);
  clickNode(p, 'cluster:' + home); p.wait(1000);
  assert.equal(trail(p).at(-1), g.nodes.find((n) => n.id === home).name);
  const seen = new Set(filesDrawn(p));
  for (let i = 0; i < 40 && drawn(p).includes('cluster:' + home); i++) { clickNode(p, 'cluster:' + home); p.wait(1000); filesDrawn(p).forEach((id) => seen.add(id)); }
  assert.equal([...seen].filter((id) => id.startsWith('file:src/utils/')).length, 300);
  goTo(p, 'src/utils/part222.js');
  assert.ok(drawn(p).includes('file:src/utils/part222.js'));
  assert.ok(drawn(p).includes('sym:src/utils/part222.js#p222'), 'what is inside it circles around it');
  p.press('r'); p.wait(1000);
  p.choose(p.all('#view-controls select').at(-1), 'all'); p.wait(1000);
  assert.equal(filesDrawn(p).length, 301, 'Everything leaves nothing out');
});

test('viewer: Neural keeps every name readable, and what does not fit stays in the network as a group', async () => {
  const files = { 'src/main.js': Array.from({ length: 200 }, (_, i) => `import { p${i} } from './utils/part${i}.js';\n`).join('') + 'export const main = () => p0();\n' };
  for (let i = 0; i < 200; i++) files[`src/utils/part${i}.js`] = `${i < 50 ? "import { base } from '../base.js';\n" : ''}export function p${i}() { return ${i < 50 ? 'base()' : i}; }\n`;
  files['src/base.js'] = 'export function base() { return 1; }\n';
  const p = openPage(generateHtml(await scan(files))), after = 'cluster:after:1', before = 'cluster:before:1';
  p.wait(1000);
  const shown = filesDrawn(p).length;
  assert.ok(shown > 5 && shown < 120 && drawn(p).includes(after));
  assert.match(p.text('#chips'), new RegExp(`^${202 - shown} more behind`));
  assert.ok(p.all('.node').every((el) => el.querySelector('.lab').style.display !== 'none'), 'every neuron shows its name');
  const spots = p.all('.node').map((el) => el.getAttribute('transform').match(/-?[\d.]+/g).map(Number));
  spots.forEach(([x, y], i) => spots.slice(i + 1).forEach(([u, v]) => assert.ok(Math.abs(x - u) > 140 || Math.abs(y - v) > 40, 'names have room')));
  goTo(p, 'src/main.js');
  assert.match(p.text('#signal-chip'), /reaches 201 of 202 dots/, 'also those that are not drawn');
  p.press('Escape'); p.wait(1000);
  const seen = new Set(filesDrawn(p));
  for (let i = 0; i < 60 && drawn(p).includes(after); i++) { clickNode(p, after); p.wait(1000); filesDrawn(p).forEach((id) => seen.add(id)); }
  assert.equal(seen.size, 202);
  for (let i = 0; i < 60 && drawn(p).includes(before); i++) { clickNode(p, before); p.wait(1000); }
  assert.ok(!drawn(p).includes(before), 'and back to the first page');
  goTo(p, 'src/utils/part180.js');
  assert.equal(p.text('.tab.active'), 'Map');
  assert.ok(drawn(p).includes('file:src/utils/part180.js'), 'the search brings a hidden neuron in');
  p.choose(p.$('#view-controls select'), 'users');
  button(p, 'Show only these').click(); p.wait(1000);
  assert.deepEqual(drawn(p).sort(), ['file:src/main.js', 'file:src/utils/part180.js']);
  p.press('Escape'); p.press('Escape'); p.wait(1000);
  assert.ok(drawn(p).length > 5, 'the first Escape clears the selection, the second brings the network back');
  p.choose(p.all('#view-controls select').at(-1), 'all'); p.wait(1000);
  assert.equal(filesDrawn(p).length, 202, 'Everything leaves nothing out');
});

test('viewer: Universe goes inside a part, shows what it is linked with outside, and comes back out', async () => {
  const { g, p } = await open('node-backend'), file = g.nodes.find((n) => n.id === 'file:src/services/userService.js'), module = g.nodes.find((n) => n.id === file.parent), domain = g.nodes.find((n) => n.id === module.parent);
  const within = (id, top) => { let n = g.nodes.find((x) => x.id === id); while (n && n.id !== top) n = g.nodes.find((x) => x.id === n.parent); return !!n; };
  p.named('#map-shapes button', 'Circle').click(); p.wait(1000);
  const whole = drawn(p);
  goTo(p, 'src/services/userService.js'); button(p, 'Look inside').click(); p.wait(1000);
  assert.deepEqual(trail(p), [g.project.name, domain.name, module.name, 'userService.js']);
  assert.ok(g.nodes.filter((n) => n.parent === file.id).every((n) => drawn(p).includes(n.id)), 'all its functions');
  const outside = drawn(p).filter((id) => !within(id, file.id) && !/__external/.test(id));
  const partners = g.edges.filter((e) => e.type !== 'tests' && e.type !== 'type-import' && within(e.source, file.id) !== within(e.target, file.id)).map((e) => (within(e.source, file.id) ? e.target : e.source));
  assert.ok(outside.length && outside.every((id) => partners.some((x) => within(x, id))), 'and only outside parts with a link');
  assert.ok(partners.filter((x) => !g.nodes.find((n) => n.id === x)?.kind.startsWith('ext')).every((x) => outside.some((id) => within(x, id))), 'none of which is missing');
  assert.ok(p.all('.rim-name').some((t) => t.textContent === 'Linked from outside'));
  p.press('Escape'); p.wait(1000);
  assert.equal(trail(p).at(-1), module.name);
  p.named('#crumbs button', g.project.name).click(); p.wait(1000);
  assert.deepEqual(drawn(p).sort(), whole.sort());
  assert.ok(p.$('#crumbs').classList.contains('hidden'));
  doubleClick(p, module.id);
  assert.ok(drawn(p).includes(file.id));
  for (const key of ['7', '8']) { p.press(key); p.wait(1000); assert.equal(trail(p).at(-1), module.name, 'Health and Changes stay in the same place'); }
});

test('viewer: Open source needs a scan with absolute paths, and gives the editor a safe address', async () => {
  const plain = await open('node-backend');
  goTo(plain.p, 'src/app.js');
  assert.ok(button(plain.p, 'Open source').disabled);
  const p = openPage(generateHtml(await scan({ 'src/a b#1.js': 'export function go() { return 1; }\n' }, { includeAbsolutePaths: true })));
  goTo(p, 'a b#1.js'); button(p, 'Open source').click();
  assert.match(p.opened.at(-1).href, /^vscode:\/\/file\/.*\/src\/a%20b%231\.js$/);
});

// ===================================================================== viewer.learn.js

test('viewer: an explanation from a comment is marked as the author’s, and a long one is cut short in the tooltip', async () => {
  const words = 'Turns the orders of one day into a single letter for the warehouse, sorted by shelf, and leaves out whatever was cancelled, sent before or is still waiting for the supplier to confirm it.';
  const g = await scan({ 'src/letter.js': `/** ${words} */\nexport function letter() { return 1; }\n` }), p = openPage(generateHtml(g));
  goTo(p, 'letter'); if (p.text('#insp-kind') !== 'Function') { p.press('/'); p.type('#palette-input', 'letter'); p.all('#palette-results .pr').find((r) => r.querySelector('.k').textContent === 'function').click(); p.wait(1000); }
  assert.equal(p.text('#insp-body .basis'), 'In the author’s own words');
  assert.ok(p.text('#insp-body .lead').includes('leaves out whatever was cancelled'));
  p.named('#map-shapes button', 'Circle').click(); p.named('.density button', 'Deep').click(); p.wait(1000);
  p.send(p.$('.node[data-id="sym:src/letter.js#letter"]'), 'pointermove', { clientX: 5, clientY: 5 }); p.wait(100);
  const tip = p.all('#tooltip .tt-s').map((x) => x.textContent).find((t) => t.startsWith('Turns the orders'));
  assert.ok(tip.length <= 160 && tip.endsWith('…'), tip);
});

test('viewer: the Overview says the same as the explanation engine, and its names lead on', async () => {
  const { g, p } = await open('node-backend');
  for (const path of ['src/app.js', 'src/middleware/auth.js', 'src/services/userService.js']) {
    goTo(p, path);
    const x = explainNode(g, `file:${path}`);
    assert.equal(p.text('#insp-body .lead'), x.summary);
    assert.equal(p.text('#insp-body .basis'), x.basis === 'comment' ? 'In the author’s own words' : 'Worked out from links in the code');
    assert.deepEqual(p.all('#insp-body .point h4').map((h) => h.textContent), x.points.map((q) => q.label));
    assert.deepEqual(p.all('#insp-body .cautions li').map((li) => li.textContent), x.cautions);
  }
  const ref = p.$('#insp-body .ref'), name = ref.textContent;
  ref.click(); p.wait(1000);
  assert.ok(name.endsWith(p.text('#insp-name')), `${name} leads to ${p.text('#insp-name')}`);
});

test('viewer: a long list of names is cut short, and opens in place', async () => {
  const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`src/user${i}.js`, "import { core } from './core.js';\nexport const x = () => core();\n"]));
  const g = await scan({ ...files, 'src/core.js': 'export function core() { return 1; }\n' });
  const p = openPage(generateHtml(g));
  goTo(p, 'src/core.js');
  const point = () => p.all('#insp-body .point').find((x) => x.querySelector('h4').textContent === 'Used by');
  const total = explainNode(g, 'file:src/core.js').points.find((x) => x.label === 'Used by').refs.length;
  assert.ok(total > 6);
  assert.equal(point().querySelectorAll('.ref').length, 7);
  assert.equal(point().querySelector('.more').textContent, `${total - 6} more`);
  point().querySelector('.more').click();
  assert.equal(point().querySelectorAll('.ref').length, total);
  assert.equal(point().querySelector('.more'), null);
});

test('viewer: the tour visits every stop once, in order, and keeps its place', async () => {
  const { g, p } = await open('node-backend'), stops = guideProject(g).chapters.flatMap((c) => c.stops);
  p.press('g');
  assert.equal(p.text('#side-panel h3'), 'Start here');
  assert.equal(p.text('#side-panel .lead'), guideProject(g).about);
  assert.equal(p.text('.tour-bar .btn'), 'Start the tour');
  for (const [i, stop] of stops.entries()) {
    p.$('.tour-bar .btn').click(); p.wait(1000);
    assert.equal(p.text('#insp-name'), g.nodes.find((n) => n.id === stop.id).name, stop.name);
    assert.equal(p.text('.tour-bar .muted'), `${i + 1} of ${stops.length} read`);
    assert.equal(p.all('.stop.active').length, 1);
    assert.ok(p.$('.stop.active').textContent.includes(stop.why));
    assert.equal(p.scrolledTo, p.$('.stop.active'));
    assert.equal(p.text('#side-panel h3'), 'Start here', 'the tour stays open, whatever view it leads to');
  }
  assert.equal(p.text('.tour-bar .btn'), 'Start again');
  p.press('g'); assert.ok(!p.isShown('side-panel'));
  p.press('g'); assert.equal(p.all('.stop.seen').length, stops.length, 'closing the panel forgets nothing');
  p.$('.tour-bar .btn').click();
  assert.equal(p.text('.tour-bar .muted'), `1 of ${stops.length} read`);
});

test('viewer: each project has its own tour, and one without links says why there is none', async () => {
  const { graphs, p } = await open('node-backend', 'fastapi-app');
  p.press('g'); p.$('.tour-bar .btn').click(); p.wait(1000);
  p.choose(p.$('#project-select'), '1'); p.wait(1000);
  assert.equal(p.text('#side-panel .lead'), guideProject(graphs[1]).about);
  assert.match(p.text('.tour-bar .muted'), /^0 of/);
  p.choose(p.$('#project-select'), '0'); p.wait(1000);
  assert.match(p.text('.tour-bar .muted'), /^1 of/);
  const plain = openPage(generateHtml(await scan({ 'notes.txt': 'hello' })));
  plain.press('g');
  assert.match(plain.text('#side-panel'), /there is no order to suggest/);
  assert.equal(plain.all('.tour-bar').length, 0);
});

/** One file that many others use, in two areas. */
const hubProject = (n) => scan({
  'src/utils/hub.js': 'export const hub = () => 1;\n',
  ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/utils/part${i}.js`, `import { hub } from './hub.js';\nexport const p${i} = () => hub();\n`])),
  ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/components/Box${i}.jsx`, `import { hub } from '../utils/hub.js';\nexport function Box${i}() { return <b>{hub()}</b>; }\n`])),
});

test('viewer: each area of a project has a tour of its own, which keeps its place', async () => {
  const g = await hubProject(20), p = openPage(generateHtml(g)), areas = guideProject(g).areas, area = areas.find((a) => a.name === 'Utilities'), guide = guideProject(g, area.id);
  const row = () => p.all('.tour-area').find((x) => x.querySelector('.lt').textContent === area.name);
  p.press('g');
  assert.equal(p.all('.tour-area').length, areas.length);
  row().click(); p.wait(1000);
  assert.equal(p.text('.tour-name'), area.name);
  assert.equal(p.text('#side-panel .lead'), guide.about);
  assert.equal(p.text('#insp-name'), area.name, 'the chart goes along');
  p.$('.tour-bar .btn').click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), g.nodes.find((n) => n.id === guide.chapters[0].stops[0].id).name);
  button(p, '‹ Whole project').click(); p.wait(1000);
  assert.equal(p.text('#side-panel .lead'), guideProject(g).about);
  assert.match(p.text('.tour-bar .muted'), /^0 of/, 'the tour of the project is a different one');
  assert.match(row().textContent, new RegExp(`1 of ${guide.chapters.flatMap((c) => c.stops).length} read$`));
});

test('viewer: a change that touches many files is grouped by area, and none is left out', async () => {
  const g = await hubProject(20), p = openPage(generateHtml(g)), r = planChange(g, { text: '', targets: ['file:src/utils/hub.js'], change: 'signature' });
  p.press('p');
  p.type('#side-panel input.text-input', 'hub.js');
  p.all('#side-panel .list-item').find((x) => x.querySelector('.ls')?.textContent === 'src/utils/hub.js').click();
  assert.equal(p.text('.plan-target b'), 'hub.js');
  radio(p, 'Rename it or change how it is called').click();
  assert.equal(p.text('.outcome .lead'), r.outcome);
  const groups = () => p.all('#side-panel .finding-group'), paths = r.steps.filter((s) => s.action === 'change').map((s) => s.path);
  assert.equal(paths.length, 41);
  assert.ok(groups().length >= 2);
  const seen = new Set();
  for (const i of groups().keys()) {
    groups()[i].click();
    for (let more; (more = p.all('#side-panel .more')[0]);) { assert.match(more.textContent, /^Show \d+ more of \d+$/); more.click(); }
  }
  for (const x of p.all('#side-panel .list-item')) seen.add(x.getAttribute('title'));
  for (const path of paths) assert.ok(seen.has(path), path);
  assert.doesNotMatch(p.text('#side-panel'), /and \d+ more$/);
});

test('viewer: words that could mean other code offer it', async () => {
  const { g, p } = await open('node-backend'), text = 'remove the user service', r = planChange(g, { text });
  p.press('p'); p.$('#side-panel textarea').value = text; button(p, 'Predict the outcome').click();
  assert.equal(p.text('#side-panel .list-item.active .lt'), r.targets[0].name);
  p.$('#side-panel .fold').click();
  p.all('#side-panel .list-item').find((x) => x.querySelector('.lt').textContent === r.related[0].name && !x.classList.contains('active')).click();
  assert.equal(p.text('.plan-target b'), r.related[0].name);
  assert.ok(radio(p, 'Remove it').checked, 'the kind of change stays');
});

const found = (p) => p.all('#palette-results .pr .nm').map((x) => x.textContent);
const tab = (p, name) => p.named('#insp-tabs button', name).click();

test('viewer: search takes several words in any order, and offers the closest names when nothing fits', async () => {
  const { p } = await open('node-backend');
  p.press('/');
  for (const text of ['user repository', 'repository user', 'user  repo']) { p.type('#palette-input', text); assert.equal(found(p)[0], 'userRepository.js', text); }
  assert.deepEqual(p.all('#palette-results .active mark').map((m) => m.textContent.toLowerCase()), ['user' + 'repo'], 'both words are marked');
  p.type('#palette-input', 'usrrepstry');
  assert.equal(found(p)[0], 'userRepository.js');
  assert.match(p.text('#palette-results .pal-title'), /come closest/);
  p.type('#palette-input', 'user zzzqqq');
  assert.match(p.text('#palette-results'), /^No matches/, 'every word counts');
});

test('viewer: search in a big project reaches every match, and narrows by kind and area', async () => {
  const g = await hubProject(120), p = openPage(generateHtml(g));
  p.press('/');
  const input = p.type('#palette-input', 'hu');
  assert.equal(found(p)[0], 'hub.js', 'the most used first');
  p.type('#palette-input', 'part');
  const files = g.nodes.filter((n) => n.kind === 'file' && n.name.startsWith('part')).length;
  p.all('.pal-kind').find((b) => b.textContent === `Files ${files}`).click();
  assert.equal(p.document.activeElement, input);
  assert.ok(found(p).length < files);
  for (let i = 1; i < files; i++) p.press('ArrowDown', { on: input });
  assert.equal(new Set(found(p)).size, files, 'the arrow keys go on to the next rows');
  assert.equal(p.text('#palette-results .active .nm'), found(p).at(-1));
  assert.equal(p.all('#palette-results .more').length, 0);
  p.all('.pal-kind')[0].click();
  p.type('#palette-input', 'src/');
  const menu = p.$('#palette-narrow select'), areas = p.all('#palette-narrow option').length;
  assert.ok(areas > 1);
  p.choose(menu, g.nodes.find((n) => n.kind === 'domain' && n.name === 'Components').id);
  for (const row of p.all('#palette-results .pth')) assert.match(row.textContent, /^Components/);
  p.press('Escape', { on: p.$('.pal-kind') });
  assert.ok(!p.isShown('palette'), 'Escape closes it from a button too');
});

test('viewer: the way back goes through what was open before, and search lists it', async () => {
  const { p } = await open('node-backend');
  for (const name of ['app.js', 'mailer.js', 'userService.js']) goTo(p, name);
  assert.equal(p.text('#insp-back'), '‹ mailer.js');
  p.press('/');
  assert.deepEqual(found(p).slice(0, 2), ['mailer.js', 'app.js']);
  p.press('Escape', { on: p.$('#palette-input') });
  p.$('#insp-back button').click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), 'mailer.js');
  p.press('b'); p.wait(1000);
  assert.equal(p.text('#insp-name'), 'app.js');
  assert.equal(p.all('#insp-back button').length, 0, 'nothing before the first');
  p.press('b');
  assert.equal(p.text('#insp-name'), 'app.js');
});

test('viewer: Links and Impact of a much used file are grouped, complete, and can be searched', async () => {
  const g = await hubProject(60), p = openPage(generateHtml(g));
  goTo(p, 'hub.js');
  for (const name of ['Links', 'Impact']) {
    tab(p, name);
    assert.match(p.text('#insp-body'), name === 'Links' ? /Used by \(120\)/ : /Uses it directly \(\d{3}\)/);
    const groups = () => p.all('#insp-body .finding-group');
    assert.ok(groups().length >= 2, name);
    for (const i of groups().keys()) groups()[i].click();
    for (let more; (more = p.all('#insp-body .more')[0]);) more.click();
    const text = p.text('#insp-body');
    for (let i = 0; i < 60; i++) assert.ok(text.includes(`part${i}.js`) && text.includes(`Box${i}.jsx`), `${name}: ${i}`);
    assert.doesNotMatch(text, /…and/);
    const field = p.type('#insp-body .text-input', 'box59');
    const rows = p.all('#insp-body .rel .n').map((x) => x.textContent);
    assert.ok(rows.length && rows.every((x) => /Box59/.test(x)), `${name}: ${rows}`);
    assert.equal(p.all('#insp-body .text-input')[0], field, 'the field stays while typing');
    p.type('#insp-body .text-input', 'zzz');
    assert.match(p.text('#insp-body'), /Nothing in this tab/);
  }
});

test('viewer: a file with several links to another is one row, which opens them one by one', async () => {
  const { p } = await open('node-backend');
  goTo(p, 'src/services/userService.js'); tab(p, 'Links');
  const row = p.all('#insp-body .partner').find((x) => x.querySelector('.partner-head .n')?.textContent === 'userController.js');
  const button = row.querySelector('.btn'), n = Number(button.textContent.split(' ')[0]);
  assert.ok(n > 1);
  button.click();
  assert.equal(row.querySelectorAll('.fold-in .rel').length, n);
  button.click();
  assert.ok(row.querySelector('.fold-in').classList.contains('hidden'));
  row.querySelector('.partner-head .rel').click(); p.wait(1000);
  assert.equal(p.text('#insp-name'), 'userController.js');
});

test('viewer: a change in words gives the predicted steps, a chart of them and a copy', async () => {
  const { g, p } = await open('node-backend'), text = 'add an endpoint to list invoices', r = planChange(g, { text });
  p.press('p');
  const field = p.$('#side-panel textarea');
  assert.equal(p.document.activeElement, field);
  field.value = text;
  p.press('Enter', { on: field, shiftKey: true });
  assert.equal(p.all('.outcome').length, 0, 'Shift Enter starts a new line');
  p.press('Enter', { on: field });
  assert.equal(p.text('.outcome .lead'), r.outcome);
  assert.ok(p.$('.outcome').classList.contains(r.risk.level));
  assert.equal(p.$('#side-panel textarea').value, text);
  const rows = p.all('#side-panel .list-item').map((x) => x.getAttribute('title'));
  for (const s of r.steps) assert.ok(rows.includes(s.path), s.path);
  assert.match(p.text('#side-panel'), /New to this project: “invoice”/);

  button(p, 'Copy as Markdown').click();
  const [copy] = p.copied;
  assert.match(copy, /^# add an endpoint to list invoices\n/);
  for (const s of r.steps) assert.ok(copy.includes(`- \`${s.path}\`: `), s.path);
  assert.ok(copy.includes('## Create') && copy.includes('## Change') && !BROKEN.test(copy));

  button(p, 'Show on the chart').click(); p.wait(1000);
  assert.match(p.text('#insp-name'), /^\d+ nodes selected$/);
  assert.ok(p.isShown('side-panel'));
});

test('viewer: every example request fits the project it is offered for', async () => {
  for (const name of ['node-backend', 'nextjs-app', 'laravel-app', 'fastapi-app', 'react-ts-app', 'monorepo']) {
    const { p } = await open(name);
    p.press('p');
    const examples = p.all('#side-panel .list-item .lt').map((x) => x.textContent);
    assert.ok(examples.length, name);
    for (const text of examples) {
      p.named('#side-panel .list-item', text).click();
      assert.ok(p.all('.outcome').length && !p.$('.outcome').classList.contains('unknown'), `${name}: ${text}`);
      assert.doesNotMatch(p.text('#side-panel'), BROKEN, `${name}: ${text}`);
      p.press('p'); p.press('p');
      p.$('#side-panel textarea').value = '';
      button(p, 'Predict the outcome').click();
    }
  }
});

test('viewer: a change to the selected code, of each kind', async () => {
  const { g, p } = await open('node-backend'), path = 'src/services/userService.js', id = `file:${path}`;
  goTo(p, path);
  p.press('p');
  assert.match(p.text('.plan-target'), /^userService\.jssrc\/services\/userService\.js/);
  const kinds = { 'Change what it does': 'edit', 'Rename it or change how it is called': 'signature', 'Remove it': 'remove', 'Add something to it': 'add' };
  for (const [label, change] of Object.entries(kinds)) {
    radio(p, label).click();
    assert.ok(radio(p, label).checked, label);
    assert.equal(p.text('.outcome .lead'), planChange(g, { text: '', targets: [id], change }).outcome, label);
  }
  button(p, 'Copy as Markdown').click();
  assert.match(p.copied[0], /^# Add something to it: userService\.js\n/);
  button(p, 'Describe in words').click();
  assert.equal(p.all('.plan-target').length, 0);
  assert.equal(p.all('.outcome').length, 0);
});

test('viewer: trying out a new dependency asks which, and warns of a circle', async () => {
  const { p } = await open('node-backend');
  goTo(p, 'src/repositories/userRepository.js');
  p.named('#insp-actions button', 'Plan a change').click();
  radio(p, 'Make it use other code').click();
  assert.equal(p.all('.outcome').length, 0, 'nothing to predict yet');
  p.type('#side-panel .text-input', 'userController.js');
  p.all('#side-panel .list-item').find((x) => x.querySelector('.ls').textContent === 'src/controllers/userController.js').click();
  button(p, 'Copy as Markdown').click();
  assert.match(p.copied[0], /## Warnings\n\n- .*circle/);
  assert.match(p.text('.plan-warning'), /depend on each other in a circle: .*userRepository\.js → .*userController\.js/);
  radio(p, 'Change what it does').click(); radio(p, 'Make it use other code').click();
  assert.equal(p.all('.outcome').length, 0, 'the choice is made anew');
  p.type('#side-panel .text-input', 'mailer.js'); p.$('#side-panel .list-item').click();
  assert.equal(p.all('.outcome').length, 1);
  button(p, 'Choose another').click();
  assert.equal(p.all('.outcome').length, 0);
  p.type('#side-panel .text-input', 'userRepository.js');
  assert.ok(!p.all('#side-panel .list-item .ls').some((x) => x.textContent === 'src/repositories/userRepository.js' && x.parentNode.querySelector('.lt').textContent === 'userRepository.js'), 'code cannot use itself');
});

test('viewer: a plan does not outlive its project', async () => {
  const { p } = await open('node-backend', 'fastapi-app');
  goTo(p, 'src/app.js'); p.press('p');
  assert.equal(p.all('.outcome').length, 1);
  p.choose(p.$('#project-select'), '1'); p.wait(1000);
  assert.equal(p.text('#side-panel h3'), 'Plan a change');
  assert.equal(p.all('.outcome').length + p.all('.plan-target').length, 0);
});

// the Links view, one part at a time
const depRows = (p, way) => p.all('.node').map((n) => n.getAttribute('data-id')).filter((id) => id.startsWith(way + ':')).map((id) => id.slice(way.length + 1));
const oneAtATime = (p, level = 'file') => {
  p.press('3'); p.wait(1000);
  p.choose(p.all('#view-controls select')[0], level); p.wait(1000);
  p.choose(p.all('#view-controls select')[1], 'steps'); p.wait(1000);
};
const pickPart = (p, name) => { p.all('.sp-body .list-item').find((r) => r.querySelector('.lt').textContent === name).click(); p.wait(1000); };
const filesLinked = (g, from, to) => {
  const byId = new Map(g.nodes.map((n) => [n.id, n])), fileOf = (id) => { let n = byId.get(id); while (n && n.kind !== 'file') n = byId.get(n.parent); return n && n.id; };
  return [...new Set(g.edges.map((e) => [fileOf(e[from]), fileOf(e[to])]).filter(([a, b]) => a && b && a !== b).map((x) => x.join('>')))].map((x) => x.split('>'));
};

test('viewer: Links shows one part between what uses it and what it uses, and walks from part to part', async () => {
  const { g, p } = await open('node-backend');
  oneAtATime(p);
  pickPart(p, 'userService.js');
  const id = 'file:src/services/userService.js', users = filesLinked(g, 'target', 'source').filter(([a]) => a === id).map(([, b]) => b), uses = filesLinked(g, 'source', 'target').filter(([a]) => a === id).map(([, b]) => b);
  assert.ok(users.length && uses.length);
  assert.deepEqual([depRows(p, 'in').sort(), depRows(p, 'out').sort()], [users.sort(), uses.sort()], 'exactly the links of the scan, in both directions');
  assert.match(p.text('.sp-body .list-item.active'), /^userService\.js/);
  clickNode(p, 'out:' + uses[0]); p.wait(1000);
  assert.ok(depRows(p, 'in').includes(id), 'the neighbour is in the middle, and is used by the part before');
  assert.ok(drawn(p).includes(uses[0]));
  assert.equal(p.all('#crumbs button').at(-2).textContent, 'userService.js');
  p.all('#crumbs button').at(-2).click(); p.wait(1000);
  assert.ok(drawn(p).includes(id));
  assert.ok(!p.all('#crumbs button').some((b) => b.textContent === g.nodes.find((n) => n.id === uses[0]).name), 'going back shortens the way');
  clickNode(p, id); p.wait(1000);
  assert.equal(p.text('#insp-name'), 'userService.js', 'a click on the middle explains it');
  box(p, 'Cycles only').click(); p.wait(1000);
  const loops = new Set(g.health.cycles.flatMap((c) => c.path));
  assert.ok(drawn(p).map((x) => x.replace(/^(in|out):/, '')).every((x) => loops.has(x)), 'only parts of a circle are left');
});

test('viewer: Links of a big project opens on one part, pages through its list and finds any part', async () => {
  const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/parts/part${i}.js`, `export const part${i} = ${i};\n`]));
  files['src/hub.js'] = Object.keys(files).map((f, i) => `import { part${i} } from './parts/part${i}.js';`).join('\n') + '\nexport const all = [part0];\n';
  files['src/alone.js'] = 'export const alone = 1;\n';
  const p = openPage(generateHtml(await scan({ 'package.json': '{"name":"wide","type":"module"}', ...files })));
  p.press('3'); p.wait(1000);
  p.choose(p.all('#view-controls select')[0], 'file'); p.wait(1000);
  assert.equal(p.all('#view-controls select')[1].value, 'steps', 'a map of so many is not the first thing shown');
  assert.ok(drawn(p).includes('file:src/hub.js'), 'the best linked part comes first');
  const first = depRows(p, 'out'), seen = new Set(first);
  assert.ok(first.length < 60);
  for (let i = 0; i < 60 && drawn(p).includes('more:1:out'); i++) { clickNode(p, 'more:1:out'); p.wait(1000); depRows(p, 'out').forEach((x) => seen.add(x)); }
  assert.equal(seen.size, 60, 'every link can be reached');
  p.type('.sp-body input', 'alone');
  assert.match(p.text('.sp-body'), /Matching files/);
  pickPart(p, 'alone.js');
  assert.ok(drawn(p).includes('file:src/alone.js'));
  assert.match(p.text('#chips'), /No links between this file and other files were found/);
  p.choose(p.all('#view-controls select')[1], 'map'); p.wait(1000);
  button(p, 'Show everything').click(); p.wait(1000);
  assert.equal(drawn(p).length, 61, 'the map has all linked files');
});

test('viewer: the address keeps the place, and a copied link leads back to it', async () => {
  const g = await scanExample('node-backend'), html = generateHtml(g);
  const p = openPage(html), id = 'file:src/services/userService.js';
  p.press('4');
  assert.equal(p.globals.location.hash, '#view=health');
  p.named('#map-shapes button', 'Orbits').click();
  p.press('k', { ctrlKey: true });
  p.type('#palette-input', 'userService.js');
  p.press('Enter', { on: p.$('#palette-input') });
  p.wait(1000);
  assert.equal(p.globals.location.hash, `#view=orbital&at=${encodeURIComponent(id)}`);
  p.send(p.named('button', 'Copy link'), 'click');
  const link = p.copied.at(-1);
  assert.equal(link, `file:///scan.html#view=orbital&at=${encodeURIComponent(id)}`);

  const q = openPage(html, { hash: link.slice(link.indexOf('#')) });
  assert.equal(q.text('#insp-name'), 'userService.js');
  assert.equal(q.globals.location.hash, p.globals.location.hash);

  // a flow, and another link opened in the same page
  const flow = g.flows.backend.at(-1);
  q.globals.location.hash = `#view=flow&flow=${encodeURIComponent(flow.id)}`;
  q.send(q.globals.window, 'hashchange');
  q.wait(1000);
  assert.equal(q.globals.location.hash, `#view=flow&flow=${encodeURIComponent(flow.id)}`);
  assert.equal(q.$('.tab.active').getAttribute('data-view'), 'flow');
  q.globals.location.hash = '#view=nonsense';
  q.send(q.globals.window, 'hashchange');
  assert.equal(q.$('.tab.active').getAttribute('data-view'), 'flow', 'an unknown view changes nothing');
});

test('viewer: a link names the project when the page holds several', async () => {
  const a = await scanExample('node-backend'), b = await scanExample('fastapi-app');
  const html = generateHtml([a, b]), p = openPage(html, { hash: `#view=health&project=${encodeURIComponent(b.project.name)}` });
  assert.equal(p.$('#project-select').value, '1');
  assert.match(p.globals.location.hash, /^#view=health&project=/);
});

test('viewer: files of the same name say which folder they are in', async () => {
  const files = { 'package.json': '{"name":"names"}', 'index.js': "import './src/a/index.js';\nimport './src/b/index.js';\nimport './lib/b/index.js';\nimport './src/only.js';\n" };
  for (const f of ['src/a/index.js', 'src/b/index.js', 'lib/b/index.js', 'src/only.js']) files[f] = 'export const x = 1;\n';
  const p = openPage(generateHtml(await scan(files))), label = (id) => p.all('.node').find((n) => n.getAttribute('data-id') === `file:${id}`).querySelectorAll('text').map((t) => t.textContent);
  p.named('#map-shapes button', 'Layers').click();
  assert.deepEqual(['index.js', 'src/a/index.js', 'src/b/index.js', 'lib/b/index.js', 'src/only.js'].map((id) => label(id).filter((t) => /^in |\.js$/.test(t)).join(' ')),
    ['index.js in the top folder', 'index.js in a', 'index.js in src/b', 'index.js in lib/b', 'only.js']);
});
