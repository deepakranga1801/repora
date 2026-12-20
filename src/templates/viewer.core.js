/* Repora viewer — core: utilities, data model, indexes, visibility and layouts.
 * Concatenated with the other viewer.*.js files (order: src/renderer/html.ts) inside one strict-mode IIFE.
 * All text from the data is inserted with textContent / createTextNode — never as HTML. */

const SVGNS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;
const fmt = (n) => (n == null || Number.isNaN(n) ? '–' : Math.abs(n) >= 10000 ? (n / 1000).toFixed(Math.abs(n) >= 100000 ? 0 : 1) + 'k' : String(Math.round(n * 100) / 100));
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const safeColor = (c, d = '#94a3b8') => (typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : d);
const trunc = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function hashNum(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const hashAngle = (s) => (hashNum(s) % 6283) / 1000;

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const k of Object.keys(props)) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'style' && String(v).includes('#')) paint(el, k, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  if (tag === 'div' && props && typeof props.onclick === 'function' && !props.role) actAsButton(el);
  for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/** Clickable rows are reachable and usable from the keyboard. */
function actAsButton(el) {
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.addEventListener('keydown', (ev) => { if (ev.target === el && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); el.click(); } });
}
function sv(tag, attrs, text) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) for (const k in attrs) if (attrs[k] != null) { if ((k === 'fill' || k === 'stroke') && String(attrs[k])[0] === '#') paint(el, k, attrs[k]); else el.setAttribute(k, String(attrs[k])); }
  if (text != null) el.textContent = String(text);
  return el;
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

// ---------------------------------------------------------------- palettes
const BRASS = '#e8b954', ALARM = '#ff7a5c';
const EDGE_COLORS = {
  imports: '#9db8ff', 'dynamic-import': '#b3c4ff', requires: '#9db8ff', 're-exports': '#a9bfff', 'type-import': '#8298c4', includes: '#a9bfff',
  references: '#8fa6d6', calls: '#38bdf8', renders: '#a78bfa', extends: '#f472b6', implements: '#f9a8d4', injects: '#c084fc',
  'routes-to': '#22d3ee', 'uses-middleware': '#f472b6', 'http-call': '#fbbf24', 'uses-model': '#34d399', relation: '#10b981',
  navigates: '#60a5fa', event: '#fb923c', queue: '#f59e0b', mounts: '#2dd4bf', tests: '#4ade80', 'renders-view': '#a78bfa',
  emits: '#fb923c', consumes: '#fb923c', matches: '#fbbf24', tree: '#3b4a7a',
};
const EDGE_GROUPS = [
  ['Dependencies', ['imports', 'dynamic-import', 'requires', 're-exports', 'type-import', 'includes', 'references', 'mounts']],
  ['Behaviour', ['calls', 'renders', 'renders-view', 'injects', 'routes-to', 'uses-middleware']],
  ['Data & network', ['http-call', 'uses-model', 'relation', 'navigates']],
  ['Async', ['event', 'queue']],
  ['Structure', ['extends', 'implements', 'tests']],
];
const DEP_TYPES = new Set(['imports', 'dynamic-import', 'requires', 're-exports', 'type-import', 'includes', 'references', 'mounts']);
const FLOWING = new Set(['calls', 'http-call', 'routes-to', 'uses-model', 'navigates', 'event', 'queue', 'renders', 'uses-middleware', 'renders-view', 'emits', 'consumes', 'matches']);
const LAYER_ORDER = ['page', 'section', 'component', 'function', 'api-call', 'route', 'middleware', 'controller', 'service', 'repository', 'model', 'database', 'external', 'job', 'event', 'queue'];
const LAYER_COLORS = {
  page: '#38bdf8', section: '#60a5fa', component: '#a78bfa', function: '#94a3b8', 'api-call': '#fbbf24', route: '#22d3ee', middleware: '#f472b6',
  controller: '#2dd4bf', service: '#a5b0ff', repository: '#34d399', model: '#10b981', database: '#4cc596', external: '#f59e0b', job: '#fb923c', event: '#fb7185', queue: '#f97316',
  website: '#fde68a', api: '#fbbf24',
};
const LAYER_LABEL = { 'api-call': 'API call', external: 'External' };
const CHANGE_COLORS = { added: '#8fd6a8', removed: ALARM, modified: '#f2c46d', unchanged: '#5f8fb3' };
const HEALTH_BANDS = [[85, '#8fd6a8', '85 to 100, healthy'], [70, '#c5dd8a', '70 to 84'], [55, '#f2c46d', '55 to 69'], [40, '#f2a06a', '40 to 54'], [-Infinity, ALARM, 'Below 40, at risk']];
function healthColor(s) {
  return s == null ? '#7f9bb0' : HEALTH_BANDS.find(([min]) => s >= min)[1];
}
/** Domain colours softened toward chalk so they sit on the blue plate. */
function chalked(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const mix = [0xec, 0xf3, 0xf5].map((c, i) => Math.round(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) * 0.7 + c * 0.3));
  return '#' + mix.map((c) => c.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- data
let EMBED_SETTINGS = {};
function loadEmbedded() {
  let raw = {};
  try { raw = JSON.parse($('repora-data').textContent || '{}'); } catch (e) { raw = {}; }
  const list = Array.isArray(raw.projects) ? raw.projects : raw && Array.isArray(raw.nodes) ? [raw] : [];
  EMBED_SETTINGS = raw && raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  list.forEach((g, i) => { const code = Array.isArray(raw.code) && raw.code[i]; if (validGraph(g) && code && code.files) CODE_OF.set(g, code); });
  return list.filter(validGraph);
}
function validGraph(g) { return g && typeof g === 'object' && Array.isArray(g.nodes) && Array.isArray(g.edges) && g.nodes.some((n) => n && n.kind === 'project'); }
const ZERO_METRICS = { loc: 0, sloc: 0, size: 0, files: 0, functions: 0, classes: 0, complexity: 0, totalComplexity: 0, cognitive: 0, fanIn: 0, fanOut: 0, transitive: 0, children: 0 };

const EXTERNAL_DOMAIN = 'domain:__external';

/** Appends to the array stored under `key`, creating it on first use. */
function pushTo(map, key, value) {
  const arr = map.get(key);
  if (arr) arr.push(value); else map.set(key, [value]);
}

/** Builds lookup structures for one architecture graph. */
function indexGraph(G) {
  fillGraphDefaults(G);
  const I = { G, byId: new Map(), parent: new Map(), kids: new Map(), out: new Map(), inn: new Map(), issues: new Map(), flowsByNode: new Map(), level: new Map(), hscore: new Map(), workspaces: [], wsMembers: new Map() };
  indexNodes(I);
  indexTree(I);
  for (const e of G.edges) { pushTo(I.out, e.source, e); pushTo(I.inn, e.target, e); }
  for (const is of G.health.issues || []) pushTo(I.issues, is.nodeId, is);
  indexFlows(I);
  for (const n of I.byId.values()) aggregateHealth(I, n);
  indexWorkspaces(I);
  indexSnapshots(I);
  return I;
}

/** Fills in the optional sections so the views never have to check for them. */
function fillGraphDefaults(G) {
  G.flows = G.flows || { routes: [], backend: [], crossSystem: [], website: { id: 'w', label: 'website', type: 'website', children: [] }, journeys: [], integrations: [], jobs: [], events: [] };
  G.health = G.health || { score: 0, grade: '?', categories: [], issues: [], cycles: [], duplicates: [], disclaimers: [], methodology: '' };
  G.project = G.project || { name: 'project', totals: {} };
  for (const n of G.nodes) if (!n.metrics) n.metrics = { ...ZERO_METRICS };
}

/** Registers every node, plus a virtual domain that holds the external systems. */
function indexNodes(I) {
  const { nodes } = I.G;
  for (const n of nodes) I.byId.set(n.id, n);
  I.root = nodes.find((n) => n.kind === 'project');
  const externals = nodes.filter((n) => n.kind === 'external').length;
  if (externals) I.byId.set(EXTERNAL_DOMAIN, { id: EXTERNAL_DOMAIN, kind: 'domain', name: 'External Systems', type: 'external', parent: I.root.id, virtual: true, description: 'Third-party packages, datastores and remote APIs referenced by the scanned code (not part of the repository).', metrics: { ...ZERO_METRICS, children: externals }, meta: { color: '#f59e0b', layer: 6, icon: '✷' } });
}

/** Display order among siblings: domains by architectural layer, everything else by size and use. */
function nodeWeight(n) {
  const m = n.metrics;
  if (n.kind === 'domain') return -(n.meta && n.meta.layer || 3) * 1e9 + (m.files || 0);
  return (m.loc || 0) + 25 * (m.fanIn || 0) + 300 * (m.files || 0) + (n.type === 'route' ? 500 : 0);
}

function nodeLevel(I, id) {
  if (!I.level.has(id)) {
    const p = I.parent.get(id);
    I.level.set(id, p ? nodeLevel(I, p) + 1 : 0);
  }
  return I.level.get(id);
}

/** Parent/child links, sibling order and depth. */
function indexTree(I) {
  for (const n of I.byId.values()) {
    const p = n.kind === 'external' ? EXTERNAL_DOMAIN : n.parent;
    if (n === I.root || !p || !I.byId.has(p)) continue;
    I.parent.set(n.id, p);
    pushTo(I.kids, p, n);
  }
  for (const arr of I.kids.values()) arr.sort((a, b) => nodeWeight(b) - nodeWeight(a) || String(a.name).localeCompare(String(b.name)));
  for (const id of I.byId.keys()) nodeLevel(I, id);
}

/** Which flows pass through each node. */
function indexFlows(I) {
  const { backend, crossSystem, jobs, events } = I.G.flows;
  for (const f of [backend, crossSystem, jobs, events].flatMap((x) => x || [])) {
    const ids = new Set((f.nodes || []).map((fn) => fn.nodeId).filter(Boolean));
    for (const id of ids) pushTo(I.flowsByNode, id, f);
  }
}

/** A node's own health score, or the LOC-weighted average of its children's for containers. */
function aggregateHealth(I, n) {
  if (I.hscore.has(n.id)) return I.hscore.get(n.id);
  const own = n.health && typeof n.health.score === 'number';
  const score = own ? n.health.score : childrenHealth(I, n);
  I.hscore.set(n.id, score);
  return score;
}
function childrenHealth(I, n) {
  let weight = 0, total = 0;
  for (const k of I.kids.get(n.id) || []) {
    const score = aggregateHealth(I, k);
    if (score == null) continue;
    const w = Math.max(1, k.metrics.loc || 1);
    weight += w;
    total += score * w;
  }
  return weight ? total / weight : null;
}

/** Monorepo workspaces: each one's files together with all of their ancestors. */
function indexWorkspaces(I) {
  const files = I.G.nodes.filter((n) => n.kind === 'file' && n.workspace);
  I.workspaces = [...new Set(files.map((n) => n.workspace))].sort();
  for (const w of I.workspaces) I.wsMembers.set(w, new Set());
  for (const n of files) {
    const members = I.wsMembers.get(n.workspace);
    for (let c = n.id; c; c = I.parent.get(c)) members.add(c);
  }
}

/** Recorded history, or a single snapshot of the present when there is none. */
function indexSnapshots(I) {
  const history = I.G.history || {};
  I.snapshots = Array.isArray(history.snapshots) && history.snapshots.length ? history.snapshots : [clientSnapshot(I.G)];
  I.currentSnapshotId = history.currentId || I.snapshots[I.snapshots.length - 1].id;
}

/** Same structure as the CLI's snapshot, computed in the browser (used for JSON imports and history-less graphs). */
function clientSnapshot(G) {
  const files = {}; const symbols = {};
  const fileNodes = G.nodes.filter((n) => n.kind === 'file');
  for (const n of fileNodes) files[n.path] = [String((n.meta && n.meta.hash) || hashNum(`${n.metrics.size}:${n.metrics.loc}`).toString(16)), n.metrics.loc, n.metrics.complexity];
  for (const n of G.nodes) if (n.kind === 'symbol' && n.path) symbols[n.id.replace(/^sym:/, '')] = [hashNum(`${n.signature || ''}|${n.metrics.loc}|${n.metrics.complexity}|${n.type}`).toString(16), n.metrics.complexity];
  const idToPath = new Map(fileNodes.map((n) => [n.id, n.path]));
  const deps = [...new Set(G.edges.filter((e) => idToPath.has(e.source) && idToPath.has(e.target) && DEP_TYPES.has(e.type) && e.type !== 'type-import' && e.type !== 'mounts').map((e) => `${idToPath.get(e.source)}->${idToPath.get(e.target)}`))];
  return {
    id: String(G.generatedAt || 'current').replace(/[:.]/g, '-'), createdAt: G.generatedAt || new Date().toISOString(), score: (G.health && G.health.score) || 0,
    files, modules: G.nodes.filter((n) => n.kind === 'module').map((n) => n.id.replace(/^module:/, '')), deps, symbols,
    cycles: ((G.health && G.health.cycles) || []).map((c) => c.nodes.map((id) => id.replace(/^file:/, '')).sort().join(' | ')),
    totals: { files: fileNodes.length, loc: (G.project.totals && G.project.totals.loc) || 0, edges: G.edges.length },
  };
}

/** The entries of `list` that `other` does not have. */
function missingFrom(list, other) {
  const known = new Set(other || []);
  return [...new Set(list || [])].filter((x) => !known.has(x));
}
/** A snapshot's symbol key without the line number, so that a symbol that only moved still matches. */
const symbolName = (key) => key.replace(/@\d+$/, '');
/** Every path of both snapshots: added, removed, modified or unchanged. */
function fileStatuses(before, after) {
  const status = new Map();
  for (const p of Object.keys(after)) status.set(p, !(p in before) ? 'added' : before[p][0] !== after[p][0] ? 'modified' : 'unchanged');
  for (const p of Object.keys(before)) if (!(p in after)) status.set(p, 'removed');
  return status;
}
/** Symbols whose complexity changed, largest change first. */
function complexityChanges(before, after) {
  const now = new Map(Object.keys(after).map((k) => [symbolName(k), after[k][1]]));
  return Object.keys(before)
    .map((k) => ({ symbol: symbolName(k), from: before[k][1], to: now.get(symbolName(k)) }))
    .filter((c) => now.has(c.symbol) && c.from !== c.to)
    .sort((x, y) => Math.abs(y.to - y.from) - Math.abs(x.to - x.from));
}
function diffSnapshots(a, b) {
  const status = fileStatuses(a.files || {}, b.files || {});
  const withStatus = (wanted) => [...status.keys()].filter((p) => status.get(p) === wanted);
  const before = a.symbols || {}, after = b.symbols || {};
  const namesBefore = Object.keys(before).map(symbolName), namesAfter = Object.keys(after).map(symbolName);
  const locOf = (s) => (s.totals && s.totals.loc) || 0;
  return {
    status, added: withStatus('added'), removed: withStatus('removed'), modified: withStatus('modified'),
    depsAdded: missingFrom(b.deps, a.deps), depsRemoved: missingFrom(a.deps, b.deps),
    fnAdded: missingFrom(namesAfter, namesBefore), fnRemoved: missingFrom(namesBefore, namesAfter),
    complexity: complexityChanges(before, after),
    cyclesIntroduced: missingFrom(b.cycles, a.cycles), cyclesResolved: missingFrom(a.cycles, b.cycles),
    scoreDelta: Math.round(((b.score || 0) - (a.score || 0)) * 10) / 10,
    locDelta: locOf(b) - locOf(a),
    modulesAdded: missingFrom(b.modules, a.modules), modulesRemoved: missingFrom(a.modules, b.modules),
  };
}

// ---------------------------------------------------------------- state
const PREFERS_REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const STATE = {
  pi: 0, dialRot: 0, view: 'neural', density: 'standard', panel: null,
  inside: null, within: null, dialAll: false, pins: new Set(), expanded: new Set(), collapsed: new Set(), showAll: new Set(),
  selected: [], focus: null, isolate: null, inspTab: 'overview',
  filters: { hiddenDomains: new Set(), hiddenEdges: new Set(['type-import', 'tests']), confirmed: true, inferred: true, minConf: 0, externals: true, packages: false, hideTests: false },
  settings: { stars: true, motion: !PREFERS_REDUCED, labels: 'auto', curvature: 0.22, orbitSpeed: 1, playing: !PREFERS_REDUCED, edges: true },
  activity: false, hierDir: 'steps', hierBy: 'domain', hierSort: 'weight', hierDeps: false, depLevel: 'module', depFocus: null, depLayout: null, depQuery: '', cyclesOnly: false, signal: 'uses',
  mapShape: 'neural', healthMetric: 'score', flowSel: null, flowSteps: 'key', siteLayout: null, flowQuery: '', change: { a: 0, b: 0 }, changeOnly: true, workspace: '',
};
let PROJECTS = [];
let CUR = null; // current index

function ancestors(id) { const out = []; let c = CUR.parent.get(id); while (c) { out.push(c); c = CUR.parent.get(c); } return out; }
function pathOf(id) { return [...ancestors(id).reverse(), id].map((x) => CUR.byId.get(x)).filter(Boolean); }
function nodeColor(n) {
  if (!n) return '#94a3b8';
  if (n.kind === 'project') return BRASS;
  if (n.kind === 'cluster') return '#aac5d7';
  if (n.kind === 'domain') return chalked(safeColor(n.meta && n.meta.color));
  const d = n.kind === 'external' ? CUR.byId.get('domain:__external') : CUR.byId.get(ancestors(n.id).find((a) => a.startsWith('domain:')));
  return chalked(safeColor(d && d.meta && d.meta.color));
}
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function kindLabel(n) {
  if (!n) return '';
  if (n.kind === 'symbol') return capital(n.type);
  if (n.kind === 'file') return n.type === 'file' ? 'File' : n.type === 'module' ? 'Code file' : `${capital(n.type)} file`;
  if (n.kind === 'external') return `External ${n.type}`;
  return capital(n.kind);
}
function displayName(n) { return n.kind === 'module' && n.meta && n.meta.dir ? n.meta.dir : n.name; }

// ---------------------------------------------------------------- filtering & visibility
const DENSITY = [['overview', 'Overview', 1], ['standard', 'Standard', 2], ['detailed', 'Detailed', 3], ['deep', 'Deep', 4]];
const densityLevel = () => (DENSITY.find((d) => d[0] === STATE.density) || DENSITY[1])[2];
const MAX_VISIBLE = 1600;
const MAX_KIDS = [40, 40, 30, 24, 18, 12];

function passNode(n) {
  const f = STATE.filters;
  if (n.kind === 'domain' && f.hiddenDomains.has(n.id)) return false;
  if (n.id === 'domain:__external' && !f.externals) return false;
  if (n.kind === 'external' && n.type === 'package' && !f.packages) return false;
  if (f.hideTests && (n.type === 'test' || (n.meta && n.meta.isTest))) return false;
  if (STATE.workspace && n.kind !== 'external' && n.id !== 'domain:__external' && n.kind !== 'project') {
    const m = CUR.wsMembers.get(STATE.workspace);
    if (m && !m.has(n.id) && (n.kind === 'domain' || n.kind === 'module' || n.kind === 'file' || (n.path && !m.has('file:' + n.path)))) return false;
  }
  return true;
}
function passEdge(e) {
  const f = STATE.filters;
  if (f.hiddenEdges.has(e.type)) return false;
  if (e.certainty === 'confirmed' && !f.confirmed) return false;
  if (e.certainty === 'inferred' && !f.inferred) return false;
  if ((e.confidence ?? 1) < f.minConf) return false;
  return true;
}
function isExpanded(n) {
  const lvl = CUR.level.get(n.id) ?? 0;
  return lvl < densityLevel() ? !STATE.collapsed.has(n.id) : STATE.expanded.has(n.id);
}
function isolationSet() {
  if (!STATE.isolate || !STATE.isolate.length) return null;
  const allow = new Set();
  const addUp = (id) => { let c = id; while (c) { allow.add(c); c = CUR.parent.get(c); } if (CUR.byId.get(id) && CUR.byId.get(id).kind === 'external') allow.add('domain:__external'); };
  const stack = [];
  for (const id of STATE.isolate) { addUp(id); stack.push(id); }
  const sub = new Set();
  while (stack.length) { const id = stack.pop(); if (sub.has(id)) continue; sub.add(id); allow.add(id); for (const k of CUR.kids.get(id) || []) stack.push(k.id); }
  for (const id of sub) {
    for (const e of CUR.out.get(id) || []) if (passEdge(e)) addUp(e.target);
    for (const e of CUR.inn.get(id) || []) if (passEdge(e)) addUp(e.source);
  }
  return allow;
}

/** Visible hierarchy for universe/orbital/hierarchy/health/change views, with clustering and a global budget. */
function computeVisible() {
  const allow = isolationSet();
  const vis = [CUR.root];
  const kidsOf = new Map();
  let budget = MAX_VISIBLE - 1;
  let hiddenCount = 0;
  const queue = [CUR.root];
  while (queue.length) {
    const n = queue.shift();
    if (n.kind === 'cluster' || !isExpanded(n)) continue;
    const all = (CUR.kids.get(n.id) || []).filter((k) => passNode(k) && (!allow || allow.has(k.id)));
    if (!all.length) continue;
    const lvl = CUR.level.get(n.id) ?? 0;
    let cap = STATE.showAll.has(n.id) ? 600 : MAX_KIDS[Math.min(lvl, MAX_KIDS.length - 1)];
    cap = Math.min(cap, Math.max(0, budget));
    const shown = all.slice(0, cap);
    budget -= shown.length;
    const vk = [...shown];
    for (const k of shown) { vis.push(k); queue.push(k); }
    if (all.length > shown.length) {
      const rest = all.length - shown.length;
      hiddenCount += rest;
      const c = { id: 'cluster:' + n.id, kind: 'cluster', name: `+${rest} more`, type: 'cluster', parent: n.id, count: rest, members: all.slice(shown.length).map((x) => x.id), metrics: { ...ZERO_METRICS } };
      vis.push(c); vk.push(c);
    }
    kidsOf.set(n.id, vk);
  }
  return { vis, kidsOf, hiddenCount, byId: new Map(vis.map((n) => [n.id, n])) };
}

/** Maps any node to the nearest visible ancestor-or-self. */
function visibleRep(id, visById) {
  let c = id;
  while (c) {
    if (visById.has(c)) return c;
    c = CUR.parent.get(c) || (CUR.byId.get(c) && CUR.byId.get(c).kind === 'external' ? 'domain:__external' : null);
  }
  return null;
}

/** Aggregates graph edges onto the visible nodes. */
function aggregateEdges(visById, opts = {}) {
  const agg = new Map();
  for (const e of CUR.G.edges) {
    if (!passEdge(e)) continue;
    if (opts.types && !opts.types.has(e.type)) continue;
    const s = visibleRep(e.source, visById), t = visibleRep(e.target, visById);
    if (!s || !t || s === t) continue;
    const key = s + '\u0000' + t;
    let a = agg.get(key);
    if (!a) { a = { id: key, s, t, count: 0, types: new Map(), certainty: 'inferred', confidence: 0, raw: [] }; agg.set(key, a); }
    a.count += e.count || 1;
    a.types.set(e.type, (a.types.get(e.type) || 0) + 1);
    if (e.certainty === 'confirmed') a.certainty = 'confirmed';
    a.confidence = Math.max(a.confidence, e.confidence ?? 1);
    if (a.raw.length < 6) a.raw.push(e);
  }
  const list = [...agg.values()];
  for (const a of list) a.type = [...a.types.entries()].sort((x, y) => y[1] - x[1])[0][0];
  list.sort((x, y) => y.count - x.count);
  const max = opts.max ?? 1400;
  return { edges: list.slice(0, max), total: list.length };
}

// ---------------------------------------------------------------- layouts
function nodeRadius(n) {
  const m = n.metrics || ZERO_METRICS;
  switch (n.kind) {
    case 'project': return 34;
    case 'domain': return 15 + Math.min(17, Math.sqrt(m.files || m.children || 1) * 2.3);
    case 'module': return 8 + Math.min(10, Math.sqrt(m.files || 1) * 2.1);
    case 'file': return 4.5 + Math.min(7, Math.sqrt(m.loc || 1) / 3.2);
    case 'cluster': return 6 + Math.min(8, Math.sqrt(n.count || 1) * 1.2);
    case 'external': return 5.5;
    default: return 3.2 + Math.min(4.5, Math.sqrt(m.loc || 1) / 3);
  }
}

/** Tidy tree (horizontal or vertical). */
/** `topped` puts a parent level with its first child, so that a tree too long for the window can be read from its start. */
function treeLayout(rootId, kidsOf, dir, getR, topped) {
  const pos = new Map();
  let leaf = 0;
  const H = dir !== 'v';
  const colW = H ? 230 : 120, rowH = H ? 26 : 92;
  const walk = (id, d) => {
    const kids = kidsOf.get(id) || [];
    let c;
    if (!kids.length) c = leaf++;
    else { const cs = kids.map((k) => walk(k.id, d + 1)); c = topped ? cs[0] : (cs[0] + cs[cs.length - 1]) / 2; }
    pos.set(id, H ? { x: d * colW, y: c * rowH, r: getR(id) } : { x: c * rowH, y: d * colW, r: getR(id) });
    return c;
  };
  walk(rootId, 0);
  return pos;
}

/** Simple deterministic force layout for the dependency view. */
function forceLayout(nodes, links, groups) {
  const n = nodes.length;
  const P = new Map();
  const groupList = [...new Set(nodes.map((x) => groups.get(x.id) || ''))];
  const R0 = 60 + Math.sqrt(n) * 38;
  nodes.forEach((x, i) => {
    const g = groupList.indexOf(groups.get(x.id) || '');
    const ga = (TAU * g) / Math.max(1, groupList.length);
    const j = hashAngle(x.id);
    P.set(x.id, { x: Math.cos(ga) * R0 * 0.6 + Math.cos(j) * 40 * (1 + (i % 5)), y: Math.sin(ga) * R0 * 0.6 + Math.sin(j) * 40 * (1 + (i % 5)), vx: 0, vy: 0, r: x.r || 8 });
  });
  const anchors = new Map(groupList.map((g, i) => [g, { x: Math.cos((TAU * i) / Math.max(1, groupList.length)) * R0 * 0.55, y: Math.sin((TAU * i) / Math.max(1, groupList.length)) * R0 * 0.55 }]));
  const arr = nodes.map((x) => P.get(x.id));
  const iters = n > 350 ? 90 : n > 150 ? 160 : 260;
  const L = links.map((l) => [P.get(l.s), P.get(l.t), l]).filter((x) => x[0] && x[1]);
  for (let it = 0; it < iters; it++) {
    const alpha = 1 - it / iters;
    for (let i = 0; i < n; i++) {
      const a = arr[i];
      for (let j = i + 1; j < n; j++) {
        const b = arr[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) { dx = (i % 7) - 3; dy = (j % 5) - 2; d2 = dx * dx + dy * dy + 0.01; }
        if (d2 > 250000) continue;
        const minD = a.r + b.r + 26;
        const f = (2400 / d2 + (d2 < minD * minD ? 2 : 0)) * alpha;
        const d = Math.sqrt(d2);
        a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
    }
    for (const [a, b] of L) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = ((d - 90) / d) * 0.04 * alpha;
      a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
    }
    nodes.forEach((x, i) => {
      const p = arr[i]; const an = anchors.get(groups.get(x.id) || '');
      p.vx += (an.x - p.x) * 0.004 * alpha; p.vy += (an.y - p.y) * 0.004 * alpha;
      p.vx *= 0.82; p.vy *= 0.82;
      p.x += clamp(p.vx, -40, 40); p.y += clamp(p.vy, -40, 40);
    });
  }
  return P;
}

/** Tarjan SCC on a small directed graph given as adjacency map. */
function sccs(ids, adj) {
  let index = 0; const st = []; const on = new Set(); const idx = new Map(); const low = new Map(); const out = [];
  const strong = (v) => {
    const work = [[v, 0]]; idx.set(v, index); low.set(v, index); index++; st.push(v); on.add(v);
    while (work.length) {
      const top = work[work.length - 1]; const [u, i] = top; const ns = adj.get(u) || [];
      if (i < ns.length) {
        top[1]++; const w = ns[i];
        if (!idx.has(w)) { idx.set(w, index); low.set(w, index); index++; st.push(w); on.add(w); work.push([w, 0]); }
        else if (on.has(w)) low.set(u, Math.min(low.get(u), idx.get(w)));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(u))); }
        if (low.get(u) === idx.get(u)) { const comp = []; let w; do { w = st.pop(); on.delete(w); comp.push(w); } while (w !== u); if (comp.length > 1) out.push(comp); }
      }
    }
  };
  for (const v of ids) if (!idx.has(v)) strong(v);
  return out;
}

function ancestorOfKind(id, kind) {
  let c = id;
  while (c) { const n = CUR.byId.get(c); if (n && n.kind === kind) return c; c = CUR.parent.get(c); }
  return null;
}

/** Every node of a kind that the filters let through, along with all that contains it. */
function nodesOfKind(kind) {
  return [...CUR.byId.values()].filter((n) => n.kind === kind && !n.virtual && passNode(n) && ancestors(n.id).every((a) => passNode(CUR.byId.get(a))));
}

/** One link for all edges between the same two nodes of the given kind. */
function aggregateLinks(kind, ids) {
  const links = new Map();
  for (const e of CUR.G.edges) {
    if (!passEdge(e)) continue;
    const s = ancestorOfKind(e.source, kind), t = ancestorOfKind(e.target, kind);
    if (s === t || !ids.has(s) || !ids.has(t)) continue;
    const id = s + '\u0000' + t;
    if (!links.has(id)) links.set(id, { id, s, t, count: 0, types: new Map(), certainty: 'inferred', confidence: 0, raw: [] });
    addToLink(links.get(id), e);
  }
  for (const l of links.values()) l.type = [...l.types.entries()].sort((x, y) => y[1] - x[1])[0][0];
  return [...links.values()];
}

/** Whether one file needs another to load. Only such links make a circular dependency, as in the Health report. */
function isFileDependency(e) {
  const isFile = (id) => (CUR.byId.get(id) || {}).kind === 'file';
  return DEP_TYPES.has(e.type) && e.type !== 'type-import' && isFile(e.source) && isFile(e.target);
}

function addToLink(link, e) {
  if (isFileDependency(e)) link.needed = true;
  link.count += e.count || 1;
  link.types.set(e.type, (link.types.get(e.type) || 0) + 1);
  if (e.certainty === 'confirmed') link.certainty = 'confirmed';
  link.confidence = Math.max(link.confidence, e.confidence ?? 1);
  if (link.raw.length < 6) link.raw.push(e);
}

const addToList = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

/** The links between the given nodes, with those that are part of a cycle marked. */
function markCycles(between, ids) {
  const links = between.filter((l) => ids.has(l.s) && ids.has(l.t));
  const next = new Map();
  for (const l of links) if (l.needed) addToList(next, l.s, l.t);
  const comps = sccs([...ids], next);
  const inCycle = new Map(comps.flatMap((c, i) => c.map((v) => [v, i])));
  for (const l of links) l.cycle = !!l.needed && inCycle.has(l.s) && inCycle.get(l.s) === inCycle.get(l.t);
  return { links, comps, inCycle };
}
