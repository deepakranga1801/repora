/* Repora viewer — the summary: what the project is, in plain words, before any chart. Everything on it leads to the place it is about. */

let homeShown = false;
const homeOpen = () => homeShown;
function openHome() {
  homeShown = true;
  hideCode();
  drawHome();
  coverChart();
  markHome();
  noteAddress();
}
/** Takes the summary away and leaves the chart as it is. */
function hideHome() {
  if (!homeShown) return;
  homeShown = false;
  $('home').classList.add('hidden');
  coverChart();
  markHome();
}
/** From the summary to the chart, which comes to rest as it does when it is opened. */
function leaveHome() {
  hideHome();
  noteAddress();
  openingTurn();
  if (RENDER.neural) fireSignal();
  stage.focus();
}
/** The bar on the left says where the reader is: at the summary or in a view. */
function markHome() {
  for (const b of document.querySelectorAll('#view-tabs button')) {
    const on = b.id === 'home-tab' ? homeShown : !homeShown && b.getAttribute('data-view') === tabOf(STATE.view);
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
}
/** Keys while the summary is open: Enter and Space press what has the focus, and the arrows scroll. Returns true when the chart must not hear the key. */
const homeKey = (key) => !/^[1-5gpbm]$/i.test(key);

// ---------------------------------------------------------------- what is said
/** Findings in everyday words: for one place and for several. */
const CARE_WORDS = {
  security: ['place handles a secret or makes a risky call', 'places handle secrets or make risky calls'],
  cycles: ['group of files needs each other in a circle', 'groups of files need each other in a circle'],
  boundaries: ['link skips a layer of the program', 'links skip a layer of the program'],
  complexity: ['piece of code is hard to follow', 'pieces of code are hard to follow'],
  coupling: ['file is tied to very many others', 'files are tied to very many others'],
  size: ['file is very long', 'files are very long'],
  tests: ['file has no test that uses it directly', 'files have no test that uses them directly'],
  duplication: ['stretch of code is there twice', 'stretches of code are there twice'],
  'dead-code': ['piece of code looks unused', 'pieces of code look unused'],
};
const SHAPE_WORDS = [[85, 'In good shape'], [70, 'Mostly in good shape'], [55, 'Needs some care'], [40, 'Needs care in many places'], [-Infinity, 'At risk']];
/** The topics with findings that matter, the gravest first. Small findings are left to the Health view. */
function homeCare(G) {
  const topics = new Map();
  for (const i of G.health.issues || []) {
    if (sevRank(i.severity) > 2 || !CARE_WORDS[i.category]) continue;
    const t = topics.get(i.category) || { key: i.category, places: new Set(), rank: 5 };
    t.places.add(i.category === 'cycles' ? i.id : `${i.nodeId}:${i.category === 'security' ? i.line : ''}`);
    t.rank = Math.min(t.rank, sevRank(i.severity));
    topics.set(i.category, t);
  }
  return [...topics.values()].map((t) => ({ ...t, n: t.key === 'cycles' ? (G.health.cycles || []).length || t.places.size : t.places.size }))
    .sort((a, b) => a.rank - b.rank || b.n - a.n);
}
/** What changed since the scan before, or null when there is none or nothing did. */
function homeChange() {
  const scans = CUR.snapshots, { a, b } = latestChange();
  if (scans.length < 2 || a === b) return null;
  const found = [...diffSnapshots(scans[a], scans[b]).status.values()], count = (kind) => found.filter((x) => x === kind).length;
  const said = [['changed', count('modified')], ['added', count('added')], ['removed', count('removed')]].filter(([, n]) => n).map(([word, n]) => `${fmt(n)} ${word}`);
  return said.length ? { when: fmtDate(scans[a].createdAt), said: listed(said), from: scans[a].score, to: scans[b].score } : null;
}

// ---------------------------------------------------------------- ways in
function homeTour(area) {
  hideHome();
  STATE.panel = 'guide';
  openGuide(area);
  refitSoon();
}
function homeStop(stop) {
  hideHome();
  CUR.guideArea = ''; STATE.panel = 'guide'; panelShown = null;
  visitStop(guideOf(CUR.G), stop);
}
function homeHealth(topic) {
  setView('health');
  if (topic && healthState().topic !== topic) chooseTopic(topic);
}

// ---------------------------------------------------------------- drawing
const homePart = (title, note, ...kids) => h('section', { class: 'home-part' }, h('h3', { text: title }), note ? h('p', { class: 'muted', text: note }) : null, ...kids);
function drawHome() {
  const G = CUR.G, guide = guideOf(G), screen = clear($('home')), parts = homeAreas(guide);
  screen.append(h('div', { class: 'home-page' },
    h('header', { class: 'home-head' },
      h('div', null,
        PROJECTS.length > 1 ? homeProjects() : null,
        h('h2', { text: G.project.name }),
        h('p', { class: 'home-about', text: guide.about }),
        guide.builtWith.length ? h('p', { class: 'muted', text: `Built with ${listed(guide.builtWith.slice(0, 6), 6)}.` }) : null,
        homeDoors(guide)),
      parts.dial),
    h('div', { class: 'home-cols' },
      h('div', null, parts.list),
      h('div', null, homeReading(guide), homeRequest(guide), homeHealthPart(G), homeChangePart())),
    h('p', { class: 'muted home-note', text: `Scanned ${fmtDate(G.generatedAt)}. Read from the code and its comments; nothing here was written by a language model.` })));
  screen.classList.remove('hidden');
  screen.scrollTop = 0;
}
function homeProjects() {
  const pick = h('select', { 'aria-label': 'Project', onchange: () => { selectProject(+pick.value); openHome(); } }, PROJECTS.map((g, i) => h('option', { value: i, text: g.project.name })));
  pick.value = String(STATE.pi);
  return h('label', { class: 'home-projects' }, `One of ${PROJECTS.length} projects in this page`, pick);
}
function homeDoors(guide) {
  const door = (label, title, run, primary) => h('button', { class: `btn${primary ? ' primary' : ''}`, type: 'button', text: label, title, onclick: run });
  return h('div', { class: 'home-doors' },
    guide.chapters.length ? door('Take the tour', 'What to read first, and why (G)', () => homeTour(''), true) : null,
    door('Open the chart', 'The whole project as a picture (Esc)', leaveHome, !guide.chapters.length),
    door('Plan a change', 'See what a change would touch, before you write it (P)', () => openPlan()),
    door('Search', 'Find a file or function by name (Ctrl K)', openPalette));
}
/** The files of each area, the most used first. */
function filesByArea(G) {
  const files = new Map();
  for (const n of G.nodes) if (n.kind === 'file' && n.domain) addToList(files, n.domain, n);
  for (const list of files.values()) list.sort((a, b) => (b.metrics.fanIn || 0) - (a.metrics.fanIn || 0));
  return files;
}
/** The parts of the project as a list, and as a ring in which each has its share of the files. */
function homeAreas(guide) {
  const files = filesByArea(CUR.G), ix = graphIndex(CUR.G), inArea = (a) => files.get(a.name) || [];
  const onlyTests = (a) => (inArea(a).filter(isTestCode).length * 2 > inArea(a).length ? 1 : 0); // what a project is made of comes before what checks it
  const areas = [...guide.areas].sort((a, b) => onlyTests(a) - onlyTests(b)), total = areas.reduce((sum, a) => sum + a.files, 0), arcs = new Map(), rows = new Map(), R = 92;
  const ring = sv('svg', { class: 'home-dial', viewBox: '-120 -120 240 240', role: 'img', 'aria-label': `${plural(areas.length, 'part')}, each with its share of the files` });
  const light = (id, on) => { for (const el of [arcs.get(id), rows.get(id)]) if (el) el.classList.toggle('lit', on); middle.textContent = on ? plural(areas.find((a) => a.id === id).files, 'file') : plural(total, 'file'); };
  const listen = (el, id) => { for (const [type, on] of [['pointerenter', true], ['focus', true], ['pointerleave', false], ['blur', false]]) el.addEventListener(type, () => light(id, on)); };
  const round = 2 * Math.PI * R;
  let at = 0;
  for (const a of areas) {
    const share = total ? (a.files / total) * round : 0, gap = Math.min(2.5, share / 3);
    const arc = sv('circle', { r: R, class: 'home-arc', stroke: nodeColor(CUR.byId.get(a.id)), 'stroke-dasharray': `${Math.max(0.1, share - gap)} ${round}`, 'stroke-dashoffset': -at, transform: 'rotate(-90)' });
    arc.append(sv('title', null, `${a.name}, ${plural(a.files, 'file')}`));
    arc.addEventListener('click', () => homeTour(a.id));
    listen(arc, a.id);
    arcs.set(a.id, arc); ring.append(arc);
    at += share;
  }
  const middle = sv('text', { 'text-anchor': 'middle', y: 6 }, plural(total, 'file'));
  ring.append(sv('circle', { r: R + 14, class: 'home-rim' }), middle);
  const list = h('div');
  listSome(list, areas, (a) => {
    const key = inArea(a).filter((n) => n.metrics.fanIn && n.type !== 'style').slice(0, 3).map((n) => shownName(ix, n));
    const row = h('button', { class: 'home-area', type: 'button', style: `--c:${nodeColor(CUR.byId.get(a.id))}`, onclick: () => homeTour(a.id) },
      h('b', { text: a.name }), h('span', { text: a.summary }), key.length ? h('span', { text: `Most used: ${listed(key)}` }) : null, a.relies.length ? h('small', { text: `Relies on ${listed(a.relies)}` }) : null);
    rows.set(a.id, row); listen(row, a.id);
    return row;
  }, 'home-areas', 8, new Map());
  return { dial: ring, list: homePart('What it is made of', 'Choose a part to see what to read in it.', list) };
}
function homeReading(guide) {
  const stops = guide.chapters.filter((c) => !c.flow).flatMap((c) => c.stops.slice(0, 2)).slice(0, 4);
  if (!stops.length) return null;
  return homePart('Read these first', '', h('ol', { class: 'home-stops' }, stops.map((s) => h('li', null, h('button', { type: 'button', title: s.path || s.name, onclick: () => homeStop(s) }, h('b', { text: shortPath(s.name) }), h('span', { text: s.why }))))));
}
/** One request from its first step to its last, when the project answers requests. */
function homeRequest(guide) {
  const id = (guide.chapters.find((c) => c.flow) || {}).flow, flow = id && flowsOf(CUR.G).find((f) => f.id === id);
  if (!flow) return null;
  const steps = flowPath(graphIndex(CUR.G), flow);
  return homePart('How one request travels', '', h('ol', { class: 'home-steps' }, steps.map((s) => h('li', null, h('button', { type: 'button', title: s.n.path || s.n.name, onclick: () => { hideHome(); navigateTo(s.n.id); } }, h('b', { text: shownName(graphIndex(CUR.G), s.n) }), h('span', { text: capital(LAYER_LABEL[s.layer] || s.layer) }))))),
    h('button', { class: 'btn small', type: 'button', text: 'See all requests', onclick: () => { STATE.flowSel = { kind: 'flow', flow }; setView('flow'); } }));
}
function homeHealthPart(G) {
  const care = homeCare(G), score = Math.round(G.health.score), words = SHAPE_WORDS.find(([from]) => score >= from)[1];
  return homePart('How it is doing', '', h('p', { class: 'home-shape' }, h('b', { text: words }), ` Health ${score} of 100.`),
    care.length ? h('div', { class: 'home-care' }, care.slice(0, 3).map((t) => h('button', { type: 'button', title: 'See where', onclick: () => homeHealth(t.key) }, h('b', { text: fmt(t.n) }), h('span', { text: CARE_WORDS[t.key][t.n === 1 ? 0 : 1] }))))
      : h('p', { class: 'muted', text: 'The scan found nothing that stands out.' }),
    h('button', { class: 'btn small', type: 'button', text: 'See the health report', onclick: () => homeHealth('') }));
}
function homeChangePart() {
  const c = homeChange();
  if (!c) return null;
  const score = c.from === c.to ? '' : ` Health went from ${fmt(c.from)} to ${fmt(c.to)}.`;
  return homePart('Since the scan before', '', h('p', { text: `Files: ${c.said} since ${c.when}.${score}` }), h('button', { class: 'btn small', type: 'button', text: 'See what changed', onclick: () => setView('change') }));
}
