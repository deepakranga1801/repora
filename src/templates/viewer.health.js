/* RepoTopology viewer — the Health panel: what to fix first, the topics, and the findings about what the chart shows. */

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
/** How many findings per file a colour stands for, when the chart shows one topic. */
const TOPIC_BANDS = [[4, ALARM, 'Over 4 findings per file'], [1, '#f2a06a', '1 to 4 per file'], [0.001, '#f2c46d', 'Under 1 per file'], [-Infinity, '#54748b', 'None']];

/** What the reader has chosen in the panel. `scope` is the part that the findings are about, `centre` the one last seen in the chart. */
function healthState() {
  return CUR.healthState || (CUR.healthState = { topic: '', severity: '', by: 'problem', query: '', open: new Set(), shown: new Map(), scope: null, centre: null, hold: false });
}
const healthTopic = () => (CUR.G.health.categories || []).find((c) => c.key === healthState().topic) || null;

// ---------------------------------------------------------------- on the chart
/** Findings on the chosen topic, for each node with everything inside it. */
function topicCounts() {
  const topic = healthState().topic;
  if (!CUR.topicCounts || CUR.topicCounts.topic !== topic) {
    const counts = new Map();
    for (const i of CUR.G.health.issues || []) if (i.category === topic && CUR.byId.has(i.nodeId)) for (const id of [i.nodeId, ...ancestors(i.nodeId)]) counts.set(id, (counts.get(id) || 0) + 1);
    CUR.topicCounts = { topic, counts };
  }
  return CUR.topicCounts.counts;
}
const topicLoad = (n) => (topicCounts().get(n.id) || 0) / Math.max(1, ['file', 'symbol'].includes(n.kind) ? 1 : (n.metrics || ZERO_METRICS).files || 1);
const topicColor = (n) => (n.virtual || n.kind === 'external' ? healthColor(null) : TOPIC_BANDS.find(([min]) => topicLoad(n) >= min)[1]);
/** Where a part comes in a list on the chart: the weakest first, or the one with the most findings on the topic. */
const healthRank = (n) => (healthTopic() ? -(topicCounts().get(n.id) || 0) : CUR.hscore.get(n.id) ?? 101);
function chooseTopic(key) {
  const S = healthState();
  S.topic = S.topic === key ? '' : key;
  S.open.clear(); S.shown.clear();
  if (STATE.panel === 'health') drawHealth('topic:' + key);
  render({ fit: false });
}

// ---------------------------------------------------------------- panel
function refreshHealth() { if (followPart(healthState(), 'health')) drawHealth(); }
function goFromHealth(id) {
  if (CUR.byId.has(id)) goFromPanel(healthState(), id, 'health'); else toast('Not part of the chart');
}
function panelHealth(body) {
  openOnPart(healthState(), 'health');
  body.append(h('div', { id: 'health-parts' }));
  if (CUR.G.rules) body.append(...rulesSection(CUR.G.rules));
  body.append(h('div', { class: 'note' }, ...(CUR.G.health.disclaimers || []).map((d) => h('div', { text: d }))));
  drawHealth(null, body.firstChild);
}
/** Draws what depends on the part, the topic and the filters. */
function drawHealth(focus, host = $('health-parts')) {
  if (!host) return;
  const inScope = scopeTest(healthState().scope), duplicates = (CUR.G.health.duplicates || []).filter((d) => inScope('file:' + d.a) || inScope('file:' + d.b)), issues = (CUR.G.health.issues || []).filter((i) => inScope(i.nodeId));
  redrawKept(host, [healthHead(issues), ...fixFirst(inScope), ...topicRows(issues), ...findingsSection(issues), duplicates.length ? fold(`Similar code in two places (${fmt(duplicates.length)})`, (inside) => listSome(inside, duplicates, duplicateRow, 'duplicates', 15, healthState().shown)) : ''], focus);
}
function healthHead(issues) {
  const H = CUR.G.health, S = healthState(), part = S.scope !== CUR.root.id ? CUR.byId.get(S.scope) : null, serious = issues.filter((i) => sevRank(i.severity) < 2).length;
  const score = part ? CUR.hscore.get(part.id) : H.score;
  return h('div', null,
    h('div', { class: 'score-ring' }, scoreRing(score, 86), h('div', null,
      h('div', { class: 'verdict', text: part ? displayName(part) : `Grade ${H.grade}` }),
      h('div', { class: 'muted', text: issues.length ? `${plural(issues.length, 'finding')}${serious ? `, ${fmt(serious)} of them serious` : ', none of them serious'}` : 'No findings' }),
      part ? h('button', { class: 'btn small', type: 'button', text: 'Whole project', onclick: () => { S.scope = CUR.root.id; S.shown.clear(); drawHealth(); } }) : null)),
    part ? null : fold('How the score is worked out', (inside) => inside.append(h('div', { class: 'md', text: H.methodology || '' }))));
}
// ---------------------------------------------------------------- what to fix first
/** Weak files that a lot of other code uses: what is wrong there is felt in most places. */
function fixFirst(inScope) {
  const weight = (n) => (100 - CUR.hscore.get(n.id)) * (1 + Math.log2(1 + (n.metrics.fanIn || 0)));
  const weak = [...CUR.byId.values()].filter((n) => n.kind === 'file' && CUR.hscore.get(n.id) < 70 && !(n.type === 'test' || (n.meta && n.meta.isTest)) && inScope(n.id)).sort((a, b) => weight(b) - weight(a));
  if (!weak.length) return [];
  const found = new Map();
  for (const i of CUR.G.health.issues || []) { const file = ancestorOfKind(i.nodeId, 'file'); if (file) found.set(file, (found.get(file) || 0) + 1); }
  const list = h('div', { id: 'fix-first' });
  listSome(list, weak, (n) => h('div', { class: 'list-item', title: n.path, onclick: () => goFromHealth(n.id) },
    h('div', { class: 'lt' }, h('span', { class: 'swatch', style: `margin-right:8px;background:${healthColor(CUR.hscore.get(n.id))}` }), displayName(n)),
    h('div', { class: 'ls', text: `Health ${Math.round(CUR.hscore.get(n.id))}, ${plural(found.get(n.id) || 0, 'finding')}, used by ${fmt(n.metrics.fanIn || 0)}` })), 'first', 5, healthState().shown);
  return [h('div', { class: 'group-title', text: 'Fix first' }), h('div', { class: 'hint', text: 'Weak files that a lot of other code uses.' }), list];
}

// ---------------------------------------------------------------- topics
function topicRows(issues) {
  const S = healthState(), counts = new Map();
  for (const i of issues) counts.set(i.category, (counts.get(i.category) || 0) + 1);
  const rows = [...(CUR.G.health.categories || [])].sort((a, b) => a.score - b.score).map((c) => {
    const open = S.topic === c.key, n = counts.get(c.key) || 0;
    return h('div', { class: 'cat' },
      h('button', { class: 'topic', type: 'button', 'data-key': 'topic:' + c.key, 'aria-expanded': String(open), onclick: () => chooseTopic(c.key) },
        h('span', { class: 'hd' }, h('span', { text: c.name }), h('span', { class: 'muted', text: n ? plural(n, 'finding') : 'no findings' }), h('b', { text: fmt(Math.round(c.score)) })),
        h('span', { class: 'bar' }, h('i', { style: `width:${clamp(c.score, 0, 100)}%;background:${healthColor(c.score)}` }))),
      open ? h('div', { class: 'fold-in' }, h('div', { class: 'r', text: c.remediation }), n ? h('button', { class: 'btn small', type: 'button', text: `Go to the ${plural(n, 'finding')}`, onclick: () => $('findings-title').scrollIntoView({ block: 'start', behavior: STATE.settings.motion ? 'smooth' : 'auto' }) }) : null, ...(c.evidence || []).slice(0, 2).map((e) => h('div', { class: 'md', text: e })), h('div', { class: 'md', text: `Counts for ${c.weight}% of the score. ${c.methodology}` })) : null);
  });
  return [h('div', { class: 'group-title' }, 'Topics', h('span', { text: 'score of the whole project' })), h('div', { class: 'hint', text: 'Choose one to see it on the chart and list its findings.' }), ...rows];
}

// ---------------------------------------------------------------- findings
function findingsSection(issues) {
  const S = healthState(), topic = healthTopic(), about = topic ? issues.filter((i) => i.category === topic.key) : issues, list = h('div', { id: 'findings' });
  const draw = () => drawFindings(clear(list), about);
  const severity = listMenu(S, 'Severity', 'severity', [['', `All severities (${fmt(about.length)})`], ...SEVERITIES.map((s) => [s, `${capital(s)} (${fmt(about.filter((i) => i.severity === s).length)})`])], draw);
  const by = listMenu(S, 'Grouped by', 'by', [['problem', 'By problem'], ['file', 'By file']], draw);
  const search = listSearch(S, 'Find in the findings', 'Find a file or function', draw);
  draw();
  return [h('div', { class: 'group-title', id: 'findings-title', text: topic ? `Findings: ${topic.name.toLowerCase()}` : 'Findings' }), h('div', { class: 'two' }, severity, by), search, list];
}
function drawFindings(host, issues) {
  const S = healthState(), has = hasWords(S.query);
  const found = issues.filter((i) => (!S.severity || i.severity === S.severity) && has(`${i.title} ${i.message} ${i.path || ''}`));
  if (!found.length) { host.append(h('div', { class: 'empty', text: 'No findings in this selection.' })); return; }
  const groups = new Map(), byFile = S.by === 'file';
  for (const i of found) addToList(groups, byFile ? i.path || i.nodeId : i.title, i);
  const worst = (list) => SEVERITIES.map((s) => list.filter((i) => i.severity === s).length);
  const order = [...groups].map(([name, list]) => ({ name, list, worst: worst(list) })).sort((a, b) => { const k = a.worst.findIndex((n, i) => n !== b.worst[i]); return k < 0 ? 0 : b.worst[k] - a.worst[k]; });
  listSome(host, order, (g) => findingGroup(g, byFile, found.length <= 12 || order.length === 1), 'groups', 20, healthState().shown);
}
function findingGroup({ name, list, worst }, byFile, opened) {
  const S = healthState(), file = byFile && CUR.byId.get('file:' + name);
  const marks = SEVERITIES.flatMap((s, i) => (worst[i] ? [h('span', { class: 'sev ' + s, text: `${fmt(worst[i])} ${s}` })] : []));
  return listGroup(S, { name, label: file ? displayName(file) : name, title: byFile ? name : null, count: list.length, marks, opened }, (inside) => {
    const size = (i) => (['size', 'complexity'].includes(i.category) ? Number((/\d+/.exec(i.evidence) || [0])[0]) : 0);
    const rows = [...list].sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || size(b) - size(a));
    if (!byFile) inside.append(h('div', { class: 'r', text: list[0].remediation }));
    listSome(inside, rows, (i) => findingRow(i, byFile), 'group:' + name, 15, S.shown);
  });
}
function findingRow(i, byFile) {
  const where = i.path && !byFile && !i.message.includes(i.path) ? `${i.path}${i.line ? ':' + i.line : ''}` : byFile && i.line ? `Line ${i.line}` : null;
  return h('div', { class: 'list-item finding', title: i.evidence ? `Evidence: ${i.evidence}` : null, onclick: () => goFromHealth(i.nodeId) },
    h('div', { class: 'lt' }, h('span', { class: 'sev ' + i.severity, text: i.severity }), ' ', byFile && !i.message.toLowerCase().includes(i.title.toLowerCase()) ? `${i.title}: ${i.message}` : i.message),
    where ? h('div', { class: 'ls', text: where }) : null);
}
function duplicateRow(d) {
  return h('div', { class: 'list-item', onclick: () => goFromHealth('file:' + d.a) }, h('div', { class: 'lt mono', text: `${d.a}:${d.aLine} ≈ ${d.b}:${d.bLine}` }), h('div', { class: 'ls', text: `${d.lines} similar lines` }));
}

// ---------------------------------------------------------------- architecture rules
function violationCard(v) {
  return h('div', { class: `issue ${v.severity === 'error' ? 'high' : 'medium'}`, onclick: () => showNodes([v.from, v.to].filter(Boolean)) },
    h('div', { class: 'h' }, h('span', { class: `sev ${v.severity === 'error' ? 'high' : 'medium'}`, text: v.severity }), v.rule),
    h('div', { class: 'm', text: v.message }),
    v.path ? h('div', { class: 'e', text: `${v.path}${v.line ? ':' + v.line : ''}` }) : null,
    h('div', { class: 'e', text: `Evidence: ${v.evidence}${v.certainty === 'inferred' ? ' (inferred)' : ''}` }));
}
/** The project's own rules, from its universe.rules.json. */
function rulesSection(R) {
  const open = R.errors + R.warnings, listed = R.violations || [];
  const parts = [h('div', { class: 'group-title', text: open ? `Architecture rules: ${open} broken ${open === 1 ? 'place' : 'places'}` : 'Architecture rules: all hold' })];
  for (const r of R.rules || []) {
    parts.push(h('div', { class: 'cat' },
      h('div', { class: 'hd' }, h('span', { text: r.name }), h('span', { class: 'muted', text: r.violations ? `${r.violations} ${r.severity}${r.violations === 1 ? '' : 's'}` : 'holds' })),
      r.reason ? h('div', { class: 'md', text: r.reason }) : null, r.note ? h('div', { class: 'md', text: r.note }) : null));
  }
  const cards = h('div');
  listSome(cards, listed, violationCard, 'rules', 10, healthState().shown);
  parts.push(cards);
  if (open > listed.length) parts.push(h('div', { class: 'note', text: `${open - listed.length} more: run "repotopology check" to list them all.` }));
  return parts;
}
