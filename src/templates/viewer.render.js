/* Repora viewer — rendering: SVG scene, camera, interaction, animation, starfield, minimap. */

const stage = $('stage');
const world = $('world');
const L_ORBITS = $('layer-orbits'), L_LANES = $('layer-lanes'), L_EDGES = $('layer-edges'), L_PACKETS = $('layer-packets'), L_NODES = $('layer-nodes');
const defs = $('defs');
const CAM = { x: 0, y: 0, k: 1 };
let RENDER = { items: new Map(), edges: [], orbits: [], pos: new Map(), visById: new Map(), model: null, figure: [], dial: null };
let camTween = null;
let lodPending = false;

// ---------------------------------------------------------------- arrow heads
const markerCache = new Map();
function markerFor(color) {
  if (markerCache.has(color)) return markerCache.get(color);
  const id = 'm' + markerCache.size;
  const m = sv('marker', { id, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' });
  m.append(sv('path', { d: 'M 0 1 L 9 5 L 0 9 z', fill: color, 'fill-opacity': '0.9' }));
  defs.append(m);
  markerCache.set(color, `url(#${id})`);
  return markerCache.get(color);
}
// ---------------------------------------------------------------- geometry
function edgePath(a, b, curv, pad) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const cx = (a.x + b.x) / 2 - dy * curv, cy = (a.y + b.y) / 2 + dx * curv;
  const ax = cx - a.x, ay = cy - a.y, al = Math.sqrt(ax * ax + ay * ay) || 1;
  const bx = b.x - cx, by = b.y - cy, bl = Math.sqrt(bx * bx + by * by) || 1;
  const sr = Math.min(a.r + 1, d / 3), tr = Math.min(b.r + (pad || 2), d / 3);
  const x1 = a.x + (ax / al) * sr, y1 = a.y + (ay / al) * sr;
  const x2 = b.x - (bx / bl) * tr, y2 = b.y - (by / bl) * tr;
  return `M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}
function elbowPath(a, b, dir) {
  if (dir === 'v') { const my = (a.y + b.y) / 2; return `M${a.x},${a.y + a.r} C${a.x},${my} ${b.x},${my} ${b.x},${b.y - b.r}`; }
  const mx = (a.x + b.x) / 2; return `M${a.x + a.r},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x - b.r},${b.y}`;
}

// ---------------------------------------------------------------- node drawing
function drawItem(it) {
  const g = sv('g', { class: 'node' + (it.cls ? ' ' + it.cls : ''), transform: `translate(${it.x.toFixed(1)},${it.y.toFixed(1)})`, 'data-id': it.id });
  const hollow = it.ghost || it.kind === 'cluster';
  g.append(sv('circle', { class: 'halo', r: it.r * 1.5 + 6, fill: it.color }));
  if (it.kind === 'project' || it.centre) g.append(sv('path', { class: 'sun-ray', d: sunRays(it.r) }));
  g.append(sv('circle', { class: 'body', r: it.r, fill: it.color, 'fill-opacity': hollow ? 0.12 : 1, stroke: hollow ? it.color : '#071c33', 'stroke-width': 0.8 }));
  g.append(sv('circle', { class: 'ring', r: it.r + 2.6, stroke: it.color }));
  if ((it.kind === 'project' || it.centre) && it.r >= 30) g.append(sv('text', { class: 'score', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, it.kind === 'project' ? Math.round(CUR.G.health.score || 0) : CUR.hscore.get(it.id) == null ? '' : Math.round(CUR.hscore.get(it.id))));
  else if (it.icon) g.append(sv('text', { class: 'icon', 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 14 }, it.icon));
  if (it.badge) {
    g.append(sv('circle', { class: 'badge', cx: it.r * 0.78, cy: -it.r * 0.78, r: 6, stroke: it.badgeColor || ALARM }));
    g.append(sv('text', { class: 'badge-t', x: it.r * 0.78, y: -it.r * 0.78, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, it.badge));
  }
  it.el = g;
  it.lab = drawLabel(it);
  g.append(it.lab);
  return g;
}
/** A name cut to the space it has. Of a path the end is kept, since many paths start the same. */
function shortName(n, most) {
  const name = n.kind === 'cluster' ? n.name : displayName(n);
  return name.length > most && name.includes('/') ? trunc('…/' + name.split('/').pop(), most) : trunc(name, most);
}
/** Where a file is, for files whose name others share: as much of the folder as tells them apart. */
function folderNote(id) {
  if (!CUR.places) CUR.places = sharedPlaces(CUR.G.nodes.filter((n) => n.kind === 'file' && n.path));
  return CUR.places.get(id) || null;
}
function sharedPlaces(files) {
  const named = new Map(), places = new Map();
  for (const n of files) addToList(named, n.name, n);
  for (const same of named.values()) {
    if (same.length < 2) continue;
    const folders = same.map((n) => n.path.split('/').slice(0, -1)), tail = (f, k) => f.slice(-k).join('/');
    same.forEach((n, i) => {
      let k = 1;
      while (k < folders[i].length && folders.some((f, j) => j !== i && tail(f, k) === tail(folders[i], k))) k++;
      places.set(n.id, folders[i].length ? `in ${shortPlace(tail(folders[i], k))}` : 'in the top folder');
    });
  }
  return places;
}
/** A long folder keeps its first and last part: those tell it apart. */
function shortPlace(path) {
  const parts = path.split('/');
  return path.length > 22 && parts.length > 2 ? `${parts[0]}/…/${parts[parts.length - 1]}` : path;
}
function drawLabel(it) {
  const lab = sv('g', { class: 'lab' });
  const right = it.labelSide === 'right';
  const x = right ? it.r + 6 : 0, y = !right ? it.r + 14 : it.twoLines && it.sub ? -7 : 0;
  const anchor = right ? 'start' : 'middle';
  const cls = it.plain ? null : it.kind === 'project' || it.kind === 'domain' ? 'region' : it.kind === 'module' ? 'place' : null;
  if (it.label) lab.append(sv('text', { class: cls, x, y, 'text-anchor': anchor, 'dominant-baseline': right ? 'central' : 'auto' }, it.label));
  if (it.sub) lab.append(sv('text', { class: 'sub', x, y: y + (it.twoLines ? 18 : 13), 'text-anchor': anchor }, it.sub));
  return lab;
}
function sunRays(r) {
  let d = '';
  for (let i = 0; i < 24; i++) {
    const a = (i * TAU) / 24, from = r + 4, to = r + (i % 2 ? 8 : 13);
    d += `M${(Math.cos(a) * from).toFixed(1)},${(Math.sin(a) * from).toFixed(1)}L${(Math.cos(a) * to).toFixed(1)},${(Math.sin(a) * to).toFixed(1)}`;
  }
  return d;
}

/** Colour of a node under the current view: its domain, its health, or its change status. */
function itemColor(n, mode) {
  if (n.kind === 'project') return BRASS;
  if (mode === 'change') return CHANGE_COLORS[changeStatusOf(n)] || CHANGE_COLORS.unchanged;
  if (mode !== 'health') return nodeColor(n);
  if (healthTopic()) return topicColor(n);
  if (STATE.healthMetric === 'score') return healthColor(CUR.hscore.get(n.id));
  const m = n.metrics;
  const load = STATE.healthMetric === 'complexity' ? (m.complexity || 0) * 5 : ((m.fanIn || 0) + (m.fanOut || 0)) * 4;
  return healthColor(100 - Math.min(100, load));
}
function findingsBadge(n) {
  if (healthTopic()) return {}; // the colour says it
  const found = CUR.issues.get(n.id);
  if (!found || !found.length) return {};
  return { badge: String(found.length), badgeColor: found.some((i) => i.severity === 'critical' || i.severity === 'high') ? ALARM : '#f2c46d' };
}
function nodeClasses(n, mode) {
  if (n.kind === 'cluster') return 'cluster';
  if (mode === 'change' && changeStatusOf(n) === 'removed') return 'ghost';
  return !isExpanded(n) && (CUR.kids.get(n.id) || []).length ? 'collapsed-ind' : '';
}
function nodeSubtitle(n) {
  if (n.kind === 'project') return `Health grade ${CUR.G.health.grade}`;
  if (n.kind === 'domain') return n.virtual ? plural(n.metrics.children, 'system') : plural(n.metrics.files || 0, 'file');
  return null;
}
function itemFromNode(n, p, mode) {
  const label = n.kind === 'cluster' ? n.name : trunc(displayName(n), n.kind === 'domain' || n.kind === 'project' ? 40 : 28);
  return { id: n.id, x: p.x, y: p.y, r: p.r, color: itemColor(n, mode), label, sub: nodeSubtitle(n), icon: null, node: n, kind: n.kind, cls: nodeClasses(n, mode), ghost: !!n.ghost, ...(mode === 'health' ? findingsBadge(n) : mode === 'change' ? changeBadge(n) : {}) };
}

// ---------------------------------------------------------------- render
const DIAL_VIEWS = new Set(['universe', 'health', 'change']);
let renderSeq = 0;
function render(opts = {}) {
  renderSeq++;
  for (const L of [L_ORBITS, L_LANES, L_EDGES, L_NODES]) clear(L).removeAttribute('transform');
  L_PACKETS.removeAttribute('transform');
  stopPackets();
  const R = { items: new Map(), edges: [], orbits: [], pos: new Map(), visById: new Map(), model: null, view: STATE.view, notes: [], figure: [], dial: null, bounds: null };
  RENDER = R;
  const view = STATE.view;
  world.classList.toggle('quiet', view !== 'deps' && view !== 'flow');
  world.classList.toggle('neural', view === 'neural');
  world.classList.toggle('orrery', view === 'orbital');
  if (view === 'neural') renderNeural(R);
  else if (DIAL_VIEWS.has(view)) renderDial(R, view === 'universe' ? null : view);
  else if (view === 'orbital') renderOrbits(R);
  else if (view === 'hierarchy') renderHierarchy(R);
  else if (view === 'deps') renderDeps(R);
  else if (view === 'flow') renderFlow(R);
  world.classList.toggle('crowded', R.items.size + R.edges.length >= CROWDED);
  applyHighlight();
  updateLOD();
  if (opts.fit !== false) fitView(opts.instant);
  drawMinimap();
  if (typeof onRendered === 'function') onRendered(R);
  markCursor();
}

/** The planisphere: every visible node on one plate that turns around the sun. */
function renderDial(R, mode) {
  const V = dialVisible();
  R.centre = V.centre;
  R.visById = V.byId;
  R.hiddenCount = V.hiddenCount;
  dialGroups(V);
  if (V.outside.left) R.notes.push(`${plural(V.outside.left, 'more part')} outside with links left out`);
  if (V.centre !== CUR.root && V.vis.length === 1) R.notes.push(onlyChanges() ? 'Nothing changed in here' : 'Nothing to show inside with these filters');
  if (dialTween) { STATE.dialRot = dialTween.to; dialTween = null; }
  R.dial = dialLayout(V);
  R.pos = dialPositions(R.dial, STATE.dialRot);
  drawDial(R, R.dial, mode);
  drawFigure(R, V);
  if (STATE.settings.edges) {
    const A = aggregateEdges(V.byId), edges = V.outer ? A.edges.filter((e) => !V.outer.has(e.s) || !V.outer.has(e.t)) : A.edges;
    R.edgeTotal = V.outer ? 0 : A.total;
    drawEdges(R, edges, R.pos, 0);
  }
  for (const n of V.vis) {
    const it = itemFromNode(n, R.pos.get(n.id), mode);
    const base = R.dial.base.get(n.id);
    if (it.badge && (n === V.centre ? mode === 'change' : base.r <= 5.5)) it.badge = null; // it would hide the dot, whose colour says the same
    if (n === V.centre) Object.assign(it, { centre: true, plain: true, label: n === CUR.root ? null : trunc(displayName(n), 24), sub: n === CUR.root ? it.sub : CUR.hscore.get(n.id) == null ? null : 'Health score', cls: '' });
    else Object.assign(it, { sub: null, plain: true, cls: n.kind === 'cluster' || n.ghost || V.kidsOf.has(n.id) || !(CUR.kids.get(n.id) || []).length ? it.cls.replace('collapsed-ind', '') : 'collapsed-ind' });
    if (R.dial.sectorOf.get(n.id) === n.id) it.label = null; // its name is on the rim
    if (base.radial) { it.radial = true; it.labelSide = 'right'; it.label = trunc(it.label, 22); }
    it.room = base.room;
    R.items.set(n.id, it);
    L_NODES.append(drawItem(it));
  }
  placeDial(STATE.dialRot);
}

/** Works out which nodes the current filters and density show. */
function showVisible(R) {
  const V = computeVisible();
  R.visById = V.byId;
  R.hiddenCount = V.hiddenCount;
  return V;
}
const HIERARCHY_RADIUS = { project: 16, domain: 11, module: 8, cluster: 7 };
/** Below this scale the names of a tree cannot be read. */
const READABLE = 0.7;
/** Hierarchy view: one branch at a time, or the whole tree, which grows to the right or downwards. */
function renderHierarchy(R) {
  if (columnsOn()) { renderColumns(R); return; }
  const V = showVisible(R), dir = STATE.hierDir;
  const lay = () => treeLayout(CUR.root.id, V.kidsOf, dir, (id) => HIERARCHY_RADIUS[V.byId.get(id).kind] || 5, R.tooBig);
  R.pos = lay();
  if (cameraFor(boundsOf()).k < READABLE) {
    R.tooBig = true;
    R.pos = lay();
    R.notes.push(`Too ${dir === 'v' ? 'wide' : 'long'} to fit: drag to move along it, or choose “One branch at a time”`);
  }
  for (const n of V.vis) if (n.id !== CUR.root.id && V.byId.has(n.parent) && R.pos.has(n.parent)) drawBranch(R, n, dir);
  if (STATE.settings.edges && STATE.hierDeps) drawDependencies(R, 600, 0.35);
  drawVisible(R, V, dir === 'v' ? { labelSide: 'below', sub: null, labelLength: 16 } : { labelSide: 'right', sub: null });
}
/** A line to a child that starts after the parent's name instead of running through it. */
function branchPath(a, b, dir, parent) {
  if (dir === 'v') return elbowPath(a, b, dir);
  const wide = parent.kind === 'project' || parent.kind === 'domain';
  return elbowPath({ ...a, r: Math.min(205, a.r + 12 + trunc(displayName(parent), wide ? 40 : 28).length * (wide ? 8 : 6.6)) }, b, dir);
}
function drawBranch(R, n, dir) {
  const el = sv('path', { class: 'edge tree', d: branchPath(R.pos.get(n.parent), R.pos.get(n.id), dir, CUR.byId.get(n.parent)), stroke: '#a9cbe2', 'stroke-width': 1.2, 'stroke-opacity': 0.5 });
  L_EDGES.append(el);
  R.edges.push({ el, s: n.parent, t: n.id, type: 'tree', tree: true });
}
function drawDependencies(R, max, curvature) {
  const A = aggregateEdges(R.visById, { max });
  R.edgeTotal = A.total;
  drawEdges(R, A.edges, R.pos, curvature);
}
/** Draws the visible nodes, parents first. `look` overrides how each one is labelled. */
function drawVisible(R, V, { labelLength, ...look }) {
  const frag = document.createDocumentFragment();
  for (const n of V.vis) {
    const p = R.pos.get(n.id);
    if (!p) continue;
    const it = Object.assign(itemFromNode(n, p, null), look);
    if (labelLength) it.label = trunc(it.label, labelLength);
    R.items.set(n.id, it);
    frag.append(drawItem(it));
  }
  L_NODES.append(frag);
}

function drawEdges(R, edges, pos, curv, opts = {}) {
  const frag = document.createDocumentFragment();
  const maxCount = Math.max(1, ...edges.map((e) => e.count || 1));
  const motion = STATE.settings.motion && edges.length < 700;
  for (const e of edges) {
    const a = pos.get(e.s), b = pos.get(e.t);
    if (!a || !b) continue;
    const color = e.cycle ? ALARM : EDGE_COLORS[e.type] || EDGE_COLORS.imports;
    const w = opts.width || (0.8 + 2.4 * Math.sqrt((e.count || 1) / maxCount));
    const cls = 'edge' + (e.certainty === 'inferred' ? ' inferred' : '') + (motion && FLOWING.has(e.type) ? ' flowing' : '') + (e.cycle ? ' cycle' : '');
    const el = sv('path', { class: cls, d: opts.path ? opts.path(a, b) : edgePath(a, b, curv, opts.arrows ? 6 : 2), stroke: color, 'stroke-width': w.toFixed(2), 'stroke-opacity': opts.opacity || 0.55, 'marker-end': opts.arrows || R.view === 'deps' ? markerFor(color) : null });
    el.__edge = e;
    frag.append(el);
    R.edges.push({ el, s: e.s, t: e.t, type: e.type, agg: e, curv, arrows: !!opts.arrows });
  }
  L_EDGES.append(frag);
}

// ---------------------------------------------------------------- highlight & LOD
function repOf(id) {
  if (RENDER.items.has(id)) return id;
  if (RENDER.lanes) return RENDER.lanes.rowOf(id);
  if (RENDER.neural) return neuronOf(id);
  if (RENDER.view === 'flow') { for (const it of RENDER.items.values()) if (it.nodeId === id) return it.id; return null; }
  return visibleRep(id, RENDER.visById);
}
/** The change impact being shown: the selected node's, while the inspector is on that tab. */
function shownImpact() {
  const [id, another] = STATE.selected;
  return STATE.inspTab === 'impact' && id && !another && CUR.byId.get(id).kind !== 'project' ? impactOf(id) : null;
}
/** Adds what a change reaches to the highlight: direct users in one colour, everything further in another. */
function highlightImpact(impact, sel, hl) {
  const near = new Set(), far = new Set();
  for (const a of impact.affected) {
    const rep = repOf(a.id);
    if (rep && !sel.includes(rep)) (a.distance === 1 ? near : far).add(rep);
  }
  for (const id of far) if (!near.has(id)) mark(id, 'far');
  for (const id of near) mark(id, 'near');
  const inside = new Set([...sel, ...near, ...far]);
  for (const e of RENDER.edges) if (!e.tree && inside.has(e.s) && inside.has(e.t)) e.el.classList.add('hl');
  function mark(id, cls) { hl.add(id); const it = RENDER.items.get(id); if (it) it.el.classList.add(cls); }
}
function applyHighlight() {
  const sel = STATE.selected.map(repOf).filter(Boolean);
  for (const it of RENDER.items.values()) it.el.classList.remove('hl', 'selected', 'near', 'far');
  const sectors = RENDER.dial ? RENDER.dial.sectors : [];
  for (const s of sectors) s.el.classList.remove('hl', 'selected');
  for (const e of RENDER.edges) e.el.classList.remove('hl');
  if (RENDER.neural) clearSignal();
  if (!sel.length) { world.classList.remove('dim'); drawSignalChip(); updateLOD(); return; }
  const hl = new Set(sel);
  for (const s of sel) {
    let c = RENDER.view === 'flow' ? null : CUR.parent.get(s);
    while (c) { if (RENDER.items.has(c)) hl.add(c); c = CUR.parent.get(c); }
  }
  const impact = shownImpact();
  if (RENDER.neural && !impact) showSignal();
  else if (impact) highlightImpact(impact, sel, hl);
  drawSignalChip();
  for (const e of RENDER.edges) {
    if (e.tree) { if (hl.has(e.t) && hl.has(e.s)) e.el.classList.add('hl'); continue; }
    if (!impact && !RENDER.neural && (sel.includes(e.s) || sel.includes(e.t))) { e.el.classList.add('hl'); hl.add(e.s); hl.add(e.t); }
  }
  for (const id of hl) { const it = RENDER.items.get(id); if (it) it.el.classList.add('hl'); }
  for (const s of sel) { const it = RENDER.items.get(s); if (it) it.el.classList.add('selected'); }
  const inSectors = new Set(sectors.length ? [...hl].map((id) => RENDER.dial.sectorOf.get(id)) : []);
  for (const s of sectors) { s.el.classList.toggle('hl', inSectors.has(s.n.id)); s.el.classList.toggle('selected', sel.includes(s.n.id)); }
  world.classList.toggle('dim', !RENDER.columns); // a column is for reading, also next to the selection
  updateLOD();
}
function updateLOD() {
  if (lodPending) return;
  lodPending = true;
  requestAnimationFrame(() => {
    lodPending = false;
    const mode = STATE.settings.labels;
    const k = CAM.k;
    const roomy = RENDER.mapped ? mapLabels(k) : null;
    const dimmed = world.classList.contains('dim');
    for (const it of RENDER.items.values()) {
      let show;
      if (it.el.classList.contains('selected') || it.el.classList.contains('here')) show = true;
      else if (mode === 'none') show = false;
      else if (mode === 'all') show = true;
      else if (roomy) show = roomy.has(it.id) || (dimmed && it.el.classList.contains('hl'));
      else if (RENDER.view === 'hierarchy') show = !!RENDER.columns || k > 0.5;
      else if (RENDER.neural) show = neuronLabelFits(it, k, dimmed && it.el.classList.contains('hl'));
      else if (RENDER.dial && it.kind !== 'project' && !it.centre) show = dialLabelFits(it, k, dimmed && it.el.classList.contains('hl'));
      else if (RENDER.orbital) show = !it.moon && k * 13.5 > 6;
      else if (it.kind === 'project' || it.kind === 'domain' || it.kind === 'flow') show = true;
      else if (dimmed && it.el.classList.contains('hl')) show = it.r * k > 2.5;
      else show = it.r * k > (it.kind === 'module' ? 6.5 : it.kind === 'cluster' ? 5 : 8.5);
      if (it.lab.__shown !== show) { it.lab.style.display = show ? '' : 'none'; it.lab.__shown = show; }
    }
  });
}

// ---------------------------------------------------------------- camera
function applyCamera() {
  world.setAttribute('transform', `translate(${CAM.x.toFixed(2)},${CAM.y.toFixed(2)}) scale(${CAM.k.toFixed(4)})`);
  updateLOD();
  drawMinimapViewport();
  drawStars();
}
/** The part of the window that no panel covers. */
function viewportBox() {
  const W = stage.clientWidth, H = stage.clientHeight;
  const side = $('app').classList.contains('side-open'), insp = $('app').classList.contains('insp-open');
  const round = !!RENDER.dial || RENDER.view === 'orbital';
  if (W <= 700) {
    const bottom = insp ? H * 0.58 + 70 : side ? H * 0.46 + 130 : 130;
    return { x: 8, y: 64, w: W - 16, h: Math.max(100, H - 64 - bottom) };
  }
  const left = 92 + (side ? 320 : !round && W > 1240 ? 230 : 0);
  const right = 14 + (insp && W > 820 ? 400 : side && W > 1240 && !RENDER.lanes ? 205 : 0); // 205: the key sits there
  const top = round && W > H * 1.3 ? 12 : 96;
  return { x: left, y: top, w: Math.max(100, W - left - right), h: Math.max(100, H - top - 74) };
}
function boundsOf(ids) {
  if (!ids && RENDER.bounds) return RENDER.bounds;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const src = ids ? ids.map((i) => RENDER.pos.get(i)).filter(Boolean) : [...RENDER.pos.values()];
  for (const p of src) { x0 = Math.min(x0, p.x - p.r); y0 = Math.min(y0, p.y - p.r); x1 = Math.max(x1, p.x + p.r + (RENDER.view === 'hierarchy' || RENDER.view === 'flow' ? 160 : 0)); y1 = Math.max(y1, p.y + p.r + 16); }
  if (!Number.isFinite(x0)) return { x0: -100, y0: -100, x1: 100, y1: 100 };
  return { x0, y0, x1, y1 };
}
function cameraFor(b, maxK = 2.2) {
  const vb = viewportBox();
  const w = Math.max(40, b.x1 - b.x0), hgt = Math.max(40, b.y1 - b.y0);
  const k = clamp(Math.min(vb.w / (w * 1.08), vb.h / (hgt * 1.08)), 0.03, maxK);
  return { k, x: vb.x + vb.w / 2 - ((b.x0 + b.x1) / 2) * k, y: vb.y + vb.h / 2 - ((b.y0 + b.y1) / 2) * k };
}
/** True until the person pans or zooms: the chart then keeps filling the free space as panels open. */
let fitted = true;
let refitTimer = 0;
function refitSoon() {
  requestAnimationFrame(fitDock);
  clearTimeout(refitTimer);
  if (fitted) refitTimer = setTimeout(() => { if (fitted) fitView(); }, 340); // leaves time for a double-click
}
function fitView(instant) {
  fitted = true;
  if (RENDER.columns) {
    if (columnsOutgrown()) { render({ instant }); return; }
    animateCamera(columnRoom(RENDER.columns.count), instant ? 0 : 450);
    return;
  }
  if (RENDER.orbital) {
    if (orbitsOutgrown()) { render({ instant }); return; }
    animateCamera(orbitCamera(), instant ? 0 : 450);
    return;
  }
  if (RENDER.neural) {
    if (neuralOutgrown()) { render({ instant }); return; }
    animateCamera(neuralCamera(), instant ? 0 : 650);
    return;
  }
  let cam = cameraFor(boundsOf());
  if (RENDER.lanes) {
    if (lanesOutgrown()) { render({ instant }); return; }
    animateCamera(laneCamera(), instant ? 0 : 450);
    return;
  }
  if (RENDER.tooBig) {
    const b = boundsOf(), vb = viewportBox();
    cam = { k: 0.9, x: vb.x + 20 - b.x0 * 0.9, y: vb.y - b.y0 * 0.9 };
  }
  if (RENDER.view === 'flow' && cam.k < 0.72) {
    // long flows: keep labels readable and start at the entry point instead of shrinking everything
    const b = boundsOf(), vb = viewportBox(), k = 0.72;
    cam = { k, x: vb.x + 30 - b.x0 * k, y: vb.y + vb.h / 2 - ((b.y0 + b.y1) / 2) * k };
  }
  animateCamera(cam, instant ? 0 : 650);
}
/** Where the camera is going, so that quick clicks and key presses add up. */
const cameraGoal = () => (camTween ? camTween.to : CAM);
function zoomBy(f, cx, cy) {
  const at = cameraGoal();
  fitted = false;
  const W = stage.clientWidth, H = stage.clientHeight;
  cx = cx ?? W / 2; cy = cy ?? H / 2;
  const k = clamp(at.k * f, 0.03, 12);
  animateCamera({ k, x: cx - (cx - at.x) * (k / at.k), y: cy - (cy - at.y) * (k / at.k) }, 220);
}
function focusOn(id) {
  if (RENDER.columns || RENDER.lanes || RENDER.orbital || (RENDER.neural && !STATE.dialAll)) { fitView(); return; }
  const rep = repOf(id);
  const p = rep && (bringToSide(rep) || RENDER.pos.get(rep));
  if (!p) return;
  fitted = false;
  if (RENDER.dial && cameraFor(boundsOf()).k * 12 >= 7.5) { fitView(); return; } // its name reads well in the whole chart
  const vb = viewportBox();
  const k = clamp(Math.max(CAM.k, 16 / Math.max(p.r, 3)), 0.2, 2.2);
  animateCamera({ k, x: vb.x + vb.w / 2 - p.x * k, y: vb.y + vb.h / 2 - p.y * k }, 700);
}
function animateCamera(to, ms) {
  if (!ms || !STATE.settings.motion) { CAM.x = to.x; CAM.y = to.y; CAM.k = to.k; camTween = null; applyCamera(); return; }
  camTween = { from: { ...CAM }, to, t0: performance.now(), ms };
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ---------------------------------------------------------------- interaction
const pointers = new Map();
let drag = null, pinch = null, suppressClick = false, lastSectorClick = -Infinity, clickedSector = null;
const sectorAt = (ev) => { const g = ev.target.closest && ev.target.closest('.sector'); return g ? g.getAttribute('data-id') : null; };
const pointerAngle = (ev) => Math.atan2(ev.clientY - CAM.y, ev.clientX - CAM.x);
stage.addEventListener('pointerdown', (ev) => {
  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: CAM.k, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, cam: { ...CAM } };
    drag = null; return;
  }
  drag = { x: ev.clientX, y: ev.clientY, cx: CAM.x, cy: CAM.y, moved: false };
  if (RENDER.dial && sectorAt(ev)) { drag.turn = { from: pointerAngle(ev), rot: dialAngle() }; if (dialTween) { dialTween = null; settleDial(drag.turn.rot); } }
  camTween = null;
});
stage.addEventListener('pointermove', (ev) => {
  if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const k = clamp(pinch.k * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d), 0.03, 12);
    fitted = false;
    CAM.k = k; CAM.x = pinch.cx - (pinch.cx - pinch.cam.x) * (k / pinch.cam.k); CAM.y = pinch.cy - (pinch.cy - pinch.cam.y) * (k / pinch.cam.k);
    applyCamera(); suppressClick = true; return;
  }
  if (drag) {
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; stage.classList.add('panning'); hideTooltip(); try { stage.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ } }
    if (drag.moved && drag.turn) { dragDial(drag.turn.rot + pointerAngle(ev) - drag.turn.from); return; }
    if (drag.moved) { fitted = false; CAM.x = drag.cx + dx; CAM.y = drag.cy + dy; applyCamera(); }
    return;
  }
  hoverAt(ev);
});
const endPointer = (ev) => {
  pointers.delete(ev.pointerId);
  if (pointers.size < 2) pinch = null;
  if (drag && drag.moved) { suppressClick = true; if (drag.turn && RENDER.dial) endDialDrag(); }
  drag = null; stage.classList.remove('panning');
};
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  if (wheelOverColumn(ev) || wheelOverLane(ev)) return;
  camTween = null;
  fitted = false;
  const f = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0016));
  const k = clamp(CAM.k * f, 0.03, 12);
  CAM.x = ev.clientX - (ev.clientX - CAM.x) * (k / CAM.k);
  CAM.y = ev.clientY - (ev.clientY - CAM.y) * (k / CAM.k);
  CAM.k = k;
  applyCamera();
}, { passive: false });
stage.addEventListener('click', (ev) => {
  if (suppressClick) { suppressClick = false; return; }
  const g = ev.target.closest && ev.target.closest('.node');
  const sector = !g && sectorAt(ev);
  if (sector) {
    if (performance.now() - lastSectorClick < 500) return; // the plate has turned under a double click
    lastSectorClick = performance.now(); clickedSector = sector; onSectorClick(sector, ev); return;
  }
  if (!g) { if (!ev.shiftKey && !ev.ctrlKey && !ev.metaKey) clearSelection(); return; }
  onItemClick(RENDER.items.get(g.getAttribute('data-id')), ev);
});
stage.addEventListener('dblclick', (ev) => {
  const g = ev.target.closest && ev.target.closest('.node');
  if (!g) { if (performance.now() - lastSectorClick > 600) fitView(); else if (RENDER.dial && CUR.byId.has(clickedSector)) enterPart(clickedSector); return; }
  onItemDouble(RENDER.items.get(g.getAttribute('data-id')));
});
stage.addEventListener('pointerleave', hideTooltip);

function hoverAt(ev) {
  const t = ev.target;
  const g = t.closest && t.closest('.node');
  const it = g ? RENDER.items.get(g.getAttribute('data-id')) : null;
  const sector = sectorAt(ev);
  const lines = it ? (it.node ? nodeTip(it.node) : it.tip ? it.tip : [it.label, it.sub]) : sector && CUR.byId.has(sector) ? nodeTip(CUR.byId.get(sector)) : t.tagName === 'path' && t.__edge ? edgeTip(t.__edge) : null;
  if (!lines) return hideTooltip();
  const shown = lines.filter(Boolean);
  showTooltip(shown.map((text, i) => h('div', { class: i ? 'tt-s' : 'tt-t', text })), ev.clientX, ev.clientY);
}
function nodeTip(n) {
  if (n.kind === 'cluster') return [n.name, RENDER.neural ? 'Click to show them' : !RENDER.centre ? 'Click to show all' : n.paged ? 'Click to show them' : `Click to go inside ${displayName(CUR.byId.get(n.parent))}`];
  const m = n.metrics || ZERO_METRICS, score = CUR.hscore.get(n.id);
  return [
    displayName(n),
    n.path ? `${kindLabel(n)}, ${n.path}${n.line ? ':' + n.line : ''}` : kindLabel(n),
    shortSummary(n),
    n.virtual ? null : `${plural(m.loc || 0, 'line')}, complexity ${fmt(m.complexity)}${score == null ? '' : `, health ${Math.round(score)}`}`,
    n.virtual ? null : `Used by ${fmt(m.fanIn)}, uses ${fmt(m.fanOut)}`,
    RENDER.view === 'change' ? changeTip(n) : null,
    RENDER.view === 'health' && healthTopic() ? `${healthTopic().name}: ${plural(topicCounts().get(n.id) || 0, 'finding')}` : null,
    signalTip(n.id),
  ];
}
function edgeTip(e) {
  const name = (id) => { const n = CUR.byId.get(id), it = RENDER.items.get(id); return n ? displayName(n) : it ? it.label : id; };
  const types = e.types ? [...e.types.entries()].map(([k, v]) => (v > 1 ? `${k} ×${v}` : k)).join(', ') : e.type;
  return [`${name(e.s)} → ${name(e.t)}`, `${capital(types)}, ${e.certainty}${e.cycle ? ', part of a cycle' : ''}`, ...(e.raw || []).slice(0, 3).map((r) => r.evidence), e.evidence];
}
function showTooltip(lines, x, y) {
  const tt = $('tooltip');
  clear(tt).append(...lines);
  tt.classList.add('show');
  const w = tt.offsetWidth, hh = tt.offsetHeight;
  tt.style.left = Math.min(x + 14, innerWidth - w - 8) + 'px';
  tt.style.top = Math.min(y + 14, innerHeight - hh - 8) + 'px';
}
function hideTooltip() { $('tooltip').classList.remove('show'); }

// ---------------------------------------------------------------- packets (simulated activity / traces)
let packets = [];
let lastSpawn = 0;
function stopPackets() { packets = []; clear(L_PACKETS); }
/** `opts.seconds` fixes how long the trip takes; `opts.backward` runs it from the end of the link to its start. */
function spawnPacket(edge, delay = 0, color, opts = {}) {
  if (!edge || !edge.el.isConnected) return;
  let len = 0;
  try { len = edge.el.getTotalLength(); } catch (e) { return; }
  if (!len) return;
  const c = sv('circle', { class: 'packet', r: 2.6 / Math.sqrt(Math.max(0.3, CAM.k)), fill: color || EDGE_COLORS[edge.type] || '#fff', opacity: 0 });
  L_PACKETS.append(c);
  packets.push({ edge, el: c, t: -delay, len, speed: opts.seconds ? len / opts.seconds : 90 + Math.random() * 60, backward: !!opts.backward });
}
function tracePackets(edges) {
  stopPackets();
  edges.forEach((e, i) => spawnPacket(e, i * 0.35, BRASS));
}
function tickPackets(dt, now) {
  if (STATE.activity && RENDER.edges.length && now - lastSpawn > 220 && packets.length < 70) {
    lastSpawn = now;
    const pool = RENDER.edges.filter((e) => !e.tree && (FLOWING.has(e.type) || RENDER.view === 'deps'));
    const src = pool.length ? pool : RENDER.edges.filter((e) => !e.tree);
    if (src.length) spawnPacket(src[(Math.random() * src.length) | 0]);
  }
  if (!packets.length) return;
  packets = packets.filter((p) => {
    p.t += dt;
    if (p.t < 0) return true;
    const d = p.t * p.speed;
    if (d >= p.len || !p.edge.el.isConnected) { p.el.remove(); return false; }
    try { p.len = p.edge.el.getTotalLength(); const pt = p.edge.el.getPointAtLength(p.backward ? p.len - d : d); p.el.setAttribute('cx', pt.x.toFixed(1)); p.el.setAttribute('cy', pt.y.toFixed(1)); p.el.setAttribute('opacity', String(Math.min(1, (p.len - d) / 30))); } catch (e) { p.el.remove(); return false; }
    return true;
  });
}

// ---------------------------------------------------------------- starfield
const starCanvas = $('stars');
const sctx = starCanvas.getContext('2d');
let STARS = [];
function initStars() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  starCanvas.width = innerWidth * dpr; starCanvas.height = innerHeight * dpr;
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const rnd = mulberry(7);
  const count = Math.round(innerWidth * innerHeight * 0.00013);
  STARS = Array.from({ length: count }, () => { const near = rnd(); return { x: rnd() * innerWidth, y: rnd() * innerHeight, depth: 0.02 + near * 0.06, r: 0.4 + near * near * 1.1, a: 0.2 + rnd() * 0.45 }; });
  drawStars();
}
function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Drawn only when the camera moves; nearer stars shift a little more than distant ones. */
function drawStars() {
  const W = innerWidth, H = innerHeight;
  sctx.clearRect(0, 0, W, H);
  if (!STATE.settings.stars) return;
  sctx.fillStyle = THEME.light ? '#0e2b47' : '#ecf3f5';
  for (const s of STARS) {
    sctx.globalAlpha = s.a;
    sctx.beginPath();
    sctx.arc((((s.x + CAM.x * s.depth) % W) + W) % W, (((s.y + CAM.y * s.depth) % H) + H) % H, s.r, 0, TAU);
    sctx.fill();
  }
  sctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- minimap
const mm = $('minimap-canvas');
const mctx = mm.getContext('2d');
let MM = null;
function drawMinimap() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  mm.width = 200 * dpr; mm.height = 140 * dpr;
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const b = boundsOf();
  const pad = 8;
  const s = Math.min((200 - pad * 2) / Math.max(1, b.x1 - b.x0), (140 - pad * 2) / Math.max(1, b.y1 - b.y0));
  MM = { b, s, ox: pad + ((200 - pad * 2) - (b.x1 - b.x0) * s) / 2, oy: pad + ((140 - pad * 2) - (b.y1 - b.y0) * s) / 2 };
  drawMinimapViewport();
}
function drawMinimapViewport() {
  if (!MM) return;
  mctx.clearRect(0, 0, 200, 140);
  const toM = (x, y) => [MM.ox + (x - MM.b.x0) * MM.s, MM.oy + (y - MM.b.y0) * MM.s];
  for (const it of RENDER.items.values()) {
    const [x, y] = toM(it.x, it.y);
    mctx.fillStyle = tone(it.color); mctx.globalAlpha = it.kind === 'project' || it.kind === 'domain' ? 1 : 0.7;
    const r = Math.max(0.8, Math.min(4, it.r * MM.s));
    mctx.beginPath(); mctx.arc(x, y, r, 0, TAU); mctx.fill();
  }
  mctx.globalAlpha = 1;
  const W = stage.clientWidth, H = stage.clientHeight;
  const [x0, y0] = toM(-CAM.x / CAM.k, -CAM.y / CAM.k);
  const [x1, y1] = toM((W - CAM.x) / CAM.k, (H - CAM.y) / CAM.k);
  // nothing to navigate while the whole chart is on screen
  const [bx0, by0] = toM(MM.b.x0, MM.b.y0), [bx1, by1] = toM(MM.b.x1, MM.b.y1);
  $('minimap').classList.toggle('idle', x0 <= bx0 + 1 && y0 <= by0 + 1 && x1 >= bx1 - 1 && y1 >= by1 - 1);
  mctx.strokeStyle = tone(BRASS); mctx.lineWidth = 1.2;
  mctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}
let mmDrag = false;
function minimapTo(ev) {
  if (!MM) return;
  const r = mm.getBoundingClientRect();
  const wx = MM.b.x0 + (ev.clientX - r.left - MM.ox) / MM.s, wy = MM.b.y0 + (ev.clientY - r.top - MM.oy) / MM.s;
  CAM.x = stage.clientWidth / 2 - wx * CAM.k; CAM.y = stage.clientHeight / 2 - wy * CAM.k; camTween = null;
  applyCamera();
}
mm.addEventListener('pointerdown', (ev) => { mmDrag = true; mm.setPointerCapture(ev.pointerId); minimapTo(ev); });
mm.addEventListener('pointermove', (ev) => { if (mmDrag) minimapTo(ev); });
mm.addEventListener('pointerup', () => { mmDrag = false; });

// ---------------------------------------------------------------- main loop
let lastT = performance.now();
function loop(now) {
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  world.classList.toggle('moving', !!(camTween || dialTween || (drag && drag.moved)));
  if (camTween) {
    const t = clamp((now - camTween.t0) / camTween.ms, 0, 1), e = ease(t);
    CAM.x = camTween.from.x + (camTween.to.x - camTween.from.x) * e;
    CAM.y = camTween.from.y + (camTween.to.y - camTween.from.y) * e;
    CAM.k = camTween.from.k * Math.pow(camTween.to.k / camTween.from.k, e);
    applyCamera();
    if (t >= 1) camTween = null;
  }
  tickDial(now);
  tickOrbital(dt, now);
  tickPackets(dt, now);
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- SVG export
/** The picture is in the colours that are on the screen. */
const ON_PAPER = { '#ecf3f5': '#0e2b47', '#0c2c4d': '#edf4f7', '#aac5d7': '#3c5a74', '#071c33': '#dde8ef', '#e8b954': '#8a5a00', '#a9cbe2': '#2f6288' };
const exportColors = (css) => (THEME.light ? css.replace(/#[0-9a-f]{6}/g, (c) => ON_PAPER[c] || c) : css);
function exportSvg() {
  const b = boundsOf();
  const pad = 40;
  const out = sv('svg', { xmlns: SVGNS, viewBox: `${b.x0 - pad} ${b.y0 - pad} ${b.x1 - b.x0 + pad * 2} ${b.y1 - b.y0 + pad * 2}`, width: Math.round(b.x1 - b.x0 + pad * 2), height: Math.round(b.y1 - b.y0 + pad * 2), 'font-family': 'Segoe UI, system-ui, sans-serif' });
  const style = sv('style', null, exportColors('.node text,.rim-name,.lane-title{fill:#ecf3f5;font-size:11px}.node text{paint-order:stroke;stroke:#0c2c4d;stroke-width:3px;stroke-linejoin:round}.rim-name,.lane-title,.node text.region,.node text.place,.node text.score{font-family:Palatino Linotype,Palatino,Georgia,serif}.rim-name{font-size:inherit;letter-spacing:.05em}.node text.place{font-size:12.5px}.node text.region,.lane-title{font-size:15px}.node text.sub{fill:#aac5d7;font-size:9.5px}.node text.icon,.node text.score{fill:#071c33;stroke:none}.node text.icon{font-size:14px}.node text.score{font-size:27px}.halo,.sector-hit{display:none}.ring{fill:none;opacity:0}.collapsed-ind .ring{opacity:.6}.sun-ray{fill:none;stroke:#e8b954;stroke-width:1.1}.edge,.tick,.sector-arc,.orbit,.limb{fill:none}.sector-arc{stroke-width:3}.edge.inferred{stroke-dasharray:4 5}.edge.figure{stroke:#aac5d7;stroke-opacity:.4;stroke-width:.8}.quiet .edge:not(.hl):not(.figure){stroke:#a9cbe2;stroke-opacity:.3}.orbit,.meridian{stroke:#aac5d7;stroke-opacity:.25;stroke-width:.8}.limb{stroke:#aac5d7;stroke-opacity:.5;stroke-width:.8}.lane-bg{fill:#aac5d7;fill-opacity:.05}.badge{fill:#071c33}.row-hit{fill:none}.open .row-hit{fill:#e8b954;fill-opacity:.14}.column-count{fill:#aac5d7;font-size:12px}.node .badge-t{font-size:8px;stroke:none}'));
  const ground = sv('rect', { x: b.x0 - pad, y: b.y0 - pad, width: b.x1 - b.x0 + pad * 2, height: b.y1 - b.y0 + pad * 2 });
  ground.setAttribute('fill', exportColors('#0c2c4d')); // the paper itself, not something drawn on it
  out.append(style, ground, defs.cloneNode(true));
  const w = world.cloneNode(true);
  w.removeAttribute('transform');
  w.classList.remove('dim');
  for (const el of w.querySelectorAll('[style]')) if (el.getAttribute('style').includes('display: none') || el.getAttribute('style').includes('display:none')) el.remove();
  for (const el of w.querySelectorAll('.packet')) el.remove();
  out.append(w);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(out);
}
