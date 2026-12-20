/* RepoTopology viewer — what the Health and Changes panels share: which part they are about, and long lists shown bit by bit. */

const panelCentre = (view) => (STATE.view === view ? dialCentre().id : CUR.root.id);
/** The part that a panel is about when it opens: the one it was about, else the one in the middle of the chart. */
function openOnPart(S, view) {
  S.centre = panelCentre(view);
  S.scope = S.scope && CUR.byId.has(S.scope) && S.scope !== CUR.root.id ? S.scope : S.centre;
}
/** Follows the reader into a part of the chart, but not when a click in the panel itself led there: the list should stay as it was. Says whether to draw again. */
function followPart(S, view) {
  const centre = panelCentre(view), filters = [STATE.workspace, STATE.filters.hideTests, ...STATE.filters.hiddenDomains].join();
  const moved = S.centre !== centre && !S.hold, changed = S.filters !== filters;
  S.centre = centre; S.filters = filters;
  if (moved) { S.scope = centre; S.shown.clear(); $('side-panel').querySelector('.sp-body').scrollTop = 0; }
  return moved || changed;
}
/** Keeps the list in the panel while the chart goes to what was clicked. */
function goFromPanel(S, id, tab) {
  S.hold = true;
  if (tab) STATE.inspTab = tab;
  try { navigateTo(id); } finally { S.hold = false; }
}
/** Whether a node is in a part, and let through by the filters. What is no longer in the code only counts for the whole project. */
function scopeTest(scope) {
  const shown = new Map();
  const passes = (id) => {
    const n = CUR.byId.get(id);
    return n ? passNode(n) && [id, ...ancestors(id)].includes(scope) && ancestors(id).every((a) => passNode(CUR.byId.get(a))) : scope === CUR.root.id;
  };
  return (id) => { if (!shown.has(id)) shown.set(id, passes(id)); return shown.get(id); };
}
/** Draws the changing part of a panel again, and keeps the place and the focus of the reader. */
function redrawKept(host, parts, focus) {
  const scroller = host.parentNode, at = scroller ? scroller.scrollTop : 0;
  clear(host).append(...parts);
  if (scroller) scroller.scrollTop = at;
  const el = focus && host.querySelector(`[data-key="${focus}"]`);
  if (el) el.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- long lists
/** A heading that opens what is below it. */
function fold(title, fill) {
  const inside = h('div', { class: 'fold-in hidden' });
  const head = h('button', { class: 'fold', type: 'button', 'aria-expanded': 'false', text: title, onclick: () => {
    const open = inside.classList.contains('hidden');
    if (open && !inside.firstChild) fill(inside);
    inside.classList.toggle('hidden', !open);
    head.setAttribute('aria-expanded', String(open));
  } });
  return h('div', null, head, inside);
}
/** The first rows of a list, and a button for the next ones. `shown` remembers how many were open. */
function listSome(host, items, row, key, step, shown) {
  let done = 0;
  const more = h('button', { class: 'btn small more', type: 'button', onclick: () => { shown.set(key, done + step); add(); } });
  const add = () => {
    const to = Math.min(items.length, shown.get(key) || step);
    more.remove();
    host.append(...items.slice(done, to).map(row));
    done = to;
    if (done < items.length) { more.textContent = `Show ${fmt(Math.min(step, items.length - done))} more of ${fmt(items.length - done)}`; host.append(more); }
  };
  add();
}
/** A group of rows under a head that counts them. `opened`: short lists start open, and a click closes them. */
function listGroup(S, { name, label, title, count, marks, opened }, fill) {
  const inside = h('div', { class: 'fold-in' });
  const toggle = () => { if (S.open.has(name)) S.open.delete(name); else S.open.add(name); show(); };
  const head = h('button', { class: 'finding-group', type: 'button', title, onclick: toggle },
    h('span', { class: 'hd' }, h('span', { text: label }), h('b', { text: fmt(count) })), h('span', { class: 'sevs' }, ...marks));
  const show = () => {
    const open = S.open.has(name) !== opened;
    head.setAttribute('aria-expanded', String(open));
    if (open && !inside.firstChild) fill(inside);
    inside.classList.toggle('hidden', !open);
  };
  show();
  return h('div', null, head, inside);
}
const areaName = (x) => { const area = CUR.byId.get(ancestorOfKind(x.id, 'domain')); return area ? displayName(area) : 'Elsewhere'; };
/** A short list as it is; a long one by group, such as the area its files are in, the largest first. */
function listByGroup(S, host, items, row, key, groupOf = areaName, most = 12) {
  const groups = new Map();
  if (items.length > most) for (const x of items) addToList(groups, groupOf(x), x);
  if (groups.size < 2) { listSome(host, items, row, key, most, S.shown); return; }
  for (const [name, own] of [...groups].sort((a, b) => b[1].length - a[1].length)) host.append(listGroup(S, { name: `${key}:${name}`, label: name, count: own.length, marks: [], opened: false }, (inside) => listSome(inside, own, row, `${key}:${name}`, 15, S.shown)));
}
/** A menu in a panel that narrows its list. */
function listMenu(S, label, key, options, draw) {
  const s = h('select', { class: 'text-input', 'aria-label': label, onchange: (e) => { S[key] = e.target.value; S.shown.clear(); S.open.clear(); draw(); } }, ...options.map(([value, text]) => h('option', { value, text })));
  s.value = S[key];
  return s;
}
const listSearch = (S, label, placeholder, draw) => h('input', { class: 'text-input', type: 'search', placeholder, 'aria-label': label, value: S.query, oninput: (e) => { S.query = e.target.value; S.shown.clear(); draw(); } });
/** Whether a text holds every word of the search. */
function hasWords(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (text) => words.every((w) => text.toLowerCase().includes(w));
}
