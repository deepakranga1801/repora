/* RepoTopology viewer — Changes: two scans compared, on the chart and in the panel beside it. */

const CHANGE_WORDS = ['added', 'modified', 'removed'];
/** The comparison being shown: both scans, their difference, and the state and number of changed files of every part. */
let CHANGE = null;

// ---------------------------------------------------------------- the comparison
const sameFiles = (a, b) => { const x = Object.keys(a.files), y = b.files; return x.length === Object.keys(y).length && x.every((p) => y[p] && y[p][0] === a.files[p][0]); };
/** The last scan and the latest one before it with other code: scans of the same code have nothing to compare. */
function latestChange() {
  const scans = CUR.snapshots, b = scans.length - 1;
  for (let a = b - 1; a >= 0; a--) if (!sameFiles(scans[a], scans[b])) return { a, b };
  return { a: Math.max(0, b - 1), b };
}
function compareScans(a, b, focus) {
  STATE.change = { a, b };
  computeChange();
  const S = changeState();
  S.shown.clear(); S.open.clear();
  if (STATE.panel === 'changes') drawChanges(focus);
  render({ fit: false });
}
function computeChange() {
  const scans = CUR.snapshots, pick = (i) => scans[clamp(i, 0, scans.length - 1)];
  const a = pick(STATE.change.a), b = pick(STATE.change.b);
  CHANGE = { a, b, diff: diffSnapshots(a, b), functions: functionChanges(a, b), agg: new Map(), counts: new Map(), ghosts: new Map(), places: new Map() };
  const mark = (id, st) => { CHANGE.counts.set(id, (CHANGE.counts.get(id) || 0) + 1); CHANGE.agg.set(id, (CHANGE.agg.get(id) || st) === st ? st : 'modified'); };
  for (const [p, st] of CHANGE.diff.status) {
    if (st === 'unchanged') continue;
    const file = CUR.byId.get('file:' + p), place = file ? file.id : homeOfRemoved(p);
    if (!place) continue;
    CHANGE.places.set(p, place);
    if (!file) addToList(CHANGE.ghosts, place, ghostOf(p, place, (a.files[p] || b.files[p])[1]));
    for (const id of file ? ancestors(place) : [place, ...ancestors(place)]) mark(id, st === 'added' ? 'added' : 'modified');
  }
  for (const [id, st] of CHANGE.agg) if (st === 'added' && CHANGE.counts.get(id) < ((CUR.byId.get(id).metrics || ZERO_METRICS).files || 0)) CHANGE.agg.set(id, 'modified');
}
/** A file that is gone, drawn where it was. */
const ghostOf = (path, parent, loc) => ({ id: 'ghost:' + path, kind: 'file', type: 'removed', name: path.split('/').pop(), path, parent, ghost: true, metrics: { ...ZERO_METRICS, loc } });
/** What happened to the functions, by what the scans recorded of each: signature, length and complexity. */
function functionChanges(a, b) {
  const collect = (symbols) => { const m = new Map(); for (const k of Object.keys(symbols || {})) addToList(m, symbolName(k), symbols[k][0]); return m; };
  const before = collect(a.symbols), after = collect(b.symbols), states = new Map(), byFile = new Map();
  const mark = (name, st) => {
    const path = pathOfSymbol(name);
    states.set(name, st);
    if (!byFile.has(path)) byFile.set(path, { added: 0, modified: 0, removed: 0 });
    byFile.get(path)[st]++;
  };
  for (const [name, now] of after) { const was = before.get(name); if (!was) mark(name, 'added'); else if (was.join() !== now.join()) mark(name, 'modified'); }
  for (const name of before.keys()) if (!after.has(name)) mark(name, 'removed');
  return { states, byFile };
}
const pathOfSymbol = (name) => name.split('#')[0];
/** Where a file that is gone is shown: in the part that holds its folder, or the nearest folder above that is still there. */
function homeOfRemoved(path) {
  if (!CUR.modulesByFolder) {
    CUR.modulesByFolder = new Map();
    for (const n of CUR.byId.values()) if (n.kind === 'module') addToList(CUR.modulesByFolder, n.id.replace(/^module:[^:]*:/, ''), n);
  }
  const ending = (p) => p.split('.').pop(), alike = (m) => (CUR.kids.get(m.id) || []).filter((k) => k.path && ending(k.path) === ending(path)).length;
  for (let dir = path; dir;) {
    dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    const homes = CUR.modulesByFolder.get(dir);
    if (homes) return homes.reduce((best, m) => (alike(m) > alike(best) ? m : best)).id; // a folder can be split over several domains
  }
  return null;
}
function changeStatusOf(n) {
  if (!CHANGE) return 'unchanged';
  if (n.ghost) return 'removed';
  if (n.kind === 'file') return CHANGE.diff.status.get(n.path) || 'unchanged';
  if (n.kind !== 'symbol' || !n.path) return CHANGE.agg.get(n.id) || 'unchanged';
  const file = CHANGE.diff.status.get(n.path);
  return file === 'modified' ? CHANGE.functions.states.get(symbolName(n.id.replace(/^sym:/, ''))) || 'unchanged' : file || 'unchanged';
}

// ---------------------------------------------------------------- on the chart
const anyChange = () => !!CHANGE && CHANGE.counts.size > 0;
/** Whether unchanged code is left out. When nothing changed at all, the whole project stays. */
const onlyChanges = () => STATE.view === 'change' && STATE.changeOnly && anyChange();
const ghostsIn = (n) => (STATE.view === 'change' && CHANGE && CHANGE.ghosts.get(n.id)) || [];
/** The parts with the most changed files first, then the changed files that the most other code uses. */
function changeRank(n) {
  return changeStatusOf(n) === 'unchanged' ? 0 : -((CHANGE.counts.get(n.id) || 1) * 1e4 + ((n.metrics || ZERO_METRICS).fanIn || 0));
}
function changeBadge(n) {
  const count = CHANGE.counts.get(n.id);
  return count && n.kind !== 'project' ? { badge: fmt(count), badgeColor: itemColor(n, 'change') } : {};
}
function changeTip(n) {
  const status = changeStatusOf(n), count = CHANGE.counts.get(n.id);
  if (status === 'unchanged') return 'Unchanged';
  return count ? `${plural(count, 'changed file')} inside` : n.kind === 'file' ? fileFacts(n.path) : capital(status);
}
/** How much the chart shows: what changed, or that among everything else. */
function changeControl() {
  const s = h('select', { 'aria-label': 'How much to draw', onchange: (e) => { STATE.changeOnly = e.target.value === 'changed'; STATE.dialAll = e.target.value === 'all'; render(); } },
    h('option', { value: 'changed', text: 'Only changes' }), h('option', { value: 'fit', text: 'What fits' }), h('option', { value: 'all', text: 'Everything' }));
  s.value = STATE.changeOnly ? 'changed' : STATE.dialAll ? 'all' : 'fit';
  return s;
}

// ---------------------------------------------------------------- panel
function changeState() {
  return CUR.changeState || (CUR.changeState = { status: '', query: '', open: new Set(), shown: new Map(), scope: null, centre: null, hold: false });
}
function panelChanges(body) {
  if (!CHANGE) computeChange();
  openOnPart(changeState(), 'change');
  body.append(h('div', { id: 'change-parts' }));
  drawChanges(null, body.firstChild);
}
function refreshChanges() { if (followPart(changeState(), 'change')) drawChanges(); }
function drawChanges(focus, host = $('change-parts')) {
  if (!host) return;
  const inScope = scopeTest(changeState().scope), here = (path) => inScope(placeOf(path));
  const files = CHANGE_WORDS.flatMap((status) => CHANGE.diff[status].filter(here).map((path) => ({ path, status })));
  redrawKept(host, [scanMenus(), changeHead(files), ...cyclesSection(here), ...(files.length ? [...checkFirst(files), ...changedFiles(files)] : []), ...changeFolds(here), ...scanHistory()], focus);
}
const placeOf = (path) => CHANGE.places.get(path) || 'file:' + path;
function goToFile(path) {
  if (CUR.byId.has('file:' + path)) goFromPanel(changeState(), 'file:' + path); else toast('File no longer exists in the current scan');
}
function scanMenus() {
  const menu = (label, key) => {
    const s = h('select', { class: 'text-input', 'data-key': key, onchange: (e) => { const to = { ...STATE.change, [key]: +e.target.value }; compareScans(to.a, to.b, key); } },
      ...CUR.snapshots.map((scan, i) => h('option', { value: i, text: `${fmtDate(scan.createdAt)}${scan.id === CUR.currentSnapshotId ? ' (current)' : ''}` })));
    s.value = String(STATE.change[key]);
    return h('label', { class: 'field' }, label, s);
  };
  return h('div', null, menu('From', 'a'), menu('To', 'b'));
}
const signed = (n) => (n > 0 ? '+' : '') + fmt(n);
function changeHead(files) {
  const S = changeState(), part = S.scope !== CUR.root.id ? CUR.byId.get(S.scope) : null, more = [];
  if (files.length) {
    const { a, b, diff } = CHANGE, lines = part ? files.reduce((sum, f) => sum + lineChange(f.path), 0) : diff.locDelta;
    const score = a.score === b.score ? `Health stays at ${fmt(b.score)}.` : `Health ${fmt(a.score)} → ${fmt(b.score)} (${signed(diff.scoreDelta)}).`;
    more.push(h('div', { class: 'sevs' }, ...statusMarks(files)), h('div', { class: 'muted', text: `${lines ? `${signed(lines)} lines in total` : 'As many lines as before'}. ${part ? '' : score}` }));
  } else if (!part) more.push(h('div', { class: 'muted', text: nothingChanged() }));
  if (part) more.push(h('button', { class: 'btn small', type: 'button', text: 'Whole project', onclick: () => { S.scope = CUR.root.id; S.shown.clear(); drawChanges(); } }));
  return h('div', { class: 'change-head' }, h('div', { class: 'verdict', text: `${files.length ? `${plural(files.length, 'file')} changed` : 'Nothing changed'}${part ? ` in ${displayName(part)}` : ''}` }), ...more);
}
function nothingChanged() {
  if (CUR.snapshots.length < 2) return 'There is only one scan so far. Change some code and scan again, or load an older scan below, to see what is different.';
  return CUR.snapshots.every((s) => sameFiles(s, CUR.snapshots[0])) ? `All ${CUR.snapshots.length} scans hold the same code. Change some code and scan again to see what is different.` : 'Both scans hold the same code. Choose other scans above or below.';
}
const countOf = (files, status) => files.filter((f) => f.status === status).length;
const statusMarks = (files) => CHANGE_WORDS.filter((st) => countOf(files, st)).map((st) => h('span', { style: `color:${CHANGE_COLORS[st]}`, text: `${fmt(countOf(files, st))} ${st}` }));

// ---------------------------------------------------------------- what to look at
const circleText = (c) => c.split(' | ').join(' ↔ ');
function cyclesSection(here) {
  const list = CHANGE.diff.cyclesIntroduced.filter((c) => c.split(' | ').some(here));
  if (!list.length) return [];
  const box = h('div');
  listSome(box, list, (c) => h('div', { class: 'issue high', onclick: () => goToFile(c.split(' | ')[0]) }, h('div', { class: 'm', text: circleText(c) })), 'cycles', 5, changeState().shown);
  return [h('div', { class: 'group-title', text: 'New circles' }), h('div', { class: 'hint', text: 'These files now need each other.' }), box];
}
/** Changed files that other code relies on: a mistake there is felt elsewhere. */
function checkFirst(files) {
  const used = files.filter((f) => f.status === 'modified').map((f) => CUR.byId.get('file:' + f.path)).filter((n) => n && n.metrics.fanIn > 0).sort((a, b) => b.metrics.fanIn - a.metrics.fanIn);
  if (!used.length || files.length < 8) return [];
  const list = h('div', { id: 'check-first' }), shown = changeState().shown, reached = analyzeImpact(CUR.G, used.map((n) => n.id)).files.filter((f) => !CHANGE.places.has(f.path));
  listSome(list, used, (n) => changeRow(n.path, 'modified', `Used by ${fmt(n.metrics.fanIn)}. ${fileFacts(n.path)}`), 'first', 5, shown);
  const parts = [h('div', { class: 'group-title', text: 'Check first' }), h('div', { class: 'hint', text: 'Changed files that the most other code uses.' }), list];
  if (reached.length) parts.push(fold(`Unchanged files they can affect (${fmt(reached.length)})`, (box) => listSome(box, reached, (f) => changeRow(f.path, 'unchanged', `${plural(f.distance, 'step')} away, ${f.certainty}`), 'reached', 15, shown)));
  return parts;
}

// ---------------------------------------------------------------- changed files
const linesOf = (scan, path) => (scan.files[path] || [0, 0])[1] || 0;
const lineChange = (path) => linesOf(CHANGE.b, path) - linesOf(CHANGE.a, path);
/** What the two scans say about a changed file, in a few words. */
function fileFacts(path) {
  const a = CHANGE.a.files[path], b = CHANGE.b.files[path];
  if (!a || !b) return a ? `Removed, had ${plural(a[1], 'line')}` : `New, ${plural(b[1], 'line')}`;
  const lines = b[1] - a[1], F = CHANGE.functions.byFile.get(path) || {}, facts = [lines ? `${signed(lines)} ${Math.abs(lines) === 1 ? 'line' : 'lines'}` : 'Same length'];
  if (a[2] !== b[2]) facts.push(`complexity ${fmt(a[2])} → ${fmt(b[2])}`);
  const functions = [[F.added, 'new'], [F.modified, 'changed'], [F.removed, 'gone']].filter(([n]) => n).map(([n, word]) => `${fmt(n)} ${word}`);
  if (functions.length) facts.push(`functions: ${functions.join(', ')}`);
  return facts.join('; ');
}
function changeRow(path, status, facts) {
  return h('div', { class: 'list-item change-row', title: path, onclick: () => goToFile(path) },
    h('div', { class: 'lt' }, h('span', { class: 'swatch', style: `margin-right:8px;background:${CHANGE_COLORS[status]}` }), path.split('/').pop()),
    h('div', { class: 'ls', text: facts }));
}
function changedFiles(files) {
  const S = changeState(), list = h('div', { id: 'changed-files' }), draw = () => drawChangedFiles(clear(list), files);
  draw();
  return [h('div', { class: 'group-title', text: 'Changed files' }),
    listMenu(S, 'Kind of change', 'status', [['', `All changes (${fmt(files.length)})`], ...CHANGE_WORDS.map((st) => [st, `${capital(st)} (${fmt(countOf(files, st))})`])], draw),
    listSearch(S, 'Find in the changed files', 'Find a file', draw), list];
}
/** The changed files by the part they are in, the part with the most first. */
function drawChangedFiles(host, files) {
  const S = changeState(), has = hasWords(S.query), found = files.filter((f) => (!S.status || f.status === S.status) && has(f.path)), parts = new Map();
  if (!found.length) { host.append(h('div', { class: 'empty', text: 'No changed files in this selection.' })); return; }
  for (const f of found) addToList(parts, partWithin(placeOf(f.path), S.scope), f);
  const size = (f) => Math.abs(lineChange(f.path));
  const fill = (id, list) => (box) => {
    if (id !== S.scope) box.append(h('button', { class: 'btn small', type: 'button', text: 'Go inside', onclick: () => enterPart(id) }));
    listSome(box, [...list].sort((a, b) => size(b) - size(a) || a.path.localeCompare(b.path)), (f) => changeRow(f.path, f.status, fileFacts(f.path)), 'part:' + id, 15, S.shown);
  };
  const groups = [...parts].sort((a, b) => b[1].length - a[1].length), opened = found.length <= 12 || groups.length === 1;
  if (groups.length === 1 && groups[0][0] === S.scope) { fill(...groups[0])(host); return; }
  listSome(host, groups, ([id, list]) => listGroup(S, { name: id, label: id === S.scope ? 'Elsewhere' : displayName(CUR.byId.get(id)), count: list.length, marks: statusMarks(list), opened }, fill(id, list)), 'groups', 20, S.shown);
}
/** The part directly inside `scope` that holds a file, or `scope` itself when nothing lies between. */
function partWithin(place, scope) {
  const way = (CUR.byId.has(place) ? [place, ...ancestors(place)] : []).filter((id) => CUR.byId.get(id).kind !== 'file'), at = way.indexOf(scope);
  return at > 0 ? way[at - 1] : scope;
}

// ---------------------------------------------------------------- in detail
function changeFolds(here) {
  const D = CHANGE.diff, inside = (names) => names.filter((name) => here(pathOfSymbol(name))), load = new Map(D.complexity.map((c) => [c.symbol, c]));
  const complexity = (worse) => inside(D.complexity.filter((c) => c.to > c.from === worse).map((c) => c.symbol)), links = (list) => list.filter((d) => d.split('->').some(here));
  const fromTo = (name) => functionRow(name, `${fmt(load.get(name).from)} → ${fmt(load.get(name).to)}, `), plain = (name) => functionRow(name, '');
  const folds = [
    ['More complex functions', complexity(true), fromTo], ['Simpler functions', complexity(false), fromTo],
    ['New functions', inside(D.fnAdded), plain], ['Functions that are gone', inside(D.fnRemoved), plain],
    ['New links between files', links(D.depsAdded), linkRow], ['Links that are gone', links(D.depsRemoved), linkRow],
    ['Circles that are gone', D.cyclesResolved.filter((c) => c.split(' | ').some(here)), (c) => h('div', { class: 'list-item' }, h('div', { class: 'lt', text: circleText(c) }))],
  ].filter(([, list]) => list.length).map(([title, list, row]) => fold(`${title} (${fmt(list.length)})`, (box) => listSome(box, list, row, title, 15, changeState().shown)));
  return folds.length ? [h('div', { class: 'group-title', text: 'In detail' }), ...folds] : [];
}
function functionRow(name, facts) {
  return h('div', { class: 'list-item', title: name, onclick: () => goToFunction(name) }, h('div', { class: 'lt', text: name.slice(name.indexOf('#') + 1) }), h('div', { class: 'ls', text: facts + pathOfSymbol(name) }));
}
function linkRow(link) {
  const ends = link.split('->');
  return h('div', { class: 'list-item', title: ends.join(' → '), onclick: () => goToFile(ends[0]) }, h('div', { class: 'lt', text: ends.map((p) => p.split('/').pop()).join(' → ') }), h('div', { class: 'ls', text: ends[0] }));
}
function goToFunction(name) {
  if (!CUR.symbolIds) CUR.symbolIds = new Map(CUR.G.nodes.filter((n) => n.kind === 'symbol').map((n) => [symbolName(n.id.replace(/^sym:/, '')), n.id]));
  const id = CUR.symbolIds.get(name);
  if (id) goFromPanel(changeState(), id); else toast('This function no longer exists in the current scan');
}

// ---------------------------------------------------------------- the scans
/** Every scan with what it changed, the newest first. Scans of the same code are taken together. */
function scanHistory() {
  const scans = CUR.snapshots, rows = [], list = h('div', { id: 'scan-history' });
  let same = 0;
  const flush = () => { if (same) rows.push(h('div', { class: 'empty', text: `${plural(same, 'scan')} without changes` })); same = 0; };
  for (let i = scans.length - 1; i > 0; i--) {
    if (sameFiles(scans[i - 1], scans[i])) same++;
    else { flush(); rows.push(scanRow(i)); }
  }
  flush();
  listSome(list, rows, (r) => r, 'scans', 10, changeState().shown);
  return [h('div', { class: 'group-title' }, 'Scans', h('span', { text: 'what each one changed' })), list,
    h('button', { class: 'btn small', type: 'button', text: 'Load another scan…', title: 'Choose an exported graph JSON of this project', onclick: () => $('file-input').click() })];
}
function scanRow(i) {
  const was = CUR.snapshots[i - 1], now = CUR.snapshots[i], key = 'scan:' + i, active = STATE.change.a === i - 1 && STATE.change.b === i;
  const count = [...fileStatuses(was.files, now.files).values()].filter((st) => st !== 'unchanged').length, score = Math.round((now.score - was.score) * 10) / 10;
  return h('div', { class: `list-item${active ? ' active' : ''}`, 'data-key': key, 'aria-current': active ? 'true' : null, onclick: () => compareScans(i - 1, i, key) },
    h('div', { class: 'lt', text: fmtDate(now.createdAt) }), h('div', { class: 'ls', text: `${plural(count, 'file')} changed${score ? `, health ${signed(score)}` : ''}` }));
}
