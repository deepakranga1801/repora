// A small stand-in for a browser page: enough of the DOM to run the viewer's own script and use it as a reader would.
// It has no layout and draws nothing, so it says nothing about how the page looks. Time passes only when a test says so.

const SVG = 'http://www.w3.org/2000/svg', HTML = 'http://www.w3.org/1999/xhtml';
const VOID = new Set(['meta', 'input', 'link', 'br', 'hr', 'img']);
const ENTITIES = { '&gt;': '>', '&lt;': '<', '&amp;': '&', '&quot;': '"', '&#39;': "'" };
const decode = (s) => s.replace(/&(?:gt|lt|amp|quot|#39);/g, (e) => ENTITIES[e]);
const encode = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------------------------------------------------------------- selectors: a, #b, .c, [d], [d="e"], joined or nested by spaces
const SELECTORS = new Map();
function parseSelector(selector) {
  if (!SELECTORS.has(selector)) SELECTORS.set(selector, selector.trim().split(/\s+/).map((part) => {
    const tests = [];
    const rest = part.replace(/([#.]?)([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g, (_, mark, name, attr, value) => {
      tests.push(attr ? (el) => (value === undefined ? el.hasAttribute(attr) : el.getAttribute(attr) === value)
        : mark === '#' ? (el) => el.id === name : mark === '.' ? (el) => el.classList.contains(name) : (el) => el.localName === name);
      return '';
    });
    if (rest) throw new Error(`the test page does not know the selector "${selector}"`);
    return tests;
  }));
  return SELECTORS.get(selector);
}
function matches(el, selector) {
  const parts = parseSelector(selector), fits = (x, tests) => tests.every((t) => t(x));
  if (!fits(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  for (let up = el.parentNode; i >= 0 && up instanceof Element; up = up.parentNode) if (fits(up, parts[i])) i--;
  return i < 0;
}

// ---------------------------------------------------------------- events
class Target {
  #listeners = [];
  addEventListener(type, run, options) { this.#listeners.push({ type, run, once: !!(options && options.once) }); }
  removeEventListener(type, run) { this.#listeners = this.#listeners.filter((l) => l.type !== type || l.run !== run); }
  handle(ev) {
    ev.currentTarget = this;
    for (const l of [...this.#listeners]) {
      if (l.type !== ev.type) continue;
      if (l.once) this.removeEventListener(l.type, l.run);
      l.run.call(this, ev);
    }
  }
}
const QUIET = new Set(['focus', 'blur', 'mouseenter', 'pointerleave']); // these do not travel up the page

// ---------------------------------------------------------------- nodes
class Node extends Target {
  parentNode = null;
  childNodes = [];
  constructor(page) { super(); this.page = page; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get children() { return this.childNodes.filter((c) => c instanceof Element); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.page.document; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(text) { for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; if (text !== '') this.append(String(text)); }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  append(...kids) { this.insert(this.childNodes.length, kids); }
  insert(at, kids) {
    const list = kids.flatMap((k) => (k instanceof Fragment ? [...k.childNodes] : [k instanceof Node ? k : new Text(this.page, String(k))]));
    for (const k of list) { if (k.contains(this)) throw new Error('a node cannot hold itself'); k.remove(); k.parentNode = this; }
    this.childNodes.splice(at, 0, ...list);
  }
  removeChild(kid) { const i = this.childNodes.indexOf(kid); if (i < 0) throw new Error('not a child of this node'); this.childNodes.splice(i, 1); kid.parentNode = null; return kid; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceWith(other) { const up = this.parentNode, at = up.childNodes.indexOf(this); this.remove(); up.insert(at, [other]); }
  *all() { for (const c of this.childNodes) if (c instanceof Element) { yield c; yield* c.all(); } }
  querySelectorAll(selector) { return [...this.all()].filter((el) => matches(el, selector)); }
  querySelector(selector) { for (const el of this.all()) if (matches(el, selector)) return el; return null; }
}
class Text extends Node {
  constructor(page, data) { super(page); this.data = data; }
  get textContent() { return this.data; }
  cloneNode() { return new Text(this.page, this.data); }
}
class Fragment extends Node {}

class Element extends Node {
  #attributes = new Map();
  #typed = {};
  constructor(page, name, namespace) {
    super(page);
    this.localName = name;
    this.namespaceURI = namespace;
    this.tagName = namespace === HTML ? name.toUpperCase() : name;
    const names = () => (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean), set = (list) => this.setAttribute('class', [...new Set(list)].join(' '));
    this.classList = {
      contains: (c) => names().includes(c), add: (...c) => set([...names(), ...c]), remove: (...c) => { if (this.hasAttribute('class')) set(names().filter((x) => !c.includes(x))); },
      toggle: (c, on = !names().includes(c)) => { if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
    this.style = styleOf(this);
  }
  get id() { return this.getAttribute('id') ?? ''; }
  get attributes() { return [...this.#attributes]; }
  getAttribute(name) { return this.#attributes.get(name) ?? null; }
  hasAttribute(name) { return this.#attributes.has(name); }
  setAttribute(name, value) { this.#attributes.set(name, String(value)); }
  removeAttribute(name) { this.#attributes.delete(name); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { if (this.namespaceURI === SVG) throw new TypeError('className of an SVG element cannot be set'); this.setAttribute('class', value); }
  get title() { return this.getAttribute('title') ?? ''; }
  set title(value) { this.setAttribute('title', value); }
  closest(selector) { for (let el = this; el instanceof Element; el = el.parentNode) if (matches(el, selector)) return el; return null; }
  cloneNode(deep) {
    const copy = new Element(this.page, this.localName, this.namespaceURI);
    for (const [k, v] of this.attributes) copy.setAttribute(k, v);
    if (deep) copy.append(...this.childNodes.map((c) => c.cloneNode(true)));
    return copy;
  }

  // form fields: what was typed or ticked wins over the attribute the field started with
  get disabled() { return this.hasAttribute('disabled'); }
  get checked() { return this.#typed.checked ?? this.hasAttribute('checked'); }
  set checked(on) { this.#typed.checked = !!on; }
  get value() {
    if (this.localName !== 'select') return this.#typed.value ?? this.getAttribute('value') ?? (this.localName === 'option' ? this.textContent : '');
    const options = this.querySelectorAll('option');
    return (options.find((o) => o.value === this.#typed.value) ?? (this.#typed.value === undefined ? options[0] : undefined))?.value ?? '';
  }
  set value(value) { this.#typed.value = String(value); }
  select() {}

  click(more) {
    if (this.disabled) return;
    const box = this.localName === 'input' && /^(checkbox|radio)$/.test(this.getAttribute('type') ?? '');
    if (box && this.getAttribute('type') === 'checkbox') this.checked = !this.checked;
    else if (box) { for (const r of this.page.document.querySelectorAll(`input[name="${this.getAttribute('name')}"]`)) r.checked = r === this; }
    this.page.send(this, 'click', more);
    if (box) { this.page.send(this, 'input'); this.page.send(this, 'change'); }
    if (this.localName === 'a' && this.getAttribute('href')) this.page.opened.push({ href: this.getAttribute('href'), download: this.getAttribute('download') });
  }
  focus() { this.page.document.activeElement = this; this.page.send(this, 'focus'); }

  // there is no layout: the chart fills the window, and everything else has a fixed size
  get clientWidth() { return this.page.width; }
  get clientHeight() { return this.page.height; }
  get offsetWidth() { return 200; }
  get offsetHeight() { return 40; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40 }; }
  scrollIntoView() { this.page.scrolledTo = this; }
  setPointerCapture() {}
  getTotalLength() { return 100; }
  getPointAtLength(d) { return { x: d, y: 0 }; }
  getContext() { return new Proxy({}, { get: (o, k) => o[k] ?? (() => undefined), set: (o, k, v) => { o[k] = v; return true; } }); }
}
/** `el.style`, kept in the style attribute. */
function styleOf(el) {
  const read = () => new Map((el.getAttribute('style') ?? '').split(';').filter((x) => x.includes(':')).map((x) => [x.slice(0, x.indexOf(':')).trim(), x.slice(x.indexOf(':') + 1).trim()]));
  const write = (m) => { if (m.size) el.setAttribute('style', [...m].map(([k, v]) => `${k}: ${v}`).join('; ')); else el.removeAttribute('style'); };
  const setProperty = (k, v) => { const m = read(); if (v === '') m.delete(k); else m.set(k, String(v)); write(m); };
  const methods = { setProperty, removeProperty: (k) => setProperty(k, ''), getPropertyValue: (k) => read().get(k) ?? '' };
  return new Proxy(methods, { get: (o, k) => o[k] ?? methods.getPropertyValue(k), set: (_, k, v) => { setProperty(k, v); return true; } });
}
const serialize = (n) => (n instanceof Text ? encode(n.data) : `<${n.localName}${n.attributes.map(([k, v]) => ` ${k}="${encode(v)}"`).join('')}>${n.childNodes.map(serialize).join('')}</${n.localName}>`);

// ---------------------------------------------------------------- the page
function parseInto(page, html) {
  const open = [page.document];
  let at = 0;
  while (at < html.length) {
    const here = open[open.length - 1], raw = here.localName === 'script' || here.localName === 'style';
    const next = raw ? html.indexOf(`</${here.localName}`, at) : html.indexOf('<', at);
    const end = next < 0 ? html.length : next;
    if (end > at && here !== page.document) here.append(raw ? html.slice(at, end) : decode(html.slice(at, end)));
    if (next < 0) break;
    const tag = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>/iy;
    tag.lastIndex = next;
    const m = tag.exec(html);
    if (!m) throw new Error(`the test page cannot read "${html.slice(next, next + 40)}"`);
    at = tag.lastIndex;
    if (!m[2]) continue;
    if (m[1]) {
      if (here.localName !== m[2]) throw new Error(`</${m[2]}> closes <${here.localName}>`);
      open.pop(); continue;
    }
    const el = new Element(page, m[2], m[2] === 'svg' || here.namespaceURI === SVG ? SVG : HTML);
    for (const [, k, v] of m[3].matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) el.setAttribute(k, decode(v ?? ''));
    here.append(el);
    if (!VOID.has(m[2]) && !m[4]) open.push(el);
  }
  if (open.length !== 1) throw new Error(`<${open[open.length - 1].localName}> is never closed`);
}

class Page {
  width = 1400; height = 900;
  opened = []; copied = []; files = new Map(); scrolledTo = null;
  #now = 0; #due = []; #lastId = 0;

  constructor(html, { light = false, kept = null } = {}) {
    const page = this, document = new Node(this), window = new Target();
    Object.assign(this, { document, window });
    Object.assign(document, {
      activeElement: null, execCommand: () => true,
      getElementById: (id) => { for (const el of document.all()) if (el.id === id) return el; return null; },
      createElement: (name) => new Element(page, name, HTML), createElementNS: (namespace, name) => new Element(page, name, namespace),
      createTextNode: (text) => new Text(page, text), createDocumentFragment: () => new Fragment(page),
    });
    parseInto(this, html);
    document.body = document.querySelector('body');
    document.documentElement = document.querySelector('html');
    const schedule = (run, after = 0) => { this.#due.push({ id: ++this.#lastId, at: this.#now + Math.max(1, after), run }); return this.#lastId; };
    class Blob { constructor(parts) { this.text = parts.join(''); } }
    this.globals = {
      document, window, Node, Blob, location: { hash: '', href: 'file:///scan.html' }, history: { replaceState: (_, __, url) => { this.globals.location.hash = url; } }, innerWidth: this.width, innerHeight: this.height,
      navigator: { clipboard: { writeText: async (text) => { this.copied.push(text); } } },
      matchMedia: (query) => ({ matches: light && query.includes('light') }),
      ...(kept && { localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) } }), performance: { now: () => this.#now },
      requestAnimationFrame: (run) => schedule(() => run(this.#now), 16), setTimeout: schedule, clearTimeout: (id) => { this.#due = this.#due.filter((t) => t.id !== id); },
      URL: { createObjectURL: (blob) => { const url = `blob:${this.files.size}`; this.files.set(url, blob.text); return url; }, revokeObjectURL() {} },
      XMLSerializer: class { serializeToString(n) { return serialize(n); } },
    };
  }
  /** Runs the page's own script, in strict mode and with nothing of Node.js's in reach that a browser would not have. */
  start() {
    const script = this.document.querySelectorAll('script').find((s) => !s.hasAttribute('type')).textContent;
    const hidden = { process: undefined, require: undefined, global: undefined, Buffer: undefined };
    const names = { ...hidden, ...this.globals };
    new Function(...Object.keys(names), script)(...Object.values(names));
    return this;
  }
  /** Lets time pass, in order, for timers and animation frames. */
  wait(ms) {
    const end = this.#now + ms;
    for (;;) {
      const next = this.#due.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      this.#due.splice(this.#due.indexOf(next), 1);
      this.#now = next.at;
      next.run();
    }
    this.#now = end;
  }
  send(target, type, more = {}) {
    let stopped = false;
    const ev = { type, target, defaultPrevented: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, clientX: 0, clientY: 0, pointerId: 1, button: 0, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...more };
    const way = [target];
    if (!QUIET.has(type)) { while (way[way.length - 1].parentNode) way.push(way[way.length - 1].parentNode); if (way[way.length - 1] === this.document) way.push(this.window); }
    for (const t of way) { if (stopped) break; t.handle(ev); }
    return ev;
  }

  // what a reader does and sees
  $(selector) { const el = this.document.querySelector(selector); if (!el) throw new Error(`nothing on the page matches ${selector}`); return el; }
  all(selector) { return this.document.querySelectorAll(selector); }
  text(selector) { return this.$(selector).textContent; }
  /** The element with this exact text. */
  named(selector, text) { const el = this.all(selector).find((x) => x.textContent.trim() === text); if (!el) throw new Error(`no ${selector} reads "${text}", only: ${this.all(selector).slice(0, 40).map((x) => x.textContent).join(' | ')}`); return el; }
  isShown(id) { return !this.$(`#${id}`).classList.contains('hidden'); }
  press(key, more = {}) { return this.send(more.on ?? this.document.body, 'keydown', { key, ...more }); }
  type(selector, text) { const el = this.$(selector); el.value = text; this.send(el, 'input'); return el; }
  choose(el, value) { el.value = value; if (el.value !== value) throw new Error(`there is no option "${value}"`); this.send(el, 'change'); }
  /** The file the last download gave. */
  lastFile() { const { href, download } = this.opened[this.opened.length - 1]; return { name: download, text: this.files.get(href) }; }
}

/** Opens a generated page and lets its opening animation finish. */
export function openPage(html, { hash = '', ...more } = {}) {
  const page = new Page(html, more);
  page.globals.location.hash = hash;
  page.start();
  page.wait(3000);
  return page;
}
