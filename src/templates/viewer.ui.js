/* Repora viewer — UI: HUD, panels, inspector, search, exports, settings, keyboard, boot. */

const VIEWS = [['map', 'Map', '1'], ['flow', 'Flows', '2'], ['deps', 'Links', '3'], ['health', 'Health', '4'], ['change', 'Changes', '5']];
/** The shapes the map can have. Each is a view of its own to the rest of the viewer, and in the address. */
const MAP_SHAPES = [
  ['neural', 'Layers', 'From what nothing uses to what everything rests on'], ['universe', 'Circle', 'Every part around the rim, with its links through the middle'],
  ['orbital', 'Orbits', 'Parts circling the project, one orbit per layer'], ['hierarchy', 'Tree', 'Areas, folders, files and functions, one branch at a time'],
];
const isMap = (view) => MAP_SHAPES.some((s) => s[0] === view);
/** The button on the left that a view belongs to. */
const tabOf = (view) => (isMap(view) ? 'map' : view);
/** Opens one of the five views; the map in the shape it had last. */
const openView = (tab) => setView(tab === 'map' ? STATE.mapShape : tab);
function nextShape() {
  const at = MAP_SHAPES.findIndex((s) => s[0] === STATE.view);
  setView(at < 0 ? STATE.mapShape : MAP_SHAPES[(at + 1) % MAP_SHAPES.length][0]);
}
/** 24-unit line icons. */
const ICONS = {
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600l1.400 1.400M17 17l1.400 1.400M5.600 18.400l1.400-1.400M17 7l1.400-1.400',
  moon: 'M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z',
  home: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  neural: 'M5 5.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4M5 14.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4M19 5.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4M19 14.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4M6.700 8.600l3.600 2.300M6.700 15.400l3.600-2.300M13.700 10.900l3.600-2.300M13.700 13.100l3.600 2.300',
  map: 'M9 4L3 6.500v13L9 17l6 2.500 6-2.500V4l-6 2.500zM9 4v13M15 6.500v13',
  universe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M12 3v6.5M4.2 16.5l5.6-3.2M19.8 16.5l-5.6-3.2',
  orbital: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M3.4 15.5C2 12 6 7.600 12 5.700s9 .8 8.600 2.800c-.4 3-4.600 6.500-9.600 8.200s-7 .6-7.600-1.200',
  hierarchy: 'M4 12h5M9 5v14M9 5h5M9 12h5M9 19h5M17 3.500v3M17 10.500v3M17 17.500v3M14 3.500h6v3h-6zM14 10.500h6v3h-6zM14 17.500h6v3h-6z',
  flow: 'M3 6h5v4H3zM3 8M16 14h5v4h-5zM8 8h3c3 0 2 8 5 8',
  deps: 'M6 8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5M18 11.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5M9 20.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5M8.400 6.600l7.200 1.800M16.300 10.900l-5.500 5.300M6.600 8.400l1.800 7.200',
  health: 'M4 17a9 9 0 1 1 16 0M12 16l4-6M12 16.500v.01M4 17h2M18 17h2M12 6v2',
  change: 'M12 4a8 8 0 1 0 8 8M12 8v4l3 2M20 4v5h-5',
  guide: 'M4 5.500c3-1.300 5.500-1 8 1 2.500-2 5-2.300 8-1V18c-3-1.300-5.500-1-8 1-2.500-2-5-2.300-8-1zM12 6.500V19',
  plan: 'M4 18c5 0 4-11 9-11h6M16 4l3 3-3 3M4 18h.01M14 17h6M17 14v6',
  search: 'M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13M15.500 15.500L20 20',
  filters: 'M4 7h10M18 7h2M16 5v4M4 17h2M10 17h10M8 15v4',
  activity: 'M4 12h3M17 12h3M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5M8 6.500a7 7 0 0 0 0 11M16 6.500a7 7 0 0 1 0 11',
  export: 'M12 15V4M8 8l4-4 4 4M5 14v5h14v-5',
  settings: 'M5 4v6M5 14v6M3 12h4M12 4v2M12 10v10M10 8h4M19 4v9M19 17v3M17 15h4',
  minus: 'M6 12h12', plus: 'M6 12h12M12 6v12',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  reset: 'M5 12a7 7 0 1 0 2.200-5.100L5 9M5 4.500V9h4.500',
  close: 'M6 6l12 12M18 6L6 18',
};
function icon(name) {
  const s = sv('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  s.append(sv('path', { d: ICONS[name] }));
  return s;
}
const INDEX_CACHE = new Map();

// ---------------------------------------------------------------- small helpers
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}
function copyText(text, what) {
  const done = () => toast(`Copied ${what || 'to clipboard'}`);
  const fallback = () => {
    const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0' });
    ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('Copy failed'); }
    ta.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
}
function download(name, mime, content) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(`Exported ${name}`);
}
const slug = (s) => String(s || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
const fmtDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
function subtreeIds(id, limit = 20000) {
  const out = new Set(); const st = [id];
  while (st.length && out.size < limit) { const c = st.pop(); if (out.has(c)) continue; out.add(c); for (const k of CUR.kids.get(c) || []) st.push(k.id); }
  return out;
}
function sevRank(s) { return { critical: 0, high: 1, medium: 2, low: 3, info: 4 }[s] ?? 5; }

// ---------------------------------------------------------------- project / HUD
function selectProject(i) {
  STATE.pi = clamp(i, 0, PROJECTS.length - 1);
  if (!INDEX_CACHE.has(STATE.pi)) INDEX_CACHE.set(STATE.pi, indexGraph(PROJECTS[STATE.pi]));
  CUR = INDEX_CACHE.get(STATE.pi);
  STATE.expanded.clear(); STATE.collapsed.clear(); STATE.showAll.clear();
  STATE.selected = []; STATE.focus = null; STATE.isolate = null; STATE.inside = null; STATE.within = null; STATE.pins = new Set(); STATE.depFocus = null; STATE.flowSel = null; STATE.flowQuery = ''; STATE.depQuery = ''; STATE.workspace = '';
  STATE.filters.hiddenDomains.clear();
  STATE.change = latestChange();
  STATE.changeOnly = true;
  CHANGE = null; panelShown = null;
  closeInspector();
  buildHud();
  setView(STATE.view, { fit: true, instant: true });
}
function buildHud() {
  const G = CUR.G, totals = G.project.totals || {};
  const many = PROJECTS.length > 1;
  $('project-name').textContent = G.project.name;
  $('project-name').classList.toggle('sr', many);
  $('project-field').classList.toggle('hidden', !many);
  const ps = clear($('project-select'));
  PROJECTS.forEach((g, i) => ps.append(h('option', { value: i, text: (g.project && g.project.name) || `Project ${i + 1}` })));
  ps.value = String(STATE.pi);
  const ws = clear($('workspace-select'));
  $('workspace-field').classList.toggle('hidden', CUR.workspaces.length < 2);
  ws.append(h('option', { value: '', text: 'All workspaces' }), ...CUR.workspaces.map((w) => h('option', { value: w, text: w })));
  ws.value = STATE.workspace;
  const parseErrors = (G.scan && G.scan.parseErrors) || [], warnings = G.warnings || [];
  const problems = warnings.length + parseErrors.length;
  const st = clear($('scan-status'));
  st.append(`${plural(totals.files || 0, 'file')}, scanned ${fmtDate(G.generatedAt)}`);
  if (problems) st.append(h('div', { class: 'warn', text: plural(problems, 'scan warning') }));
  st.title = [...warnings.slice(0, 10), ...parseErrors.slice(0, 10).map((e) => `Could not parse ${e.path}: ${e.message}`)].join('\n');
  document.title = `${G.project.name} — Repora`;
  buildBrief();
  const tabs = clear($('view-tabs'));
  tabs.append(h('button', { id: 'home-tab', class: 'tab', type: 'button', role: 'tab', title: 'Summary (0)', onclick: openHome }, icon('home'), h('span', { text: 'Summary' })));
  for (const [id, label, key] of VIEWS) tabs.append(h('button', { class: 'tab', type: 'button', role: 'tab', title: `${label} (${key})`, 'data-view': id, onclick: () => openView(id) }, icon(id), h('span', { text: label })));
  markHome();
  const shapes = clear($('map-shapes'));
  for (const [id, label, says] of MAP_SHAPES) shapes.append(h('button', { type: 'button', role: 'radio', title: `${label}: ${says} (M for the next)`, 'data-shape': id, onclick: () => setView(id) }, icon(id), h('span', { text: label })));
  const dens = clear(document.querySelector('.density'));
  for (const [id, label] of DENSITY) dens.append(h('button', { class: STATE.density === id ? 'active' : '', type: 'button', role: 'radio', 'aria-checked': STATE.density === id ? 'true' : 'false', text: label, onclick: () => setDensity(id) }));
  const pick = clear($('density-pick'));
  pick.append(...DENSITY.map(([id, label]) => h('option', { value: id, text: label })));
  pick.value = STATE.density;
  pick.onchange = () => setDensity(pick.value);
}
/** Where the bar has no room for all its buttons, such as between two open panels, the level of detail becomes a list. */
function fitDock() {
  const dock = $('dock');
  dock.classList.remove('tight');
  dock.classList.toggle('tight', dock.scrollWidth > dock.clientWidth + 1);
}
/** Where to look first: the extremes of this scan, each one a way in. */
function buildBrief() {
  const box = clear($('brief'));
  const top = (kind, value) => CUR.G.nodes.filter((n) => n.kind === kind).reduce((best, n) => (value(n) > (best ? value(best) : 0) ? n : best), null);
  const add = (label, n, detail) => { if (n) box.append(h('button', { type: 'button', title: n.path || n.name, onclick: () => navigateTo(n.id) }, h('span', { text: `${label}, ${detail(n)}` }), h('b', { text: shownName(graphIndex(CUR.G), n) }))); };
  add('Most used file', top('file', (n) => n.metrics.fanIn || 0), (n) => plural(n.metrics.fanIn, 'dependent'));
  add('Weakest file', top('file', (n) => (CUR.hscore.get(n.id) == null ? 0 : 100 - CUR.hscore.get(n.id))), (n) => `health ${Math.round(CUR.hscore.get(n.id))}`);
  add('Most complex function', top('symbol', (n) => n.metrics.complexity || 0), (n) => `complexity ${n.metrics.complexity}`);
}
function setDensity(d) {
  STATE.density = d; STATE.pins = new Set(); STATE.expanded.clear(); STATE.collapsed.clear(); STATE.showAll.clear();
  buildHud(); render({ fit: true });
}
/** Panels that are not about one view, and so stay when the view changes. */
const KEEPS_OPEN = new Set(['filters', 'guide', 'plan']);
function setView(v, opts = {}) {
  const prev = STATE.view;
  hideCode(); hideHome();
  STATE.view = v;
  if (isMap(v)) STATE.mapShape = v;
  for (const b of $('map-shapes').children) b.setAttribute('aria-checked', String(b.getAttribute('data-shape') === v));
  if (v === 'hierarchy' && prev !== v && STATE.focus) openInColumns(STATE.focus);
  if (v === 'change') computeChange();
  const defaults = { flow: 'flows', health: 'health', change: 'changes', deps: 'deps' };
  if (defaults[v] && !KEEPS_OPEN.has(STATE.panel)) STATE.panel = defaults[v];
  else if (!KEEPS_OPEN.has(STATE.panel)) STATE.panel = null;
  markHome();
  $('app').classList.toggle('on-map', isMap(v));
  $('app').classList.toggle('no-density', v === 'flow' || v === 'deps');
  $('app').classList.toggle('in-orbits', v === 'orbital');
  $('app').classList.toggle('flat', v === 'hierarchy' || v === 'flow' || v === 'deps');
  buildViewControls();
  renderPanel();
  render({ fit: opts.fit !== false, instant: opts.instant });
}

// ---------------------------------------------------------------- view controls
function buildViewControls() {
  const vc = clear($('view-controls'));
  const v = STATE.view;
  const check = (label, val, on) => h('label', null, h('input', { type: 'checkbox', checked: val, onchange: (e) => on(e.target.checked) }), label);
  if (v === 'universe' || v === 'health' || v === 'change') vc.append(check('Links', STATE.settings.edges, (c) => { STATE.settings.edges = c; render({ fit: false }); }));
  if (v === 'neural') {
    const sel = h('select', { 'aria-label': 'Where a signal goes', onchange: (e) => { STATE.signal = e.target.value; applyHighlight(); } }, h('option', { value: 'uses', text: 'To what it uses' }), h('option', { value: 'users', text: 'To what uses it' }));
    sel.value = STATE.signal;
    vc.append(h('label', null, 'Signal', sel), h('button', { class: 'btn primary', text: 'Fire', title: 'Send a signal from the selection, or through the whole network (Space)', onclick: fireOnRequest }));
  }
  if (v === 'orbital') {
    const btn = h('button', { class: 'btn', text: STATE.settings.playing ? 'Pause' : 'Play', onclick: () => { STATE.settings.playing = !STATE.settings.playing; if (STATE.settings.playing && !STATE.settings.motion) { STATE.settings.motion = true; toast('Motion turned on'); } btn.textContent = STATE.settings.playing ? 'Pause' : 'Play'; } });
    vc.append(btn, h('label', null, 'Speed', h('input', { type: 'range', min: '0.1', max: '4', step: '0.1', value: STATE.settings.orbitSpeed, oninput: (e) => { STATE.settings.orbitSpeed = +e.target.value; } })));
    vc.append(check('Links', STATE.settings.edges, (c) => { STATE.settings.edges = c; render({ fit: false }); }));
  }
  if (v === 'hierarchy') {
    const choice = (label, key, options) => {
      const s = h('select', { 'aria-label': label, onchange: (e) => { STATE[key] = e.target.value; buildViewControls(); render(); } }, ...options.map(([value, text]) => h('option', { value, text })));
      s.value = STATE[key];
      return s;
    };
    vc.append(choice('Layout', 'hierDir', [['steps', 'One branch at a time'], ['h', 'Whole tree, sideways'], ['v', 'Whole tree, downwards']]));
    if (columnsOn()) vc.append(choice('Grouped by', 'hierBy', [['domain', 'By purpose'], ['folder', 'By folder']]), choice('Order', 'hierSort', [['weight', 'Key parts first'], ['name', 'A to Z']]));
    else vc.append(check('Dependencies', STATE.hierDeps, (c) => { STATE.hierDeps = c; render({ fit: false }); }));
  }
  if (v === 'deps') vc.append(...depControls());
  if (v === 'health') {
    const sel = h('select', { onchange: (e) => { STATE.healthMetric = e.target.value; if (healthTopic()) chooseTopic(healthState().topic); else render({ fit: false }); } }, h('option', { value: 'score', text: 'Colour by health' }), h('option', { value: 'complexity', text: 'Colour by complexity' }), h('option', { value: 'coupling', text: 'Colour by coupling' }));
    sel.value = STATE.healthMetric;
    vc.append(sel);
  }
  if (v === 'flow') vc.append(...flowControls()); if (v === 'flow' && canTrace()) vc.append(h('button', { class: 'btn primary', text: 'Trace this flow', title: 'Animate the selected flow step by step', onclick: () => tracePackets(RENDER.edges.filter((e) => !e.tree)) }));
  if (v === 'change') vc.append(changeControl());
  if (v === 'universe' || v === 'orbital' || v === 'health' || v === 'neural') vc.append(dialControl());
}

/** Fire was pressed: that asks for motion, even where it is off by default. */
function fireOnRequest() {
  if (!STATE.settings.motion) { STATE.settings.motion = true; $('app').classList.remove('reduced'); toast('Motion turned on'); }
  fireSignal();
}

// ---------------------------------------------------------------- chips, legend, crumbs
function onRendered(R) {
  fitDock(); noteAddress();
  drawColumnPath(R);
  drawDepPath(R);
  drawDialPath(R);
  $('app').classList.toggle('in-flow', R.view === 'flow' || !!R.lanes);
  const chips = clear($('chips'));
  const name = (id) => displayName(CUR.byId.get(id) || { name: id });
  const chip = (text, clearLabel, onclear) => chips.append(h('div', { class: 'chip' }, text, clearLabel ? h('button', { type: 'button', text: clearLabel, onclick: onclear }) : null));
  if (STATE.isolate && STATE.isolate.length && !['flow', 'deps', 'neural'].includes(R.view)) chip(`Only ${STATE.isolate.map(name).join(', ')} and what it touches`, 'Show everything', () => { STATE.isolate = null; render(); });
  if (R.view === 'health' && healthTopic()) chip(`Coloured by findings: ${healthTopic().name.toLowerCase()}`, 'Show health', () => chooseTopic(healthState().topic));
  if (R.neural && R.neural.within) chip(STATE.within.backward ? `Only what a change to ${signalNames(STATE.within.from)} can reach` : `Only what ${signalNames(STATE.within.from)} leads to`, 'Show everything', () => keepWithin(null));
  if (R.mapped && STATE.depFocus) chip(`Around ${name(STATE.depFocus)}`, 'Show everything', () => { STATE.depFocus = null; render(); });
  if (R.view === 'change' && !anyChange()) chip('Nothing changed between these two scans');
  if (STATE.activity) chip('Simulated activity: real links, illustrative timing');
  for (const n of R.notes || []) chip(n);
  if (R.hiddenCount) chip(`${fmt(R.hiddenCount)} more behind the dashed “+” circles`);
  const drawn = R.edges.filter((e) => !e.tree).length;
  if (R.edgeTotal > drawn) chip(`${fmt(drawn)} of ${fmt(R.edgeTotal)} links drawn`);
  drawSignalChip();
  buildLegend(R);
  if (STATE.panel === 'deps') refreshDeps(R);
  if (STATE.panel === 'health') refreshHealth();
  if (STATE.panel === 'changes') refreshChanges();
}
function buildLegend(R) {
  const lg = clear($('legend'));
  const li = (color, label, shape = '') => lg.append(h('div', { class: 'li' }, h('span', { class: 'swatch ' + shape, style: `background:${safeColor(color)};color:${safeColor(color)}` }), label));
  const usedColors = () => new Set([...R.items.values()].map((it) => it.color));
  if (R.view === 'health') for (const [, c, label] of healthTopic() ? TOPIC_BANDS : HEALTH_BANDS) li(c, label);
  else if (R.view === 'change') for (const [k, c] of Object.entries(CHANGE_COLORS)) li(c, capital(k));
  else if (R.view === 'flow') { if (R.lanes || R.columns) return; const used = usedColors(), seen = new Set(); for (const [k, c] of Object.entries(LAYER_COLORS)) if (used.has(c) && !seen.has(c)) { seen.add(c); li(c, capital(LAYER_LABEL[k] || k)); } }
  else if (R.view === 'deps') { if (R.lanes) return; for (const t of new Set(R.edges.map((e) => e.type))) li(EDGE_COLORS[t], capital(t), 'line'); if (R.model && R.model.comps.length) li(ALARM, 'Part of a cycle', 'line'); }
  else if (R.neural) {
    li('#a9cbe2', `Dot: a ${NEURON_WORDS[R.neural.kind]}, larger with more links`);
    li('#a9cbe2', 'Line: runs to what it uses, thicker for more references', 'line');
    li(BRASS, 'Brightness: how much of the signal arrives');
  } else if (R.view === 'hierarchy' && !R.columns) for (const d of (CUR.kids.get(CUR.root.id) || []).filter(passNode).slice(0, 14)) li(nodeColor(d), d.name);
  if (R.dial) {
    if (R.dial.centre.kind !== 'file') li('#aac5d7', 'Rim marks: one per file, longer means more lines', 'graduation');
  }
  if (R.orbital) {
    if (R.centre === CUR.root && densityLevel() > 2) for (const c of CUR.kids.get(CUR.root.id) || []) if (passNode(c)) li(nodeColor(c), c.name);
    if (densityLevel() > 1) li('#aac5d7', 'Small dots: what is inside it', 'moons');
  }
  if (R.centre) li('#aac5d7', 'Double-click a part to go inside', 'inside');
  if (R.edges.some((e) => e.agg)) li('#a9cbe2', 'Dashed link: inferred, not read directly', 'dashed');
}

// ---------------------------------------------------------------- selection / navigation
function onItemClick(it, ev) {
  if (!it) return;
  if (RENDER.columns && columnClick(it, ev)) return;
  if (RENDER.lanes && laneClick(it)) return;
  const n = it.node;
  if (n && n.kind === 'cluster' && RENDER.neural) { turnNeuralPage(n); return; }
  if (n && n.kind === 'cluster' && RENDER.centre) { openCluster(n); return; }
  if (n && n.kind === 'cluster') { STATE.showAll.add(n.parent); render({ fit: false }); return; }
  const id = it.nodeId || (n && !n.ghost ? n.id : null);
  if (!id) { toast(it.sub ? `${it.label}, ${it.sub}` : it.label); return; }
  if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
    const i = STATE.selected.indexOf(id);
    if (i >= 0) STATE.selected.splice(i, 1); else STATE.selected.push(id);
  } else STATE.selected = [id];
  STATE.focus = STATE.selected[STATE.selected.length - 1] || null;
  applyHighlight();
  if (STATE.selected.length) openInspector(STATE.focus); else closeInspector();
}
function onItemDouble(it) {
  if (!it || RENDER.columns) return;
  const n = it.node;
  if (RENDER.view === 'flow') { if (it.nodeId) navigateTo(it.nodeId, { view: 'universe' }); return; }
  if (RENDER.neural) { if (n.kind !== 'cluster') navigateTo(n.id, { view: 'universe' }); return; }
  if (RENDER.view === 'deps') { if (n) { STATE.depFocus = n.id; render(); } return; }
  if (!n || n.kind === 'cluster' || n.ghost) return;
  if (RENDER.centre) { if (it.centre) leavePart(); else enterPart(n.id); return; }
  if (!(CUR.kids.get(n.id) || []).length) { toast('No children to expand'); return; }
  const lvl = CUR.level.get(n.id) ?? 0;
  const open = isExpanded(n);
  if (lvl < densityLevel()) { if (open) STATE.collapsed.add(n.id); else STATE.collapsed.delete(n.id); }
  else if (open) STATE.expanded.delete(n.id); else STATE.expanded.add(n.id);
  clearTimeout(refitTimer);
  renderAround(n.id);
  STATE.selected = [n.id]; STATE.focus = n.id; applyHighlight();
}
/** Redraws while keeping one node under the pointer. */
function renderAround(id) {
  const before = RENDER.pos.get(id);
  render({ fit: false });
  const base = RENDER.dial && RENDER.dial.base.get(id);
  if (base && before) placeDial(before.a - base.a);
  const after = RENDER.pos.get(id);
  if (!before || !after) return;
  camTween = null;
  CAM.x += (before.x - after.x) * CAM.k; CAM.y += (before.y - after.y) * CAM.k;
  applyCamera();
  drawMinimap();
  refitSoon();
}
function clearSelection() { STATE.selected = []; STATE.focus = null; applyHighlight(); closeInspector(); }

/** Makes a node visible (expanding ancestors, revealing clusters, lifting filters) */
function reveal(id) {
  const n = CUR.byId.get(id);
  if (!n) return;
  if (STATE.isolate && !(isolationSet() || new Set()).has(id)) STATE.isolate = null;
  const chain = [...ancestors(id)].reverse();
  for (const a of chain) {
    const an = CUR.byId.get(a);
    if (an.kind === 'domain' && STATE.filters.hiddenDomains.has(a)) STATE.filters.hiddenDomains.delete(a);
    if ((CUR.level.get(a) ?? 0) < densityLevel()) STATE.collapsed.delete(a); else STATE.expanded.add(a);
  }
  if (n.kind === 'external') { STATE.filters.externals = true; if (n.type === 'package') STATE.filters.packages = true; }
  if (STATE.filters.hideTests && (n.type === 'test' || (n.meta && n.meta.isTest))) STATE.filters.hideTests = false;
  if (STATE.workspace && !(CUR.wsMembers.get(STATE.workspace) || new Set()).has(id) && n.kind !== 'external') { STATE.workspace = ''; $('workspace-select').value = ''; }
  const p = CUR.parent.get(id);
  if (p) {
    const kids = (CUR.kids.get(p) || []).filter(passNode);
    const idx = kids.findIndex((k) => k.id === id);
    if (idx >= MAX_KIDS[Math.min(CUR.level.get(p) ?? 0, MAX_KIDS.length - 1)]) STATE.showAll.add(p);
  }
}
function navigateTo(id, opts = {}) {
  if (!CUR.byId.has(id)) return;
  if (codeOpen()) { if (openCode(id)) return; hideCode(); }
  hideHome();
  let view = opts.view || STATE.view;
  if (view === 'flow' && !opts.view) { if (RENDER.lanes && RENDER.lanes.has(id)) RENDER.lanes.S.follow = id; else if (![...RENDER.items.values()].some((it) => it.nodeId === id)) view = 'universe'; }
  if (view === 'deps' && !opts.view && RENDER.lanes && centreOn(id)) { /* the lanes show it */ }
  else if (view === 'deps' && !opts.view) { if (!RENDER.items.has(id) && !RENDER.items.has(ancestorOfKind(id, RENDER.model ? RENDER.model.kind : 'module'))) view = 'universe'; }
  if (view === 'neural' && !opts.view && !isNeuron(id)) view = 'universe';
  if (INSIDE_VIEWS.has(view)) showInDial([id], view); else if (view === 'hierarchy') reveal(id);
  if (view === 'hierarchy') openInColumns(id);
  STATE.selected = [id]; STATE.focus = id;
  if (view !== STATE.view) setView(view, { fit: false }); else render({ fit: false });
  openInspector(id);
  focusOn(id);
}

// ---------------------------------------------------------------- side panel
function togglePanel(name) { hideHome(); STATE.panel = STATE.panel === name ? null : name; renderPanel(); refitSoon(); }
/** The panel that was drawn last; null starts the next one at its top. */
let panelShown = null;
function renderPanel() {
  const sp = $('side-panel');
  const app = $('app');
  if (!STATE.panel) { panelShown = null; sp.classList.add('hidden'); app.classList.remove('side-open'); return; }
  sp.classList.remove('hidden'); app.classList.add('side-open');
  const was = sp.querySelector('.sp-body'), at = was && panelShown === STATE.panel ? was.scrollTop : 0; // drawn again: the reader stays where they were
  clear(sp);
  const titles = { guide: 'Start here', plan: 'Plan a change', filters: 'Filters', flows: 'Flows', health: 'Health', changes: 'What changed', deps: 'Dependencies' };
  const head = h('div', { class: 'sp-head' }, h('h3', { text: titles[STATE.panel] || '' }), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close panel', onclick: () => { STATE.panel = null; renderPanel(); refitSoon(); } }, icon('close')));
  const body = h('div', { class: 'sp-body' });
  const plate = $('title-plate'); // which is taller with a choice of projects or workspaces
  if (plate.offsetHeight) app.style.setProperty('--plate-end', `${plate.offsetTop + plate.offsetHeight + 12}px`);
  sp.append(head, body);
  ({ guide: panelGuide, plan: panelPlan, filters: panelFilters, flows: panelFlows, health: panelHealth, changes: panelChanges, deps: panelDeps })[STATE.panel](body);
  body.scrollTop = at;
  panelShown = STATE.panel;
}
function panelFilters(body) {
  const f = STATE.filters;
  const rerender = () => { render({ fit: false }); };
  body.append(h('div', { class: 'group-title' }, 'Domains', h('span', null, h('button', { class: 'btn small', type: 'button', text: 'Show all', onclick: () => { f.hiddenDomains.clear(); renderPanel(); rerender(); } }))));
  for (const d of CUR.kids.get(CUR.root.id) || []) {
    if (d.virtual) continue;
    body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: !f.hiddenDomains.has(d.id), onchange: (e) => { if (e.target.checked) f.hiddenDomains.delete(d.id); else f.hiddenDomains.add(d.id); rerender(); } }), h('span', { class: 'swatch', style: `background:${nodeColor(d)}` }), `${d.name}`, h('span', { class: 'count', text: fmt(d.metrics.files) })));
  }
  body.append(h('div', { class: 'group-title', text: 'External systems' }));
  body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: f.externals, onchange: (e) => { f.externals = e.target.checked; rerender(); } }), 'Datastores and remote APIs'));
  body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: f.packages, onchange: (e) => { f.packages = e.target.checked; rerender(); } }), 'Third-party packages'));
  body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: f.hideTests, onchange: (e) => { f.hideTests = e.target.checked; rerender(); } }), 'Hide test files'));
  body.append(h('div', { class: 'group-title', text: 'Certainty' }));
  body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: f.confirmed, onchange: (e) => { f.confirmed = e.target.checked; rerender(); } }), 'Confirmed, read directly from code'));
  body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: f.inferred, onchange: (e) => { f.inferred = e.target.checked; rerender(); } }), 'Inferred from conventions'));
  const confLbl = h('span', { class: 'muted', text: `${Math.round(f.minConf * 100)}%+` });
  body.append(h('label', { class: 'filter-row' }, 'Confidence', h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: f.minConf, style: 'flex:1', oninput: (e) => { f.minConf = +e.target.value; confLbl.textContent = `${Math.round(f.minConf * 100)}%+`; }, onchange: rerender }), confLbl));
  const counts = new Map(); for (const e of CUR.G.edges) counts.set(e.type, (counts.get(e.type) || 0) + 1);
  for (const [group, types] of EDGE_GROUPS) {
    const present = types.filter((t) => counts.has(t));
    if (!present.length) continue;
    body.append(h('div', { class: 'group-title', text: `Links: ${group.toLowerCase()}` }));
    for (const t of present) body.append(h('label', { class: 'filter-row' }, h('input', { type: 'checkbox', checked: !f.hiddenEdges.has(t), onchange: (e) => { if (e.target.checked) f.hiddenEdges.delete(t); else f.hiddenEdges.add(t); rerender(); } }), h('span', { class: 'swatch line', style: `background:${EDGE_COLORS[t] || '#94a3b8'}` }), t, h('span', { class: 'count', text: fmt(counts.get(t)) })));
  }
  body.append(h('div', { style: 'margin-top:14px' }, h('button', { class: 'btn', text: 'Reset filters', onclick: () => { Object.assign(f, { hiddenDomains: new Set(), hiddenEdges: new Set(['type-import', 'tests']), confirmed: true, inferred: true, minConf: 0, externals: true, packages: false, hideTests: false }); renderPanel(); rerender(); } })));
}
function scoreRing(score, size = 74) {
  const r = size / 2 - 6, c = TAU * r;
  const s = sv('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}` });
  s.append(sv('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'var(--line)', 'stroke-width': 5 }));
  s.append(sv('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: healthColor(score), 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-dasharray': `${(c * clamp(score || 0, 0, 100)) / 100} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }));
  s.append(sv('text', { x: size / 2, y: size / 2 + 1, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: 'currentColor', 'font-size': size / 3 }, score == null ? '–' : Math.round(score)));
  return s;
}
function issueCard(is, withNav = true) {
  return h('div', { class: 'issue ' + is.severity, onclick: withNav ? () => navigateTo(is.nodeId) : null },
    h('div', { class: 'h' }, h('span', { class: 'sev ' + is.severity, text: is.severity }), is.title),
    h('div', { class: 'm', text: is.message }),
    is.path ? h('div', { class: 'e', text: `${is.path}${is.line ? ':' + is.line : ''}` }) : null,
    is.evidence ? h('div', { class: 'e', text: `Evidence: ${is.evidence}` }) : null,
    h('div', { class: 'r', text: is.remediation }),
    h('div', { class: 'e', text: `${capital(is.category)}, ${Math.round((is.confidence ?? 1) * 100)}% confident` }));
}
// ---------------------------------------------------------------- trace / compare
const TRACE_TYPES = new Set(['calls', 'routes-to', 'uses-middleware', 'uses-model', 'http-call', 'injects', 'renders', 'renders-view', 'event', 'queue', 'navigates', 'references']);
function guessLayer(n) {
  if (!n) return 'function';
  if (n.kind === 'external') return n.type === 'database' ? 'database' : 'external';
  if (n.type === 'route') return 'route';
  if (n.type === 'model') return 'model';
  if (n.type === 'middleware') return 'middleware';
  if (n.type === 'component') return 'component';
  if (n.type === 'page') return 'page';
  if (n.type === 'job' || n.type === 'listener') return 'job';
  const f = n.kind === 'file' ? n : CUR.byId.get(ancestorOfKind(n.id, 'file'));
  const t = f ? f.type : '';
  return ({ controller: 'controller', 'api-route': 'controller', service: 'service', repository: 'repository', model: 'model', schema: 'model', middleware: 'middleware', page: 'page', component: 'component', job: 'job' })[t] || 'function';
}
function traceExecution(id) {
  const sub = subtreeIds(id, 3000);
  const known = new Set(); for (const x of sub) for (const f of CUR.flowsByNode.get(x) || []) known.add(f);
  if (known.size) { STATE.flowSel = { kind: 'flow', flow: [...known].sort((a, b) => b.nodes.length - a.nodes.length)[0] }; setView('flow'); setTimeout(() => tracePackets(RENDER.edges.filter((e) => !e.tree)), 700); return; }
  // ad-hoc downstream trace over behavioural edges
  const start = CUR.byId.get(id).kind === 'file' || CUR.byId.get(id).kind === 'module' ? [...sub].filter((x) => CUR.byId.get(x).kind === 'symbol').slice(0, 6) : [id];
  if (!start.length) start.push(id);
  const nodes = new Map(), edges = []; const depth = new Map(); const q = [];
  for (const s of start) { nodes.set(s, CUR.byId.get(s)); depth.set(s, 0); q.push(s); }
  while (q.length && nodes.size < 40) {
    const v = q.shift();
    if (depth.get(v) >= 5) continue;
    for (const e of CUR.out.get(v) || []) {
      if (!TRACE_TYPES.has(e.type) || !passEdge(e)) continue;
      if (e.type === 'references' && (CUR.byId.get(e.target) || {}).type !== 'database') continue;
      if (!nodes.has(e.target)) { nodes.set(e.target, CUR.byId.get(e.target)); depth.set(e.target, depth.get(v) + 1); q.push(e.target); }
      edges.push({ from: v, to: e.target, type: e.type, certainty: e.certainty, evidence: e.evidence });
    }
  }
  if (nodes.size <= 1) { toast('No outgoing execution path found from static evidence'); return; }
  const flow = { id: 'adhoc:' + id, kind: 'backend', title: `Trace from ${CUR.byId.get(id).name}`, subtitle: 'ad-hoc downstream trace', certainty: 'inferred', nodes: [...nodes.entries()].map(([nid, nn]) => ({ id: nid, label: nn ? displayName(nn) : nid, layer: guessLayer(nn), nodeId: nid, detail: nn && nn.path ? nn.path + (nn.line ? ':' + nn.line : '') : '' })), edges };
  STATE.flowSel = { kind: 'flow', flow };
  setView('flow');
  setTimeout(() => tracePackets(RENDER.edges.filter((e) => !e.tree)), 700);
}
function comparePrevious(id) {
  if (CUR.snapshots.length < 2) toast('Only one scan recorded so far, showing the current state');
  STATE.change = latestChange();
  CHANGE = null;
  showInDial([id], 'change');
  STATE.selected = [id]; STATE.focus = id;
  setView('change', { fit: false });
  focusOn(id);
}

// ---------------------------------------------------------------- popovers: export & settings
function popover(anchor, build) {
  const pop = $('popover');
  if (!pop.classList.contains('hidden') && pop.__anchor === anchor) { pop.classList.add('hidden'); return; }
  clear(pop); build(pop); pop.__anchor = anchor;
  pop.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth)) + 'px';
}
document.addEventListener('pointerdown', (ev) => { const pop = $('popover'); if (!pop.classList.contains('hidden') && !pop.contains(ev.target) && ev.target !== pop.__anchor && !(pop.__anchor && pop.__anchor.contains(ev.target))) pop.classList.add('hidden'); });
function exportMenu(pop) {
  const G = CUR.G, base = slug(G.project.name);
  const item = (t, s, fn) => h('button', { class: 'menu-item', onclick: () => { $('popover').classList.add('hidden'); fn(); } }, t, h('small', { text: s }));
  pop.append(h('h4', { text: 'Share' }),
    item('Copy link to this place', 'Opens this view and selection, for anyone who can open this file', copyLink),
    h('h4', { text: 'Export', style: 'margin-top:10px' }),
    item('Architecture graph (JSON)', 'Full graph, flows, health and history', () => download(`${base}.repora.json`, 'application/json', JSON.stringify(G, null, 1))),
    item('Current view (SVG)', 'Vector image of what is on screen', () => download(`${base}-${STATE.view}.svg`, 'image/svg+xml', exportSvg())),
    item('Architecture report (Markdown)', 'Stack, domains, modules, entry points', () => download(`${base}-architecture.md`, 'text/markdown', mdArchitecture())),
    item('Dependency report (Markdown)', 'Coupling, cycles, orphans, externals', () => download(`${base}-dependencies.md`, 'text/markdown', mdDependencies())),
    item('Health report (Markdown)', 'Scores, methodology and findings', () => download(`${base}-health.md`, 'text/markdown', mdHealth())),
    item('Flow report (Markdown)', 'Routes, journeys, cross-system flows', () => download(`${base}-flows.md`, 'text/markdown', mdFlows())),
    h('h4', { text: 'Import', style: 'margin-top:10px' }),
    item('Load graph or snapshot JSON…', 'Adds a project, or a snapshot to compare', () => $('file-input').click()));
}
function settingsMenu(pop) {
  const S = STATE.settings;
  const row = (label, input) => h('label', { class: 'set' }, label, input);
  const chk = (key, after) => h('input', { type: 'checkbox', checked: S[key], onchange: (e) => { S[key] = e.target.checked; if (after) after(); } });
  const labels = h('select', { onchange: (e) => { S.labels = e.target.value; updateLOD(); } }, h('option', { value: 'auto', text: 'By zoom' }), h('option', { value: 'all', text: 'All' }), h('option', { value: 'none', text: 'Selection only' }));
  labels.value = S.labels;
  const theme = h('select', { onchange: (e) => setTheme(e.target.value) }, h('option', { value: 'auto', text: 'Same as this computer' }), h('option', { value: 'light', text: 'Light' }), h('option', { value: 'dark', text: 'Dark' }));
  theme.value = THEME.choice;
  pop.append(h('h4', { text: 'Settings' }),
    row('Colours', theme),
    row('Starfield', chk('stars', drawStars)),
    row('Motion', chk('motion', () => { $('app').classList.toggle('reduced', !S.motion); render({ fit: false }); })),
    row('Links', chk('edges', () => render({ fit: false }))),
    row('Labels', labels),
    row('Link bundling', h('input', { type: 'range', min: '0', max: '0.5', step: '0.02', value: S.curvature, onchange: (e) => { S.curvature = +e.target.value; render({ fit: false }); } })),
    row('Orbit speed', h('input', { type: 'range', min: '0.1', max: '4', step: '0.1', value: S.orbitSpeed, oninput: (e) => { S.orbitSpeed = +e.target.value; } })),
    h('div', { style: 'margin:10px 4px 0' }, h('button', { class: 'btn', text: 'Keyboard shortcuts', onclick: () => shortcutsMenu(clear(pop)) })),
    h('div', { class: 'note', text: 'This file works offline. It makes no network requests; the scan is embedded in it.' }));
}
function shortcutsMenu(pop) {
  const keys = [['Ctrl K', 'Search'], ['Arrows', 'Go from dot to dot'], ['Enter', 'Open the dot, then go to its details'], ['Shift Enter', 'Go inside it'], ['Ctrl Enter', 'Add it to the selection'], ['Shift Arrows', 'Turn the chart one domain, or pan'], ['Esc', 'Clear the selection, then go back out of a part'],
    ['0', 'Summary'], ['1 to 5', 'Switch view'], ['M', 'Next shape of the map'], ['G', 'Start here: a tour of the project'], ['P', 'Plan a change, of the selection if there is one'], ['C', 'The code of the selection'], ['B', 'Back to what was open before'],
    ['+ −', 'Zoom'], ['F', 'Fit to screen'], ['R', 'Reset view'], ['T', 'Light or dark'], ['A', 'Simulated activity'], ['Space', 'Fire a signal, or play and pause the orbits']];
  pop.append(h('h4', { text: 'Keyboard shortcuts' }), h('dl', { class: 'keys' }, ...keys.flatMap(([k, what]) => [h('dt', null, h('kbd', { text: k })), h('dd', { text: what })])));
}
function resetAll() {
  STATE.isolate = null; STATE.inside = null; STATE.within = null; CUR.neuralPages = null; STATE.pins = new Set(); CUR.dialPages = null; STATE.depFocus = null; CUR.depTrail = []; CUR.depLanes = null; CUR.columnState = null; CUR.siteState = null; CUR.laneStates = null; STATE.selected = []; STATE.focus = null;
  STATE.expanded.clear(); STATE.collapsed.clear(); STATE.showAll.clear();
  closeInspector(); render({ fit: true });
  turnDial(0);
}
$('file-input').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  if (f.size > 200 * 1024 * 1024) { toast('File too large'); return; }
  let data;
  try { data = JSON.parse(await f.text()); } catch (e) { toast('Not valid JSON'); return; }
  if (data && data.files && data.deps && data.createdAt) { addSnapshot(data); return; }
  const graphs = Array.isArray(data.projects) ? data.projects.filter(validGraph) : validGraph(data) ? [data] : [];
  if (!graphs.length) { toast('No architecture graph found in that file'); return; }
  for (const g of graphs) {
    if (CUR && g.project && g.project.name === CUR.G.project.name) {
      const snaps = g.history && g.history.snapshots && g.history.snapshots.length ? g.history.snapshots : [clientSnapshot(g)];
      for (const s of snaps) addSnapshot(s, true);
      toast(`Added ${snaps.length} snapshot(s) of ${g.project.name} for comparison`);
      STATE.change = { a: 0, b: CUR.snapshots.length - 1 };
      setView('change');
    } else {
      PROJECTS.push(g);
      selectProject(PROJECTS.length - 1);
      toast(`Loaded ${g.project.name}`);
    }
  }
});
function addSnapshot(s, quiet) {
  if (!CUR.snapshots.some((x) => x.id === s.id && x.createdAt === s.createdAt)) {
    CUR.snapshots = [...CUR.snapshots, s].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }
  if (!quiet) { toast('Snapshot added for comparison'); STATE.change = { a: 0, b: CUR.snapshots.length - 1 }; setView('change'); }
}

// ---------------------------------------------------------------- markdown (client-side reports)
const mdEsc = (s) => String(s ?? '').replace(/[|\\`*_<>[\]]/g, (c) => '\\' + c).replace(/\r?\n/g, ' ');
function mdTable(head, rows) { return `| ${head.join(' | ')} |\n| ${head.map(() => '---').join(' | ')} |\n${rows.map((r) => `| ${r.map(mdEsc).join(' | ')} |`).join('\n')}\n`; }
function mdHeader(title) { const G = CUR.G; return `# ${mdEsc(G.project.name)} — ${title}\n\n_Generated by Repora from a static scan on ${G.generatedAt}. Exported from the interactive viewer._\n\n`; }
function mdArchitecture() {
  const G = CUR.G, P = G.project;
  let s = mdHeader('Architecture report');
  s += `${mdEsc(P.description || '')}\n\n## Stack\n\n${(P.stack || []).map((x) => '- ' + mdEsc(x)).join('\n')}\n\n`;
  s += mdTable(['Metric', 'Value'], Object.entries(P.totals || {}).map(([k, v]) => [k, fmt(v)]));
  s += `\n## Domains\n\n` + mdTable(['Domain', 'Files', 'LOC', 'Modules', 'Health'], (CUR.kids.get(CUR.root.id) || []).filter((d) => !d.virtual).map((d) => [d.name, d.metrics.files, d.metrics.loc, (CUR.kids.get(d.id) || []).length, CUR.hscore.get(d.id) == null ? '–' : Math.round(CUR.hscore.get(d.id))]));
  s += `\n## Modules\n\n` + mdTable(['Module', 'Domain', 'Files', 'Fan-in', 'Fan-out'], G.nodes.filter((n) => n.kind === 'module').map((m) => [m.name, (CUR.byId.get(m.parent) || {}).name, m.metrics.files, m.metrics.fanIn, m.metrics.fanOut]));
  if ((P.entryPoints || []).length) s += `\n## Entry points\n\n${P.entryPoints.map((e) => `- \`${mdEsc(e.path)}\` — ${mdEsc(e.evidence)}`).join('\n')}\n`;
  return s;
}
function mdDependencies() {
  const G = CUR.G;
  let s = mdHeader('Dependency report');
  const files = G.nodes.filter((n) => n.kind === 'file');
  s += `## Most depended-upon files\n\n` + mdTable(['File', 'Fan-in', 'Fan-out', 'Transitive'], [...files].sort((a, b) => b.metrics.fanIn - a.metrics.fanIn).slice(0, 25).map((f) => [f.path, f.metrics.fanIn, f.metrics.fanOut, f.metrics.transitive]));
  s += `\n## Circular dependencies (${(G.health.cycles || []).length})\n\n${(G.health.cycles || []).map((c) => '- ' + c.path.map((p) => '`' + mdEsc(p.replace(/^file:/, '')) + '`').join(' → ')).join('\n') || '_None detected._'}\n`;
  s += `\n## External dependencies\n\n` + mdTable(['Package', 'Ecosystem', 'Files using it'], (G.project.externals || []).slice(0, 80).map((e) => [e.name, e.ecosystem, e.files]));
  const counts = new Map(); for (const e of G.edges) counts.set(e.type, (counts.get(e.type) || 0) + 1);
  s += `\n## Relationship types\n\n` + mdTable(['Type', 'Count'], [...counts.entries()].sort((a, b) => b[1] - a[1]));
  return s;
}
function mdHealth() {
  const H = CUR.G.health;
  let s = mdHeader('Health report');
  s += `**Score:** ${fmt(H.score)}/100 (grade ${mdEsc(H.grade)})\n\n${mdEsc(H.methodology)}\n\n## Categories\n\n` + mdTable(['Category', 'Score', 'Weight', 'Method', 'Remediation'], (H.categories || []).map((c) => [c.name, fmt(c.score), c.weight, c.methodology, c.remediation]));
  s += `\n## Findings (${(H.issues || []).length})\n\n` + mdTable(['Severity', 'Rule', 'Location', 'Message', 'Remediation', 'Confidence'], [...(H.issues || [])].sort((a, b) => sevRank(a.severity) - sevRank(b.severity)).slice(0, 400).map((i) => [i.severity, i.rule, (i.path || '') + (i.line ? ':' + i.line : ''), i.message, i.remediation, Math.round((i.confidence ?? 1) * 100) + '%']));
  s += `\n## Limitations\n\n${(H.disclaimers || []).map((d) => '- ' + mdEsc(d)).join('\n')}\n`;
  return s;
}
function mdFlows() {
  const F = CUR.G.flows;
  let s = mdHeader('Flow report');
  s += `## Routes (${(F.routes || []).length})\n\n` + mdTable(['Method', 'Path', 'File', 'Handler', 'Middleware'], (F.routes || []).map((r) => [r.method, r.path, r.file, r.handler || '', (r.middleware || []).join(', ')]));
  const flowMd = (f) => `### ${mdEsc(f.title)}${f.certainty === 'inferred' ? ' _(contains inferred steps)_' : ''}\n\n${f.edges.map((e) => `- ${mdEsc((f.nodes.find((n) => n.id === e.from) || {}).label)} → ${mdEsc((f.nodes.find((n) => n.id === e.to) || {}).label)} \`${e.type}\`${e.certainty === 'inferred' ? ' (inferred)' : ''}`).join('\n') || '- (single step)'}\n\n`;
  s += `\n## User journeys\n\n${(F.journeys || []).map((j) => `- ${mdEsc(j.title)}`).join('\n') || '_None discovered._'}\n\n## Cross-system flows\n\n${(F.crossSystem || []).map(flowMd).join('') || '_None discovered._\n'}\n## Backend flows\n\n${(F.backend || []).slice(0, 150).map(flowMd).join('')}`;
  s += `## Jobs & events\n\n${[...(F.jobs || []), ...(F.events || [])].map(flowMd).join('') || '_None discovered._\n'}\n## Integrations\n\n` + mdTable(['Name', 'Kind', 'Detail'], (F.integrations || []).map((i) => [i.name, i.kind, i.detail]));
  return s;
}

/** The one selected piece of project code, which a plan is then about. */
const planSubject = () => { const n = STATE.selected.length === 1 ? CUR.byId.get(STATE.selected[0]) : null; return n && (n.kind === 'file' || n.kind === 'symbol') ? n.id : null; };

// ---------------------------------------------------------------- wiring & keyboard
$('project-select').addEventListener('change', (e) => selectProject(+e.target.value));
$('workspace-select').addEventListener('change', (e) => { STATE.workspace = e.target.value; render(); });
$('search-btn').addEventListener('click', openPalette);
$('guide-btn').addEventListener('click', () => { togglePanel('guide'); });
$('plan-btn').addEventListener('click', () => { if (STATE.panel === 'plan') togglePanel('plan'); else openPlan(planSubject()); });
$('filters-btn').addEventListener('click', () => { togglePanel('filters'); });
$('export-btn').addEventListener('click', (e) => popover(e.currentTarget, exportMenu));
$('settings-btn').addEventListener('click', (e) => popover(e.currentTarget, settingsMenu));
$('activity-btn').addEventListener('click', (e) => { STATE.activity = !STATE.activity; e.currentTarget.setAttribute('aria-pressed', String(STATE.activity)); if (!STATE.activity) stopPackets(); onRendered(RENDER); toast(STATE.activity ? 'Simulated activity on. Dots follow real links; timing is illustrative.' : 'Simulated activity off'); });
$('insp-close').addEventListener('click', clearSelection);
$('theme-btn').addEventListener('click', switchTheme);
$('zoom-in').addEventListener('click', () => zoomBy(1.35));
$('zoom-out').addEventListener('click', () => zoomBy(1 / 1.35));
$('zoom-fit').addEventListener('click', () => fitView());
$('zoom-reset').addEventListener('click', resetAll);
document.addEventListener('keydown', (ev) => {
  const typing = ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT' || ev.target.tagName === 'TEXTAREA');
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') { ev.preventDefault(); openPalette(); return; }
  if (typing) return;
  if (ev.key === '/') { ev.preventDefault(); openPalette(); return; }
  if (ev.key === 'Escape') {
    if (!$('popover').classList.contains('hidden')) { $('popover').classList.add('hidden'); return; }
    if (codeOpen()) { closeCode(); return; }
    if (homeOpen()) { leaveHome(); return; }
    if (STATE.selected.length) { const inside = $('inspector').contains(document.activeElement); clearSelection(); if (inside) stage.focus(); return; }
    if (STATE.isolate) { STATE.isolate = null; render(); return; }
    if (RENDER.neural && STATE.within) { keepWithin(null); return; }
    leavePart();
    return;
  }
  if (ev.key === 'Enter' && !homeOpen() && !codeOpen() && chartKey(ev)) { ev.preventDefault(); return; }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key.toLowerCase() === 't') { switchTheme(); return; }
  if (ev.key === '0') { openHome(); return; }
  if (codeOpen() && codeKey(ev.key)) return;
  if (homeOpen() && homeKey(ev.key)) return;
  if (chartKey(ev)) { ev.preventDefault(); return; }
  const k = ev.key.toLowerCase();
  const v = VIEWS.find((x) => x[2] === ev.key);
  if (v) { openView(v[0]); return; }
  if (k === 'f') fitView();
  else if (k === 'r') resetAll();
  else if (k === '+' || k === '=') zoomBy(1.35);
  else if (k === '-' || k === '_') zoomBy(1 / 1.35);
  else if (k === 'a') $('activity-btn').click();
  else if (k === 'g') $('guide-btn').click();
  else if (k === 'm') nextShape();
  else if (k === 'b') goBack();
  else if (k === 'c' && STATE.focus) { if (!openCode(STATE.focus)) toast(projectCode() ? 'The page has no code for this' : 'This page holds no source code'); }
  else if (k === 'p') { $('plan-btn').click(); ev.preventDefault(); }
  else if (k === ' ' && STATE.view === 'neural' && ev.target.tagName !== 'BUTTON') { fireOnRequest(); ev.preventDefault(); }
  else if (k === ' ' && STATE.view === 'orbital') { STATE.settings.playing = !STATE.settings.playing; buildViewControls(); ev.preventDefault(); }
});
/** Keys while code is open: B goes back, the numbers open a view, and the rest is left to the browser, which scrolls. */
function codeKey(key) {
  if (key.toLowerCase() === 'b') codeBack();
  return !VIEWS.some((v) => v[2] === key);
}
let resizeT = 0;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { initStars(); fitDock(); drawMinimap(); if (fitted) fitView(true); }, 120); });

// ---------------------------------------------------------------- pages that "repora watch" keeps up to date
/** A page may not read its file again without loading anew, so it does that when the reader comes back, and goes where they were. */
function followFile() {
  let left = 0;
  const leave = () => { left = left || performance.now(); };
  const comeBack = () => {
    const away = left && performance.now() - left;
    left = 0;
    if (away < 1500) return;
    location.hash = addressOf();
    location.reload();
  };
  window.addEventListener('blur', leave);
  window.addEventListener('focus', comeBack);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave(); else comeBack(); });
}

// ---------------------------------------------------------------- the address says where the reader is
let addressReady = false, addressNoted = '';
const flowsOf = (G) => [...(G.flows.crossSystem || []), ...(G.flows.backend || []), ...(G.flows.jobs || []), ...(G.flows.events || [])];
/** The view, and what is selected, in the middle or drawn in it: enough to come back to this place. */
function addressOf() {
  const sel = STATE.view === 'flow' && STATE.flowSel, parts = [['view', STATE.view]];
  if (PROJECTS.length > 1) parts.push(['project', CUR.G.project.name]);
  if (STATE.focus) parts.push(['at', STATE.focus]);
  else if (STATE.inside && INSIDE_VIEWS.has(STATE.view)) parts.push(['in', STATE.inside]);
  if (homeOpen()) parts.push(['summary', 'yes']);
  if (codeOpen()) parts.push(['code', codeNow().id]);
  if (sel && sel.flow && sel.flow.asked) parts.push(['asked', sel.flow.asked.join('|')]);
  else if (sel && (sel.flow || sel.journey)) parts.push(['flow', (sel.flow || sel.journey).id]);
  return parts.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
}
function noteAddress() {
  if (!addressReady) return;
  const now = addressOf();
  if (now === addressNoted) return;
  addressNoted = now;
  try { history.replaceState(null, '', `#${now}`); } catch (e) { /* some frames may not change their address; Copy link still works */ }
}
function copyLink() { copyText(`${String(location.href).split('#')[0]}#${addressOf()}`, 'link'); }
/** What the address asks for. A part that cannot be read is left out. */
function readAddress() {
  const asked = {};
  for (const part of location.hash.replace(/^#/, '').split('&')) {
    const at = part.indexOf('=');
    try { if (at > 0) asked[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1)); } catch (e) { /* broken address */ }
  }
  return asked;
}
/** Shows the place an address names, as far as this scan still has it. Returns false when it names no code. */
function goToPlace(asked) {
  const node = CUR.byId.get(asked.at), flow = asked.asked ? askedAgain(asked.asked) : asked.flow && flowsOf(CUR.G).find((f) => f.id === asked.flow), journey = asked.flow && (CUR.G.flows.journeys || []).find((j) => j.id === asked.flow);
  if (flow || journey) { STATE.flowSel = flow ? { kind: 'flow', flow } : { kind: 'journey', journey }; buildViewControls(); renderPanel(); render(); }
  if (node) { if (STATE.view === 'deps') STATE.depFocus = node.id; navigateTo(node.id, { view: STATE.view }); }
  else if (asked.in && CUR.byId.has(asked.in) && INSIDE_VIEWS.has(STATE.view)) enterPart(asked.in);
  const read = !!asked.code && openCode(asked.code);
  if (asked.summary && !read) openHome();
  return !!(node || flow || journey || asked.in || read || asked.summary);
}
const projectNamed = (name) => Math.max(0, PROJECTS.findIndex((g) => g.project && g.project.name === name));
const isView = (id) => isMap(id) || VIEWS.some((v) => v[0] === id && id !== 'map');
/** A link to another place in this same page was opened. */
function followAddress() {
  const asked = readAddress();
  if (location.hash.replace(/^#/, '') === addressNoted || !isView(asked.view)) return;
  hideCode();
  if (asked.project && projectNamed(asked.project) !== STATE.pi) selectProject(projectNamed(asked.project));
  clearSelection(); STATE.inside = null;
  setView(asked.view);
  goToPlace(asked);
}

// ---------------------------------------------------------------- boot
function boot() {
  for (const el of document.querySelectorAll('svg[data-icon]')) el.replaceWith(icon(el.getAttribute('data-icon')));
  initStars();
  showThemeButton();
  $('app').classList.toggle('reduced', !STATE.settings.motion);
  PROJECTS = loadEmbedded();
  if (!PROJECTS.length) {
    $('app').classList.remove('booting');
    for (const id of ['dock', 'tools', 'minimap']) $(id).classList.add('hidden');
    const box = h('div', { class: 'notice' },
      h('h2', { text: 'No scan in this file' }),
      h('p', { class: 'muted', text: 'Run “repora visualize <path>” to create one, or load a graph you exported earlier.' }),
      h('button', { class: 'btn primary', text: 'Load JSON…', onclick: () => $('file-input').click() }));
    $('app').append(box);
    $('file-input').addEventListener('change', () => box.remove(), { once: true });
    requestAnimationFrame(loop);
    return;
  }
  const asked = readAddress(), view = asked.view || EMBED_SETTINGS.view;
  if (isView(view)) STATE.view = view;
  selectProject(projectNamed(asked.project));
  if (!goToPlace(asked)) { if (isView(view)) openingTurn(); else openHome(); } // whoever asked for a view gets it
  addressReady = true;
  window.addEventListener('hashchange', followAddress);
  if (EMBED_SETTINGS.live) followFile();
  if (RENDER.neural && !homeOpen()) setTimeout(fireSignal, 500);
  requestAnimationFrame(() => $('app').classList.remove('booting'));
  requestAnimationFrame(loop);
}
boot();
