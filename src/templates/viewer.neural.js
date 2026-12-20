/* Repora viewer — the project as a neural network: code as neurons, real links as weighted synapses. */

const NEURON_KINDS = { overview: 'module', deep: 'symbol' }; // files at the other levels of detail
const NEURON_WORDS = { module: 'module', file: 'file', symbol: 'symbol' };
const MAX_LAYERS = 8, MAX_NEURONS = 1500, MAX_SYNAPSES = 1400, MAX_SPARKS = 220;
/** Room for a neuron with its name below it, and the smallest and the intended scale to read that name at. */
const NEURON = { across: 150, down: 44, name: 19, least: 0.62, scale: 0.8 };
const HOP_SECONDS = 0.5;

// ---------------------------------------------------------------- model
/** The linked nodes at the current level of detail, in layers: a link runs from left to right unless it is part of a cycle. */
function neuralModel() {
  const kind = NEURON_KINDS[STATE.density] || 'file';
  const all = nodesOfKind(kind), every = aggregateLinks(kind, new Set(all.map((n) => n.id)));
  const linked = new Set(every.flatMap((l) => [l.s, l.t])), picked = STATE.selected.map((id) => ancestorOfKind(id, kind)).filter((id) => linked.has(id));
  const within = reachable(kind, every, linked, picked), links = within ? every.filter((l) => within.has(l.s) && within.has(l.t)) : every;
  const degree = new Map([...(within || linked)].map((id) => [id, 0]));
  for (const l of links) for (const id of [l.s, l.t]) degree.set(id, degree.get(id) + 1);
  const room = neuralRoom(), layers = neuralColumns([...degree.keys()], dependencyDepth([...degree.keys()], links));
  const shares = shareColumns(layers.map((ids) => ids.length), room.columns, room.rows);
  const cuts = layers.map((ids, i) => cutLayer(ids, i, STATE.dialAll ? Infinity : shares[i] * room.rows, degree, new Set(picked)));
  const M = { kind, links, linked, within, room, total: degree.size, rep: new Map(), groups: new Map(), sizes: layers.map((ids) => ids.length) };
  for (const c of cuts) for (const g of c.groups) { M.groups.set(g.id, g); for (const id of g.members) M.rep.set(id, g.id); }
  M.synapses = bundleLinks(links, M);
  const columns = orderColumns(cuts.map((c) => c.shown), M.synapses).map((ids, i) => [...cuts[i].groups.filter((g) => g.before).map((g) => g.id), ...ids, ...cuts[i].groups.filter((g) => !g.before).map((g) => g.id)]);
  if (STATE.dialAll) room.rows = Math.max(16, Math.ceil(Math.sqrt(degree.size) * 0.8));
  Object.assign(M, placeColumns(columns, columns.map((ids, i) => (STATE.dialAll ? Math.ceil(ids.length / room.rows) : shares[i])), degree, room.tall));
  M.notes = neuralNotes(M, all.length);
  return M;
}

function neuralNotes(M, all) {
  const word = NEURON_WORDS[M.kind];
  if (!M.linked.size) return [`No links between ${word}s were found, so there is no network to draw. Try another level of detail.`];
  return M.linked.size < all && !M.within ? [`${plural(all - M.linked.size, word)} without links not shown`] : [];
}

/** What the signal that the reader asked to keep can reach, or null for the whole network. Going to anything else ends it. */
function reachable(kind, links, linked, picked) {
  if (!STATE.within) return null;
  const from = STATE.within.from.map((id) => ancestorOfKind(id, kind)).filter((id) => linked.has(id));
  if (!from.length) return null;
  const reached = new Set(spreadSignal(links, from, STATE.within.backward).hops.keys());
  if (picked.every((id) => reached.has(id))) return reached;
  STATE.within = null;
  return null;
}

// ---------------------------------------------------------------- what fits
/** How many neurons fit next to and below each other with names that can be read. Panels do not count, so that opening one changes nothing. */
function neuralRoom() {
  const W = stage.clientWidth, H = stage.clientHeight, phone = W <= 700, scale = phone ? NEURON.least : NEURON.scale;
  const w = W - (phone ? 16 : W > 1240 ? 336 : 106), h = H - (phone ? 194 : 170);
  const rows = clamp(Math.floor((h / scale - 90) / NEURON.down), 5, 20);
  return { columns: clamp(Math.floor(w / scale / (NEURON.across + 8)), 2, 12), rows: STATE.density === 'standard' ? Math.min(rows, 10) : rows, tall: rows };
}
const neuralOutgrown = () => { const a = RENDER.neural.room, b = neuralRoom(); return !STATE.dialAll && (a.columns !== b.columns || a.rows !== b.rows); };

/** A column for each layer, and what is left over to the layers that need it most. */
function shareColumns(counts, columns, rows) {
  const shares = counts.map(() => 1);
  for (let left = columns - counts.length; left > 0; left--) {
    const need = counts.map((n, i) => (n > shares[i] * rows ? n / shares[i] : 0)), most = Math.max(...need);
    if (!most) break;
    shares[need.indexOf(most)]++;
  }
  return shares;
}
/** The neurons of a layer that fit, the most connected first. The others stay in the network as one neuron, and can be paged through. */
function cutLayer(ids, layer, room, degree, picked) {
  const limit = Math.min(room, MAX_NEURONS);
  if (ids.length <= limit) return { shown: ids, groups: [] };
  const always = ids.filter((id) => picked.has(id)).slice(0, limit - 3), rest = ids.filter((id) => !always.includes(id)).sort((a, b) => degree.get(b) - degree.get(a));
  const key = `${STATE.density} ${layer}`, at = Math.min((CUR.neuralPages && CUR.neuralPages.get(key)) || 0, rest.length - 1), page = Math.max(1, limit - always.length - (at ? 2 : 1));
  const group = (before, members, name, to) => ({ id: `cluster:${before ? 'before' : 'after'}:${layer}`, kind: 'cluster', type: 'cluster', name, before, members, count: members.length, key, to, metrics: ZERO_METRICS });
  const back = at - (limit - always.length - 2), groups = [];
  if (at) groups.push(group(true, rest.slice(0, at), `${fmt(at)} before`, back <= 1 ? 0 : back));
  if (at + page < rest.length) groups.push(group(false, rest.slice(at + page), `+${fmt(rest.length - at - page)} more`, at + page));
  return { shown: [...always, ...rest.slice(at, at + page)], groups };
}
function turnNeuralPage(group) {
  (CUR.neuralPages = CUR.neuralPages || new Map()).set(group.key, group.to);
  render({ fit: false });
}
/** Links to and from neurons that are not drawn run to the group they are in. */
function bundleLinks(links, M) {
  const out = new Map();
  for (const l of links) {
    const s = M.rep.get(l.s) || l.s, t = M.rep.get(l.t) || l.t;
    if (s === t) continue;
    const id = s + '\u0000' + t, b = out.get(id);
    if (!b) { out.set(id, s === l.s && t === l.t ? l : { ...l, id, s, t, raw: [...l.raw], types: new Map(l.types) }); continue; }
    b.count += l.count;
    b.confidence = Math.max(b.confidence, l.confidence);
    if (l.certainty !== 'inferred') b.certainty = l.certainty;
    b.raw.push(...l.raw.slice(0, 20));
    for (const [type, n] of l.types) b.types.set(type, (b.types.get(type) || 0) + n);
  }
  for (const b of out.values()) b.type = [...b.types.entries()].sort((x, y) => y[1] - x[1])[0][0];
  return [...out.values()].sort((a, b) => b.count - a.count);
}

// ---------------------------------------------------------------- layers
/** Steps from the outside in: 0 when nothing uses a node, otherwise one more than its deepest user. A cycle shares one depth. */
function dependencyDepth(ids, links) {
  const next = new Map();
  for (const l of links) addToList(next, l.s, l.t);
  const group = new Map(ids.map((id) => [id, id]));
  for (const cycle of sccs(ids, next)) for (const id of cycle) group.set(id, cycle[0]);
  const after = new Map(), users = new Map();
  for (const l of links) {
    const s = group.get(l.s), t = group.get(l.t);
    if (s === t) continue;
    addToList(after, s, t);
    users.set(t, (users.get(t) || 0) + 1);
  }
  const depth = new Map([...new Set(group.values())].map((g) => [g, 0]));
  const ready = [...depth.keys()].filter((g) => !users.has(g));
  for (const g of ready) for (const t of after.get(g) || []) {
    depth.set(t, Math.max(depth.get(t), depth.get(g) + 1));
    users.set(t, users.get(t) - 1);
    if (!users.get(t)) ready.push(t);
  }
  return new Map(ids.map((id) => [id, depth.get(group.get(id))]));
}

/** Groups nodes by depth, merging neighbouring depths when there are more than fit. */
function neuralColumns(ids, depth) {
  const deepest = ids.reduce((most, id) => Math.max(most, depth.get(id)), 0);
  const squeeze = deepest < MAX_LAYERS ? 1 : (MAX_LAYERS - 1) / deepest;
  const columns = new Map();
  for (const id of ids) addToList(columns, Math.round(depth.get(id) * squeeze), id);
  return [...columns.keys()].sort((a, b) => a - b).map((c) => columns.get(c));
}

/** Moves each neuron next to what it is linked to, which keeps the synapses from crossing more than they must. */
function orderColumns(columns, links) {
  const near = new Map(), place = new Map();
  for (const l of links) { addToList(near, l.s, l.t); addToList(near, l.t, l.s); }
  const settle = (ids) => ids.forEach((id, i) => place.set(id, (i + 0.5) / ids.length));
  const domain = (id) => ancestorOfKind(id, 'domain') || '';
  const ordered = columns.map((ids) => [...ids].sort((a, b) => domain(a).localeCompare(domain(b))));
  ordered.forEach(settle);
  for (let sweep = 0; sweep < 8; sweep++) for (const ids of sweep % 2 ? [...ordered].reverse() : ordered) {
    const pull = new Map(ids.map((id) => { const ns = near.get(id) || [id]; return [id, ns.reduce((sum, x) => sum + (place.get(x) ?? 1), 0) / ns.length]; }));
    ids.sort((a, b) => pull.get(a) - pull.get(b));
    settle(ids);
  }
  return ordered;
}

/** Names that fit are always on. With everything drawn they stay off while too small; then the hubs come first, along with whatever the signal reaches. */
function neuronLabelFits(it, k, lit) {
  return STATE.dialAll ? k > 0.62 && (lit || it.r * k > 7.5) : k * 14 > 6;
}

/** A layer that is too tall for one column becomes a staggered block of shorter ones. */
function placeColumns(columns, shares, degree, most) {
  const tall = Math.max(...columns.map((ids, c) => Math.ceil(ids.length / shares[c]))), across = STATE.dialAll ? 64 : NEURON.across;
  const down = STATE.dialAll ? 60 : clamp((NEURON.down * most) / tall, NEURON.down, 62);
  const pos = new Map(), column = new Map(), layers = [];
  let x = 0;
  columns.forEach((ids, c) => {
    const wide = Math.max(1, Math.min(shares[c], ids.length)), rows = Math.ceil(ids.length / wide);
    ids.forEach((id, i) => {
      const k = i % wide, row = Math.floor(i / wide);
      pos.set(id, { x: x + k * across, y: (row - (rows - 1) / 2 + (wide > 1 ? k / wide : 0)) * down, r: degree.has(id) ? 5 + Math.min(STATE.dialAll ? 12 : 8, Math.sqrt(degree.get(id)) * 1.4) : 8 });
      column.set(id, c);
    });
    layers.push({ x: x + ((wide - 1) * across) / 2 });
    x += (wide - 1) * across + NEURON.across + 16;
  });
  return { pos, column, layers };
}

/**
 * How strongly a signal from `sources` arrives at each node, from 0 to 1, and after how many steps.
 * Forward it follows what they use: the strength is the share of a node's incoming references that lead back to the
 * sources. Backward it follows who uses them: the share of a node's outgoing references that lead to the sources.
 */
function spreadSignal(links, sources, backward) {
  const inputs = new Map(), outputs = new Map(), total = new Map();
  for (const l of links) {
    const from = backward ? l.t : l.s, to = backward ? l.s : l.t;
    addToList(inputs, to, { from, count: l.count });
    addToList(outputs, from, to);
    total.set(to, (total.get(to) || 0) + l.count);
  }
  const hops = new Map(sources.map((id) => [id, 0]));
  const reached = [...hops.keys()];
  for (const id of reached) for (const to of outputs.get(id) || []) if (!hops.has(to)) { hops.set(to, hops.get(id) + 1); reached.push(to); }
  const strength = new Map(reached.map((id) => [id, hops.get(id) ? 0 : 1]));
  const receivers = reached.filter((id) => hops.get(id) > 0);
  for (let round = 0, change = 1; round < 100 && change > 1e-4; round++) {
    change = 0;
    for (const id of receivers) {
      const value = inputs.get(id).reduce((sum, i) => sum + (strength.get(i.from) || 0) * i.count, 0) / total.get(id);
      change = Math.max(change, value - strength.get(id));
      strength.set(id, value);
    }
  }
  return { strength, hops };
}

// ---------------------------------------------------------------- drawing
function renderNeural(R) {
  const M = neuralModel();
  R.neural = M; R.pos = M.pos; R.notes.push(...M.notes);
  R.hiddenCount = [...M.groups.values()].reduce((sum, g) => sum + g.count, 0);
  for (const id of M.pos.keys()) R.visById.set(id, M.groups.get(id) || CUR.byId.get(id));
  drawLayerNames(R, M);
  if (STATE.settings.edges) {
    R.edgeTotal = M.synapses.length;
    drawEdges(R, M.synapses.slice(0, MAX_SYNAPSES), M.pos, 0, { path: synapsePath });
  }
  for (const [id, p] of M.pos) {
    const it = Object.assign(itemFromNode(R.visById.get(id), p, null), { plain: true, label: shortName(R.visById.get(id), NEURON.name), sub: folderNote(id), cls: M.groups.has(id) ? 'cluster' : '' });
    R.items.set(id, it);
    L_NODES.append(drawItem(it));
    it.el.style.setProperty('--c', it.color);
  }
  if (neuralCamera().k > cameraFor(boundsOf()).k) R.notes.push('Drag to see the rest');
}
/** The whole network, but no smaller than its names can be read; then from the entry layer, or around what is selected. */
function neuralCamera() {
  const b = boundsOf(), cam = cameraFor(b), k = NEURON.least;
  if (cam.k >= k || STATE.dialAll) return cam;
  const vb = viewportBox(), p = RENDER.pos.get(STATE.selected.length ? repOf(STATE.selected.at(-1)) : null), tooTall = (b.y1 - b.y0) * k > vb.h;
  return {
    k,
    x: p ? clamp(vb.x + vb.w / 2 - p.x * k, Math.min(vb.x - b.x0 * k, vb.x + vb.w - b.x1 * k), vb.x - b.x0 * k) : vb.x - b.x0 * k,
    y: p && tooTall ? vb.y + vb.h / 2 - p.y * k : tooTall ? vb.y - b.y0 * k : vb.y + vb.h / 2 - ((b.y0 + b.y1) / 2) * k,
  };
}
/** An S-curve to a later layer; a link within a layer or back to an earlier one bows out instead. */
function synapsePath(a, b) {
  const x1 = a.x + a.r, x2 = b.x - b.r;
  if (x2 - x1 < 20) return edgePath(a, b, 0.35, 2);
  const bend = (x2 - x1) * 0.5;
  return `M${x1.toFixed(1)},${a.y.toFixed(1)} C${(x1 + bend).toFixed(1)},${a.y.toFixed(1)} ${(x2 - bend).toFixed(1)},${b.y.toFixed(1)} ${x2.toFixed(1)},${b.y.toFixed(1)}`;
}
function drawLayerNames(R, M) {
  if (!M.pos.size) return;
  const b = boundsOf([...M.pos.keys()]), y = b.y0 - 46;
  M.layers.forEach((layer, i) => {
    const name = i === 0 ? 'Entry layer' : i === M.layers.length - 1 ? 'Deepest layer' : `Layer ${i + 1}`;
    L_LANES.append(sv('text', { class: 'lane-title', x: layer.x, y, 'text-anchor': 'middle' }, name));
    L_LANES.append(sv('text', { class: 'lane-title count', x: layer.x, y: y + 18, 'text-anchor': 'middle' }, plural(M.sizes[i], NEURON_WORDS[M.kind])));
  });
  R.bounds = { x0: b.x0 - 62, y0: y - 20, x1: b.x1 + 62, y1: b.y1 + 8 };
}

// ---------------------------------------------------------------- signals
const signalBackward = () => STATE.signal === 'users';
/** Whether the network can show a node: itself, or the file or module that holds it. */
function isNeuron(id) {
  const M = RENDER.neural;
  return !!M && M.linked.has(ancestorOfKind(id, M.kind));
}
function clearSignal() {
  RENDER.neural.signal = null;
  if (!STATE.selected.length) CUR.fired = null;
  for (const it of RENDER.items.values()) for (const name of ['--act', '--at']) it.el.style.removeProperty(name);
  for (const e of RENDER.edges) e.el.style.removeProperty('--act');
}
/** What stands for a node in the network: its neuron, or the group that its neuron is in. */
function neuronOf(id) {
  const M = RENDER.neural, own = ancestorOfKind(id, M.kind);
  return RENDER.items.has(own) ? own : M.rep.get(own) || null;
}
/** The signal through the whole network, also where it is not drawn. A group is as bright as its brightest neuron. */
function signalFrom(sel) {
  const M = RENDER.neural, backward = signalBackward(), from = [...new Set(sel.map((id) => ancestorOfKind(id, M.kind)).filter((id) => M.linked.has(id)))];
  const all = spreadSignal(M.links, from, backward), strength = new Map(), hops = new Map();
  for (const [id, value] of all.strength) {
    const rep = M.rep.get(id) || id;
    strength.set(rep, Math.max(strength.get(rep) || 0, value));
    hops.set(rep, Math.min(hops.get(rep) ?? Infinity, all.hops.get(id)));
  }
  return { strength, hops, from, backward, reached: all.strength.size - from.length };
}
/** Lights up what the signal from the selection reaches, as brightly as it arrives there. */
function showSignal() {
  const M = RENDER.neural, S = signalFrom(STATE.selected), { backward } = S;
  if (!S.from.length) return;
  M.signal = S;
  for (const [id, strength] of S.strength) {
    const { el } = RENDER.items.get(id);
    el.classList.add('hl');
    el.style.setProperty('--act', strength.toFixed(3));
    el.style.setProperty('--at', `${(STATE.settings.motion ? S.hops.get(id) * HOP_SECONDS : 0).toFixed(2)}s`);
  }
  for (const e of RENDER.edges) {
    const from = backward ? e.t : e.s;
    if (!S.strength.has(from) || M.groups.has(from)) continue; // not all of a group may be reached
    e.el.classList.add('hl');
    e.el.style.setProperty('--act', S.strength.get(from).toFixed(3));
  }
  const key = `${backward} ${S.from.join(' ')}`;
  if (CUR.fired !== key) { CUR.fired = key; fireSignal(); }
}
/** Sends sparks along the synapses: from the selection, or from the entry layer through the whole network. */
function fireSignal() {
  const M = RENDER.neural;
  stopPackets();
  if (!M || !STATE.settings.motion) return;
  const S = M.signal, step = S ? S.hops : M.column, backward = !!S && S.backward;
  const ends = (e) => (backward ? [e.t, e.s] : [e.s, e.t]);
  const onward = RENDER.edges.filter((e) => { const [from, to] = ends(e); return step.has(from) && (S ? step.get(to) === step.get(from) + 1 : step.get(to) > step.get(from)); });
  for (const e of onward.slice(0, MAX_SPARKS)) {
    const start = step.get(ends(e)[0]);
    spawnPacket(e, start * HOP_SECONDS, backward ? ALARM : BRASS, { seconds: HOP_SECONDS * (S ? 1 : step.get(e.t) - start), backward });
  }
  for (const [id, at] of step) flashNeuron(RENDER.items.get(id), at * HOP_SECONDS);
}
function flashNeuron(it, delay) {
  const halo = it.el.querySelector('.halo');
  if (halo && halo.animate) halo.animate([{ opacity: 0 }, { opacity: 0.8, offset: 0.25 }, { opacity: 0 }], { duration: 900, delay: delay * 1000 });
}
const signalNames = (ids) => (ids.length === 1 ? shownName(graphIndex(CUR.G), CUR.byId.get(ids[0])) : `these ${ids.length}`);
/** One line on what the current signal means, or null. */
function signalSummary() {
  const M = RENDER.neural;
  if (!M || !M.signal) return null;
  const { from, backward, reached } = M.signal, name = signalNames(from);
  if (!reached) return backward ? `Nothing shown uses ${name}` : `${name} ${from.length === 1 ? 'uses' : 'use'} nothing shown`;
  return backward ? `A change to ${name} can reach ${reached} of ${M.total} neurons` : `The signal from ${name} reaches ${reached} of ${M.total} neurons`;
}
/** Keeps only what the current signal reaches, or brings the whole network back. */
function keepWithin(signal) {
  STATE.within = signal && { from: signal.from, backward: signal.backward };
  CUR.neuralPages = null;
  render();
}
function signalTip(id) {
  const S = RENDER.neural && RENDER.neural.signal;
  if (!S || !S.hops.get(id)) return null;
  const share = S.strength.get(id) * 100;
  return `Signal ${share < 1 ? 'under 1' : Math.round(share)}%, ${plural(S.hops.get(id), 'step')} away`;
}
function drawSignalChip() {
  const old = $('signal-chip'), text = signalSummary();
  if (old) old.remove();
  if (!text) return;
  const S = RENDER.neural.signal, kept = STATE.within && STATE.within.backward === S.backward && STATE.within.from.join() === S.from.join();
  if (kept) return; // another chip says it
  $('chips').append(h('div', { class: 'chip', id: 'signal-chip' }, text, S.reached ? h('button', { type: 'button', text: 'Show only these', onclick: () => keepWithin(S) }) : null));
}
