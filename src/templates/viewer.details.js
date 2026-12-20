/* Repora viewer — the details of what is selected: actions, and a tab each for facts, links, impact, code and health. */

// ---------------------------------------------------------------- inspector
const INSP_TABS = [['overview', 'Overview'], ['metrics', 'Metrics'], ['relations', 'Links'], ['impact', 'Impact'], ['intel', 'Code'], ['health', 'Health']];
/** The tab that is open: what is unfolded in its lists, how many rows are shown, and what the reader is looking for in it. */
let INSP = { open: new Set(), shown: new Map(), find: '', rows: 0 };
/** From this many rows on, a tab has a field to find one. */
const FINDABLE = 25;

// ---------------------------------------------------------------- the way back
/** What was open before, the last one at the end. */
const seenNodes = () => (CUR.visited ||= []);
function rememberNode(id) {
  const seen = seenNodes();
  if (seen.at(-1) !== id) seen.push(id);
  if (seen.length > 60) seen.shift();
}
function recentlySeen(most) {
  const now = STATE.selected.length === 1 ? STATE.selected[0] : null;
  return [...new Set([...seenNodes()].reverse())].filter((id) => id !== now && CUR.byId.has(id)).slice(0, most);
}
/** The node to go back to. What is gone from the project is forgotten. */
function nodeBefore() {
  const seen = seenNodes(), at = seen.findLastIndex((id, i) => i < seen.length - 1 && CUR.byId.has(id));
  return at < 0 ? null : { at, node: CUR.byId.get(seen[at]) };
}
function goBack() {
  const before = nodeBefore();
  if (!before) return;
  CUR.visited = seenNodes().slice(0, before.at);
  navigateTo(before.node.id);
}

// ---------------------------------------------------------------- the panel
function closeInspector() {
  if ($('app').classList.contains('insp-open')) refitSoon();
  $('inspector').classList.remove('open'); $('inspector').setAttribute('aria-hidden', 'true'); $('app').classList.remove('insp-open');
}
function openInspector(id) {
  const n = CUR.byId.get(id);
  if (!n) return;
  const insp = $('inspector');
  if (!insp.classList.contains('open')) refitSoon();
  insp.classList.add('open'); insp.setAttribute('aria-hidden', 'false'); $('app').classList.add('insp-open');
  const back = clear($('insp-back'));
  if (STATE.selected.length > 1) return renderMulti();
  rememberNode(id);
  const before = nodeBefore();
  if (before) back.append(h('button', { type: 'button', title: 'Back to what was open before (B)', text: `‹ ${displayName(before.node)}`, onclick: goBack }));
  clear($('insp-kind')).append(h('span', { class: 'swatch', style: `background:${nodeColor(n)}` }), kindLabel(n));
  $('insp-name').textContent = displayName(n);
  const p = clear($('insp-path'));
  const crumbs = pathOf(id);
  crumbs.forEach((c, i) => { if (i) p.append(' › '); p.append(h('button', { text: displayName(c), onclick: () => navigateTo(c.id) })); });
  if (n.path) p.append(h('div', { text: `${n.path}${n.line ? ':' + n.line + (n.endLine && n.endLine !== n.line ? '–' + n.endLine : '') : ''}` }));
  const acts = clear($('insp-actions'));
  const root = CUR.G.project.root;
  const btn = (label, fn, title, disabled) => h('button', { class: 'btn', text: label, title: title || label, disabled: !!disabled, onclick: fn });
  const more = h('div', { class: `more-acts${STATE.moreActs ? '' : ' hidden'}` });
  acts.append(...[
    n.virtual || n.kind === 'external' || n.kind === 'project' ? null : h('button', { class: 'btn primary', type: 'button', text: 'Plan a change', title: 'See what changing this would lead to', onclick: () => openPlan(id) }),
    hasCode(n) ? h('button', { class: 'btn', type: 'button', text: 'See the code', title: 'The code, between what uses it and what it uses (C)', onclick: () => openCode(id) }) : null,
    INSIDE_VIEWS.has(STATE.view) && (CUR.kids.get(id) || []).length && n.kind !== 'project' && dialCentre() !== n ? btn('Look inside', () => enterPart(id), 'Put this part in the middle of the chart') : null,
    btn('Dependencies', () => { CUR.depTrail = []; STATE.depFocus = id; STATE.depLevel = n.kind === 'domain' ? 'domain' : n.kind === 'module' || n.kind === 'project' ? 'module' : 'file'; if (n.kind === 'project') STATE.depFocus = null; setView('deps'); }),
    n.kind === 'domain' && !n.virtual && id !== EXTERNAL_DOMAIN ? btn('Tour of this area', () => { STATE.panel = 'guide'; openGuide(id); }, 'What to read first in here') : null,
    h('button', { class: 'btn', type: 'button', text: 'More', 'aria-expanded': String(!!STATE.moreActs), onclick: (e) => { STATE.moreActs = !STATE.moreActs; more.classList.toggle('hidden', !STATE.moreActs); e.currentTarget.setAttribute('aria-expanded', String(STATE.moreActs)); } }),
    more].filter(Boolean));
  more.append(
    btn('Copy link', copyLink, 'A link that opens this page here, for anyone who can open this file'),
    btn('Copy path', () => copyText(n.path || crumbs.map(displayName).join(' / '), 'path')),
    btn('Copy symbol', () => copyText(n.kind === 'symbol' ? n.id.replace(/^(sym|route|model):[^#]*#/, '') : n.name, 'symbol')),
    btn('Open source', () => openSource(n), root ? 'Open in VS Code' : 'Re-run with --absolute-paths to enable editor links', !(root && n.path)),
    btn('Isolate', () => { STATE.isolate = [id]; if (!['universe', 'orbital', 'hierarchy', 'health', 'change'].includes(STATE.view)) setView('universe'); else render(); }),
    btn('Trace execution', () => traceExecution(id)),
    btn('Compare with last scan', () => comparePrevious(id)));
  const tabs = clear($('insp-tabs'));
  for (const [t, label] of INSP_TABS) tabs.append(h('button', { class: STATE.inspTab === t ? 'active' : '', role: 'tab', text: label, onclick: () => { STATE.inspTab = t; openInspector(id); applyHighlight(); } }));
  drawTab(n);
}
/** Fills the open tab. Drawn again for the same node, it keeps the reader's place. */
function drawTab(n) {
  const body = $('insp-body'), same = INSP.id === n.id && INSP.tab === STATE.inspTab, at = same ? body.scrollTop : 0;
  if (!same) INSP = { id: n.id, tab: STATE.inspTab, open: new Set(), shown: new Map(), find: '', rows: 0 };
  const host = h('div', { class: 'insp-list' }), tab = { overview: inspOverview, metrics: inspMetrics, relations: inspRelations, impact: inspImpact, intel: inspIntel, health: inspHealth }[STATE.inspTab];
  const fill = () => {
    INSP.rows = INSP.hits = 0;
    tab(clear(host), n);
    if (INSP.find && !INSP.hits) host.append(h('div', { class: 'empty', text: 'Nothing in this tab has these words.' }));
  };
  fill();
  clear(body);
  if (INSP.rows > FINDABLE) body.append(h('input', { class: 'text-input', type: 'search', 'aria-label': 'Find in this tab', placeholder: `Find in ${fmt(INSP.rows)} rows`, value: INSP.find, oninput: (e) => { INSP.find = e.target.value.trim(); INSP.shown.clear(); fill(); } }));
  body.append(host);
  body.scrollTop = at;
}
/** A titled list of any length: by group when it is long, flat when the reader looks for something in it. */
function detailList(body, title, items, row, { text, groupOf, key = '' } = {}) {
  INSP.rows += items.length;
  const hits = INSP.find ? items.filter((x) => hasWords(INSP.find)(text(x))) : items;
  INSP.hits += hits.length;
  if (!hits.length) return;
  body.append(h('div', { class: 'sec' }, key ? h('span', { class: 'impact-key ' + key }) : null, `${title} (${fmt(hits.length)}${INSP.find ? ` of ${fmt(items.length)}` : ''})`));
  const box = h('div');
  body.append(box);
  if (INSP.find) listSome(box, hits, row, title, 15, INSP.shown); else listByGroup(INSP, box, hits, row, title, groupOf);
}
const nodeText = (id) => { const n = CUR.byId.get(id); return n ? `${displayName(n)} ${n.path || ''} ${n.type}` : id; };
function renderMulti() {
  const sel = STATE.selected.map((i) => CUR.byId.get(i)).filter(Boolean);
  $('insp-kind').textContent = 'Selection'; $('insp-name').textContent = `${sel.length} nodes selected`;
  clear($('insp-path')).append('Shift/Ctrl-click to add or remove nodes');
  const acts = clear($('insp-actions'));
  acts.append(h('button', { class: 'btn', text: 'Isolate selection', onclick: () => { STATE.isolate = STATE.selected.slice(); render(); } }), h('button', { class: 'btn', text: 'Clear selection', onclick: clearSelection }));
  clear($('insp-tabs'));
  const body = clear($('insp-body')), rows = h('div'), links = h('div'), between = linksBetween(sel);
  INSP = { open: new Set(), shown: new Map(), find: '', rows: 0 };
  listSome(rows, sel, (n) => h('div', { class: 'rel', onclick: () => navigateTo(n.id) }, h('span', { class: 't', text: n.kind }), h('span', { class: 'n', text: displayName(n) }), h('button', { class: 'btn small', type: 'button', text: 'Remove', onclick: (e) => { e.stopPropagation(); STATE.selected = STATE.selected.filter((x) => x !== n.id); applyHighlight(); if (STATE.selected.length) openInspector(STATE.selected[0]); else clearSelection(); } })), 'selected', 15, INSP.shown);
  listSome(links, between, ([a, b, e]) => h('div', { class: 'rel', onclick: () => navigateTo(e.target) }, h('span', { class: 't', text: e.type }), h('span', { class: 'n', text: `${displayName(a)} → ${displayName(b)}` }), h('span', { class: 'c ' + e.certainty, text: e.certainty })), 'between', 30, INSP.shown);
  body.append(rows, h('div', { class: 'sec', text: `Relationships between selected (${fmt(between.length)})` }), links);
  if (!between.length) body.append(h('div', { class: 'empty', text: 'No direct relationships between the selected nodes.' }));
}
/** Every link from inside one of the nodes to inside another. */
function linksBetween(sel) {
  const holders = new Map(), between = [], subs = sel.map((n) => [n, subtreeIds(n.id, Infinity)]);
  for (const [n, sub] of subs) for (const id of sub) addToList(holders, id, n);
  for (const [n, sub] of subs) for (const id of sub) for (const e of CUR.out.get(id) || []) {
    const to = (holders.get(e.target) || []).find((o) => o !== n);
    if (to) between.push([n, to, e]);
  }
  return between;
}
function openSource(n) {
  const root = CUR.G.project.root;
  if (!root || !n.path) return;
  const full = (root.replace(/\\/g, '/').replace(/\/$/, '') + '/' + n.path).replace(/^\/?/, '/').replace(/^\/([A-Za-z]:)/, '$1');
  const url = 'vscode://file/' + encodeURI(full).replace(/#/g, '%23') + (n.line ? ':' + n.line : '');
  const a = h('a', { href: url });
  document.body.append(a); a.click(); a.remove();
  toast('Opening in editor…');
}
function kv(pairs) {
  const dl = h('dl', { class: 'kv' });
  for (const [k, v] of pairs) if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) dl.append(h('dt', { text: k }), h('dd', null, v instanceof Node ? v : String(v)));
  return dl;
}
/** A titled part of the inspector. Adds nothing when there is nothing to show. */
function textSection(body, title, text, tag = 'div', cls = null) {
  if (text) body.append(h('div', { class: 'sec', text: title }), h(tag, cls ? { class: cls, text } : { text }));
}
function listSection(body, title, arr, row) {
  if (!arr || !arr.length) return;
  const box = h('div');
  body.append(h('div', { class: 'sec', text: title }), box);
  listSome(box, arr, row, title, 15, INSP.shown);
}
const joined = (list) => (list || []).join(', ');
const namesOf = (list) => (list || []).map((x) => x.name).join(', ');
function overviewFacts(n) {
  const m = n.meta || {};
  const dom = CUR.byId.get(ancestorOfKind(n.id, 'domain')), outside = n.kind === 'external' ? 'External Systems' : '';
  return [
    ['Kind', n.kind], ['Type', n.type], ['Domain', dom ? dom.name : outside], ['Language', n.language], ['Workspace', n.workspace],
    ['Location', n.path ? `${n.path}${n.line ? ':' + n.line : ''}` : ''], ['Side', m.side], ['Role confidence', m.roleConfidence != null ? Math.round(m.roleConfidence * 100) + '%' : ''],
    ['HTTP route', m.method && m.path ? `${m.method} ${m.path}` : ''], ['Framework', m.framework], ['Handler', m.handler], ['Page route', m.pagePath],
    ['ORM', m.orm], ['Children', (CUR.kids.get(n.id) || []).length || ''], ['Tags', joined(n.tags)],
  ];
}
function projectOverview(body, P) {
  body.append(h('div', { class: 'sec', text: 'Stack' }), h('div', { class: 'tagrow' }, ...(P.stack || []).map((s) => h('span', { class: 'tag', text: s }))));
  const B = P.boundaries;
  body.append(kv([
    ['Version', P.version], ['Package managers', joined(P.packageManagers)], ['API frameworks', joined(P.apiFrameworks)], ['Test frameworks', joined(P.testFrameworks)],
    ['Databases', namesOf(P.databases)], ['Infrastructure', namesOf(P.infrastructure)], ['Monorepo', P.isMonorepo ? `yes (${(P.workspaces || []).length} workspaces)` : 'no'],
    ['Boundaries', B ? `${B.client} client, ${B.server} server, ${B.shared} shared, ${B.infra} infrastructure` : ''],
  ]));
  listSection(body, 'Entry points', P.entryPoints, (e) => h('div', { class: 'rel', onclick: () => navigateTo('file:' + e.path) }, h('span', { class: 'n mono', text: e.path }), h('span', { class: 'c', text: e.evidence })));
  listSection(body, 'Environment files (key names only, values are never read)', P.envFiles, (e) => h('div', { class: 'mono muted', text: `${e.path}: ${e.keys.join(', ')}` }));
  listSection(body, 'Detected technologies', P.frameworks, (f) => h('div', { class: 'rel' }, h('span', { class: 't', text: f.category }), h('span', { class: 'n', text: f.name + (f.version ? ' ' + f.version : '') }), h('span', { class: 'c', text: f.evidence })));
}
function certaintyNote(id) {
  const count = { confirmed: 0, inferred: 0 };
  for (const e of [...(CUR.out.get(id) || []), ...(CUR.inn.get(id) || [])]) count[e.certainty] = (count[e.certainty] || 0) + 1;
  if (!(count.confirmed + count.inferred)) return '';
  return `${count.confirmed} confirmed and ${count.inferred} inferred direct relationships. Inferred links come from naming conventions or heuristics and are drawn dashed.`;
}
/** The files of a part that the most other code uses: the ones to know first. */
function keyFiles(n) {
  const files = [...subtreeIds(n.id, Infinity)].map((id) => CUR.byId.get(id)).filter((x) => x && x.kind === 'file'), used = files.filter((f) => f.metrics.fanIn > 0).sort((a, b) => b.metrics.fanIn - a.metrics.fanIn);
  if (files.length < 8 || used.length < 3) return null;
  return h('div', null, h('div', { class: 'sec', text: 'Files to know first' }), ...used.slice(0, 5).map((f) => h('div', { class: 'rel', title: f.path, onclick: () => navigateTo(f.id) }, h('span', { class: 'n', text: f.name }), h('span', { class: 'c', text: `used by ${fmt(f.metrics.fanIn)}` }))));
}
function inspOverview(body, n) {
  const evidence = n.meta && n.meta.evidence;
  const explained = explanationOf(n, n.kind === 'domain' || n.kind === 'module' ? keyFiles(n) : null);
  if (explained) body.append(explained, h('div', { class: 'sec', text: 'Facts' }));
  body.append(kv(overviewFacts(n)));
  if (n.kind === 'file') textSection(body, 'Why it counts as this kind of file', n.description);
  else if (n.kind === 'external') textSection(body, 'Description', n.description);
  textSection(body, 'Signature', n.signature, 'pre', 'sig');
  textSection(body, 'Evidence', evidence ? String(evidence) : '', 'div', 'mono muted');
  if (n.kind === 'project') projectOverview(body, CUR.G.project);
  const note = certaintyNote(n.id);
  if (note) body.append(h('div', { class: 'note', text: note }));
}
function inspMetrics(body, n) {
  const m = n.metrics || ZERO_METRICS;
  const tile = (v, l) => h('div', { class: 'metric' }, h('b', { text: fmt(v) }), h('span', { text: l }));
  const tiles = [[m.loc, 'lines'], [m.sloc, 'code lines'], [m.complexity, n.kind === 'symbol' ? 'cyclomatic' : 'max cyclomatic'], [m.cognitive, 'cognitive'], [m.fanIn, 'fan-in'], [m.fanOut, 'fan-out'], [m.transitive, 'transitive deps'], [m.functions, 'functions'], [m.classes, 'classes']];
  if (n.kind !== 'symbol') tiles.push([m.files, 'files'], [m.totalComplexity, 'total complexity'], [m.children, 'children']);
  if (m.size) tiles.push([Math.round(m.size / 1024), 'KiB']);
  body.append(h('div', { class: 'metric-grid' }, ...tiles.filter(([v]) => v != null).map(([v, l]) => tile(v, l))));
  const hs = CUR.hscore.get(n.id);
  if (n.health) body.append(h('div', { class: 'sec', text: 'Scores' }), kv([['Health', Math.round(n.health.score)], ['Complexity score', Math.round(n.health.complexityScore)], ['Coupling score', Math.round(n.health.couplingScore)]]));
  else if (hs != null) body.append(h('div', { class: 'sec', text: 'Scores' }), kv([['Health (LOC-weighted)', Math.round(hs)]]));
  body.append(h('div', { class: 'note', text: 'Cyclomatic complexity = decision points + 1; cognitive complexity adds nesting penalties. Fan-in/out count distinct internal dependents/dependencies; transitive = everything reachable. Container values are roll-ups of their files.' }));
}
function relRow(e, other, dir) {
  const on = CUR.byId.get(other);
  const label = on ? (on.kind === 'symbol' && on.path ? `${displayName(on)} in ${on.path.split('/').pop()}` : displayName(on)) : other;
  return [h('div', { class: 'rel', title: e.evidence, onclick: () => on && navigateTo(other) }, h('span', { class: 't', style: `color:${EDGE_COLORS[e.type] || '#aac5d7'}`, text: e.type }), h('span', { class: 'n', text: label }), h('span', { class: 'c ' + e.certainty, text: `${e.certainty} ${Math.round((e.confidence ?? 1) * 100)}%` })), h('div', { class: 'ev', text: e.evidence + (e.count > 1 ? ` (×${e.count})` : '') })];
}
const linkEnd = (e, dir) => (dir === 'in' ? e.source : e.target);
/** The links of a part with the outside, by the file or outside system at the other end, the closest ties first. */
function linkPartners(sub, dir) {
  const ix = graphIndex(CUR.G), side = dir === 'in' ? CUR.inn : CUR.out, partners = new Map();
  for (const id of sub) for (const e of side.get(id) || []) if (!sub.has(linkEnd(e, dir))) {
    const end = linkEnd(e, dir), owner = ownerOf(ix, end) || CUR.byId.get(end) || { id: end, name: end };
    addToList(partners, owner.id, e);
  }
  return [...partners].map(([id, links]) => ({ id, links })).sort((a, b) => b.links.length - a.links.length || a.id.localeCompare(b.id));
}
/** One partner: where a click leads to it, with its links one by one behind a button. */
function partnerRow(x, dir) {
  const n = CUR.byId.get(x.id), types = new Map(), key = `links:${dir}:${x.id}`;
  if (!n || x.links.length === 1) return h('div', { class: 'partner' }, ...relRow(x.links[0], linkEnd(x.links[0], dir), dir));
  for (const e of x.links) types.set(e.type, (types.get(e.type) || 0) + 1);
  const inside = h('div', { class: 'fold-in' }), count = h('button', { class: 'btn small', type: 'button', text: plural(x.links.length, 'link'), onclick: () => { if (INSP.open.has(key)) INSP.open.delete(key); else INSP.open.add(key); show(); } });
  const show = () => {
    const open = INSP.open.has(key);
    count.setAttribute('aria-expanded', String(open)); inside.classList.toggle('hidden', !open);
    if (open && !inside.firstChild) listSome(inside, x.links, (e) => h('div', null, ...relRow(e, linkEnd(e, dir), dir)), key, 15, INSP.shown);
  };
  show();
  return h('div', { class: 'partner' }, h('div', { class: 'partner-head' }, h('div', { class: 'rel', title: n.path || n.name, onclick: () => navigateTo(x.id) }, h('span', { class: 'n', text: displayName(n) })), count),
    h('div', { class: 'ev', text: `${[...types].sort((a, b) => b[1] - a[1]).map(([t, c]) => (c > 1 ? `${t} ×${c}` : t)).join(', ')}${n.path && n.path.includes('/') ? ` in ${n.path.slice(0, n.path.lastIndexOf('/'))}` : ''}` }), inside);
}
function inspRelations(body, n) {
  if (n.kind === 'project') { body.append(h('div', { class: 'empty', text: 'Select an area, file or function to see what it is linked to.' })); return; }
  const sub = subtreeIds(n.id, Infinity);
  for (const [title, dir] of [['Uses', 'out'], ['Used by', 'in']]) {
    const partners = linkPartners(sub, dir);
    if (partners.length) detailList(body, title, partners, (x) => partnerRow(x, dir), { text: (x) => `${nodeText(x.id)} ${x.links.map((e) => `${e.type} ${nodeText(linkEnd(e, dir))}`).join(' ')}` });
    else if (!INSP.find) body.append(h('div', { class: 'sec', text: `${title} (0)` }), h('div', { class: 'empty', text: 'None found.' }));
  }
}
const IMPACTS = new WeakMap();
/** What may break when a node changes. Cached, because every redraw asks again for the highlight. */
function impactOf(id) {
  if (!IMPACTS.has(CUR.G)) IMPACTS.set(CUR.G, new Map());
  const known = IMPACTS.get(CUR.G);
  if (!known.has(id)) {
    const inside = id === EXTERNAL_DOMAIN ? (CUR.kids.get(id) || []).map((k) => k.id) : [id];
    known.set(id, analyzeImpact(CUR.G, inside));
  }
  return known.get(id);
}
/** The outcome of a change in one line, for the code by the given name. */
function impactSays({ affected, summary: s }, name) {
  const reach = [plural(s.files, 'other file'), s.routes && plural(s.routes, 'route'), s.pages && plural(s.pages, 'page')].filter(Boolean);
  return affected.length ? `Changing ${name} may affect ${reach.join(', ')}` : `Nothing found that depends on ${name}`;
}
function inspImpact(body, n) {
  if (n.kind === 'project') { body.append(h('div', { class: 'empty', text: 'Select a domain, file or function to see what depends on it.' })); return; }
  const r = impactOf(n.id);
  body.append(h('div', { class: 'verdict', text: impactSays(r, 'this') }));
  const list = (title, arr, row, key) => detailList(body, title, arr, (x) => h('div', null, ...row(x)), { key, text: (x) => `${nodeText(x.id)} ${x.name || ''} ${x.path || ''} ${x.certainty || ''} ${x.via ? x.via.type : ''}` });
  const line = (id, type, name, certainty, why) => [
    h('div', { class: 'rel', title: why || name, onclick: () => navigateTo(id) }, h('span', { class: 't', text: type }), h('span', { class: 'n', text: name }), h('span', { class: 'c ' + certainty, text: certainty })),
    why ? h('div', { class: 'ev', text: why }) : null].filter(Boolean);
  const label = (a) => (a.kind === 'symbol' && a.path ? `${displayName(CUR.byId.get(a.id))} in ${a.path.split('/').pop()}` : a.path || a.name);
  list('Uses it directly', r.affected.filter((a) => a.distance === 1), (a) => line(a.id, a.via.type, label(a), a.certainty, a.via.evidence), 'near');
  list('Reached through those', r.files.filter((f) => f.distance > 1), (f) => line(f.id, `${f.distance} hops`, f.path, f.certainty), 'far');
  list('Routes', r.routes, (x) => line(x.id, 'route', x.name, x.certainty));
  list('Pages', r.pages, (x) => line(x.id, 'page', x.route || x.path, x.certainty));
  list('Tests to run', r.tests, (t) => line(t.id, 'test', t.path, t.certainty, t.reason));
  list('Check by hand', r.unresolvedImporters, (f) => line(f.id, 'imports', f.path, 'inferred', 'Imports this file, but how it uses it is unclear'));
  body.append(h('div', { class: 'note', text: r.note }));
}
/** What the code inside a node handles, reads, shows and calls. */
function usageOf(id, sub) {
  const routes = new Set(), models = new Set(), views = new Set(), http = [], flows = new Set();
  const collect = { 'uses-model': (e) => models.add(e.target), 'renders-view': (e) => views.add(e.target), 'http-call': (e) => http.push(e) };
  for (const x of sub) {
    for (const e of CUR.inn.get(x) || []) if (e.type === 'routes-to') routes.add(e.source);
    for (const e of CUR.out.get(x) || []) if (Object.hasOwn(collect, e.type)) collect[e.type](e);
    const n = CUR.byId.get(x);
    if (n && n.type === 'route' && x !== id) routes.add(x);
    for (const f of CUR.flowsByNode.get(x) || []) flows.add(f);
  }
  return { routes: [...routes], models: [...models], views: [...views], http, flows: [...flows] };
}
function codeDetails(m) {
  return [['Async', m.async ? 'yes' : ''], ['Parameters', m.params], ['Decorators', joined(m.decorators)], ['Extends', joined(m.extends)], ['Injects', joined(m.injects)], ['Flags', joined(m.flags)], ['Hash', m.hash]];
}
function inspIntel(body, n) {
  const entry = !INSP.find && codeEntry(n);
  if (entry) body.append(entry);
  const m = n.meta || {};
  const list = (title, arr, row) => detailList(body, title, arr || [], row, { text: textOf, groupOf: () => '' });
  const textOf = (x) => (typeof x === 'string' ? nodeText(x) : x.title || nodeText(x.target || x.id));
  const nameOf = (id) => (CUR.byId.get(id) || {}).name || id;
  const nodeRow = (type) => (id) => h('div', { class: 'rel', onclick: () => navigateTo(id) }, h('span', { class: 't', text: type }), h('span', { class: 'n', text: nameOf(id) }));
  list('Exports', m.exports, (x) => h('div', { class: 'mono', text: String(x) }));
  list('Imports', m.imports, (x) => h('div', { class: 'mono muted', text: String(x) }));
  list('Declared symbols', (CUR.kids.get(n.id) || []).filter((k) => k.kind === 'symbol'), (k) => h('div', { class: 'rel', onclick: () => navigateTo(k.id) }, h('span', { class: 't', text: k.type }), h('span', { class: 'n', text: displayName(k) }), h('span', { class: 'c', text: k.line ? 'L' + k.line : '' })));
  const usage = usageOf(n.id, subtreeIds(n.id, Infinity));
  list('Routes handled', usage.routes, nodeRow('route'));
  list('Data models used', usage.models, nodeRow('model'));
  list('Views rendered', usage.views, nodeRow('view'));
  list('Outgoing HTTP calls', usage.http, (e) => h('div', { class: 'rel', title: e.evidence, onclick: () => navigateTo(e.target) }, h('span', { class: 't', text: 'http' }), h('span', { class: 'n', text: nameOf(e.target) }), h('span', { class: 'c ' + e.certainty, text: e.certainty })));
  list('Participates in flows', usage.flows, (f) => h('div', { class: 'rel', onclick: () => { STATE.flowSel = { kind: 'flow', flow: f }; setView('flow'); } }, h('span', { class: 't', text: f.kind }), h('span', { class: 'n', text: f.title })));
  const details = codeDetails(m);
  if (details.some(([, v]) => v)) body.append(h('div', { class: 'sec', text: 'Details' }), kv(details));
  if (!body.childNodes.length) body.append(h('div', { class: 'empty', text: 'No additional code intelligence for this node.' }));
}
function inspHealth(body, n) {
  const s = CUR.hscore.get(n.id);
  body.append(h('div', { class: 'score-ring' }, scoreRing(s, 72), h('div', null, h('div', { class: 'verdict', text: n.kind === 'project' ? `Grade ${CUR.G.health.grade}` : s == null ? 'No score' : s >= 85 ? 'Healthy' : s >= 55 ? 'Needs attention' : 'At risk' }), h('div', { class: 'muted', text: n.health ? 'Score from complexity, size, coupling and findings on this node.' : 'LOC-weighted average of contained files.' }))));
  const sub = n.kind === 'project' ? null : subtreeIds(n.id, Infinity);
  const issues = (CUR.G.health.issues || []).filter((i) => !sub || sub.has(i.nodeId)).sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  detailList(body, 'Findings', issues, (is) => issueCard(is, is.nodeId !== n.id), { groupOf: (is) => is.title, text: (is) => `${is.title} ${is.message} ${is.path || ''} ${is.severity} ${is.category}` });
  if (!issues.length) body.append(h('div', { class: 'empty', text: 'No findings for this node.' }));
  body.append(h('div', { class: 'note' }, ...(CUR.G.health.disclaimers || []).slice(0, 3).map((d) => h('div', { text: d }))));
}
