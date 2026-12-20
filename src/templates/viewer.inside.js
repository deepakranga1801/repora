/* RepoTopology viewer — what the star chart and the orbits show: the project, or the inside of one part, never more names than the rim has room for. */

/** This many names still read well around the chart. */
const DIAL_NAMES = 80;
/** The most that is drawn when everything is asked for. */
const DIAL_ALL = 1500;
/** Parts with their own sector: with more than this, their names no longer fit along the rim. */
const MAX_SECTORS = 16;
const MAX_OUTSIDERS = 20;

// ---------------------------------------------------------------- where the reader is
/** The views that have a part in the middle and can go inside others. */
const INSIDE_VIEWS = new Set(['universe', 'orbital', 'health', 'change']);
/** The part in the middle of the chart: the project, unless the reader went inside something. */
function dialCentre() {
  const n = STATE.inside && CUR.byId.get(STATE.inside), shown = shownFilter();
  return n && shown(n) && ancestors(n.id).every((a) => shown(CUR.byId.get(a))) ? n : CUR.root;
}
const isInside = (id, centre) => id === centre || ancestors(id).includes(centre);
/** The parts of a part that the filters let through. In Health the weakest come first, in Changes those that changed. */
function dialKids(n, shown) {
  const list = [...(CUR.kids.get(n.id) || []).filter(shown), ...ghostsIn(n)];
  const pinned = (k) => (STATE.pins.has(k.id) ? 0 : 1);
  if (STATE.view === 'health') list.sort((a, b) => healthRank(a) - healthRank(b));
  if (STATE.view === 'change') list.sort((a, b) => changeRank(a) - changeRank(b));
  return STATE.pins.size ? list.sort((a, b) => pinned(a) - pinned(b)) : list;
}

// ---------------------------------------------------------------- what is shown
/** What the chart shows: the open parts, each long list cut to its share of the room. */
function dialVisible() {
  if (STATE.view === 'change' && !CHANGE) computeChange();
  const centre = dialCentre(), passes = shownFilter(), shown = onlyChanges() ? (n) => passes(n) && changeStatusOf(n) !== 'unchanged' : passes, outside = centre === CUR.root ? { list: [], left: 0 } : outsiders(centre, shown);
  const W = { centre, shown, room: STATE.dialAll ? DIAL_ALL : DIAL_NAMES - outside.list.length, vis: [centre], kidsOf: new Map(), hiddenCount: 0, outside, kids: new Map(), ends: new Map() };
  W.opens = dialDepth(W);
  fillPart(W, centre, 0, W.room);
  W.byId = new Map(W.vis.map((n) => [n.id, n]));
  return W;
}
/** Which parts are open. The project opens as the chosen detail says; the inside of a part as deep as names still fit. */
function dialDepth(W) {
  if (W.centre === CUR.root) return onlyChanges() && densityLevel() > 1 ? changesDepth(W) : isExpanded;
  const level = densityLevel(), least = W.centre.kind === 'domain' ? 2 : Math.max(1, level - 1);
  const to = (depth) => (n, at) => at < depth || STATE.pins.has(n.id);
  if (STATE.dialAll) return to(Math.max(least, level));
  for (let depth = Math.max(least, level); depth > least; depth--) {
    W.opens = to(depth); W.ends.clear();
    if (endsOf(W, W.centre, 0) <= W.room && (W.centre.kind === 'domain' || kidsIn(W, W.centre).length <= MAX_SECTORS)) return W.opens;
  }
  W.ends.clear();
  return to(least);
}
/** When only changes are shown, the project opens down to the files, if their names fit. */
function changesDepth(W) {
  for (let depth = Math.max(3, densityLevel()); depth > densityLevel(); depth--) {
    W.opens = (n, at) => at < depth || STATE.expanded.has(n.id);
    W.ends.clear();
    if (endsOf(W, W.centre, 0) <= W.room) return W.opens;
  }
  W.ends.clear();
  return isExpanded;
}
function kidsIn(W, n) {
  if (!W.kids.has(n.id)) W.kids.set(n.id, dialKids(n, W.shown));
  return W.kids.get(n.id);
}
/** How many outermost parts there are below a part, which is how many names it needs. */
function endsOf(W, n, depth) {
  if (!W.ends.has(n.id)) W.ends.set(n.id, (W.opens(n, depth) && kidsIn(W, n).reduce((sum, k) => sum + endsOf(W, k, depth + 1), 0)) || 1);
  return W.ends.get(n.id);
}
/** Shows what is in a part with the room it was given. A list that does not fit ends in a "+" for the rest; a part with no room for even that stays closed. */
function fillPart(W, n, depth, room) {
  const all = W.opens(n, depth) ? kidsIn(W, n) : [];
  if (!all.length || (all.length > room && room < 3)) return;
  const P = cutList(n, all, room, n === W.centre), kids = [...P.before, ...P.shown, ...P.after];
  W.kidsOf.set(n.id, kids);
  W.vis.push(...kids);
  W.hiddenCount += all.length - P.shown.length;
  const needs = P.shown.map((k) => endsOf(W, k, depth + 1)), rooms = (n === CUR.root ? shareEvenly : shareInOrder)(needs, room - P.before.length - P.after.length);
  P.shown.forEach((k, i) => fillPart(W, k, depth + 1, rooms[i]));
}
/** The part of a list that fits. The list of the part in the middle can be paged through. */
function cutList(n, all, room, paged) {
  if (all.length <= room) return { before: [], shown: all, after: [] };
  const at = clamp((paged && dialPages().get(n.id)) || 0, 0, all.length - 1), page = Math.max(1, room - (at ? 2 : 1)), shown = all.slice(at, at + page), left = all.length - at - shown.length;
  const more = (id, count, text, to) => ({ id: id + n.id, kind: 'cluster', name: text, type: 'cluster', parent: n.id, count, paged, to, metrics: ZERO_METRICS });
  return {
    before: at ? [more('cluster-before:', at, `${fmt(at)} before`, Math.max(0, at - (room - 2) <= 1 ? 0 : at - (room - 2)))] : [],
    shown,
    after: left ? [more('cluster:', left, `+${fmt(left)} more`, at + page)] : [],
  };
}
const dialPages = () => (CUR.dialPages = CUR.dialPages || new Map());

/** Equal shares, where what one does not need goes to the others. */
function shareEvenly(needs, room) {
  const out = needs.map(() => 1);
  [...needs.keys()].sort((a, b) => needs[a] - needs[b]).forEach((i, done) => {
    out[i] = Math.max(1, Math.min(needs[i], Math.floor(room / (needs.length - done))));
    room -= out[i];
  });
  return out;
}
/** One place for each, and what is left to the first ones, which are the most important. */
function shareInOrder(needs, room) {
  const out = needs.map(() => 1);
  let spare = room - needs.length;
  for (const half of [true, false]) needs.forEach((need, i) => {
    const extra = Math.max(0, Math.min(need - out[i], spare, half ? Math.max(3, Math.ceil(spare / 2)) : spare));
    out[i] += extra; spare -= extra;
  });
  return out;
}

// ---------------------------------------------------------------- what is around it
/** The parts outside that have links with the inside: each the largest part that does not hold the middle itself. */
function outsiders(centre, shown) {
  const inner = subtreeIds(centre.id, Infinity), around = new Set(ancestors(centre.id)), found = new Map();
  for (const e of CUR.G.edges) {
    if (inner.has(e.source) === inner.has(e.target) || !passEdge(e)) continue;
    let id = inner.has(e.source) ? e.target : e.source;
    while (id && CUR.parent.has(id) && !around.has(CUR.parent.get(id))) id = CUR.parent.get(id);
    const n = CUR.byId.get(id);
    if (n && CUR.parent.has(id) && !around.has(id) && shown(n)) found.set(n, (found.get(n) || 0) + (e.count || 1));
  }
  const list = [...found.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n), most = STATE.dialAll ? 60 : MAX_OUTSIDERS;
  return { list: list.slice(0, most), left: Math.max(0, list.length - most) };
}
/** Gives everything inside a part a sector: one for each open part in it, one for the others together, and one for what lies outside. */
function dialGroups(V) {
  const { centre } = V;
  if (centre === CUR.root) return V;
  const group = (id, name, kids) => { if (kids.length) V.kidsOf.set(id, kids); return kids.length ? [{ id, kind: 'group', name, parent: centre.id, kids, metrics: ZERO_METRICS }] : []; };
  const kids = V.kidsOf.get(centre.id) || [], open = kids.filter((k) => V.kidsOf.has(k.id)), apart = open.length <= MAX_SECTORS ? open : [];
  const rest = kids.filter((k) => !apart.includes(k)), named = rest.filter((k) => k.kind !== 'cluster');
  V.outer = new Set(V.outside.list.map((n) => n.id));
  for (const n of V.outside.list) { V.vis.push(n); V.byId.set(n.id, n); }
  V.kidsOf.set(centre.id, [...apart, ...group('group:rest', named.length ? columnTitle(named) : 'More', rest), ...group('group:outside', 'Linked from outside', V.outside.list)]);
  return V;
}

// ---------------------------------------------------------------- moving in and out
/** Puts a part in the middle. A domain with a single module has nothing else to show, so that opens at once. */
function enterPart(id) {
  const n = CUR.byId.get(id), shown = shownFilter();
  if (!n) return;
  const kids = (CUR.kids.get(id) || []).filter(shown);
  if (!kids.length) { toast(`Nothing inside ${displayName(n)}`); return; }
  STATE.inside = id === CUR.root.id ? null : n.kind === 'domain' && kids.length === 1 && (CUR.kids.get(kids[0].id) || []).length ? kids[0].id : id;
  STATE.pins = new Set();
  dialPages().delete(STATE.inside);
  if (!STATE.inside) { STATE.expanded.clear(); STATE.collapsed.clear(); } // what a search had opened on the way
  STATE.selected = []; STATE.focus = null; STATE.dialRot = 0; dialTween = null;
  closeInspector();
  clearTimeout(refitTimer);
  render();
}
/** Back out to what holds the part in the middle. Returns false in the middle of the project. */
function leavePart() {
  const centre = dialCentre();
  if (!RENDER.centre || centre === CUR.root) return false;
  let up = CUR.parent.get(centre.id);
  const n = CUR.byId.get(up);
  if (n.kind === 'domain' && (CUR.kids.get(up) || []).filter(shownFilter()).length === 1) up = CUR.root.id; // it was passed over on the way in
  enterPart(up);
  return true;
}
/** A "+": the next page of the middle, or the part whose list was cut. */
function openCluster(n) {
  if (!n.paged) { enterPart(n.parent); return; }
  dialPages().set(n.parent, n.to);
  render({ fit: false });
}
/** Makes nodes visible on the chart: where the reader is, else in the whole project, else inside the part that holds them. */
function showInDial(ids, view = STATE.view) {
  const from = STATE.view;
  STATE.view = view; // whose order the lists will have
  if (view === 'change') {
    if (!CHANGE) computeChange();
    if (onlyChanges() && ids.some((id) => changeStatusOf(CUR.byId.get(id)) === 'unchanged')) { STATE.changeOnly = false; buildViewControls(); }
  }
  findInDial(ids);
  STATE.view = from;
}
function findInDial(ids) {
  const before = new Set(STATE.expanded), visible = () => { const V = STATE.view === 'orbital' ? orbitVisible() : dialVisible(); return ids.every((id) => V.byId.has(id)); };
  STATE.pins = new Set();
  ids.forEach(reveal);
  const opened = STATE.expanded;
  STATE.expanded = before;
  if (dialCentre() !== CUR.root && visible()) return;
  STATE.inside = null;
  STATE.expanded = opened;
  if (visible()) return;
  STATE.expanded = before;
  const paths = ids.map((id) => ancestors(id).reverse()), shared = paths[0].filter((a, i) => paths.every((p) => p[i] === a)), home = shared[shared.length - 1];
  STATE.inside = home === CUR.root.id ? null : home;
  STATE.dialRot = 0;
  if (ids.length === 1) dialPages().set(home, pageOf(ids[0], home));
  else STATE.pins = new Set(ids.flatMap((id) => [id, ...ancestors(id)]));
}
/** Where the page that holds a node starts. */
function pageOf(id, home) {
  const V = STATE.view === 'orbital' ? orbitVisible() : dialVisible(), at = kidsIn(V, CUR.byId.get(home)).findIndex((k) => k.id === id);
  return at < V.room - 1 ? 0 : Math.max(0, at - Math.floor((V.room - 2) / 2));
}
/** The way from the project to the part in the middle, each step a button. */
function drawDialPath(R) {
  if (!R.centre || R.centre === CUR.root) return;
  const bar = clear($('crumbs')), way = pathOf(R.centre.id);
  bar.classList.remove('hidden');
  way.forEach((n, i) => {
    if (i) bar.append(h('span', { text: '›', 'aria-hidden': 'true' }));
    const last = i === way.length - 1;
    bar.append(h('button', { type: 'button', text: trunc(displayName(n), 32), title: displayName(n), 'aria-current': last ? 'true' : null, onclick: () => { if (!last) enterPart(n.id); } }));
  });
}
function dialControl() {
  const s = h('select', { 'aria-label': 'How much to draw', onchange: (e) => { STATE.dialAll = e.target.value === 'all'; render(); } }, h('option', { value: 'fit', text: 'What fits' }), h('option', { value: 'all', text: 'Everything' }));
  s.value = STATE.dialAll ? 'all' : 'fit';
  return s;
}
