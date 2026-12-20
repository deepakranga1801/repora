/* Repora viewer — questions in everyday words: the search box answers them, and the Flows view draws the way it found. */

/** Which code the reader meant by each name of the question, when they chose another than the first. */
const ASK = { text: '', about: '', to: '' };
const MOST_MEANINGS = 8;
/** What a link says about the code at its end, and about the code it starts from. */
const LINK_SAYS = {
  calls: ['is called', 'calls it'], injects: ['is handed in', 'has it handed in'], renders: ['is shown', 'shows it'], 'renders-view': ['is shown', 'shows it'],
  'routes-to': ['answers the request', 'is answered by it'], 'uses-middleware': ['checks the request first', 'is checked by it'], 'uses-model': ['is the data it works with', 'works with its data'],
  'http-call': ['is asked over the network', 'asks it over the network'], event: ['is told by an event', 'tells it by an event'], queue: ['is handed the job', 'hands it a job'],
  navigates: ['is opened', 'opens it'], extends: ['is built on', 'builds on it'], tests: ['is tested', 'tests it'], imports: ['is imported', 'imports it'], requires: ['is imported', 'imports it'],
};
const linkSays = (e, end) => (LINK_SAYS[e.type] || ['is used', 'uses it'])[end === 'target' ? 0 : 1] + (e.certainty === 'inferred' ? ' (likely)' : '');
const whereIs = (n) => (n.path ? `in ${n.path}${n.line ? ':' + n.line : ''}` : kindLabel(n).toLowerCase());
const nameOfCode = (id) => shownName(graphIndex(CUR.G), CUR.byId.get(id));

// ---------------------------------------------------------------- what a name means
const KIND_WORD = /\s+(?:function|method|class|component|page|route|endpoint|file|module|area|folder|part|package|model)$/i;
/** The code a name can mean, the likeliest first. Names that are exactly the same come before those that only hold it. */
function meaningsOf(name) {
  const known = (list) => list.filter((e) => graphIndex(CUR.G).byId.has(e.id));
  const exactly = (text) => known(nameMatches(text)).filter((e) => [e.ln, e.lp, e.lr, e.id.replace(/^\w+:/, '').toLowerCase()].includes(text));
  const full = name.toLowerCase(), short = full.replace(KIND_WORD, ''), stores = /^(?:databases?|data ?base|db|data store)$/.test(short) ? known(SEARCH.filter((e) => e.type === 'database')) : [];
  if (stores.length) return [...stores, ...exactly(full)];
  for (const text of new Set([full, short, short.replace(/\s+/g, '')])) { const same = exactly(text); if (same.length) return same; }
  for (const text of new Set([full, short, short.replace(/[.#]/g, ' ')])) { const found = known(nameMatches(text)); if (found.length) return found; }
  return [];
}
/** One name of the question with what it can mean, what the reader chose first. */
function nameAsked(key, name) {
  const found = meaningsOf(name), chosen = found.filter((e) => e.id === ASK[key]);
  return { key, name, found, ids: (chosen.length ? chosen : found.slice(0, MOST_MEANINGS)).map((e) => e.id) };
}
/** A menu for each name that can mean several things, set to what the answer is about. */
function meaningMenus(names, meant) {
  const ix = graphIndex(CUR.G), menus = names.map((x, i) => {
    const list = x.found.slice(0, MOST_MEANINGS);
    if (list.length < 2) return null;
    if (!list.some((e) => e.id === meant[i])) list.push(...x.found.filter((e) => e.id === meant[i]));
    const menu = h('select', { 'aria-label': `What “${x.name}” means`, onchange: (ev) => { ASK[x.key] = ev.target.value; runSearch($('palette-input').value); $('palette-input').focus(); } },
      ...list.map((e) => { const n = CUR.byId.get(e.id); return h('option', { value: e.id, text: `${shownName(ix, n)} — ${n.path && n.path !== n.name ? n.path : kindLabel(n)}` }); }));
    menu.value = meant[i];
    return h('label', null, `“${x.name}” is `, menu);
  }).filter(Boolean);
  return menus.length ? h('div', { class: 'ask-names' }, ...menus) : null;
}

// ---------------------------------------------------------------- the answers
const answerBox = (text, names, meant, ...more) => h('div', { class: 'ask-answer', role: 'status' }, h('p', { class: 'lead', text }), ...more.filter(Boolean).map((t) => h('p', { class: 'basis', text: t })), meaningMenus(names, meant));
const entriesOf = (rows) => { const byId = new Map(SEARCH.map((e) => [e.id, e])); return rows.filter((r) => byId.has(r.id)).map((r) => ({ ...byId.get(r.id), name: nameOfCode(r.id), detail: r.detail })); };
const askAction = (name, detail, run) => ({ kind: 'query', tag: 'show', name, detail, run });

/** The answer to a question as results for the palette, or null when the text is none. */
function askAnswer(text) {
  const q = readQuestion(text);
  if (!q) return null;
  if (ASK.text !== text) Object.assign(ASK, { text, about: '', to: '' });
  const names = [nameAsked('about', q.about), ...(q.to ? [nameAsked('to', q.to)] : [])], unknown = names.find((x) => !x.found.length);
  if (unknown) {
    const close = looseMatches(unknown.name.toLowerCase());
    return { question: true, entries: close, answer: answerBox(`Nothing here is called “${unknown.name}”.`, [], [], close.length ? 'These names come closest.' : 'Try part of a file name, function, route or area.') };
  }
  return { question: true, ...ANSWERS[q.kind](names) };
}
const ANSWERS = {
  route: answerRoute,
  uses: (names) => answerLinks(names, 'out'),
  'used-by': (names) => answerLinks(names, 'in'),
  change(names) {
    const id = names[0].ids[0], r = impactOf(id), rows = r.affected.map((a) => ({ id: a.id, detail: `${a.distance > 1 ? `${a.distance} steps away` : linkSays(a.via, 'source')}, ${whereIs(CUR.byId.get(a.id) || a)}` }));
    return {
      entries: entriesOf(rows), answer: answerBox(`${impactSays(r, nameOfCode(id))}.`, names, [id]),
      first: [askAction('Plan this change', 'What to edit, what to check and which tests to run', () => openPlan(id))],
    };
  },
  tests(names) {
    const id = names[0].ids[0], { tests } = impactOf(id), name = nameOfCode(id);
    return { entries: entriesOf(tests.map((t) => ({ id: t.id, detail: t.reason }))), answer: answerBox(tests.length ? `${plural(tests.length, 'test file')} ${tests.length === 1 ? 'reaches' : 'reach'} ${name}.` : `No test was found that reaches ${name}.`, names, [id]) };
  },
  about(names) {
    const id = names[0].ids[0];
    return { entries: entriesOf([{ id, detail: `${kindLabel(CUR.byId.get(id))}, ${whereIs(CUR.byId.get(id))}` }]), answer: answerBox(summarize(CUR.G, id).text, names, [id]) };
  },
};
/** What uses a part of the code, or what it uses. For a function the other functions, for a file or area the other files. */
function answerLinks(names, dir) {
  const id = names[0].ids[0], ix = graphIndex(CUR.G), name = nameOfCode(id), far = dir === 'in' ? 'source' : 'target', ends = new Map();
  for (const { links } of linkPartners(insideOf(ix, id), dir)) {
    for (const e of links) { const end = CUR.byId.get(id).kind === 'symbol' ? CUR.byId.get(e[far]) : ownerOf(ix, e[far]); if (end) addToList(ends, end.id, e); }
  }
  const test = (end) => (isTestCode(ownerOf(ix, end)) ? 1 : 0), rows = [...ends].sort((a, b) => test(a[0]) - test(b[0])); // the closest ties come first already
  const detail = ([end, links]) => ({ id: end, detail: `${[...new Set(links.map((e) => linkSays(e, far)))].slice(0, 3).join(', ')}, ${whereIs(CUR.byId.get(end))}` });
  const tests = rows.filter(([end]) => test(end)).length, where = plural(rows.length, 'place');
  const says = !rows.length ? (dir === 'in' ? `Nothing was found that uses ${name}.` : `${name} uses no other code that was found.`)
    : dir === 'in' ? `${name} is used in ${where}${tests ? `, ${tests === rows.length ? 'all' : fmt(tests)} of them in tests` : ''}.` : `${name} uses code in ${where}.`;
  return { entries: entriesOf(rows.map(detail)), answer: answerBox(says, names, [id]), showAll: true };
}

function answerRoute(names) {
  const [a, b] = names, route = routeBetween(CUR.G, a.ids, b.ids), meant = [route.from, route.to], flow = askedFlow(route), [from, to] = meant.map(nameOfCode);
  const steps = route.steps.slice(1).length, [first, last] = route.backwards ? [to, from] : [from, to];
  const same = route.from === route.to ? `${from} is both ends of this question.` : insideOf(graphIndex(CUR.G), route.from).has(route.to) ? `${to} is part of ${from}.` : `${from} is part of ${to}.`;
  const says = {
    runs: steps === 1 ? `${first} reaches ${last} directly.` : `${first} reaches ${last} in ${steps} steps.`,
    files: `${first} is linked to ${last}, but only through files that use each other.`,
    same, none: `No way was found between ${from} and ${to}.`,
  }[route.how];
  const notes = [
    route.backwards ? `${from} does not reach ${to}. It is the other way round.` : '',
    route.how === 'files' ? 'No chain of calls was found, so this says what could run, not what does.' : '',
    route.how === 'none' ? 'Links that are only made while the program runs cannot be seen in the code.' : '',
    steps > 1 ? 'This is the shortest way. There may be others.' : '',
  ].filter(Boolean).join(' ');
  return {
    fixed: true, answer: answerBox(says, names, meant, notes),
    first: flow ? [askAction('Show this way in Flows', 'Draws the steps side by side, with the evidence for each', () => showAsked(flow))] : [],
    entries: entriesOf(route.steps.map(({ id, link }, i) => ({ id, detail: `${i ? `${i}. ${linkSays(link, 'target')}` : 'Starts here'}, ${whereIs(CUR.byId.get(id))}` }))),
  };
}

// ---------------------------------------------------------------- the way as a flow
/** A found way as a flow that the Flows view can draw. Null when there is none. */
function askedFlow(route) {
  if (route.steps.length < 2) return null;
  const ends = [route.from, route.to], [a, b] = (route.backwards ? ends.slice().reverse() : ends).map(nameOfCode);
  return {
    id: `asked:${ends.join('|')}`, kind: 'asked', asked: ends, title: `How ${a} reaches ${b}`, subtitle: route.how === 'files' ? 'through files that use each other' : '',
    certainty: route.steps.some((s) => s.link && s.link.certainty === 'inferred') ? 'inferred' : 'confirmed',
    nodes: route.steps.map(({ id }) => { const n = CUR.byId.get(id); return { id, nodeId: id, label: shownName(graphIndex(CUR.G), n), layer: guessLayer(n), detail: n.path ? `${n.path}${n.line ? ':' + n.line : ''}` : '' }; }),
    edges: route.steps.slice(1).map(({ id, link }, i) => ({ from: route.steps[i].id, to: id, ...link })),
  };
}
/** Keeps the last questions in the list of flows, the newest first. */
function keepAsked(flow) {
  CUR.asked = [flow, ...(CUR.asked || []).filter((f) => f.id !== flow.id)].slice(0, 5);
  return flow;
}
function showAsked(flow) {
  STATE.flowSel = { kind: 'flow', flow: keepAsked(flow) }; STATE.selected = []; STATE.focus = null;
  closeInspector();
  setView('flow');
  setTimeout(() => { if (RENDER.flow === flow) tracePackets(RENDER.edges.filter((e) => !e.tree)); }, 700);
}
/** The flow that the ends in an address ask for, if this scan still links them. */
function askedAgain(ends) {
  const [from, to] = String(ends).split('|'), flow = CUR.byId.has(from) && CUR.byId.has(to) && askedFlow(routeBetween(CUR.G, [from], [to]));
  return flow ? keepAsked(flow) : null;
}

// ---------------------------------------------------------------- questions to start from
/** Questions about this very project that have an answer, for a reader who does not know what can be asked. */
function exampleQuestions() {
  if (CUR.examples) return CUR.examples;
  const ix = graphIndex(CUR.G), code = CUR.G.nodes.filter((n) => n.kind === 'file' && n.metrics.fanIn && n.type !== 'style' && !isTestCode(n)).sort((a, b) => b.metrics.fanIn - a.metrics.fanIn);
  const starts = CUR.G.nodes.filter((n) => n.type === 'route' || n.type === 'page').slice(0, 40), ends = CUR.G.nodes.filter((n) => n.type === 'database' || (n.type === 'model' && n.kind === 'symbol')).map((n) => n.id);
  const asks = [];
  for (const n of starts) { // the first that gets to the data
    const r = ends.length && routeBetween(CUR.G, [n.id], ends.slice(0, 40));
    if (r && r.how === 'runs' && !r.backwards && r.steps.length > 2) { asks.push(['How does one thing reach another?', `how does ${n.type === 'route' ? n.name : n.path} reach ${nameOfCode(r.to)}`]); break; }
  }
  const unique = (n) => (ix.sharedFiles.has(n.name) ? n.path : n.name);
  if (!asks.length && code[0]) {
    const user = (ix.inc.get(code[0].id) || []).map((e) => ownerOf(ix, e.source)).find((n) => n && n.kind === 'file' && n.id !== code[0].id && !isTestCode(n));
    if (user) asks.push(['How does one thing reach another?', `how does ${unique(user)} reach ${unique(code[0])}`]);
  }
  if (code[0]) asks.push(['What uses this?', `what uses ${unique(code[0])}`]);
  if (code[1] || code[0]) asks.push(['What breaks if I change this?', `what breaks if I change ${unique(code[1] || code[0])}`]);
  return (CUR.examples = asks.map(([detail, query]) => ({ kind: 'query', tag: 'ask', name: capital(query) + '?', query: capital(query) + '?', detail })));
}
const LOOKS_ASKED = /^(?:how|what|which|who|where|why|when|does|do|can|is|are)\s+\S/;
/** Opens the search box with the start of a question. */
function askHow() { openPalette(); $('palette-input').value = 'How does '; newSearch('How does '); $('palette-input').focus(); }
