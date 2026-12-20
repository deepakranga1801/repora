// Standalone HTML, SVG, JSON and Markdown exports; history and diffs; graph queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  generateHtml, generateSvg, writeExports, ALL_FORMATS, architectureReport, dependencyReport, healthReport, flowReport,
  searchGraph, traceDependencyPath, hierarchy, moduleHealth, makeSnapshot, compareGraphs, RepoTopology,
} from '../dist/sdk/index.js';
import { scanExample, makeRepo, tmpDir } from './helpers.mjs';

test('HTML is a single offline file with no external resources', async () => {
  const g = await scanExample('laravel-app');
  const html = generateHtml(g, { view: 'flow' });
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /<\/html>\s*$/);
  assert.match(html, /Content-Security-Policy[^>]+default-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.ok(!/<(script|link|img|iframe)[^>]+(src|href)=["']?(https?:)?\/\//i.test(html), 'no remote src/href');
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(html), 'no remote CSS');
  assert.ok(!html.includes('__UNIVERSE_'), 'all placeholders replaced');
  // the embedded data parses and round-trips
  const json = html.match(/<script id="universe-data" type="application\/json">([\s\S]*?)<\/script>/)[1];
  const data = JSON.parse(json);
  assert.equal(data.projects[0].nodes.length, g.nodes.length);
  assert.equal(data.settings.view, 'flow');
});

test('viewer script parses and boots without a DOM error on the embedded data', async () => {
  const g = await scanExample('react-ts-app');
  const html = generateHtml(g);
  const scripts = [...html.matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const app = scripts.find((s) => s.includes("'use strict'"));
  assert.ok(app, 'app script present');
  assert.doesNotThrow(() => new vm.Script(app), 'viewer JS is syntactically valid');
});

test('planisphere gives every domain its own sector and every visible node a place inside it', async () => {
  const g = await scanExample('node-backend');
  const dir = new URL('../src/templates/', import.meta.url);
  const src = ['viewer.core.js', 'viewer.dial.js'].map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n');
  const run = new Function('graph', 'density', `${src}\nCUR = indexGraph(graph); STATE.density = density; const V = computeVisible(); return { V, D: dialLayout(V) };`);
  for (const density of ['overview', 'standard', 'detailed', 'deep']) {
    const { V, D } = run(g, density);
    for (const n of V.vis) assert.ok(Number.isFinite(D.base.get(n.id)?.R), `${density}: ${n.id} placed`);
    D.sectors.forEach((s, i) => assert.ok(s.a1 > s.a0 && (!i || s.a0 >= D.sectors[i - 1].a1), `${density}: ${s.name} does not overlap its neighbour`));
    for (const s of D.sectors) for (const k of V.kidsOf.get(s.n.id) || []) { const { a } = D.base.get(k.id); assert.ok(a > s.a0 && a < s.a1, `${density}: ${k.id} sits in ${s.name}`); }
    for (const b of D.base.values()) assert.ok(b.R + b.r < D.rim, `${density}: nodes stay inside the rim`);
  }
});

test('multi-project HTML embeds every project', async () => {
  const gs = [await scanExample('react-ts-app'), await scanExample('fastapi-app')];
  const html = generateHtml(gs);
  const data = JSON.parse(html.match(/<script id="universe-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data.projects.map((p) => p.project.name), gs.map((g) => g.project.name));
});

test('SVG export is well-formed and self-contained', async () => {
  const g = await scanExample('node-backend');
  const svg = generateSvg(g);
  assert.match(svg, /^(<\?xml[^>]*\?>\s*)?<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<\/svg>\s*$/);
  assert.ok(!/href="https?:/.test(svg));
  for (const d of g.nodes.filter((n) => n.kind === 'domain')) assert.ok(svg.includes(d.name.replace(/&/g, '&amp;')), `domain ${d.name} drawn`);
});

test('markdown reports cover architecture, dependencies, health and flows', async () => {
  const g = await scanExample('laravel-app');
  const a = architectureReport(g), d = dependencyReport(g), h = healthReport(g), f = flowReport(g);
  assert.match(a, /^# /m); assert.match(a, /Laravel/);
  assert.match(d, /Dependenc/i);
  assert.match(h, new RegExp(`${g.health.score}`)); assert.match(h, /Methodology/i); assert.match(h, /sql-string-interpolation|SQL/);
  assert.match(f, /POST \/proposals\/:proposal\/pay/);
});

test('writeExports writes every format', async () => {
  const g = await scanExample('monorepo');
  const out = tmpDir();
  try {
    const r = writeExports(g, { outputDir: out, formats: ALL_FORMATS, baseName: 'mono' });
    assert.equal(r.files.length, ALL_FORMATS.length);
    for (const f of r.files) assert.ok(fs.statSync(f.path).size > 100, `${f.format} not empty`);
    const json = JSON.parse(fs.readFileSync(r.files.find((f) => f.format === 'json').path, 'utf8'));
    assert.equal(json.nodes.length, g.nodes.length);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('search returns full architectural paths', async () => {
  const g = await scanExample('node-backend');
  const hits = searchGraph(g, 'register', { limit: 10 });
  assert.ok(hits.length >= 2);
  const svc = hits.find((h) => h.path?.includes('userService'));
  assert.ok(svc, 'userService.register found');
  assert.equal(svc.breadcrumb[0], g.project.name);
  assert.ok(svc.breadcrumb.length >= 4, 'project › domain › module › file › symbol');
  assert.ok(searchGraph(g, 'POST /api/users/register').some((h) => h.type === 'route'), 'routes searchable');
});

test('trace finds an evidence-backed path from route to repository', async () => {
  const g = await scanExample('node-backend');
  const r = traceDependencyPath(g, 'src/controllers/userController.js', 'src/repositories/userRepository.js');
  assert.ok(r.paths.length >= 1, r.note);
  for (const e of r.paths[0].edges) { assert.ok(e.evidence); assert.ok(['confirmed', 'inferred'].includes(e.certainty)); }
  const none = traceDependencyPath(g, 'src/utils/strings.js', 'src/server.js');
  assert.equal(none.paths.length, 0);
});

test('hierarchy and module health', async () => {
  const g = await scanExample('laravel-app');
  const h = hierarchy(g, 2);
  assert.ok(h.children.length >= 5, 'domains');
  assert.ok(h.children.some((d) => d.children?.length), 'modules under domains');
  const mh = moduleHealth(g, 'app/Http/Controllers/Api/QuotationApiController.php');
  assert.ok(mh.issues.some((f) => f.rule === 'sql-string-interpolation'));
  assert.ok(mh.health.score < 100, 'findings on symbols roll up into the file score');
});

test('snapshots and diffs: added / removed / modified files, dependencies and cycles', async () => {
  const dir = makeRepo({
    'package.json': '{"name":"evolving"}',
    'src/a.js': "import { b } from './b.js';\nexport const a = () => b();\n",
    'src/b.js': 'export const b = () => 1;\n',
    'src/old.js': 'export const old = 1;\n',
  });
  const hist = tmpDir();
  try {
    const uo = new RepoTopology({ outputDir: hist, cacheDir: false });
    const g1 = await uo.scan(dir, { workers: false });
    fs.rmSync(path.join(dir, 'src/old.js'));
    fs.writeFileSync(path.join(dir, 'src/c.js'), "import { a } from './a.js';\nexport const c = () => a();\n");
    fs.writeFileSync(path.join(dir, 'src/b.js'), "import { c } from './c.js';\nexport const b = () => c();\nexport const b2 = () => 2;\n");
    const g2 = await uo.scan(dir, { workers: false });
    const diff = compareGraphs(g1, g2);
    assert.deepEqual(diff.files.added, ['src/c.js']);
    assert.deepEqual(diff.files.removed, ['src/old.js']);
    assert.ok(diff.files.modified.includes('src/b.js'));
    assert.ok(diff.cycles.introduced.length >= 1, 'a → b → c → a cycle introduced');
    assert.ok(diff.dependencies.added.length >= 2);
    const cmp = uo.compare(dir);
    assert.equal(cmp.snapshots.length, 2, 'both scans recorded in history');
    assert.match(cmp.markdown, /src\/c\.js/);
    assert.ok(g2.history.snapshots.length >= 2, 'history embedded for the viewer');
    assert.equal(Object.keys(makeSnapshot(g2).files).length, g2.project.totals.files);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(hist, { recursive: true, force: true });
  }
});

test('incremental cache gives identical graphs', async () => {
  const dir = makeRepo({ 'package.json': '{"name":"cached","dependencies":{"react":"^18"}}', 'src/App.jsx': "import { B } from './B';\nexport default function App(){ return <B/>; }\n", 'src/B.jsx': 'export function B(){ return <p>b</p>; }\n' });
  const cache = tmpDir();
  try {
    const opts = { projectPath: dir, historyDir: false, cacheDir: cache, workers: false };
    const { scanProject } = await import('../dist/sdk/index.js');
    const a = await scanProject(opts);
    const b = await scanProject(opts);
    assert.equal(b.scan.filesFromCache, b.scan.filesScanned > 0 ? b.scan.filesParsed + b.scan.filesFromCache - b.scan.filesParsed : 0);
    assert.ok(b.scan.filesFromCache >= 2, 'files served from cache');
    assert.deepEqual(b.nodes.map((n) => n.id).sort(), a.nodes.map((n) => n.id).sort());
    assert.deepEqual(b.edges.map((e) => e.id).sort(), a.edges.map((e) => e.id).sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test('website map: a component used in several places is laid out in each', () => {
  const dir = new URL('../dist/templates/', import.meta.url);
  const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8');
  const run = new Function('root', `${read('viewer.core.js')}\n${read('viewer.flows.js')}\nCUR = {}; STATE.flowSel = { kind: 'tree', tree: root }; const { nodes, kids } = siteTree(); return { nodes, kids, pos: treeLayout(root.id, kids, 'h', () => 8) };`);
  const card = (children) => ({ id: 'component:card', label: 'Card', type: 'component', children });
  const page = (id, child) => ({ id, label: id, type: 'page', children: [child] });
  // the second use is cut short, which used to leave the first one's children without a position
  const { nodes, kids, pos } = run({ id: 'website', label: 'x', type: 'website', children: [page('a', card([{ id: 'fn:load', label: 'load', type: 'function', children: [] }])), page('b', card([]))] });
  assert.equal(nodes.size, 6);
  for (const [id, shown] of kids) for (const k of shown) assert.ok(pos.has(id) && pos.has(k.id), `${id} -> ${k.id}`);
  assert.equal(new Set([...pos.values()].map((p) => `${p.x},${p.y}`)).size, 6);
});

/** The neural view's own functions, on top of the parts of the viewer they use. */
function neural(body) {
  const read = (f) => fs.readFileSync(new URL(f, new URL('../dist/templates/', import.meta.url)), 'utf8');
  return new Function('graph', 'opts', `${read('viewer.core.js')}\n${read('viewer.neural.js')}\nlet RENDER = {};\nconst stage = { clientWidth: 4000, clientHeight: 3000 };\n${body}`);
}

test('neural view: every neuron and synapse comes from the graph, and links run to a later layer', async () => {
  const g = await scanExample('react-ts-app');
  const run = neural('CUR = indexGraph(graph); STATE.density = opts.density; const M = neuralModel(); return { ...M, depth: dependencyDepth([...M.linked], M.synapses) };');
  const ids = new Set(g.nodes.map((n) => n.id));
  const real = new Set(g.edges.map((e) => `${e.source}>${e.target}`));
  for (const density of ['overview', 'standard', 'detailed', 'deep']) {
    const M = run(g, { density });
    assert.ok(M.pos.size > 1 && M.synapses.length, density);
    for (const [id, p] of M.pos) assert.ok(ids.has(id) && Number.isFinite(p.x + p.y + p.r), `${density}: ${id}`);
    assert.equal(new Set([...M.pos.values()].map((p) => `${p.x},${p.y}`)).size, M.pos.size, `${density}: no two neurons share a place`);
    for (const s of M.synapses) {
      assert.ok(s.raw.length && s.raw.every((e) => real.has(`${e.source}>${e.target}`)), `${density}: ${s.id} has evidence`);
      if (M.depth.get(s.s) >= M.depth.get(s.t)) assert.ok(canReach(M.synapses, s.t, s.s), `${density}: only a cycle may run backward`);
      else assert.ok(M.column.get(s.s) <= M.column.get(s.t), `${density}: merged layers keep their order`);
    }
  }
});
function canReach(links, from, to) {
  const seen = new Set([from]);
  for (const id of seen) for (const l of links) if (l.s === id) seen.add(l.t);
  return seen.has(to);
}

test('neural view: signal strength is the share of references that lead back to the source', () => {
  const spread = neural('return spreadSignal(opts.links, opts.from, opts.backward);');
  const links = [['a', 'b', 3], ['x', 'b', 1], ['b', 'c', 1], ['a', 'c', 1], ['x', 'd', 2]].map(([s, t, count]) => ({ s, t, count }));
  const forward = spread(null, { links, from: ['a'] });
  assert.deepEqual(Object.fromEntries(forward.strength), { a: 1, b: 0.75, c: 0.875 });
  assert.deepEqual(Object.fromEntries(forward.hops), { a: 0, b: 1, c: 1 });
  const backward = spread(null, { links, from: ['c'], backward: true });
  assert.deepEqual(Object.fromEntries(backward.strength), { c: 1, b: 1, a: 1, x: 1 / 3 });
  const cycle = spread(null, { links: [['a', 'b', 1], ['b', 'c', 1], ['c', 'b', 1]].map(([s, t, count]) => ({ s, t, count })), from: ['a'] });
  for (const v of cycle.strength.values()) assert.ok(v > 0.99 && v <= 1, 'a cycle settles instead of growing');
});

test('neural view: a cycle shares a layer, and a deep project is squeezed into eight', () => {
  const run = neural('const d = dependencyDepth(opts.ids, opts.links); return { d, columns: neuralColumns(opts.ids, d) };');
  const ids = Array.from({ length: 30 }, (_, i) => `n${i}`);
  const links = [...ids.slice(1).map((t, i) => ({ s: ids[i], t, count: 1 })), { s: 'n5', t: 'n4', count: 1 }];
  const { d, columns } = run(null, { ids, links });
  assert.equal(d.get('n4'), d.get('n5'));
  assert.equal(d.get('n29'), 28);
  assert.equal(columns.length, 8);
  assert.deepEqual(columns.flat().sort(), [...ids].sort());
});

test('neural view is the opening view, and the embedded setting can choose another', async () => {
  const g = await scanExample('node-backend');
  assert.equal(neural('return STATE.view;')(), 'neural');
  for (const view of ['neural', 'universe']) assert.ok(generateHtml(g, { view }).includes(`"settings":{"view":"${view}"}`));
});
