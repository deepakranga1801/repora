/* Repora viewer — the Code screen: the code of one function between the code that calls it and what it calls.
 * Pages hold code only when they were made with --include-code. */

/** The code of each project, for pages that carry it. */
const CODE_OF = new WeakMap();
/** `trail` is the way the reader came, the open code last. */
const CODE = { trail: [], whole: false, line: 0, shown: new Map() };
const codeOpen = () => CODE.trail.length > 0;
const codeNow = () => CUR.byId.get(CODE.trail[CODE.trail.length - 1]);
const projectCode = () => CODE_OF.get(CUR.G) || null;
const codeText = (path) => { const code = projectCode(); return code && path && Object.hasOwn(code.files, path) ? code.files[path] : null; };
const hasCode = (n) => !!n && (n.kind === 'file' || n.kind === 'symbol') && codeText(n.path) != null;
/** Files split into lines, kept because callers are read as often as the code in the middle. */
const LINES = new Map();
function codeLines(path) {
  const key = `${STATE.pi}:${path}`;
  if (!LINES.has(key)) { if (LINES.size > 200) LINES.clear(); LINES.set(key, codeText(path).split(/\r?\n/)); }
  return LINES.get(key);
}

// ---------------------------------------------------------------- reading code: just enough to tell words, texts and comments apart
const KEYWORDS = new Set(('abstract and as async await base bool boolean break byte case catch char class const constexpr continue def default defer del delete do double elif else end enum except export extends extern '
  + 'false final finally float fn for foreach from func function global go goto if impl implements import in include inline instanceof int interface internal is lambda let long loop match mod module mut namespace new nil None not null nullptr of '
  + 'operator or override package pass private protected pub public raise readonly record ref require return sealed select self short signed sizeof static string struct super switch template this throw throws trait true True False try type typedef typeof '
  + 'undefined union unless unsafe unsigned until use using val var virtual void volatile when where while with yield').split(' '));
const HASH_COMMENTS = new Set(['python', 'ruby', 'php', 'graphql']);
const REGEX_LANGUAGES = new Set(['javascript', 'typescript', 'vue', 'svelte']);
const CODE_PARTS = /(\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$)|\/\/[^\n]*)|("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?)|(`)|([A-Za-z_$][\w$]*)|(\d[\w.]*)|(\s+)|([\s\S])/y;
/** After one of these, a slash begins a regular expression and does not divide. */
const BEFORE_REGEX = /[=(,:;!&|?{}[+>]$|^(?:return|case|typeof|of|in)$/;

/** Reads code into [kind, text] pieces: comment, text, word, key, number or other. */
class CodeReader {
  constructor(source, language) {
    this.source = source; this.language = language;
    this.out = []; this.at = 0; this.depth = 0; this.before = '';
    this.templates = []; // the depth of braces at which each open `${` ends
  }
  put(kind, text) { this.out.push([kind, text]); this.at += text.length; if (kind !== 'comment' && text.trim()) this.before = text; }
  take(re) { re.lastIndex = this.at; const m = re.exec(this.source); return m && m[0]; }
  /** From after a backtick, or after the brace that ends a `${…}`, to the next backtick or `${`. */
  template() {
    const text = this.take(/(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{|$)/y) || this.source.slice(this.at);
    this.put('text', text);
    if (text.endsWith('${')) { this.templates.push(this.depth); this.depth++; }
  }
  /** What only some languages have. */
  special() {
    const { source, at, language } = this;
    if (source[at] === '#' && source[at + 1] !== '[' && HASH_COMMENTS.has(language)) return ['comment', this.take(/#[^\n]*/y)];
    if (source[at] === '`' && language === 'go') return ['text', this.take(/`[^`]*`?/y)];
    if (language === 'rust' && source.startsWith('/*', at)) return ['comment', this.nestedComment()];
    if (source[at] === "'" && language === 'rust') return ['other', this.take(/'[A-Za-z_]\w*(?!')/y)]; // a lifetime
    if (source[at] === '/' && !/^[/*]$/.test(source[at + 1]) && REGEX_LANGUAGES.has(language) && (!this.before || BEFORE_REGEX.test(this.before))) return ['text', this.take(/\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y)];
    return ['other', null];
  }
  nestedComment() {
    const marks = /\/\*|\*\//g; let open = 0, m;
    marks.lastIndex = this.at;
    while ((m = marks.exec(this.source))) { open += m[0] === '/*' ? 1 : -1; if (!open) return this.source.slice(this.at, marks.lastIndex); }
    return this.source.slice(this.at);
  }
  sign(text) {
    if (text === '{') this.depth++;
    if (text === '}') this.depth--;
    this.put('other', text);
    if (text === '}' && this.templates.length && this.depth === this.templates[this.templates.length - 1]) { this.templates.pop(); this.template(); }
  }
  read() {
    while (this.at < this.source.length) {
      const [kind, text] = this.special();
      if (text) { this.put(kind, text); continue; }
      CODE_PARTS.lastIndex = this.at;
      const [, comment, quoted, backtick, word, number, space, sign] = CODE_PARTS.exec(this.source);
      if (comment) this.put('comment', comment);
      else if (quoted) this.put('text', quoted);
      else if (backtick) { this.put('text', backtick); this.template(); }
      else if (word) this.put(KEYWORDS.has(word) ? 'key' : 'word', word);
      else if (number) this.put('number', number);
      else if (space) this.put('other', space);
      else this.sign(sign);
    }
    return this.out;
  }
}
const readCode = (source, language) => new CodeReader(source, language).read();

// ---------------------------------------------------------------- what is shown, and on which lines it calls
/** Comments and decorators directly above a declaration belong to it. */
const ABOVE = /^\s*(?:\/\/|\/?\*|#|--|@|\[|"""|<!--)/;
/** The lines of a node, counted from 1. A node whose end is unknown gets its whole file. */
function codeRange(n, whole) {
  const all = codeLines(n.path);
  if (whole || n.kind === 'file' || !n.line || !n.endLine) return { from: 1, to: all.length };
  let from = n.line;
  while (from > 1 && n.line - from < 40 && ABOVE.test(all[from - 2] || '')) from--;
  return { from, to: Math.min(all.length, Math.max(n.line, n.endLine)) };
}
/** The names by which code refers to a node: a constructor goes by its class. */
function callNames(n) {
  const owner = n.kind === 'symbol' && CUR.byId.get(n.parent);
  return /^(?:constructor|__construct|__init__|new|initialize)$/.test(n.name) && owner && owner.kind === 'symbol' ? [owner.name, n.name] : [n.name.split(/[.:#]+/).pop()];
}
/** Whether the word at `i` is called there: `name(`, `new Name`, `<Name`, or a struct that is filled in. */
function isCalledAt(pieces, i, language) {
  const beside = (step) => { let k = i + step; while (pieces[k] && !pieces[k][1].trim()) k += step; return pieces[k] ? pieces[k][1] : ''; };
  const after = beside(1), before = beside(-1);
  if (/^(?:function|def|func|fn|class)$/.test(before)) return null; // declared here, not used
  return /^[(`]/.test(after) || before === 'new' || before === '<' || (after === '!' && language === 'rust') || (after === '{' && (language === 'rust' || language === 'go'));
}
/**
 * Where the lines `from` to `to` of a file name one of `targets`: a Map of id to [{ line, at }], with the pieces `at` counts in.
 * The graph knows that the code is linked; the line is found by name. Calls count, and other mentions only where there is none.
 */
function findCalls(n, { from, to }, targets) {
  const wanted = new Map(), calls = new Map(), mentions = new Map();
  for (const t of targets) for (const name of callNames(t)) if (!wanted.has(name)) wanted.set(name, t.id);
  const pieces = readCode(codeLines(n.path).slice(from - 1, to).join('\n'), n.language);
  let line = from;
  pieces.forEach(([kind, text], i) => {
    const id = (kind === 'word' || kind === 'key') && wanted.get(text), called = id ? isCalledAt(pieces, i, n.language) : null;
    if (called != null) addToList(called ? calls : mentions, id, { line, at: i });
    line += text.split('\n').length - 1;
  });
  const found = new Map();
  for (const t of targets) { const places = calls.get(t.id) || mentions.get(t.id); if (places) found.set(t.id, places); }
  return { found, pieces };
}
const NOT_RUN = new Set(['imports', 'type-import', 're-exports', 'dynamic-import', 'requires', 'includes', 'tests', 'mounts']);
/** Files and classes show what they hold; everything else shows what it calls. */
function holdsParts(n) {
  const kids = CUR.kids.get(n.id) || [];
  return n.kind === 'file' ? kids.length > 0 : kids.some((k) => k.type === 'method');
}
/** Links from or to a node and all inside it, one for each other end. */
function codeLinks(n, dir) {
  const sub = subtreeIds(n.id, Infinity), ends = new Map(), side = dir === 'in' ? CUR.inn : CUR.out;
  for (const id of sub) for (const e of side.get(id) || []) {
    const end = linkEnd(e, dir);
    if (!sub.has(end) && !NOT_RUN.has(e.type) && CUR.byId.has(end) && !ends.has(end)) ends.set(end, e);
  }
  return [...ends].map(([id, e]) => ({ n: CUR.byId.get(id), e }));
}

// ---------------------------------------------------------------- opening, walking and closing
function openCode(id, { line = 0, whole = false } = {}) {
  if (!hasCode(CUR.byId.get(id))) return false;
  const at = CODE.trail.indexOf(id);
  if (at >= 0) CODE.trail.length = at + 1; else CODE.trail.push(id); // a place on the way is gone back to
  CODE.whole = whole; CODE.line = line; CODE.shown.clear();
  drawCode();
  coverChart();
  noteAddress();
  return true;
}
function codeBack() { if (CODE.trail.length < 2) closeCode(); else { CODE.trail.pop(); openCode(CODE.trail[CODE.trail.length - 1]); } }
/** Takes the screen away without moving the chart. */
function hideCode() {
  CODE.trail = [];
  $('code-screen').classList.add('hidden');
  coverChart();
}
/** Back to the chart, at the code that was read last. */
function closeCode() {
  const n = codeNow();
  hideCode();
  if (n && n.id !== STATE.focus) navigateTo(n.id); else noteAddress();
  stage.focus();
}
/** To the code of a node, or on the chart when there is none, as for packages. */
function stepInto(id) { if (!openCode(id)) { hideCode(); navigateTo(id); } }

// ---------------------------------------------------------------- drawing
/** Heights in pixels, as in viewer.css, and how many lines are drawn at first. */
const CODE_LINE = 20, CARD = 30, CODE_MOST = 1500;
/** What the screen shows of a node: its lines, the parts or calls beside them, and where those are. */
function codeModel(n) {
  const range = codeRange(n, CODE.whole), parts = CODE.whole || holdsParts(n);
  if (!CODE.shown.get('lines')) CODE.shown.set('lines', Math.max(CODE_MOST, CODE.line - range.from + 200, CODE.whole ? (n.line || 0) + 200 : 0));
  const end = Math.min(range.to, range.from + CODE.shown.get('lines') - 1);
  if (!parts) { const right = codeLinks(n, 'out'); return { n, range, end, parts, right, ...findCalls(n, range, right.map((r) => r.n)) }; }
  const host = CODE.whole ? ownerOf(graphIndex(CUR.G), n.id) || n : n;
  const right = (CUR.kids.get(host.id) || []).filter((k) => k.kind === 'symbol' && k.line).map((k) => ({ n: k }));
  return { n, range, end, parts, right, found: new Map(right.map((r) => [r.n.id, [{ line: r.n.line }]])), pieces: readCode(codeLines(n.path).slice(range.from - 1, end).join('\n'), n.language) };
}
function drawCode() {
  const n = codeNow(), M = codeModel(n), screen = clear($('code-screen')), text = codeColumn(M);
  const body = h('div', { class: 'code-body' }, callersColumn(n), text, callsColumn(M)), goTo = CODE.line || (CODE.whole && n.kind === 'symbol' ? n.line : 0);
  screen.classList.remove('hidden');
  screen.append(codeHead(n, M.range), body);
  body.scrollTop = goTo ? Math.max(0, (goTo - M.range.from - 6) * CODE_LINE) : 0;
  text.firstChild.focus({ preventScroll: true });
}
function codeHead(n, range) {
  const ix = graphIndex(CUR.G), code = projectCode(), removed = code.removed && code.removed[n.path], trail = h('nav', { class: 'code-trail', 'aria-label': 'The way here' });
  CODE.trail.forEach((id, i) => {
    if (i) trail.append(h('span', { text: '›' }));
    trail.append(h('button', { type: 'button', text: shownName(ix, CUR.byId.get(id)), 'aria-current': i === CODE.trail.length - 1 ? 'true' : null, onclick: () => openCode(id) }));
  });
  const act = (label, title, run) => h('button', { class: 'btn', type: 'button', text: label, title, onclick: run });
  return h('header', { class: 'code-head' },
    h('div', { class: 'code-title' }, CODE.trail.length > 1 ? trail : null,
      h('h2', { text: shownName(ix, n) }),
      h('div', { class: 'muted', text: `${kindLabel(n)}, ${n.path}${n.kind === 'file' || CODE.whole ? '' : `, lines ${range.from} to ${range.to}`}` }),
      h('p', { class: 'code-about', text: shortSummary(n) }),
      removed ? h('div', { class: 'code-gone', text: `${plural(removed, 'likely secret')} removed from this file. Look for [REDACTED].` }) : null),
    h('div', { class: 'code-acts' },
      CODE.trail.length > 1 ? act('Back', 'Back to the code before this (B)', codeBack) : null,
      n.kind === 'symbol' && n.endLine ? act(CODE.whole ? 'Only this part' : 'Whole file', CODE.whole ? 'Show only this code' : 'Show this code in its file', () => openCode(n.id, { whole: !CODE.whole })) : null,
      act('Copy link', 'A link that opens this code, for anyone who can open this file', copyLink),
      act('Close', 'Back to the chart (Esc)', closeCode)));
}

// ---------------------------------------------------------------- who uses it
function callerCard(n, { n: from, e }) {
  const ix = graphIndex(CUR.G), test = isTestCode(ownerOf(ix, from.id));
  const card = h('div', { class: 'code-caller' }, h('button', { class: 'code-name', type: 'button', title: e.evidence, onclick: () => stepInto(from.id) },
    h('b', { text: shownName(ix, from) }), h('small', { text: `${test ? 'Test, ' : ''}${from.path || kindLabel(from)}${e.certainty === 'inferred' ? ', not certain' : ''}` })));
  if (!hasCode(from)) return card;
  const places = findCalls(from, codeRange(from, false), [n]).found.get(n.id) || [], lines = [...new Set(places.map((p) => p.line))];
  for (const line of lines.slice(0, 2)) {
    card.append(h('button', { class: 'code-excerpt', type: 'button', title: `${from.path}:${line}`, onclick: () => openCode(from.id, { line }) },
      h('span', { class: 'no', text: line }), h('span', { text: trunc(codeLines(from.path)[line - 1].trim(), 90) })));
  }
  if (lines.length > 2) card.append(h('small', { class: 'muted', text: `and ${plural(lines.length - 2, 'more line')}` }));
  return card;
}
function callersColumn(n) {
  const ix = graphIndex(CUR.G), isTest = (x) => (isTestCode(ownerOf(ix, x.n.id)) ? 1 : 0), used = (x) => x.n.metrics.fanIn || 0;
  const callers = codeLinks(n, 'in').sort((a, b) => isTest(a) - isTest(b) || used(b) - used(a) || a.n.name.localeCompare(b.n.name));
  const list = h('div');
  if (callers.length) listSome(list, callers, (c) => callerCard(n, c), 'callers', 12, CODE.shown);
  else list.append(h('p', { class: 'muted', text: 'No use was found in this project. It may be started from outside, or in a way that the code does not show.' }));
  return h('section', { class: 'code-callers', 'aria-label': 'Used by' }, h('h3', { text: callers.length ? `Used by ${fmt(callers.length)}` : 'Used by' }), list);
}

// ---------------------------------------------------------------- the code
function codeRow(n, line, marked) {
  const own = CODE.whole && n.kind === 'symbol' && line >= n.line && line <= (n.endLine || n.line);
  return h('div', { class: `code-line${marked.has(line) ? ' calls' : ''}${own ? ' own' : ''}${line === CODE.line ? ' here' : ''}`, 'data-line': line }, h('span', { class: 'no', 'aria-hidden': 'true', text: line }), h('code'));
}
function codePiece(kind, text, to) {
  if (to) return h('button', { class: 'code-link', type: 'button', text, title: `Go to ${shownName(graphIndex(CUR.G), CUR.byId.get(to))}`, onclick: () => stepInto(to) });
  return kind === 'other' ? document.createTextNode(text) : h('span', { class: `c-${kind}`, text });
}
function codeColumn({ n, range, end, found, pieces }) {
  const links = new Map(), marked = new Set(), host = h('div', { class: 'code-text', tabindex: '0', role: 'region', 'aria-label': `Code of ${n.name}` });
  for (const [id, places] of found) for (const p of places) { marked.add(p.line); if (p.at != null) links.set(p.at, id); }
  let line = range.from - 1, code = null;
  const nextRow = () => { const row = codeRow(n, ++line, marked); host.append(row); code = row.querySelector('code'); };
  nextRow();
  pieces.forEach(([kind, piece], i) => piece.split('\n').forEach((text, k) => {
    if (k && line <= end) { if (line === end) { line++; return; } nextRow(); }
    if (text && line <= end) code.append(codePiece(kind, text, links.get(i)));
  }));
  const more = end < range.to ? h('button', { class: 'btn code-more', type: 'button', text: `Show ${fmt(Math.min(CODE_MOST, range.to - end))} more of ${fmt(range.to - end)} lines`, onclick: moreCode }) : null;
  return h('section', { class: 'code-middle', 'aria-label': 'Code' }, host, more);
}
function moreCode() {
  const at = $('code-screen').querySelector('.code-body').scrollTop;
  CODE.shown.set('lines', CODE.shown.get('lines') + CODE_MOST);
  drawCode();
  $('code-screen').querySelector('.code-body').scrollTop = at;
}

// ---------------------------------------------------------------- what it uses, or what is in it
function codeCard(r, name, note) {
  return h('button', { class: 'code-card', type: 'button', title: `${r.n.path || r.n.name}\n${shortSummary(r.n) || ''}`, style: `--c:${nodeColor(r.n)}`, onclick: () => stepInto(r.n.id) }, h('b', { text: name }), h('small', { text: note }));
}
const lineWords = (lines) => (lines.length > 1 ? `lines ${lines.slice(0, 3).join(', ')}${lines.length > 3 ? '…' : ''}` : `line ${lines[0]}`);
/** Pointing at a card lights up its lines, and the wire between them. */
function lightUp(card, wire, lines) {
  const light = (on) => {
    for (const el of [wire, card]) el.classList.toggle('lit', on);
    for (const line of lines) { const row = $('code-screen').querySelector(`.code-line[data-line="${line}"]`); if (row) row.classList.toggle('lit', on); }
  };
  for (const on of ['pointerenter', 'focus']) card.addEventListener(on, () => light(true));
  for (const off of ['pointerleave', 'blur']) card.addEventListener(off, () => light(false));
}
/** Each card is level with the first line that uses it, or as close below as there is room. */
function callsColumn({ range, end, right, found, parts }) {
  const ix = graphIndex(CUR.G), list = h('div', { class: 'code-cards' }), wires = sv('svg', { class: 'code-wires', 'aria-hidden': 'true' });
  const here = right.filter((r) => found.has(r.n.id)).map((r) => ({ ...r, lines: [...new Set(found.get(r.n.id).map((p) => p.line))] })).sort((a, b) => a.lines[0] - b.lines[0]);
  let free = 0;
  for (const r of here) {
    if (r.lines[0] > end) break;
    const level = (r.lines[0] - range.from + 0.5) * CODE_LINE, top = Math.max(free, level - CARD / 2), middle = top + CARD / 2;
    const card = codeCard(r, parts ? r.n.name : shownName(ix, r.n), parts ? `${kindLabel(r.n)}, line ${r.lines[0]}` : `${lineWords(r.lines)}${r.e.certainty === 'inferred' ? ', not certain' : ''}`);
    const wire = sv('path', { d: `M0 ${level}C18 ${level} 10 ${middle} 28 ${middle}` });
    card.style.top = `${top}px`;
    free = top + CARD + 4;
    lightUp(card, wire, r.lines);
    wires.append(wire); list.append(card);
  }
  wires.setAttribute('height', String(Math.max(1, free)));
  list.style.height = `${free}px`;
  const col = h('section', { class: 'code-calls', 'aria-label': parts ? 'In here' : 'Uses' }, wires, list);
  const elsewhere = right.filter((r) => !found.has(r.n.id));
  if (!right.length) col.append(h('p', { class: 'muted code-none', text: parts ? 'Nothing is declared in here.' : 'It uses no other code of this project.' }));
  if (elsewhere.length) {
    const more = h('div');
    col.append(h('div', { class: 'code-elsewhere' }, h('h3', { text: 'Also used' }), h('p', { class: 'muted', text: 'Linked to this code, but not named in it, so the line is not known.' }), more));
    listSome(more, elsewhere, (r) => codeCard(r, shownName(ix, r.n), r.e.evidence), 'elsewhere', 12, CODE.shown);
  }
  return col;
}

// ---------------------------------------------------------------- from the details panel
/** What the Code tab says first: the way to the code, or why there is none. */
function codeEntry(n) {
  if (n.kind !== 'file' && n.kind !== 'symbol') return null;
  if (hasCode(n)) return h('div', { class: 'code-entry' }, h('button', { class: 'btn primary', type: 'button', text: 'See the code', onclick: () => openCode(n.id) }));
  return h('p', { class: 'muted code-entry', text: projectCode() ? 'The code of this file is not in the page: settings and data files are left out because they may hold secrets, and so are very large files.'
    : 'This page holds no source code. To read code here, make the page with: repora visualize <path> --include-code' });
}
