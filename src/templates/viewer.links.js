/* RepoTopology viewer — the Links view: one part between what uses it and what it uses, or a map of all parts. */

const DEP_LIMIT = 420;
/** A map with more parts than this is a tangle: one part at a time is shown instead, unless the map is asked for. */
const DEP_MAP = 30;
const DEP_WIDTH = 310;
const DEP_WORDS = { domain: 'domain', module: 'module', file: 'file' };
const depKind = () => DEP_WORDS[STATE.depLevel] || 'module';

// ---------------------------------------------------------------- the links of a level
/** Parts of the chosen level, the links between them and the loops they form. Worked out again only when that changes. */
function depData() {
  const f = STATE.filters, kind = depKind(), key = JSON.stringify([kind, STATE.workspace, STATE.cyclesOnly, f, [...f.hiddenDomains], [...f.hiddenEdges]]);
  if (CUR.depData && CUR.depData.key === key) return CUR.depData;
  const all = nodesOfKind(kind), ids = new Set(all.map((n) => n.id)), marked = markCycles(aggregateLinks(kind, ids), ids);
  const links = STATE.cyclesOnly ? marked.links.filter((l) => l.cycle) : marked.links;
  const uses = new Map(), users = new Map();
  for (const l of links) { addToList(uses, l.s, l); addToList(users, l.t, l); }
  const refs = new Map(all.map((n) => [n.id, (users.get(n.id) || []).reduce((sum, l) => sum + l.count, 0)]));
  const degree = (id) => (uses.get(id) || []).length + (users.get(id) || []).length;
  const linked = all.filter((n) => degree(n.id));
  return (CUR.depData = { key, kind, all, ids, links, uses, users, refs, degree, linked, comps: marked.comps, inCycle: marked.inCycle, names: depNames(all) });
}
/** A name for each part that no other has: files get their folder, modules their domain, where the plain name is not enough. */
function depNames(all) {
  const times = new Map();
  for (const n of all) times.set(displayName(n), (times.get(displayName(n)) || 0) + 1);
  return new Map(all.map((n) => {
    const name = displayName(n);
    if (times.get(name) === 1) return [n.id, name];
    if (n.kind === 'file') return [n.id, n.path.split('/').slice(-2).join('/')];
    return [n.id, `${name} (${(CUR.byId.get(ancestorOfKind(n.id, 'domain')) || { name: '' }).name})`];
  }));
}
const depInSteps = () => (STATE.depLayout ? STATE.depLayout === 'steps' : depData().linked.length > DEP_MAP);
function renderDeps(R) {
  const D = depData();
  R.model = { kind: D.kind, links: D.links, comps: D.comps };
  if (STATE.cyclesOnly && !D.links.length) { R.notes.push(`No circular dependencies between ${D.kind}s`); return; }
  if (depInSteps()) renderDepLanes(R, D); else renderDepMap(R, D);
}
function depControls() {
  const choice = (label, value, options, on) => {
    const s = h('select', { 'aria-label': label, onchange: (e) => { on(e.target.value); buildViewControls(); render(); } }, ...options.map(([v, text]) => h('option', { value: v, text })));
    s.value = value;
    return s;
  };
  return [
    choice('Level', depKind(), [['domain', 'Domains'], ['module', 'Modules'], ['file', 'Files']], (v) => { STATE.depLevel = v; CUR.depTrail = []; STATE.selected = []; STATE.focus = null; closeInspector(); }),
    choice('Layout', depInSteps() ? 'steps' : 'map', [['steps', 'One at a time'], ['map', 'Whole map']], (v) => { STATE.depLayout = v; }),
    h('label', null, h('input', { type: 'checkbox', checked: STATE.cyclesOnly, onchange: (e) => { STATE.cyclesOnly = e.target.checked; buildViewControls(); render(); } }), 'Cycles only'),
  ];
}

// ---------------------------------------------------------------- one part at a time
/** The part in the middle: the one asked for, what it is in, the best linked one inside it, or the best linked of all. */
function depCentre(D) {
  const best = (list) => list.reduce((a, b) => (a && D.degree(a.id) >= D.degree(b.id) ? a : b), null);
  const asked = STATE.depFocus && ancestorOfKind(STATE.depFocus, D.kind);
  if (D.ids.has(asked) && (D.degree(asked) || !STATE.cyclesOnly)) return asked;
  const inside = STATE.depFocus && !asked ? D.linked.filter((n) => ancestors(n.id).includes(STATE.depFocus)) : [];
  const found = best(inside.length ? inside : D.linked.length ? D.linked : D.all);
  return found && found.id;
}
/** Puts a part in the middle and remembers the way there. Returns false for something this view does not have. */
function centreOn(id) {
  const n = CUR.byId.get(id), kind = n && (n.kind === 'symbol' ? 'file' : n.kind);
  if (!DEP_WORDS[kind]) return false;
  const from = RENDER.lanes && RENDER.lanes.centre, level = STATE.depLevel;
  STATE.depLevel = kind;
  const D = depData(), to = ancestorOfKind(id, kind);
  if (!D.ids.has(to)) { STATE.depLevel = level; return false; }
  if (level !== kind) CUR.depTrail = [];
  else if (from && from !== to) walkTo(from, to);
  STATE.depFocus = to;
  buildViewControls();
  return true;
}
/** Adds a step to the way, or goes back to where it has been before. */
function walkTo(from, to) {
  const trail = (CUR.depTrail = CUR.depTrail || []), been = trail.indexOf(to);
  if (been >= 0) trail.length = been; else trail.push(from);
  if (trail.length > 12) trail.shift();
}
/** What kinds of link there are between two parts, the most frequent first. */
function linkWords(l) {
  const types = [...l.types.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => (n > 1 ? `${t} ×${fmt(n)}` : t));
  return (l.certainty === 'inferred' ? 'inferred: ' : '') + types.join(', ');
}
const byStrength = (a, b) => (b.cycle || false) - (a.cycle || false) || b.count - a.count;

function renderDepLanes(R, D) {
  const centre = depCentre(D), limit = laneRows();
  if (!centre) { R.notes.push('Nothing to show with these filters.'); return; }
  CUR.depLanes = CUR.depLanes || new Map();
  if (!CUR.depLanes.has(centre)) CUR.depLanes.set(centre, { open: new Map(), tops: new Map() });
  const S = CUR.depLanes.get(centre), node = CUR.byId.get(centre);
  const step = (way, id, l) => ({ id: `${way}:${id}`, nodeId: id, label: D.names.get(id), detail: (l.cycle ? '↻ ' : '') + linkWords(l), color: nodeColor(CUR.byId.get(id)), link: l });
  const users = [...(D.users.get(centre) || [])].sort(byStrength).map((l) => step('in', l.s, l)), uses = [...(D.uses.get(centre) || [])].sort(byStrength).map((l) => step('out', l.t, l));
  const middle = { id: centre, nodeId: centre, label: D.names.get(centre), detail: `used by ${fmt(users.length)}, uses ${fmt(uses.length)}${STATE.cyclesOnly ? ' in a circle' : ''}`, color: nodeColor(node), cls: 'centre' };
  const lanes = [{ key: 'in', title: 'Used by' }, { key: 'mid', title: capital(D.kind) }, { key: 'out', title: 'Uses' }];
  const view = (key, list) => {
    const W = columnWindow(list, S.tops.get(key) || 0, limit);
    S.tops.set(key, W.top);
    return { rows: windowRows(W, key), scrolls: W.shown.length < list.length, page: W.shown.length, range: W.above || W.below ? `${W.top + 1}–${W.top + W.shown.length} of ${fmt(list.length)}` : fmt(list.length) };
  };
  const views = [view('in', users), { rows: [{ id: centre, step: middle }], range: '' }, view('out', uses)];
  placeLanes(R, lanes, views, DEP_WIDTH);
  const rowOf = (id) => [id, `in:${id}`, `out:${id}`].find((x) => R.pos.has(x)) || null;
  R.lanes = { limit, S, views, width: DEP_WIDTH, keys: lanes.map((l) => l.key), centre, has: () => false, rowOf: (id) => rowOf(ancestorOfKind(id, D.kind)), openStep: openDepRow };
  const edges = views.flatMap((V) => V.rows).filter((row) => row.id !== centre).map((row) => {
    const into = row.lane === 0, hidden = { type: 'imports', count: 1, certainty: 'confirmed', types: new Map([['more links', 1]]), raw: [] };
    return { ...(row.step ? row.step.link : hidden), s: into ? row.id : centre, t: into ? centre : row.id };
  });
  drawEdges(R, edges, R.pos, 0, { path: lanePath, opacity: 0.7, arrows: true });
  drawLaneRows(R);
  if (!edges.length) R.notes.push(`No links between this ${D.kind} and other ${D.kind}s were found`);
}
/** A click on a neighbour moves it to the middle; on the part in the middle, it explains it. */
function openDepRow(it) {
  const { centre } = RENDER.lanes, inspecting = $('inspector').classList.contains('open');
  if (it.nodeId !== centre) { centreOn(it.nodeId); STATE.selected = inspecting ? [it.nodeId] : []; STATE.focus = it.nodeId; render(); }
  if (it.nodeId === centre || inspecting) { STATE.selected = [it.nodeId]; STATE.focus = it.nodeId; applyHighlight(); openInspector(it.nodeId); }
  return true;
}
/** The way to the part in the middle, each step a button to go back to it. */
function drawDepPath(R) {
  const trail = R.lanes && R.lanes.centre ? [...(CUR.depTrail || []).filter((id) => depData().ids.has(id)), R.lanes.centre] : [];
  if (trail.length < 2) return;
  const bar = clear($('crumbs'));
  bar.classList.remove('hidden');
  const shown = trail.slice(-5);
  shown.forEach((id, i) => {
    if (i) bar.append(h('span', { text: '›', 'aria-hidden': 'true' }));
    const last = i === shown.length - 1;
    bar.append(h('button', { type: 'button', text: trunc(depData().names.get(id), 26), 'aria-current': last ? 'true' : null, onclick: () => { if (!last) { centreOn(id); STATE.selected = []; closeInspector(); render(); } } }));
  });
}

// ---------------------------------------------------------------- the whole map
/** The parts to draw: those around the focus, or else the linked ones, up to a limit. */
function chooseDepNodes(D) {
  const start = STATE.depFocus && ancestorOfKind(STATE.depFocus, D.kind);
  let chosen = D.linked, note = '';
  if (STATE.depFocus) {
    const near = neighbourhood(start || STATE.depFocus, D.links);
    chosen = D.all.filter((n) => near.has(n.id));
  } else if (!D.linked.length) chosen = D.all;
  if (chosen.length <= DEP_LIMIT) return { chosen, note };
  return { chosen: [...chosen].sort((a, b) => D.degree(b.id) - D.degree(a.id)).slice(0, DEP_LIMIT), note: `The ${DEP_LIMIT} most connected of ${fmt(chosen.length)} ${D.kind}s` };
}
/** Nodes at most two links away, in either direction. */
function neighbourhood(start, links) {
  const next = new Map();
  for (const l of links) { addToList(next, l.s, l.t); addToList(next, l.t, l.s); }
  const near = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop < 2 && near.size < 160; hop++) {
    frontier = [...new Set(frontier.flatMap((v) => next.get(v) || []))].filter((w) => !near.has(w));
    for (const w of frontier) near.add(w);
  }
  return near;
}
function depRadius(n) {
  if (n.kind === 'domain') return 22;
  if (n.kind === 'module') return 9 + Math.min(10, Math.sqrt(n.metrics.files || 1) * 2);
  return 5 + Math.min(7, Math.sqrt(n.metrics.loc || 1) / 3);
}
function renderDepMap(R, D) {
  const { chosen, note } = chooseDepNodes(D), ids = new Set(chosen.map((n) => n.id)), links = D.links.filter((l) => ids.has(l.s) && ids.has(l.t));
  const items = chosen.map((n) => ({ id: n.id, r: depRadius(n) }));
  const P = forceLayout(items, links, new Map(chosen.map((n) => [n.id, ancestorOfKind(n.id, 'domain') || ''])));
  for (const it of items) { const p = P.get(it.id); R.pos.set(it.id, { x: p.x, y: p.y, r: it.r }); }
  if (note) R.notes.push(note);
  for (const n of chosen) R.visById.set(n.id, n);
  drawEdges(R, links, R.pos, 0.12, {});
  const frag = document.createDocumentFragment();
  // the best linked last, so that their names lie on top
  for (const n of [...chosen].sort((a, b) => D.degree(a.id) - D.degree(b.id))) {
    const it = Object.assign(itemFromNode(n, R.pos.get(n.id), null), { label: trunc(D.names.get(n.id), 34), sub: null, cls: D.inCycle.has(n.id) ? 'in-cycle' : '' });
    if (it.cls) { it.badge = '↻'; it.badgeColor = ALARM; }
    R.items.set(n.id, it);
    frag.append(drawItem(it));
  }
  L_NODES.append(frag);
  R.mapped = [...R.items.values()].sort((a, b) => D.degree(b.id) - D.degree(a.id));
}
/** Width of a letter of each kind of name, as the style sheet draws it. */
const LETTER = { domain: 10.5, module: 8.6, file: 6.6 };
const touches = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
/** Which names fit on the map at this scale without covering one another, the best linked parts first: under the circle, above it, or, where both cover other circles, under it all the same. Names stay readable when the map is far away. */
function mapLabels(k) {
  const items = RENDER.mapped, names = [], shown = new Set();
  const circles = items.map((it) => ({ it, box: [(it.x - it.r) * k, (it.y - it.r) * k, (it.x + it.r) * k, (it.y + it.r) * k] }));
  for (const it of items) {
    const letter = LETTER[it.kind] || LETTER.file, grow = Math.max(1, (6.3 / letter) / k), size = k * grow, tall = letter * 1.6 * size;
    const w = it.label.length * letter * size / 2 + 3, x = it.x * k, below = (it.y + it.r) * k + 14 * size, above = (it.y - it.r) * k - 7 * size;
    const box = (base) => [x - w, base - tall, x + w, base + tall * 0.25], free = (b) => !names.some((n) => touches(b, n)), clear = (b) => !circles.some((c) => c.it !== it && touches(b, c.box));
    const base = [below, above].find((y) => free(box(y)) && clear(box(y))) ?? (free(box(below)) ? below : null);
    if (base === null) continue;
    names.push(box(base));
    shown.add(it.id);
    const at = `translate(0,${((base / k - it.y) - (it.r + 14) * grow).toFixed(1)}) scale(${grow.toFixed(3)})`;
    if (it.labAt !== at) { it.labAt = at; it.lab.setAttribute('transform', at); }
  }
  return shown;
}

// ---------------------------------------------------------------- the list beside it
/** The panel follows the view, but is left alone while only a list in the view scrolls. */
function refreshDeps(R) {
  const now = [CUR.G.project.name, depData().key, R.lanes ? R.lanes.centre : 'map'].join('|'), body = document.querySelector('#side-panel .sp-body'), at = body ? body.scrollTop : 0;
  if (CUR.depPanel === now) return;
  CUR.depPanel = now;
  renderPanel();
  const fresh = document.querySelector('#side-panel .sp-body');
  if (fresh) fresh.scrollTop = at;
}
function panelDeps(body) {
  const D = depData(), list = h('div'), limits = new Map(), centre = RENDER.lanes && RENDER.lanes.centre;
  const pick = (id) => {
    STATE.selected = []; STATE.focus = null;
    if (RENDER.lanes && RENDER.lanes.centre) { closeInspector(); centreOn(id); render(); } else navigateTo(id);
  };
  const row = (n) => h('div', { class: 'list-item' + (n.id === centre ? ' active' : ''), title: n.path || null, onclick: () => pick(n.id) }, h('div', { class: 'lt', text: D.names.get(n.id) }),
    h('div', { class: 'ls', text: D.degree(n.id) ? `used by ${fmt((D.users.get(n.id) || []).length)}, uses ${fmt((D.uses.get(n.id) || []).length)}` : 'no links' }));
  const loop = (c) => h('div', { class: 'list-item', onclick: () => showLoop(c) }, h('div', { class: 'lt', text: c.slice(0, 4).map((id) => D.names.get(id)).join(' ⇄ ') + (c.length > 4 ? ` and ${fmt(c.length - 4)} more` : '') }), h('div', { class: 'ls', text: plural(c.length, D.kind) }));
  const group = (title, items, draw) => {
    if (!items.length) return;
    const limit = limits.get(title) || LONG_LIST, left = items.length - limit;
    list.append(h('div', { class: 'group-title' }, title, h('span', { text: fmt(items.length) })), ...items.slice(0, limit).map(draw));
    if (left > 0) list.append(h('button', { type: 'button', class: 'btn small more-flows', text: `Show ${fmt(Math.min(left, 100))} more of ${fmt(left)}`, onclick: () => { limits.set(title, limit + 100); fill(); } }));
  };
  const fill = () => {
    const text = STATE.depQuery.trim().toLowerCase(), has = (id) => `${D.names.get(id)} ${CUR.byId.get(id).path || ''}`.toLowerCase().includes(text);
    const order = [...(text ? D.all : D.linked)].sort((a, b) => (D.users.get(b.id) || []).length - (D.users.get(a.id) || []).length || D.refs.get(b.id) - D.refs.get(a.id));
    clear(list);
    group('Circular dependencies', D.comps.filter((c) => !text || c.some(has)), loop);
    group(text ? `Matching ${D.kind}s` : 'Most used first', order.filter((n) => !text || has(n.id)), row);
    if (!list.childNodes.length) list.append(h('div', { class: 'empty', text: text ? `No ${D.kind} has that in its name.` : `No links between ${D.kind}s were found.` }));
  };
  const q = h('input', { type: 'search', class: 'text-input', placeholder: `Find a ${D.kind}`, 'aria-label': `Find a ${D.kind}`, value: STATE.depQuery, oninput: () => { STATE.depQuery = q.value; limits.clear(); fill(); } });
  body.append(q, h('div', { class: 'note', text: `${plural(D.links.length, 'link')} between ${plural(D.linked.length, D.kind)}; ${fmt(D.all.length - D.linked.length)} without any.` }), list,
    h('div', { class: 'note', text: centre ? 'Click a part to move it to the middle, and the one in the middle to read about it. Parts marked ↻ use each other in a circle.' : 'Double-click a part to see only what is near it. Link colour shows the main kind of relationship; coral links belong to cycles.' }));
  fill();
}
/** A loop: on the map its parts together, otherwise the first of them with the others beside it. */
function showLoop(parts) {
  if (RENDER.lanes) { centreOn(parts[0]); STATE.selected = []; render(); return; }
  STATE.selected = parts.slice(); STATE.focus = parts[0];
  applyHighlight();
  animateCamera(cameraFor(boundsOf(parts), 2), 600);
}
