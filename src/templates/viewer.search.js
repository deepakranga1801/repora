/* Repora viewer — search: by name, by several words, or with a query. */

let SEARCH = null, palSel = 0, palResults = [], palFound = [];
/** How the results are narrowed, and how many rows are drawn. */
const PALETTE = { kind: '', area: '', rows: 0 };
const MAX_SHOWN = 40;
const MAX_FOUND = 2000;
const QUERY_EXAMPLES = [
  ['Complex functions without tests', 'type:function complexity>10 tests=0 sort:complexity'],
  ['Most used files', 'kind:file fanin>0 sort:fanin limit:20'],
  ['Files in a dependency cycle', 'kind:file is:cyclic'],
];
const RESULT_KINDS = [['Files', (e) => e.kind === 'file'], ['Routes', (e) => e.type === 'route'], ['Components', (e) => e.kind === 'symbol' && ['component', 'page', 'view'].includes(e.type)], ['Functions and classes', (e) => e.kind === 'symbol'], ['Areas', (e) => e.kind === 'domain' || e.kind === 'module'], ['Outside the project', () => true]];
const resultKind = (e) => RESULT_KINDS.find(([, is]) => is(e))[0];
const resultArea = (e) => ancestorOfKind(e.id, 'domain') || '';

/** Scripts and fakes for testing, which are rarely what a reader looks for. */
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|mocks?)[-_./]/i;

function buildSearchIndex() {
  SEARCH = [];
  const ix = graphIndex(CUR.G);
  for (const n of CUR.byId.values()) {
    if (n.kind === 'project') continue;
    const name = displayName(n), route = n.meta && n.meta.path && n.meta.method ? `${n.meta.method} ${n.meta.path}` : n.meta && n.meta.pagePath ? n.meta.pagePath : '';
    const used = (n.metrics && n.metrics.fanIn) || 0;
    SEARCH.push({ id: n.id, name, ln: name.toLowerCase(), lp: (n.path || '').toLowerCase(), lr: route.toLowerCase(), kind: n.kind, type: n.type, route, used, test: isTestCode(ownerOf(ix, n.id)) || TEST_PATH.test(n.path || '') });
  }
  SEARCH.__for = CUR;
}

// ---------------------------------------------------------------- how well something matches
/** Where a word of the name starts: after a sign, or at a capital letter. */
const startsWord = (name, at) => at === 0 || !/[a-z0-9]/i.test(name[at - 1]) || (/[A-Z]/.test(name[at]) && !/[A-Z]/.test(name[at - 1]));
function scoreWord(e, w) {
  if (e.ln === w) return 100;
  const at = e.ln.indexOf(w);
  if (at === 0) return 80;
  if (at > 0) return startsWord(e.name, at) ? 68 : 58;
  if (e.lr.includes(w)) return 58;
  if (e.lp.includes(w)) return e.kind === 'symbol' && !/[/.]/.test(w) ? 20 : 40; // a file's own name says little about each function in it
  return 0;
}
/** Every word has to be found somewhere: in the name, the route or the path. */
function scoreEntry(e, words) {
  let sum = 0;
  for (const w of words) { const s = scoreWord(e, w); if (!s) return 0; sum += s; }
  return sum / words.length + Math.min(10, 2 * Math.log2(1 + e.used)) - (e.test ? 12 : 0)
    + ({ domain: 8, module: 5, file: 4, symbol: 2 }[e.kind] || 0) + (e.type === 'route' ? 4 : 0) - Math.min(6, e.ln.length / 12);
}
const wordsOf = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
/** All that match, the best first. Among equals, what is used most. */
function nameMatches(q) {
  const words = wordsOf(q), scored = [];
  if (!words.length) return [];
  for (const e of SEARCH) { const s = scoreEntry(e, words); if (s > 0) scored.push([s, e]); }
  return scored.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}
/** Names that hold the letters in this order, for when nothing holds the words: "invce" finds invoice. */
function looseMatches(q) {
  const letters = q.replace(/\s+/g, ''), found = [];
  if (letters.length < 3) return [];
  for (const e of SEARCH) {
    const first = e.ln.indexOf(letters[0]);
    let at = first, i = 1;
    while (at >= 0 && i < letters.length) { at = e.ln.indexOf(letters[i], at + 1); i++; }
    if (first < 0 || at < 0) continue;
    const spread = at - first + 1;
    if (spread <= letters.length * 2) found.push([spread * 2 + first + e.ln.length / 8 - Math.log2(1 + e.used), e]);
  }
  return found.sort((a, b) => a[0] - b[0]).slice(0, MAX_SHOWN).map((x) => x[1]);
}
/** Matches of a query, with the numbers it may have asked about. */
function queryMatches(text) {
  const r = queryGraph(CUR.G, text, MAX_FOUND);
  if (r.error) return { entries: [], problem: r.error };
  const byId = new Map(SEARCH.map((e) => [e.id, e]));
  return { entries: r.nodes.map((n) => byId.get(n.id)).filter(Boolean).map((e) => ({ ...e, detail: metricsLine(CUR.byId.get(e.id)) })), total: r.total, problem: 'Nothing matches this query.', query: true };
}
function metricsLine(n) {
  const m = n.metrics || {};
  return [n.path && `${n.path}${n.line ? ':' + n.line : ''}`, m.loc && `${fmt(m.loc)} lines`, m.complexity && `complexity ${m.complexity}`, `used by ${m.fanIn || 0}`].filter(Boolean).join(', ');
}

// ---------------------------------------------------------------- the palette
function openPalette() {
  if (!SEARCH || SEARCH.__for !== CUR) buildSearchIndex();
  $('palette').classList.remove('hidden');
  const inp = $('palette-input');
  inp.value = '';
  Object.assign(PALETTE, { kind: '', area: '' });
  newSearch('');
  inp.focus();
}
function closePalette() { $('palette').classList.add('hidden'); stage.focus(); }
/** What the palette offers before anything is typed: the way back, queries to start from, and the areas. */
function startEntries() {
  const byId = new Map(SEARCH.map((e) => [e.id, e])), entries = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);
  const titled = (title, list) => list.map((e, i) => (i ? e : { ...e, title }));
  return [
    ...titled('You looked at', entries(recentlySeen(5))),
    ...titled('Ask a question', exampleQuestions()),
    ...titled('Search by numbers', QUERY_EXAMPLES.map(([name, query]) => ({ name, query, kind: 'query', tag: 'search', detail: query }))),
    ...titled('Areas of the project', entries((CUR.kids.get(CUR.root.id) || []).map((d) => d.id))),
  ];
}
/** The name with each word of the search marked. */
function markedName(e, words) {
  const nm = h('div', { class: 'nm' }), hit = new Array(e.name.length).fill(false);
  for (const w of words) { const at = e.ln ? e.ln.indexOf(w) : -1; if (at >= 0) hit.fill(true, at, at + w.length); }
  for (let i = 0, j; i < e.name.length; i = j) {
    for (j = i + 1; j < e.name.length && hit[j] === hit[i]; j++);
    nm.append(hit[i] ? h('mark', { text: e.name.slice(i, j) }) : e.name.slice(i, j));
  }
  if (e.route && e.route !== e.name) nm.append(h('span', { class: 'muted', text: '  ' + e.route }));
  return nm;
}
function paletteRow(e, i, words) {
  const where = e.detail || pathOf(e.id).slice(1, -1).map(displayName).join(' › ') || (e.kind === 'domain' ? plural(CUR.byId.get(e.id).metrics.files || 0, 'file') : kindLabel(CUR.byId.get(e.id)));
  return h('div', { class: `pr${i === palSel ? ' active' : ''}${e.kind === 'query' ? ' all' : ''}`, role: 'option', 'aria-selected': i === palSel ? 'true' : 'false', onclick: (ev) => choose(i, ev.shiftKey), onmouseenter: () => { palSel = i; markPal(); } },
    h('span', { class: 'k', text: e.tag || (e.kind === 'symbol' ? e.type : e.kind) }), h('div', { class: 'main' }, markedName(e, words), h('div', { class: 'pth', text: where })),
    e.used && !e.detail && e.kind !== 'domain' && e.kind !== 'module' ? h('span', { class: 'u', text: `used by ${fmt(e.used)}` }) : null);
}
/** Starts a search from the top. The area and the kind that were chosen stay. */
function newSearch(text) { palSel = 0; runSearch(text); }
function runSearch(text) {
  const q = text.trim().toLowerCase();
  let found = { entries: [], problem: 'No matches. Try part of a file name, function, route path or area.' };
  const asked = q && askAnswer(text);
  if (!q) found.entries = startEntries();
  else if (asked) found = { problem: '', ...asked };
  else if (isQuery(text)) found = queryMatches(text);
  else {
    found.entries = nameMatches(q);
    if (!found.entries.length && /[a-z]\s*[:<>=]/.test(q)) found = queryMatches(text); // probably a misspelt field
    else if (!found.entries.length && LOOKS_ASKED.test(q)) { found.entries = exampleQuestions(); found.hint = 'Go on: name the code you are asking about. These are questions it can answer.'; found.fixed = true; }
    else if (!found.entries.length) { found.entries = looseMatches(q); found.hint = 'Nothing has these words. These names come closest.'; }
  }
  palFound = found.entries;
  narrow(q, found);
}
/** Draws the results that the chosen kind and area let through. */
function narrow(q, found) {
  const inKind = (e) => !PALETTE.kind || resultKind(e) === PALETTE.kind, inArea = (e) => !PALETTE.area || resultArea(e) === PALETTE.area;
  const again = () => { palSel = 0; narrow(q, found); $('palette-input').focus(); };
  const wide = clear($('palette-narrow'));
  wide.classList.toggle('hidden', !q || found.fixed || (palFound.length < 2 && !PALETTE.kind && !PALETTE.area));
  palResults = palFound;
  if (q && !found.fixed) {
    palResults = palFound.filter((e) => inKind(e) && inArea(e));
    wide.append(...narrowControls(inKind, inArea, again));
    if ((found.query || found.showAll) && palResults.length > 1) palResults = [showAllEntry(palResults, PALETTE.kind || PALETTE.area || !found.query ? palResults.length : found.total), ...palResults];
  }
  if (found.first) palResults = [...found.first, ...palResults];
  palSel = clamp(palSel, 0, Math.max(0, palResults.length - 1));
  PALETTE.rows = 0;
  const res = clear($('palette-results'));
  res.scrollTop = 0;
  if (found.answer) res.append(found.answer);
  if (found.hint && palResults.length) res.append(h('div', { class: 'pal-title', text: found.hint }));
  if (palResults.length) morePaletteRows();
  else if (palFound.length || found.problem) res.append(h('div', { class: 'empty', style: 'padding:14px', text: palFound.length ? 'Nothing of this kind here. Choose “All” or another area.' : found.problem }));
}
function showAllEntry(list, total) {
  const shown = Math.min(MAX_SHOWN, list.length);
  return { name: total > shown ? `Show the first ${shown} of ${fmt(total)} on the chart` : `Show all ${shown} on the chart`, kind: 'query', tag: 'show', ids: list.slice(0, shown).map((e) => e.id), detail: 'Selects them, so that you can isolate them or see how they are linked' };
}
/** A button for each kind of result and a menu of areas, each with its count. */
function narrowControls(inKind, inArea, again) {
  const kinds = new Map(), areas = new Map();
  let all = 0;
  for (const e of palFound) {
    if (inArea(e)) { all++; kinds.set(resultKind(e), (kinds.get(resultKind(e)) || 0) + 1); }
    if (inKind(e)) areas.set(resultArea(e), (areas.get(resultArea(e)) || 0) + 1);
  }
  const chip = (kind, label, n) => h('button', { type: 'button', class: `pal-kind${PALETTE.kind === kind ? ' active' : ''}`, 'aria-pressed': String(PALETTE.kind === kind), onclick: () => { PALETTE.kind = kind; again(); } }, label, h('span', { text: ` ${fmt(n)}` }));
  if (PALETTE.kind && !kinds.has(PALETTE.kind)) kinds.set(PALETTE.kind, 0);
  if (PALETTE.area && !areas.has(PALETTE.area)) areas.set(PALETTE.area, 0);
  const parts = [chip('', 'All', all), ...RESULT_KINDS.filter(([k]) => kinds.has(k)).map(([k]) => chip(k, k, kinds.get(k)))];
  if (areas.size > 1 || PALETTE.area) {
    const menu = h('select', { 'aria-label': 'Area', onchange: (e) => { PALETTE.area = e.target.value; again(); } }, h('option', { value: '', text: 'In every area' }),
      [...areas].filter(([id]) => id).sort((a, b) => b[1] - a[1]).map(([id, n]) => h('option', { value: id, text: `${displayName(CUR.byId.get(id))} (${fmt(n)})` })));
    menu.value = PALETTE.area;
    parts.push(menu);
  }
  return parts;
}
/** The next rows, below a button for those after them. */
function morePaletteRows() {
  const res = $('palette-results'), q = $('palette-input').value, words = isQuery(q) || readQuestion(q) ? [] : wordsOf(q), to = Math.min(palResults.length, PALETTE.rows + MAX_SHOWN);
  const old = res.querySelector('.more');
  if (old) old.remove();
  for (let i = PALETTE.rows; i < to; i++) {
    if (palResults[i].title) res.append(h('div', { class: 'pal-title', text: palResults[i].title }));
    res.append(paletteRow(palResults[i], i, words));
  }
  PALETTE.rows = to;
  const left = palResults.length - to;
  if (left) res.append(h('button', { class: 'btn small more', type: 'button', text: `Show ${fmt(Math.min(MAX_SHOWN, left))} more of ${fmt(left)}`, onclick: () => { morePaletteRows(); $('palette-input').focus(); } }));
}
/** Selects several nodes and brings them all into view. */
function showNodes(ids) {
  const known = ids.filter((id) => CUR.byId.has(id));
  hideHome();
  if (known.length < 2) { if (known.length) navigateTo(known[0]); return; }
  if (['flow', 'deps'].includes(STATE.view) || (RENDER.neural && !known.every(isNeuron))) setView('universe', { fit: false });
  if (INSIDE_VIEWS.has(STATE.view)) showInDial(known); else known.forEach(reveal);
  STATE.selected = known; STATE.focus = known[known.length - 1];
  render({ fit: true });
  openInspector(STATE.focus);
}
function markPal() {
  $('palette-results').querySelectorAll('.pr').forEach((el, i) => {
    el.classList.toggle('active', i === palSel); el.setAttribute('aria-selected', String(i === palSel));
    if (i === palSel) el.scrollIntoView({ block: 'nearest' });
  });
}
function choose(i, add) {
  const e = palResults[i];
  if (!e) return;
  if (e.query) { $('palette-input').value = e.query; newSearch(e.query); $('palette-input').focus(); return; }
  closePalette();
  if (e.run) { e.run(); return; }
  if (e.ids) { showNodes(e.ids); return; }
  if (add) { if (!STATE.selected.includes(e.id)) STATE.selected.push(e.id); STATE.focus = e.id; if (INSIDE_VIEWS.has(STATE.view)) showInDial(STATE.selected.slice()); else reveal(e.id); render({ fit: false }); openInspector(e.id); focusOn(e.id); return; }
  navigateTo(e.id);
}
$('palette-input').addEventListener('input', (ev) => { newSearch(ev.target.value); });
$('palette-input').addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowDown') {
    palSel = Math.max(0, Math.min(palResults.length - 1, palSel + 1));
    if (palSel >= PALETTE.rows && palResults.length) morePaletteRows();
    markPal(); ev.preventDefault();
  } else if (ev.key === 'ArrowUp') { palSel = Math.max(0, palSel - 1); markPal(); ev.preventDefault(); }
  else if (ev.key === 'Enter') { choose(palSel, ev.shiftKey); ev.preventDefault(); }
});
$('palette').addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { closePalette(); ev.preventDefault(); ev.stopPropagation(); } }); // from the buttons too
$('palette').addEventListener('click', (ev) => { if (ev.target === $('palette')) closePalette(); });
