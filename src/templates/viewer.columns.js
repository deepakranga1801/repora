/* RepoTopology viewer — a tree one branch at a time: a column for each level, always at a readable size. Used by the Hierarchy view and the website map. */

const COLUMN = { width: 290, row: 30, head: 34, label: 27, end: 262 };
const columnsOn = () => STATE.view === 'hierarchy' && STATE.hierDir === 'steps';

// ---------------------------------------------------------------- what contains what
/** Everything the filters let through, as a tree: by domain, or by the folders on disk. Built again only when those change. */
function columnTree() {
  if (STATE.view === 'flow') return siteTree();
  const f = STATE.filters;
  const key = JSON.stringify([STATE.hierBy, STATE.hierSort, STATE.workspace, STATE.isolate, f, [...f.hiddenDomains], [...f.hiddenEdges]]);
  if (!CUR.columnTree || CUR.columnTree.key !== key) CUR.columnTree = { key, ...(STATE.hierBy === 'folder' ? folderTree() : domainTree()) };
  return CUR.columnTree;
}
function shownFilter() {
  const allow = isolationSet();
  return (n) => passNode(n) && (!allow || allow.has(n.id));
}
const byName = (a, b) => String(displayName(a)).localeCompare(String(displayName(b)), undefined, { numeric: true, sensitivity: 'base' });
function domainTree() {
  const shown = shownFilter(), kids = new Map(), nodes = new Map([[CUR.root.id, CUR.root]]);
  for (const id of nodes.keys()) { // grows while it runs, so this reaches every level
    const list = (CUR.kids.get(id) || []).filter(shown);
    if (STATE.hierSort === 'name') list.sort(byName);
    if (!list.length) continue;
    kids.set(id, list);
    for (const k of list) nodes.set(k.id, k);
  }
  return { root: CUR.root.id, nodes, kids, parent: CUR.parent };
}
function folderTree() {
  const inside = domainTree(), root = CUR.root.id, nodes = new Map([[root, CUR.root]]), kids = new Map(), parent = new Map();
  const add = (n, under) => { nodes.set(n.id, n); parent.set(n.id, under); addToList(kids, under, n); };
  const folder = (path) => {
    if (!path) return root;
    const id = 'folder:' + path, cut = path.lastIndexOf('/');
    if (!nodes.has(id)) add({ id, kind: 'folder', type: 'folder', name: path.slice(cut + 1), path, metrics: ZERO_METRICS }, folder(path.slice(0, Math.max(0, cut))));
    return id;
  };
  for (const n of inside.nodes.values()) {
    if (n.kind === 'file') add(n, folder(n.path.slice(0, Math.max(0, n.path.lastIndexOf('/')))));
    else if (n.kind === 'symbol') add(n, inside.parent.get(n.id));
  }
  for (const list of kids.values()) if (list.some((n) => n.kind === 'folder')) list.sort((a, b) => (b.kind === 'folder') - (a.kind === 'folder') || (a.kind === 'folder' ? byName(a, b) : 0));
  return { root, nodes, kids, parent };
}
/** How many files a part holds, or how many parts a file does. */
function columnCount(T, n) {
  T.counts = T.counts || new Map();
  const files = (id) => {
    if (!T.counts.has(id)) T.counts.set(id, (T.kids.get(id) || []).reduce((sum, k) => sum + (k.kind === 'file' ? 1 : ['domain', 'module', 'folder'].includes(k.kind) ? files(k.id) : 0), 0));
    return T.counts.get(id);
  };
  const inside = (T.kids.get(n.id) || []).length;
  if (!inside) return '';
  if (T.site) return `${fmt(inside)} inside`;
  if (n.kind === 'file' || n.kind === 'symbol') return `${fmt(inside)} inside`;
  return n.virtual ? plural(inside, 'system') : plural(files(n.id), 'file');
}
function columnTitle(list) {
  const kinds = new Set(list.map((n) => n.kind));
  if (kinds.has('folder')) return kinds.size > 1 ? 'Folders and files' : 'Folders';
  if (kinds.size > 1) return 'Inside';
  return { domain: 'Domains', module: 'Modules', file: 'Files', symbol: 'Functions and types', external: 'Systems' }[list[0].kind] || 'Inside';
}

// ---------------------------------------------------------------- which branch is open
/** Where the reader is in this project: the open part, and how far each long list is scrolled. */
const columnState = () => {
  const at = STATE.view === 'flow' ? 'siteState' : 'columnState';
  return (CUR[at] = CUR[at] || { open: null, tops: new Map() });
};

/** From the first column to the open part. Until something is opened, it leads to the first files, or past folders that hold a single one. */
function openBranch(T) {
  const S = columnState(), root = T.root;
  if (!S.open || !T.nodes.has(S.open)) {
    if (T.site) return (T.kids.get(root) || []).slice(0, 1).map((n) => n.id);
    const start = [];
    const next = (id) => { const list = T.kids.get(id) || []; return list.length === 1 || STATE.hierBy === 'domain' ? list[0] : null; };
    for (let k = next(root); k && k.kind !== 'file' && k.kind !== 'external'; k = next(k.id)) start.push(k.id);
    return start;
  }
  const path = [];
  for (let id = S.open; id && id !== root; id = T.parent.get(id)) path.unshift(id);
  return path;
}
/** Opens the way to a node. One that the folders do not hold, such as a database, is shown by domain. */
function openInColumns(id) {
  if (!columnTree().nodes.has(id) && STATE.hierBy === 'folder') { STATE.hierBy = 'domain'; if (columnsOn()) buildViewControls(); }
  const S = columnState();
  S.open = id;
  S.follow = true;
}

// ---------------------------------------------------------------- drawing
/** The free space for columns: their scale, and how many columns and rows fit. */
function columnRoom(count) {
  const vb = viewportBox(), phone = stage.clientWidth <= 700, drop = phone ? 40 : stage.clientWidth > 1240 ? 12 : 52;
  const gap = phone ? 0 : 24, w = vb.w - gap; // clear of the notes on the left
  const least = phone ? 0.95 : 0.86, fit = clamp(Math.floor(w / (least * COLUMN.width)), 1, Math.max(1, count));
  const k = clamp(w / (fit * COLUMN.width), least, 1.1);
  return { k, x: vb.x + gap, y: vb.y + drop, fit, rows: Math.max(5, Math.floor(((vb.h - drop) / k - COLUMN.head) / COLUMN.row)) };
}
/** The part of a long list to draw: from `top`, leaving a row for each "more" that is needed. */
function columnWindow(list, top, rows) {
  if (list.length <= rows) return { top: 0, shown: list, above: 0, below: 0 };
  top = clamp(top, 0, list.length - rows + 1);
  if (top === 1) top = 2; // a row that says "1 above" takes the place of the one it hides
  let room = rows - (top ? 1 : 0);
  if (top + room < list.length) room--;
  return { top, shown: list.slice(top, top + room), above: top, below: list.length - top - Math.min(room, list.length - top) };
}
function renderColumns(R) {
  const T = columnTree(), S = columnState(), path = openBranch(T);
  const all = [T.root, ...path].filter((id) => T.kids.has(id)), room = columnRoom(all.length), skip = all.length - room.fit;
  R.columns = { T, path, count: all.length, rows: room.rows, fit: room.fit, lists: [] };
  if (!all.length) { R.notes.push('Nothing to show with these filters.'); return; }
  all.slice(Math.max(0, skip)).forEach((id, i) => { // the newest ones; the path above still names the others
    const list = T.kids.get(id), open = path[i + Math.max(0, skip)], at = open ? list.findIndex((n) => n.id === open) : -1;
    let W = columnWindow(list, S.tops.get(id) || 0, room.rows);
    if (S.follow && at >= 0 && !W.shown.includes(list[at])) W = columnWindow(list, at - Math.floor(room.rows / 3), room.rows);
    S.tops.set(id, W.top);
    R.columns.lists.push({ id, x: i * COLUMN.width, length: list.length, page: W.shown.length });
    drawColumn(R, id, list, W, i, open);
  });
  S.follow = false;
}
function drawColumn(R, parent, list, W, i, open) {
  const x = i * COLUMN.width + 12;
  let y = COLUMN.head;
  const range = W.above || W.below ? `${W.top + 1}–${W.top + W.shown.length} of ${fmt(list.length)}` : fmt(list.length);
  L_LANES.append(sv('text', { class: 'lane-title', x: x - 6, y: 12 }, R.columns.T.site ? siteTitle(list) : columnTitle(list)), sv('text', { class: 'column-count', x: x - 12 + COLUMN.end, y: 12, 'text-anchor': 'end' }, range));
  const from = R.pos.get(parent);
  const row = (it) => {
    R.pos.set(it.id, { x, y, r: it.r });
    Object.assign(it, { x, y, labelSide: 'right', sub: null });
    R.items.set(it.id, it);
    const el = drawItem(it);
    if (it.count) el.append(sv('text', { class: 'sub', x: COLUMN.end - 22, y: 0, 'text-anchor': 'end', 'dominant-baseline': 'central' }, it.count));
    el.append(sv('rect', { class: 'row-hit', x: -12, y: -COLUMN.row / 2 + 1, width: COLUMN.end, height: COLUMN.row - 2, rx: 4 }));
    L_NODES.append(el);
    y += COLUMN.row;
  };
  const more = (way, count) => row({ id: `more:${way}:${parent}`, kind: 'cluster', cls: 'cluster', r: 5, color: '#aac5d7', label: way === 'up' ? `${fmt(count)} above` : `${fmt(count)} more`, page: { id: parent, way: way === 'up' ? -1 : 1 } });
  if (W.above) more('up', W.above);
  for (const n of W.shown) {
    const p = { x, y, r: n.kind === 'domain' ? 7 : 5.5 };
    const it = n.kind === 'step' ? siteItem(n, p.r) : n.kind === 'folder' ? { id: n.id, r: p.r, color: '#aac5d7', label: n.name, folder: n, kind: 'folder' } : itemFromNode(n, p, null);
    const open1 = n.id === open;
    Object.assign(it, { label: trunc(it.label, COLUMN.label), cls: open1 ? 'open' : '', count: columnCount(R.columns.T, n) });
    if (n.kind !== 'folder' && n.kind !== 'step') R.visById.set(n.id, n);
    if (from) drawColumnLine(R, parent, n.id, from, p, open1);
    row(it);
  }
  if (W.below) more('down', W.below);
}
/** From the end of the open row to each of the rows it leads to. */
function drawColumnLine(R, s, t, a, b, open) {
  const x0 = a.x + COLUMN.end - 12, x1 = b.x - b.r - 2, mid = (x0 + x1) / 2;
  const el = sv('path', { class: 'edge tree' + (open ? ' open' : ''), d: `M${x0},${a.y} C${mid},${a.y} ${mid},${b.y} ${x1},${b.y}`, stroke: '#a9cbe2', 'stroke-width': 1.1, 'stroke-opacity': 0.45 });
  L_EDGES.append(el);
  R.edges.push({ el, s, t, type: 'tree', tree: true });
}
/** Whether the window or a panel changed so much that other columns or rows fit. */
function columnsOutgrown() {
  const C = RENDER.columns, room = columnRoom(C.count);
  return C.count > 0 && (C.rows !== room.rows || C.fit !== room.fit);
}
/** The way to where the reader is, each part a button. */
function drawColumnPath(R) {
  const bar = clear($('crumbs')), C = R.columns;
  $('app').classList.toggle('columns', !!C);
  bar.classList.toggle('hidden', !C);
  if (!C) return;
  const go = (id) => { columnState().open = id; if (id === C.T.root) columnState().tops.clear(); STATE.selected = []; STATE.focus = null; render(); };
  [C.T.root, ...C.path].forEach((id, i, all) => {
    if (i) bar.append(h('span', { text: '›', 'aria-hidden': 'true' }));
    const name = displayName(C.T.nodes.get(id));
    bar.append(h('button', { type: 'button', text: trunc(name, 32), title: name, 'aria-current': i === all.length - 1 ? 'true' : null, onclick: () => go(id) }));
  });
}

// ---------------------------------------------------------------- using it
function scrollColumn(id, rows) {
  const S = columnState();
  S.tops.set(id, Math.max(0, (S.tops.get(id) || 0) + rows));
  if (S.tops.get(id) === 1 && rows < 0) S.tops.set(id, 0);
  render({ fit: false });
}
/** The wheel scrolls a long list under the pointer. Over anything else, or with Ctrl, it zooms as usual. */
function wheelOverColumn(ev) {
  if (!RENDER.columns || ev.ctrlKey) return false;
  const x = (ev.clientX - CAM.x) / CAM.k, list = RENDER.columns.lists.find((l) => x >= l.x && x < l.x + COLUMN.width);
  if (!list || list.length <= list.page) return false;
  scrollColumn(list.id, Math.sign(ev.deltaY) * 3);
  return true;
}
/** Opens a row. Files and what is in them are also explained; a part that is already open is explained on a second click. */
function openRow(it, explain) {
  const n = it.node, S = columnState(), path = RENDER.columns.path;
  const again = path[path.length - 1] === it.id;
  if (it.folder && again && explain) S.open = RENDER.columns.T.parent.get(it.id);
  else S.open = it.id;
  STATE.selected = n ? [n.id] : [];
  STATE.focus = n ? n.id : null;
  const inspecting = $('inspector').classList.contains('open');
  render();
  if (!n) closeInspector();
  else if (inspecting || (explain && (again || (RENDER.columns.T.site ? !RENDER.columns.T.kids.has(it.id) : n.kind === 'file' || n.kind === 'symbol' || n.kind === 'external')))) openInspector(n.id);
}
/** Returns false for clicks that mean the same here as in every view. */
function columnClick(it, ev) {
  if (it.page) { scrollColumn(it.page.id, it.page.way * Math.max(1, RENDER.columns.lists.find((l) => l.id === it.page.id).page - 1)); return true; }
  if (it.node && (ev.shiftKey || ev.ctrlKey || ev.metaKey)) return false;
  openRow(it, true);
  return true;
}
/** Up and down go through a list, right goes in, left goes back out. */
function columnKey(key) {
  const { T, path } = RENDER.columns, here = path[path.length - 1], S = columnState();
  const list = T.kids.get(path.length > 1 ? path[path.length - 2] : T.root) || [], at = list.findIndex((n) => n.id === here);
  const to = key === 'ArrowUp' ? list[Math.max(0, at - 1)] : key === 'ArrowDown' ? list[Math.min(list.length - 1, at + 1)] : key === 'ArrowRight' ? (T.kids.get(here) || [])[0] : path.length > 1 ? T.nodes.get(path[path.length - 2]) : null;
  if (!to) return;
  S.follow = true;
  openRow(to.kind === 'step' ? siteItem(to, 5) : to.kind === 'folder' ? { id: to.id, folder: to } : { id: to.id, node: to }, false);
}
