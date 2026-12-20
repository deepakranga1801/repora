/* Repora viewer — the Flows view: one flow in lanes that always fit the window, the website map, a journey, and the list to choose from. */

// ---------------------------------------------------------------- which flow
function currentFlowSelection() {
  if (STATE.flowSel) return STATE.flowSel;
  const F = CUR.G.flows;
  let sel = null;
  if ((F.crossSystem || []).length) sel = { kind: 'flow', flow: F.crossSystem[0] };
  else if (F.website && (F.website.children || []).length) sel = { kind: 'tree', tree: F.website, title: 'Website map' };
  else if ((F.backend || []).length) sel = { kind: 'flow', flow: F.backend[0] };
  else if ((F.journeys || []).length) sel = { kind: 'journey', journey: F.journeys[0] };
  else if ((F.jobs || []).length) sel = { kind: 'flow', flow: F.jobs[0] };
  else if ((F.events || []).length) sel = { kind: 'flow', flow: F.events[0] };
  STATE.flowSel = sel;
  return sel;
}
function renderFlow(R) {
  const sel = currentFlowSelection();
  R.flowSel = sel;
  if (!sel) R.notes.push('No execution flows were discovered for this project.');
  else if (sel.kind === 'tree') { if (siteInSteps(sel.tree)) renderColumns(R); else renderFlowTree(R, sel.tree); }
  else if (sel.kind === 'journey') renderJourney(R, sel.journey);
  else renderFlowLanes(R, sel.flow);
}
/** Draws one step of a flow; `nodeId` links it to the node it stands for, if any. */
function drawFlowItem(R, id, p, nodeId, look) {
  const it = { id, x: p.x, y: p.y, r: p.r, sub: null, icon: null, node: nodeId ? CUR.byId.get(nodeId) : null, nodeId, kind: 'flow', ...look };
  R.items.set(id, it);
  L_NODES.append(drawItem(it));
  return it;
}
/** The choice of how much to show, for the kind of flow on screen. */
function flowControls() {
  const sel = currentFlowSelection();
  const choice = (label, value, options, on) => {
    const s = h('select', { 'aria-label': label, onchange: (e) => { on(e.target.value); render(); } }, ...options.map(([v, text]) => h('option', { value: v, text })));
    s.value = value;
    return s;
  };
  if (sel && sel.kind === 'flow') return [choice('Steps shown', STATE.flowSteps, [['key', 'Fit to the window'], ['all', 'Every step']], (v) => { STATE.flowSteps = v; })];
  if (sel && sel.kind === 'tree') return [choice('Layout', siteInSteps(sel.tree) ? 'steps' : 'whole', [['steps', 'One page at a time'], ['whole', 'Whole map']], (v) => { STATE.siteLayout = v; })];
  return [];
}
const canTrace = () => { const sel = currentFlowSelection(); return !!sel && sel.kind !== 'tree'; };

// ---------------------------------------------------------------- a flow, in lanes
const LANE = { width: 236, row: 42, head: 56, dot: 30, text: 24 };
const laneName = (layer) => capital(LAYER_LABEL[layer] || layer);

/** Every step that can be reached from the given ones. */
function stepsAfter(starts, next) {
  const seen = new Set(), queue = starts.flatMap((id) => next.get(id) || []);
  for (const id of queue) if (!seen.has(id)) { seen.add(id); queue.push(...(next.get(id) || [])); } // grows while it runs
  return seen;
}
/**
 * The lanes of a flow, in the order things happen: by layer, but with the functions a route calls after it,
 * a trigger first, and whatever an event or a queue sets off after that.
 */
function flowLanes(flow) {
  if (flow.asked) return askedLanes(flow);
  const next = new Map();
  for (const e of flow.edges) pushTo(next, e.from, e.to);
  const inLayer = (...layers) => flow.nodes.filter((n) => layers.includes(n.layer)).map((n) => n.id);
  const afterRoute = stepsAfter(inLayer('route'), next), afterChannel = stepsAfter(inLayer('event', 'queue'), next);
  const first = flow.nodes.length ? flow.nodes[0].id : null;
  const rank = (n) => {
    if (n.layer === 'event' || n.layer === 'queue') return 100;
    const helper = n.layer === 'function' && n.id !== first && afterRoute.has(n.id), at = LAYER_ORDER.indexOf(n.layer);
    const layer = helper ? LAYER_ORDER.indexOf('controller') + 0.5 : n.layer === 'job' ? -1 : at < 0 ? 50 : at;
    return n.id !== first && afterChannel.has(n.id) ? 200 + layer : layer;
  };
  const order = stepOrder(flow, next), lanes = new Map();
  for (const n of [...flow.nodes].sort((a, b) => order.get(a.id) - order.get(b.id))) {
    const key = rank(n);
    if (!lanes.has(key)) lanes.set(key, { key, title: key % 1 ? 'Helper functions' : laneName(n.layer), nodes: [] });
    lanes.get(key).nodes.push(n);
  }
  return { next, lanes: [...lanes.values()].sort((a, b) => a.key - b.key) };
}
/** The lanes of a way the reader asked for: its steps in order, those of one layer that follow each other together. */
function askedLanes(flow) {
  const next = new Map(), lanes = [];
  for (const e of flow.edges) pushTo(next, e.from, e.to);
  for (const n of flow.nodes) {
    const last = lanes[lanes.length - 1], title = laneName(n.layer);
    if (last && last.title === title) last.nodes.push(n); else lanes.push({ key: lanes.length, title, nodes: [n] });
  }
  return { next, lanes };
}
/** An answer should be seen to its end: its lanes get narrower to fit, as far as the longest name allows. */
function askedWidth(flow, lanes) {
  const longest = Math.max(...flow.nodes.map((n) => n.label.length)), least = clamp(LANE.width + (longest - LANE.text) * 7.3, 180, LANE.width);
  return Math.ceil(clamp(viewportBox().w / LEAST_LANE_SCALE / lanes, least, LANE.width));
}
/** The place of each step when the flow is followed from where it starts. */
function stepOrder(flow, next) {
  const order = new Map(), led = new Set(flow.edges.map((e) => e.to));
  const queue = flow.nodes.filter((n) => !led.has(n.id)).map((n) => n.id);
  for (const id of queue) if (!order.has(id)) { order.set(id, order.size); queue.push(...(next.get(id) || [])); }
  for (const n of flow.nodes) if (!order.has(n.id)) order.set(n.id, order.size);
  return order;
}
const stepFile = (n) => String(n.detail || '').replace(/:\d+$/, '');
const fileName = (path) => path.split('/').pop();

/**
 * The rows of a lane, never more than `rows`: the steps that lead on keep a row of their own,
 * the others share one per file, and what is still left shares the last.
 */
function foldLane(lane, rows, next) {
  const single = (n) => ({ id: n.id, step: n });
  if (lane.nodes.length <= rows) return lane.nodes.map(single);
  const leads = new Set(lane.nodes.map((n) => [n.id, stepsAfter([n.id], next).size]).filter(([, reach]) => reach).sort((a, b) => b[1] - a[1]).slice(0, rows - 2).map(([id]) => id));
  const files = new Map();
  for (const n of lane.nodes) if (!leads.has(n.id)) pushTo(files, stepFile(n), n);
  const shared = [...files.entries()].sort((a, b) => b[1].length - a[1].length), room = rows - leads.size;
  const kept = lane.nodes.filter((n) => leads.has(n.id)).map(single);
  const own = shared.filter(([, steps]) => steps.length > 1).slice(0, room - 1), rest = shared.filter((s) => !own.includes(s)).flatMap(([, steps]) => steps);
  const spare = room - own.length - Math.min(1, rest.length);
  if (own.length === 1 && rest.length < 2 && spare > 0) { // a single bundle and room left: show what fits
    const [file, steps] = own[0], alone = Math.min(spare, steps.length - 2);
    return [...kept, ...rest.map(single), ...steps.slice(0, alone).map(single), bundle(lane, file, steps.slice(alone))];
  }
  return [...kept, ...own.map(([file, steps]) => bundle(lane, file, steps)), ...(rest.length > 1 ? [bundle(lane, '', rest)] : rest.map(single))];
}
function bundle(lane, file, steps) {
  const files = new Set(steps.map(stepFile)).size;
  return { id: `bundle:${lane.key}:${file}`, steps, label: file ? fileName(file) : `${fmt(steps.length)} more`, sub: file ? plural(steps.length, 'step') : `from ${plural(files, 'other file')}` };
}

/** Which bundle is open in each lane of a flow, and how far it is scrolled. */
function laneState(flow) {
  CUR.laneStates = CUR.laneStates || new Map();
  if (!CUR.laneStates.has(flow.id)) CUR.laneStates.set(flow.id, { open: new Map(), tops: new Map(), follow: null });
  return CUR.laneStates.get(flow.id);
}
/** How many rows fit in the window. Panels do not count, so that opening one does not rearrange the flow. */
function laneRows() {
  if (STATE.view === 'flow' && STATE.flowSteps === 'all') return Infinity;
  const edges = stage.clientWidth <= 700 ? 64 + 130 : 96 + 74;
  return Math.max(6, Math.floor((stage.clientHeight - edges - LANE.head - 12) / LANE.row));
}
const lanesOutgrown = () => RENDER.lanes.limit !== laneRows();

/** What a lane shows now: its rows, or what is inside the bundle that is open. */
function laneView(lane, limit, next, S) {
  const rows = foldLane(lane, limit, next), sought = S.follow && lane.nodes.find((n) => n.nodeId === S.follow || n.id === S.follow);
  const holder = sought && rows.find((r) => r.steps && r.steps.includes(sought));
  if (holder) S.open.set(lane.key, holder.id); else if (sought) S.open.delete(lane.key);
  const open = rows.find((r) => r.steps && r.id === S.open.get(lane.key));
  if (!open) return { rows, range: fmt(lane.nodes.length) };
  const list = open.steps, at = holder ? list.indexOf(sought) : -1;
  let W = columnWindow(list, S.tops.get(lane.key) || 0, limit - 1);
  if (at >= 0 && !W.shown.includes(sought)) W = columnWindow(list, at - Math.floor(limit / 3), limit - 1);
  S.tops.set(lane.key, W.top);
  const back = { id: `back:${lane.key}`, back: true, label: 'Back to all steps', sub: `${open.label}, ${open.sub}` };
  return {
    open, back, scrolls: W.shown.length < list.length, page: W.shown.length,
    rows: [back, ...windowRows(W, lane.key)],
    range: W.above || W.below ? `${W.top + 1}–${W.top + W.shown.length} of ${fmt(list.length)}` : `${fmt(list.length)} of ${fmt(lane.nodes.length)}`,
  };
}
/** The rows for a part of a long list, with one to go up and one to go down where there is more. */
function windowRows(W, key) {
  const more = (way, count) => ({ id: `more:${way}:${key}`, page: way, label: way < 0 ? `${fmt(count)} above` : `${fmt(count)} more` });
  return [...(W.above ? [more(-1, W.above)] : []), ...W.shown.map((n) => ({ id: n.id, step: n })), ...(W.below ? [more(1, W.below)] : [])];
}
function renderFlowLanes(R, flow) {
  const { lanes, next } = flowLanes(flow), S = laneState(flow), limit = laneRows(), rowOf = new Map(), byNode = new Map();
  const views = lanes.map((lane) => laneView(lane, limit, next, S));
  S.follow = null;
  R.flow = flow;
  const width = flow.asked ? askedWidth(flow, lanes.length) : LANE.width;
  placeLanes(R, lanes, views, width);
  lanes.forEach((lane, i) => {
    const V = views[i];
    for (const n of lane.nodes) if (V.open) rowOf.set(n.id, V.back.id);
    for (const row of V.rows) for (const n of row.step ? [row.step] : row.steps || []) rowOf.set(n.id, row.id);
  });
  for (const n of flow.nodes) if (n.nodeId && !byNode.has(n.nodeId)) byNode.set(n.nodeId, n.id);
  R.lanes = { limit, S, views, width, keys: lanes.map((l) => l.key), has: (id) => byNode.has(id) || rowOf.has(id), rowOf: (id) => rowOf.get(byNode.get(id) || id) || null };
  drawFlowEdges(R, foldedEdges(flow, rowOf), R.pos, { path: lanePath });
  drawLaneRows(R);
}
/** Draws the lanes themselves and gives every row its place. */
function placeLanes(R, lanes, views, width) {
  const most = Math.max(1, ...views.map((v) => v.rows.length));
  const top = -((most - 1) / 2) * LANE.row - LANE.head, bottom = ((most - 1) / 2) * LANE.row + LANE.row / 2 + 10;
  R.bounds = { x0: 0, y0: top, x1: lanes.length * width, y1: bottom };
  lanes.forEach((lane, i) => {
    const V = views[i], x = i * width;
    L_LANES.append(sv('rect', { class: 'lane-bg', x: x + 5, y: top, width: width - 10, height: bottom - top, rx: 6 }),
      sv('text', { class: 'lane-title', x: x + 18, y: top + 24 }, lane.title),
      sv('text', { class: 'column-count', x: x + width - 16, y: top + 24, 'text-anchor': 'end' }, V.range));
    V.rows.forEach((row, j) => {
      row.lane = i;
      const p = { x: x + LANE.dot, y: (j - (V.rows.length - 1) / 2) * LANE.row, r: row.step ? 7 : 6, lane: i, width };
      const text = laneText(row, width);
      p.end = p.x + p.r + 10 + Math.max(text.label.length * 7.1, (text.sub || '').length * 6.1);
      R.pos.set(row.id, p);
    });
  });
}
function drawLaneRows(R) {
  const { views, width } = R.lanes;
  for (const V of views) for (const row of V.rows) drawLaneRow(R, row, width);
  if (views.length * width * LEAST_LANE_SCALE > viewportBox().w) R.notes.push('Wider than the window: drag sideways to follow it');
}
function laneText(row, width) {
  const room = LANE.text + Math.floor((width - LANE.width) / 7.3);
  if (!row.step) return { label: trunc(row.label, room), sub: row.sub ? trunc(row.sub, room + 4) : null };
  return { label: trunc(row.step.label, room), sub: row.step.detail ? trunc(/\s/.test(row.step.detail) ? row.step.detail : fileName(row.step.detail), room + 4) : null };
}
function drawLaneRow(R, row, width) {
  const n = row.step, look = { ...laneText(row, width), labelSide: 'right', twoLines: true, row };
  if (n) Object.assign(look, { color: n.color || LAYER_COLORS[n.layer] || '#94a3b8', tip: [n.label, n.detail], cls: n.cls || null });
  else Object.assign(look, { color: row.steps ? LAYER_COLORS[row.steps[0].layer] || '#94a3b8' : '#aac5d7', ghost: true, cls: 'bundle', icon: row.back ? '‹' : row.page ? (row.page < 0 ? '↑' : '↓') : '+', tip: row.steps ? [row.label, ...row.steps.slice(0, 6).map((s) => s.label), row.steps.length > 6 ? `and ${fmt(row.steps.length - 6)} more` : null] : [row.label] });
  const it = drawFlowItem(R, row.id, R.pos.get(row.id), n ? n.nodeId : null, look);
  it.el.append(sv('rect', { class: 'row-hit', x: 12 - LANE.dot, y: -LANE.row / 2, width: width - 24, height: LANE.row, rx: 4 }));
}
/** The links between rows: those of steps that share a row become one. */
function foldedEdges(flow, rowOf) {
  const links = new Map();
  for (const e of flow.edges) {
    const from = rowOf.get(e.from), to = rowOf.get(e.to), key = `${from}>${to}`;
    if (!from || !to || (from === to && e.from !== e.to)) continue;
    const same = links.get(key);
    if (!same) { links.set(key, { ...e, from, to, count: 1, raw: [], types: new Map([[e.type, 1]]) }); continue; }
    same.count++;
    same.types.set(e.type, (same.types.get(e.type) || 0) + 1);
    if (same.evidence) { same.raw.push({ evidence: same.evidence }); same.evidence = null; }
    same.raw.push(e);
    if (e.certainty === 'confirmed') same.certainty = 'confirmed';
  }
  return { edges: [...links.values()] };
}
/** From the end of one row's name to the next row; within a lane the line goes around the left of the names. */
function lanePath(a, b) {
  const x1 = b.x - b.r - 4;
  if (a.lane === b.lane) {
    const out = Math.min(a.x, b.x) - a.r - 8 - Math.min(14, Math.abs(a.y - b.y) / 16);
    return `M${a.x - a.r - 1},${a.y} C${out},${a.y} ${out},${b.y} ${x1},${b.y}`;
  }
  const edge = (a.lane + 1) * a.width - 8;
  if (a.lane < b.lane) { const from = Math.min(a.end, edge), mid = (edge + x1) / 2; return `M${from.toFixed(1)},${a.y} L${edge},${a.y} C${mid},${a.y} ${mid},${b.y} ${x1},${b.y}`; }
  const back = (b.lane + 1) * b.width - 8, x0 = a.x - a.r - 1, mid = (x0 + back) / 2;
  return `M${x0},${a.y} C${mid},${a.y} ${mid},${b.y} ${back},${b.y} L${Math.min(b.end + 4, back)},${b.y}`;
}
function drawFlowEdges(R, flow, pos, opts) {
  const edges = flow.edges.map((e, i) => ({ count: 1, raw: [], types: new Map([[e.type, 1]]), ...e, id: 'fe' + i, s: e.from, t: e.to }));
  drawEdges(R, edges, pos, 0.08, { width: 1.6, opacity: 0.7, arrows: true, ...opts });
}
const LEAST_LANE_SCALE = 0.8;
/** Readable first: when a flow is larger than the free space, the part that matters stays in sight. */
function laneCamera() {
  const vb = viewportBox(), b = RENDER.bounds, k = clamp(vb.w / (b.x1 - b.x0), LEAST_LANE_SCALE, 1);
  const picked = STATE.selected.length ? RENDER.pos.get(repOf(STATE.focus || STATE.selected[0])) : null;
  const start = picked || RENDER.pos.values().next().value || { x: 0, y: 0 };
  const along = (from, size, low, high, at) => {
    const spare = size - (high - low) * k;
    return from - low * k + (spare >= 0 ? spare / 2 : clamp(size / 2 - (at - low) * k, spare, 0));
  };
  return { k, x: along(vb.x, vb.w, b.x0, b.x1, start.x), y: along(vb.y, vb.h, b.y0, b.y1, start.y) };
}

function scrollLane(i, rows) {
  const { S, keys } = RENDER.lanes, key = keys[i], top = Math.max(0, (S.tops.get(key) || 0) + rows);
  S.tops.set(key, top === 1 && rows < 0 ? 0 : top);
  render({ fit: false });
}
/** Opens a bundle, closes it or turns its page. Returns false for a step, which is selected as in every view. */
function laneClick(it) {
  const { row } = it, { S, keys, views } = RENDER.lanes;
  if (RENDER.lanes.openStep && row && row.step) return RENDER.lanes.openStep(it);
  if (!row || row.step) return false;
  if (row.page) { scrollLane(row.lane, row.page * Math.max(1, views[row.lane].page - 1)); return true; }
  S.tops.delete(keys[row.lane]);
  if (row.back) S.open.delete(keys[row.lane]); else S.open.set(keys[row.lane], row.id);
  render({ fit: false });
  return true;
}
/** The wheel scrolls a long bundle under the pointer; anywhere else, or with Ctrl, it zooms. */
function wheelOverLane(ev) {
  if (!RENDER.lanes || ev.ctrlKey) return false;
  const i = Math.floor((ev.clientX - CAM.x) / CAM.k / RENDER.lanes.width), V = RENDER.lanes.views[i];
  if (!V || !V.scrolls) return false;
  scrollLane(i, Math.sign(ev.deltaY) * 3);
  return true;
}

// ---------------------------------------------------------------- the website map
const TREE_RADIUS = { website: 15, page: 11 };
const MAP_WIDTH = 40, MAP_DEPTH = 7;
/** The website with an id of its own for every part: a component used in several places has the same one in each. */
function siteTree() {
  const root = currentFlowSelection().tree;
  if (CUR.siteTree) return CUR.siteTree;
  const nodes = new Map(), kids = new Map(), parent = new Map();
  const walk = (t, under) => {
    const id = nodes.has(t.id) ? `${t.id}#${nodes.size}` : t.id, node = { id, kind: 'step', name: t.label, type: t.type, certainty: t.certainty, nodeId: t.nodeId };
    nodes.set(id, node);
    if (under) parent.set(id, under);
    const inside = (t.children || []).map((k) => walk(k, id));
    if (inside.length) kids.set(id, inside);
    return node;
  };
  walk(root, null);
  return (CUR.siteTree = { site: true, root: root.id, nodes, kids, parent });
}
/** A map with more parts than this cannot be read as a whole. */
const WHOLE_MAP = 40;
const siteInSteps = (tree) => (STATE.siteLayout ? STATE.siteLayout === 'steps' : (tree.children || []).length > 0 && siteTree().nodes.size > WHOLE_MAP);
const siteItem = (n, r) => ({ id: n.id, r, color: LAYER_COLORS[n.type] || '#94a3b8', label: n.name, node: n.nodeId ? CUR.byId.get(n.nodeId) : null, nodeId: n.nodeId, kind: 'flow', folder: n.nodeId ? null : n });
const SITE_TITLES = { page: 'Pages', section: 'Sections', component: 'Components', function: 'Functions', api: 'API calls', external: 'External calls', model: 'Models', database: 'Databases' };
function siteTitle(list) {
  const types = [...new Set(list.map((n) => n.type))];
  return types.length > 1 ? 'Inside' : SITE_TITLES[types[0]] || 'Inside';
}
function renderFlowTree(R, root) {
  const T = siteTree(), kids = new Map(), drawn = [root.id];
  let hidden = 0;
  const depth = new Map([[root.id, 0]]);
  for (const id of drawn) { // grows while it runs
    const all = T.kids.get(id) || [], shown = depth.get(id) > MAP_DEPTH ? [] : all.slice(0, MAP_WIDTH);
    hidden += all.length - shown.length;
    kids.set(id, shown);
    for (const k of shown) { depth.set(k.id, depth.get(id) + 1); drawn.push(k.id); }
  }
  const lay = () => treeLayout(root.id, kids, 'h', (id) => TREE_RADIUS[T.nodes.get(id).type] || 8, R.tooBig);
  let pos = R.pos = lay();
  if (cameraFor(boundsOf()).k < READABLE) {
    R.tooBig = true;
    pos = R.pos = lay();
    R.notes.push('Too long to fit: drag to move along it, or choose “One page at a time”');
  }
  if (hidden) R.notes.push(`${plural(hidden, 'part')} left out here; “One page at a time” has them all`);
  for (const [id, shown] of kids) for (const k of shown) {
    const el = sv('path', { class: 'edge' + (k.certainty === 'inferred' ? ' inferred' : ''), d: elbowPath(pos.get(id), pos.get(k.id), 'h'), stroke: LAYER_COLORS[k.type] || '#82a3ba', 'stroke-width': 1.4, 'stroke-opacity': 0.6 });
    L_EDGES.append(el);
    R.edges.push({ el, s: id, t: k.id, type: 'tree', tree: true });
  }
  for (const id of drawn) {
    const t = T.nodes.get(id);
    drawFlowItem(R, id, pos.get(id), t.nodeId, { color: LAYER_COLORS[t.type] || '#94a3b8', label: trunc(t.name, 26), labelSide: 'right' });
  }
}

// ---------------------------------------------------------------- a journey
function renderJourney(R, journey) {
  const { steps, certainty } = journey;
  const flow = {
    nodes: steps.map((s, i) => ({ id: 'step' + i, label: s.route || s.label, layer: 'page', nodeId: s.nodeId, detail: s.label })),
    edges: steps.slice(1).map((s, i) => ({ from: 'step' + i, to: 'step' + (i + 1), type: 'navigates', certainty, evidence: s.evidence || '' })),
  };
  const pos = new Map(flow.nodes.map((n, i) => [n.id, { x: i * 240, y: (i % 2) * 60, r: 16 }]));
  R.pos = pos; R.flow = flow;
  drawFlowEdges(R, flow, pos);
  flow.nodes.forEach((fn, i) => drawFlowItem(R, fn.id, pos.get(fn.id), fn.nodeId, { color: LAYER_COLORS.page, label: trunc(fn.label, 30), icon: String(i + 1) }));
}

// ---------------------------------------------------------------- the list of flows
/** A group longer than this is sorted into areas, and shown a page at a time. */
const LONG_LIST = 25;
/** The flows on offer, by group. `steps` are the names a search also looks through. */
function flowGroups(F) {
  const count = (x) => `${plural((x.nodes || x.steps).length, 'step')}, ${x.certainty}`;
  const placed = (f) => { const at = String(f.subtitle || '').split(' · ').find((s) => /:\d+$/.test(s)); return at ? `${plural(f.nodes.length, 'step')}, ${fileName(at)}` : f.subtitle || count(f); };
  const flows = (list, sub) => (list || []).map((flow) => ({ selection: { kind: 'flow', flow }, title: flow.title, sub: sub(flow), also: flow.subtitle, steps: flow.nodes }));
  const pages = (F.website && F.website.children) || [];
  return [
    ['Your questions', flows(CUR.asked, (f) => `${plural(f.edges.length, 'step')}, ${f.subtitle || f.certainty}`)],
    ['Website map', pages.length ? [{ selection: { kind: 'tree', tree: F.website, title: 'Website map' }, title: 'Pages, sections, components and APIs', sub: plural(pages.length, 'page') }] : []],
    ['User journeys', (F.journeys || []).map((journey) => ({ selection: { kind: 'journey', journey }, title: journey.title, sub: count(journey) }))],
    ['From interface to database', flows(F.crossSystem, count)],
    ['Backend routes', flows(F.backend, placed)],
    ['Jobs and schedules', flows(F.jobs, placed)],
    ['Events and queues', flows(F.events, placed)],
    ['Integrations', (F.integrations || []).map((ig) => ({ go: () => ig.nodeIds && ig.nodeIds[0] && navigateTo(ig.nodeIds[0], { view: 'universe' }), title: ig.name, sub: `${ig.kind}, ${ig.detail}` }))],
  ];
}
/** The first part of a route's address that says what it is about, or '' without one. */
function routeArea(title) {
  const path = (String(title).match(/\s(\/\S*)\s*$/) || [])[1];
  const part = path && path.split('/').find((s) => s && !/^(api|rest|v\d+|[:{*].*)$/i.test(s));
  return part ? '/' + part : '';
}
const OTHER_AREA = 'Everything else';
/** Rows by area, when there are enough of them; areas with a single route share the last one. */
function flowAreas(rows) {
  const areas = new Map();
  for (const r of rows) pushTo(areas, routeArea(r.title), r);
  const named = [...areas].filter(([area, list]) => area && list.length > 1).sort((a, b) => a[0].localeCompare(b[0]));
  if (rows.length <= LONG_LIST || named.length < 2) return null;
  const inNamed = new Set(named.flatMap(([, list]) => list)), rest = rows.filter((r) => !inNamed.has(r));
  return rest.length ? [...named, [OTHER_AREA, rest]] : named;
}
const sameSelection = (a, b) => !!a && !!b && ['flow', 'journey', 'tree'].some((key) => a[key] && a[key] === b[key]);

function panelFlows(body) {
  const current = currentFlowSelection(), groups = flowGroups(CUR.G.flows).filter(([, rows]) => rows.length), list = h('div');
  const opened = (CUR.flowAreas = CUR.flowAreas || new Map()), limits = new Map();
  const q = h('input', { type: 'search', class: 'text-input', placeholder: 'Route, file, or a step inside', 'aria-label': 'Filter flows', value: STATE.flowQuery, oninput: () => { STATE.flowQuery = q.value; limits.clear(); fill(); } });
  const choose = (r) => {
    if (r.go) { r.go(); return; }
    const at = body.scrollTop;
    STATE.flowSel = r.selection; STATE.selected = []; STATE.focus = null;
    closeInspector(); buildViewControls(); renderPanel(); render();
    const now = document.querySelector('#side-panel .sp-body');
    if (now) now.scrollTop = at;
  };
  const row = (r) => {
    const active = sameSelection(r.selection, current);
    return h('div', { class: 'list-item' + (active ? ' active' : ''), title: r.also || null, onclick: () => choose(r) }, h('div', { class: 'lt', text: r.title }), h('div', { class: 'ls', text: r.through ? `goes through ${r.through}` : r.sub || '' }));
  };
  /** The first rows, and a button for the next ones. */
  const some = (key, rows) => {
    const limit = limits.get(key) || LONG_LIST, left = rows.length - limit;
    return [...rows.slice(0, limit).map(row), left > 0 ? h('button', { type: 'button', class: 'btn small more-flows', text: `Show ${fmt(Math.min(left, 100))} more of ${fmt(left)}`, onclick: () => { limits.set(key, limit + 100); fill(); } }) : null].filter(Boolean);
  };
  const area = (group, [name, rows]) => {
    const key = `${group}:${name}`, open = opened.has(key) ? opened.get(key) : rows.some((r) => sameSelection(r.selection, current));
    const head = h('button', { type: 'button', class: 'area', 'aria-expanded': open ? 'true' : 'false', onclick: () => { opened.set(key, !open); fill(); } }, h('span', { class: 'area-mark', 'aria-hidden': 'true', text: open ? '▾' : '▸' }), h('span', { class: 'area-name', text: name }), h('span', { class: 'count', text: fmt(rows.length) }));
    return open ? [head, h('div', { class: 'area-rows' }, ...some(key, rows))] : [head];
  };
  const fill = () => {
    const text = STATE.flowQuery.trim().toLowerCase();
    clear(list);
    for (const [title, all] of groups) {
      const rows = text ? all.map((r) => flowMatch(r, text)).filter(Boolean) : all, areas = text ? null : flowAreas(rows);
      if (rows.length) list.append(h('div', { class: 'group-title' }, title, h('span', { text: text ? `${fmt(rows.length)} of ${fmt(all.length)}` : fmt(rows.length) })), ...(areas ? areas.flatMap((a) => area(title, a)) : some(title, rows)));
    }
    if (!list.childNodes.length) list.append(h('div', { class: 'empty', text: text ? 'No flow has that in its route, file or steps.' : 'No flows could be derived from static evidence in this repository.' }));
  };
  body.append(q, h('button', { type: 'button', class: 'btn small ask-how', text: 'Ask how one thing reaches another', onclick: askHow }), list, h('div', { class: 'note', text: 'Flows are reconstructed from static evidence (imports, calls, route registrations, HTTP calls matched to routes). Dashed links are inferred; nothing is shown without code evidence.' }));
  fill();
}
/** The row if the text is in it; one that only has it in a step says which. */
function flowMatch(r, text) {
  if (`${r.title} ${r.sub || ''} ${r.also || ''}`.toLowerCase().includes(text)) return r;
  const step = (r.steps || []).find((n) => n.label.toLowerCase().includes(text));
  return step ? { ...r, through: step.label } : null;
}
