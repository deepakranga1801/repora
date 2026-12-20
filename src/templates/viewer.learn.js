/* Repora viewer — learning: plain explanations, the first tour, and the outcome of a planned change. */

// ---------------------------------------------------------------- explanations
const BASIS = { comment: 'In the author’s own words', code: 'Worked out from links in the code' };

/** Names that lead to the code they stand for. */
function refLinks(refs, most) {
  const shown = refs.slice(0, most);
  return h('div', { class: 'refs' }, shown.map((r) => h('button', { class: 'ref', type: 'button', text: r.name, title: r.path || r.name, onclick: () => navigateTo(r.id) })),
    refs.length > most ? h('button', { class: 'ref more', type: 'button', text: `${refs.length - most} more`, onclick: (e) => e.currentTarget.parentNode.replaceWith(refLinks(refs, refs.length)) }) : null);
}
/** What a node is and does, as the first thing the inspector says. `more` goes between the summary and the links. */
function explanationOf(n, more) {
  if (!CUR.byId.has(n.id) || n.virtual) return null;
  const x = explainNode(CUR.G, n.id);
  if (!x) return null;
  return h('section', { class: 'explain' },
    h('p', { class: 'lead', text: x.summary }),
    h('div', { class: 'basis', text: BASIS[x.basis] }),
    x.meaning ? h('p', { class: 'meaning' }, h('b', { text: x.what }), ` ${x.meaning}`) : null,
    x.cautions.length ? h('div', { class: 'cautions' }, h('b', { text: 'Before you change it' }), h('ul', null, x.cautions.map((c) => h('li', { text: c })))) : null,
    more,
    x.points.map((p) => h('div', { class: 'point' }, h('h4', { text: p.label }), p.refs.length ? refLinks(p.refs, 6) : h('div', { text: p.text }))));
}
/** The same in one line, for the tooltip. */
function shortSummary(n) {
  if (n.virtual || (n.kind !== 'file' && n.kind !== 'symbol')) return null;
  const { text } = summarize(CUR.G, n.id);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

// ---------------------------------------------------------------- the first tour
const GUIDES = new WeakMap();
/** The tour of the project, or of one area, with what the reader has seen of it. */
function guideOf(G, area = '') {
  if (!GUIDES.has(G)) GUIDES.set(G, new Map());
  const tours = GUIDES.get(G);
  if (!tours.has(area)) tours.set(area, { ...guideProject(G, area), seen: new Set() });
  return tours.get(area);
}
function openGuide(area) {
  CUR.guideArea = area; panelShown = null;
  renderPanel();
  if (area && innerWidth > 700) navigateTo(area); // the chart goes to the area too; on a phone its details would cover the tour
}
const stopsOf = (guide) => guide.chapters.flatMap((c) => c.stops);
function visitStop(guide, stop) {
  guide.seen.add(stop.id);
  guide.at = stop.id;
  navigateTo(stop.id);
  if (STATE.panel !== 'guide') return;
  renderPanel();
  const row = document.querySelector('#side-panel .stop.active');
  if (row) row.scrollIntoView({ block: 'center' });
}
function panelGuide(body) {
  const guide = guideOf(CUR.G, CUR.guideArea), stops = stopsOf(guide);
  if (guide.area) body.append(h('button', { class: 'btn small back', type: 'button', text: '‹ Whole project', onclick: () => openGuide('') }), h('h4', { class: 'tour-name', text: guide.name }));
  body.append(h('p', { class: 'lead', text: guide.about }));
  if (guide.builtWith.length) body.append(h('div', { class: 'tagrow' }, guide.builtWith.map((t) => h('span', { class: 'tag', text: t }))));
  if (!stops.length) body.append(h('div', { class: 'empty', text: `No links between files were found${guide.area ? ' here' : ''}, so there is no order to suggest. The areas below show what is there.` }));
  else {
    const next = stops.find((s) => !guide.seen.has(s.id));
    body.append(h('div', { class: 'tour-bar stays' },
      h('button', { class: 'btn primary', type: 'button', text: !guide.seen.size ? 'Start the tour' : next ? 'Next stop' : 'Start again', onclick: () => { if (!next) guide.seen.clear(); visitStop(guide, next || stops[0]); } }),
      h('span', { class: 'muted', text: `${stops.filter((s) => guide.seen.has(s.id)).length} of ${stops.length} read` })));
  }
  for (const c of guide.chapters) {
    body.append(h('div', { class: 'group-title', text: c.title }), h('p', { class: 'intro', text: c.intro }));
    for (const s of c.stops) body.append(stopRow(guide, s));
  }
  areaList(body, guide);
  body.append(h('div', { class: 'note', text: guide.note }));
}
/** Nobody reads a big project from end to end: every area has a tour of its own. */
function areaList(body, guide) {
  if (!guide.areas.length) return;
  body.append(h('div', { class: 'group-title', id: 'areas' }, guide.area ? 'Other areas' : 'One area at a time'), h('p', { class: 'intro', text: guide.area ? 'Each has a tour of its own.' : 'Choose the area you are going to work on. Each has a tour of its own.' }));
  const list = h('div');
  listSome(list, guide.areas, (a) => {
    const known = GUIDES.get(CUR.G).get(a.id), read = known ? known.seen.size : 0;
    return h('div', { class: 'list-item tour-area', onclick: () => openGuide(a.id) }, h('div', { class: 'lt' }, h('span', { class: 'swatch', style: `margin-right:8px;background:${nodeColor(CUR.byId.get(a.id))}` }), a.name),
      h('div', { class: 'ls', text: a.summary }), a.relies.length ? h('div', { class: 'ls', text: `Relies on ${listed(a.relies)}` }) : null, read ? h('div', { class: 'ls read', text: `${read} of ${stopsOf(known).length} read` }) : null);
  }, 'areas', 12, new Map());
  body.append(list);
}
function stopRow(guide, s) {
  return h('div', { class: `list-item stop${guide.seen.has(s.id) ? ' seen' : ''}${guide.at === s.id ? ' active' : ''}`, title: s.path || s.name, onclick: () => visitStop(guide, s) },
    h('div', { class: 'lt', text: shortPath(s.name) }), h('div', { class: 'ls why', text: s.why }), h('div', { class: 'ls', text: s.summary }));
}
/** Long paths keep their end, which is the part that tells files apart. */
function shortPath(text) {
  const parts = text.split('/');
  return text.length > 44 && parts.length > 3 ? `${parts[0].includes(' in ') ? `${parts[0].split(' in ')[0]} in ` : ''}…/${parts.slice(-2).join('/')}` : text;
}

// ---------------------------------------------------------------- planning a change
const PLAN = { text: '', targets: [], change: null, uses: null, result: null, for: null, open: new Set(), shown: new Map() };
const PLAN_KINDS = [['edit', 'Change what it does'], ['signature', 'Rename it or change how it is called'], ['remove', 'Remove it'], ['add', 'Add something to it'], ['connect', 'Make it use other code']];
const PLAN_ACTIONS = [['create', 'Create'], ['change', 'Change'], ['remove', 'Remove'], ['check', 'Check by hand'], ['reuse', 'Use as it is']];
const RISK_WORDS = { low: 'Low risk', medium: 'Some risk', high: 'High risk', unknown: 'Risk unknown' };

/** Opens the panel for one piece of code, or for a request in words. */
function openPlan(id) {
  hideHome();
  Object.assign(PLAN, { targets: id ? [id] : [], change: id ? 'edit' : null, uses: null, result: null, for: CUR.G });
  if (id) runPlan();
  STATE.panel = 'plan';
  renderPanel(); refitSoon();
  const field = document.querySelector('#side-panel textarea');
  if (field) field.focus();
}
function runPlan() {
  PLAN.open.clear(); PLAN.shown.clear();
  const waits = PLAN.change === 'connect' && !PLAN.uses;
  PLAN.result = waits || (!PLAN.text.trim() && !PLAN.targets.length) ? null
    : planChange(CUR.G, { text: PLAN.targets.length ? '' : PLAN.text, targets: PLAN.targets, change: PLAN.change || undefined, uses: PLAN.uses || undefined });
}
function replan(change) { if (change.targets) panelShown = null; Object.assign(PLAN, change); runPlan(); renderPanel(); }
function panelPlan(body) {
  if (PLAN.for !== CUR.G) Object.assign(PLAN, { targets: [], change: null, uses: null, result: null, for: CUR.G });
  const target = CUR.byId.get(PLAN.targets[0]);
  if (target) planForTarget(body, target); else planInWords(body);
  if (PLAN.result) planResult(body, PLAN.result);
}
function planInWords(body) {
  const field = h('textarea', { class: 'text-input', rows: '3', 'aria-label': 'The change you have in mind', placeholder: 'add an endpoint to list invoices' });
  field.value = PLAN.text;
  const submit = () => replan({ text: field.value });
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  body.append(h('p', { class: 'intro', text: 'Say what you want to add, change or remove. You see what it would touch before you write any code.' }), field,
    h('div', { class: 'tour-bar' }, h('button', { class: 'btn primary', type: 'button', text: 'Predict the outcome', onclick: submit })));
  if (PLAN.result) return;
  body.append(h('div', { class: 'group-title', text: 'For example' }));
  for (const text of planExamples()) body.append(h('div', { class: 'list-item', onclick: () => replan({ text }) }, h('div', { class: 'lt', text })));
  body.append(h('div', { class: 'group-title', text: 'Or choose the code to change' }));
  codePicker(body, 'Code to change', 'Find a file or function', (id) => replan({ targets: [id], change: 'edit', uses: null }));
}
/** Requests that fit this project, made from names in it. */
/** What most request addresses of the project are about: "orders" for GET /orders and DELETE /orders/:id. */
function routeSubject(G) {
  const counts = new Map();
  for (const n of G.nodes) if (n.type === 'route') {
    const word = n.name.split('/').slice(1).find((x) => !/^(?:api|admin|v\d+)$/i.test(x));
    if (word && /^[a-z]{3,}s$/.test(word)) counts.set(word, (counts.get(word) || 0) + 1);
  }
  return ([...counts].sort((a, b) => b[1] - a[1])[0] || [])[0];
}
function planExamples() {
  const G = CUR.G, used = (n) => (n.metrics && n.metrics.fanIn) || 0;
  const top = (fits) => G.nodes.filter((n) => fits(n) && !isTestCode(ownerOf(graphIndex(G), n.id))).sort((a, b) => used(b) - used(a))[0];
  const fn = top((n) => n.kind === 'symbol' && n.type === 'function'), model = top((n) => n.kind === 'symbol' && n.type === 'model');
  const list = [];
  if (G.flows.backend.length) list.push(`add an endpoint to export ${model ? pluralOf(model.name.toLowerCase()) : routeSubject(G) || 'invoices'}`);
  if (top((n) => n.type === 'page' || /[a-z]Page\.\w+$/.test(n.name))) list.push('add a page for invoices');
  if (fn) list.push(`rename ${fn.name}`, `remove ${fn.name}`);
  return list.length ? list : ['add a report'];
}
function planForTarget(body, target) {
  body.append(h('div', { class: 'plan-target' }, h('div', null, h('b', { text: displayName(target) }), h('div', { class: 'ls', text: target.path || kindLabel(target) })),
    h('button', { class: 'btn small', type: 'button', text: 'Describe in words', onclick: () => replan({ targets: [], change: null, uses: null }) })));
  const kinds = h('div', { class: 'plan-kinds', role: 'radiogroup', 'aria-label': 'Kind of change' });
  for (const [id, label] of PLAN_KINDS) kinds.append(h('label', { class: 'filter-row' }, h('input', { type: 'radio', name: 'plan-kind', checked: PLAN.change === id, onchange: () => replan({ change: id, uses: null }) }), label));
  body.append(kinds);
  if (PLAN.change === 'connect') usesPicker(body);
}
function usesPicker(body) {
  const uses = CUR.byId.get(PLAN.uses);
  if (uses) { body.append(h('div', { class: 'plan-target' }, h('div', null, 'uses ', h('b', { text: displayName(uses) }), h('div', { class: 'ls', text: uses.path || '' })), h('button', { class: 'btn small', type: 'button', text: 'Choose another', onclick: () => replan({ uses: null }) }))); return; }
  codePicker(body, 'Code it should use', 'Find the code it should use', (id) => replan({ uses: id }));
}
/** A search for one piece of code, with the best matches below it. */
function codePicker(body, label, placeholder, pick) {
  if (!SEARCH || SEARCH.__for !== CUR) buildSearchIndex();
  const hits = h('div');
  const field = h('input', { class: 'text-input', type: 'text', 'aria-label': label, placeholder, oninput: () => {
    clear(hits);
    const q = field.value.trim().toLowerCase(), found = q ? nameMatches(q).filter((x) => x.kind !== 'domain' && x.id !== PLAN.targets[0]) : [];
    listSome(hits, found, (e) => h('div', { class: 'list-item', onclick: () => pick(e.id) }, h('div', { class: 'lt', text: e.name }), h('div', { class: 'ls', text: (CUR.byId.get(e.id) || {}).path || e.type })), 'hits', 6, new Map());
    if (q && !found.length) hits.append(h('div', { class: 'empty', text: 'Nothing has that name.' }));
  } });
  body.append(field, hits);
}
function planResult(body, r) {
  body.append(h('div', { class: `outcome ${r.risk.level}` }, h('p', { class: 'lead', text: r.outcome }), h('b', { text: RISK_WORDS[r.risk.level] }), h('ul', null, r.risk.reasons.map((x) => h('li', { text: x })))));
  if (r.understood.unknown.length && r.change === 'add') body.append(h('p', { class: 'intro', text: `New to this project: ${listed(r.understood.unknown.map((w) => `“${w}”`))}.` }));
  for (const w of r.warnings) body.append(h('p', { class: 'plan-warning', text: w }));
  if (r.change !== 'add' && !PLAN.targets.length) takenAs(body, r);
  const row = (id, title, sub) => h('div', { class: 'list-item', title, onclick: id ? () => navigateTo(id) : undefined }, h('div', { class: 'lt', text: shortPath(title) }), h('div', { class: 'ls', text: sub }));
  const section = (title, list, make, most = 12) => {
    if (!list.length) return;
    const box = h('div');
    body.append(h('div', { class: 'group-title' }, title, h('span', { text: String(list.length) })), box);
    listByGroup(PLAN, box, list, make, title, areaName, most);
  };
  for (const [action, title] of PLAN_ACTIONS) section(title, r.steps.filter((s) => s.action === action), (s) => row(s.id, s.path, s.why + (s.certainty === 'inferred' && action !== 'reuse' ? ' (likely, not certain)' : s.certainty === 'suggested' ? ' (suggested name)' : '')));
  if (r.example) { section(`Copy from: ${r.example.title}`, r.example.steps, (s) => row(s.id, s.name, `${s.why}${s.path ? `, ${s.path}` : ''}`)); body.append(h('p', { class: 'intro', text: capital(`${r.example.why}.`) })); }
  section('Tests to run', r.tests, (t) => row(t.id, t.path, t.reason), 8);
  const listedAlready = new Set(r.steps.map((s) => s.path));
  section('Can also reach', r.change === 'add' ? [] : r.reach.files.filter((f) => !listedAlready.has(f.path)), (f) => row(f.id, f.path, `${plural(f.distance, 'step')} away, ${f.certainty}`), 8);
  section('Did you mean', r.change !== 'add' || r.example || PLAN.targets.length ? [] : r.related, (x) => row(x.id, x.name, `${x.path || ''}, ${x.why}`), 5);
  const ids = [...new Set([...r.targets, ...r.steps, ...(r.example ? r.example.steps : [])].map((x) => x.id).filter((id) => id && CUR.byId.has(id)))];
  body.append(h('div', { class: 'tour-bar' },
    ids.length > 1 ? h('button', { class: 'btn', type: 'button', text: 'Show on the chart', onclick: () => showNodes(ids) }) : null,
    h('button', { class: 'btn', type: 'button', text: 'Copy as Markdown', onclick: () => copyText(planMarkdown(r), 'plan') })),
  h('div', { class: 'note', text: r.note }));
}
/** Which code the words were taken for, and the other code they could have meant. */
function takenAs(body, r) {
  if (!r.targets.length && !r.related.length) return;
  const choice = (x, chosen) => h('div', { class: `list-item${chosen ? ' active' : ''}`, title: x.path || x.name, onclick: () => (chosen ? navigateTo(x.id) : replan({ targets: [x.id], change: r.change, uses: null })) }, h('div', { class: 'lt', text: x.name }), h('div', { class: 'ls', text: x.path || '' }));
  body.append(h('div', { class: 'group-title', text: 'Your words were taken for' }), ...r.targets.map((x) => choice(x, true)));
  if (r.related.length) body.append(fold(`Not this? Choose from ${fmt(r.related.length)} others`, (box) => box.append(...r.related.map((x) => choice(x, false)))));
}
function planMarkdown(r) {
  const subject = PLAN.targets.length ? `${(PLAN_KINDS.find(([id]) => id === r.change) || ['', ''])[1]}: ${displayName(CUR.byId.get(PLAN.targets[0]))}` : PLAN.text.trim();
  const list = (title, items) => (items.length ? `\n## ${title}\n\n${items.map((x) => `- ${x}`).join('\n')}\n` : '');
  const steps = PLAN_ACTIONS.map(([action, title]) => list(title, r.steps.filter((s) => s.action === action).map((s) => `\`${s.path}\`: ${mdEsc(s.why)} (${s.certainty})`))).join('');
  return `# ${mdEsc(subject)}\n\n${mdEsc(r.outcome)}\n\n**${RISK_WORDS[r.risk.level]}.** ${r.risk.reasons.map(mdEsc).join(' ')}\n${list('Warnings', r.warnings.map(mdEsc))}${steps}${list('Tests to run', r.tests.map((t) => `\`${t.path}\``))}\n_${r.note}_\n`;
}
