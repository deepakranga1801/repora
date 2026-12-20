/* Repora viewer — the Orbits view: named bodies on tilted orbits around the part in the middle, with what is inside each as its moons. */

/** The first orbit; each next one is this much wider. A name and its body fit in between, so nothing ever covers a name, however the orbits turn. */
const ORBIT = { x: 140, y: 84, spacing: 1.06, name: 18 };
const ORBIT_NAMES = { 1: 'Presentation', 2: 'Interface & access', 3: 'Domain logic', 4: 'Data', 5: 'Support & tooling', 6: 'External' };
/** How many bodies fit on an orbit at the distance that keeps their names apart. */
const orbitHolds = (i) => Math.floor((TAU * i) / ORBIT.spacing);

/** How many orbits the window has room for at a readable size. Panels do not count, so that opening one changes nothing on the chart. */
function orbitCount() {
  const phone = stage.clientWidth <= 700, w = stage.clientWidth - (phone ? 16 : 106), h = stage.clientHeight - (phone ? 194 : 86);
  return clamp(Math.floor(Math.min((w / 1.5 - 65) / ORBIT.x, (h / 1.5 - 40) / ORBIT.y)), 2, 5);
}

// ---------------------------------------------------------------- what is shown
/** The bodies: the parts at the depth that the chosen detail asks for, as many as the orbits hold. Their own parts are their moons: a file keeps its name, with its functions around it. */
function orbitVisible() {
  const centre = dialCentre(), shown = shownFilter(), count = orbitCount(), outside = centre === CUR.root ? { list: [], left: 0 } : outsiders(centre, shown);
  let holds = 0;
  for (let i = 1; i <= count; i++) holds += orbitHolds(i);
  if (count < 5) { outside.left += Math.max(0, outside.list.length - 5); outside.list.length = Math.min(5, outside.list.length); }
  const depth = Math.max(1, densityLevel() - 1), room = STATE.dialAll ? DIAL_ALL : Math.min(DIAL_NAMES, holds) - outside.list.length;
  const W = { centre, shown, count, room, outside, opens: (n, at) => (at < depth && (n === centre || n.kind === 'domain' || n.kind === 'module')) || STATE.pins.has(n.id), vis: [centre], kidsOf: new Map(), hiddenCount: 0, kids: new Map(), ends: new Map() };
  fillPart(W, centre, 0, room);
  W.bodies = W.vis.filter((n) => n !== centre && !W.kidsOf.has(n.id));
  W.byId = new Map([centre, ...W.bodies].map((n) => [n.id, n]));
  return W;
}
/** The most important parts inside each body. */
function orbitMoons(W) {
  const most = densityLevel() === 1 || W.bodies.length > 200 ? 0 : W.bodies.length > 40 ? 6 : 12;
  return new Map(W.bodies.filter((n) => n.kind !== 'cluster' && most).map((n) => [n.id, kidsIn(W, n).slice(0, most)]));
}

// ---------------------------------------------------------------- where it goes
/** The layer of a body: that of its domain. Only the whole project has layers. */
function orbitLayer(n) {
  const domain = CUR.byId.get(ancestorOfKind(n.kind === 'cluster' ? n.parent : n.id, 'domain') || EXTERNAL_DOMAIN);
  return (domain && domain.meta && domain.meta.layer) || 3;
}
/** Puts groups of bodies on orbits from the inside out. Each group starts an orbit of its own, unless that takes too many. */
function fillOrbits(groups, most) {
  const apart = [], place = (list, title) => {
    for (let at = 0; at < list.length;) { const holds = orbitHolds(apart.length + 1); apart.push({ bodies: list.slice(at, at + holds), title: at ? '' : title }); at += holds; }
  };
  groups.forEach((g) => place(g.bodies, g.title));
  if (groups.length < 2 || apart.length <= most) return apart;
  apart.length = 0;
  place(groups.flatMap((g) => g.bodies), '');
  return apart;
}
function orbitLayout(W) {
  const groups = [];
  if (W.centre === CUR.root) {
    const layers = new Map();
    for (const n of W.bodies) addToList(layers, orbitLayer(n), n);
    for (const layer of [...layers.keys()].sort((a, b) => a - b)) groups.push({ title: ORBIT_NAMES[layer] || '', bodies: layers.get(layer) });
  } else {
    if (W.bodies.length) groups.push({ title: '', bodies: W.bodies });
    if (W.outside.list.length) groups.push({ title: 'Linked from outside', bodies: W.outside.list });
  }
  const orbits = fillOrbits(groups, W.centre === CUR.root ? Math.max(6, W.count) : W.count + 1), at = new Map();
  orbits.forEach((o, i) => {
    Object.assign(o, { rx: ORBIT.x * (i + 1), ry: ORBIT.y * (i + 1) });
    o.bodies.forEach((n, j) => at.set(n.id, { a: i * 2.4 + (TAU * j) / o.bodies.length, orbit: i + 1, r: clamp(nodeRadius(n) * 0.6, 6, 13) }));
  });
  return { orbits, at, moons: orbitMoons({ ...W, bodies: [...W.bodies, ...W.outside.list] }) };
}
/** Where everything is at a moment: inner orbits turn faster, and moons turn around their body. */
function orbitPositions(L, t) {
  const turn = t * STATE.settings.orbitSpeed, pos = new Map([[L.centre.id, { x: 0, y: 0, r: 30 }]]);
  for (const [id, b] of L.at) {
    const a = b.a + (turn * 0.045) / Math.sqrt(b.orbit), x = Math.cos(a) * b.orbit * ORBIT.x, y = Math.sin(a) * b.orbit * ORBIT.y;
    pos.set(id, { x, y, r: b.r });
    const moons = L.moons.get(id) || [];
    moons.forEach((m, j) => { const q = b.a + (TAU * j) / moons.length - turn * 0.15; pos.set(m.id, { x: x + Math.cos(q) * (b.r + 9), y: y + Math.sin(q) * (b.r + 9) * 0.6, r: 2.2 }); });
  }
  return pos;
}

// ---------------------------------------------------------------- drawing
function renderOrbits(R) {
  const V = orbitVisible(), L = orbitLayout(V);
  L.centre = R.centre = V.centre;
  R.orbital = { L, count: V.count };
  R.hiddenCount = V.hiddenCount;
  R.pos = orbitPositions(L, ORBIT_T);
  const last = L.orbits[L.orbits.length - 1] || { rx: 60, ry: 60 };
  R.bounds = { x0: -last.rx - 62, y0: -last.ry - (V.centre === CUR.root ? 16 : 60), x1: last.rx + 62, y1: last.ry + 30 };
  for (const o of L.orbits) drawOrbit(o);
  if (V.outside.left) R.notes.push(`${plural(V.outside.left, 'more part')} outside with links left out`);
  if (!L.at.size) R.notes.push('Nothing to show here with these filters');
  if (orbitCamera().k > cameraFor(boundsOf(), 1.5).k) R.notes.push('Drag to see the rest');
  const outer = new Set(V.outside.list.map((n) => n.id)), bodies = new Map([...V.bodies, ...V.outside.list].map((n) => [n.id, n]));
  if (STATE.settings.edges) {
    const A = aggregateEdges(bodies);
    drawEdges(R, A.edges.filter((e) => !outer.has(e.s) || !outer.has(e.t)), R.pos, STATE.settings.curvature);
    R.edgeTotal = outer.size ? 0 : A.total;
  }
  const frag = document.createDocumentFragment();
  const draw = (n, more) => { const it = Object.assign(itemFromNode(n, R.pos.get(n.id), null), { plain: true, sub: null, cls: n.kind === 'cluster' ? 'cluster' : '' }, more); R.items.set(n.id, it); R.visById.set(n.id, n); frag.append(drawItem(it)); };
  for (const list of L.moons.values()) for (const m of list) draw(m, { moon: true, cls: 'moon' });
  for (const n of bodies.values()) draw(n, { label: shortName(n, ORBIT.name) });
  draw(V.centre, { centre: true, label: trunc(displayName(V.centre), 24), sub: V.centre === CUR.root ? nodeSubtitle(V.centre) : CUR.hscore.get(V.centre.id) == null ? null : 'Health score' });
  L_NODES.append(frag);
}
function drawOrbit(o) {
  L_ORBITS.append(sv('ellipse', { class: 'orbit major', cx: 0, cy: 0, rx: o.rx, ry: o.ry, pathLength: 1 }));
  if (o.title) L_ORBITS.append(sv('text', { class: 'lane-title', x: 0, y: -o.ry - 6, 'text-anchor': 'middle' }, o.title));
}
/** The whole chart, but in a small space no smaller than its names can be read; then what is selected is in the middle. */
function orbitCamera() {
  const cam = cameraFor(boundsOf(), 1.5), least = 0.62;
  if (cam.k >= least || STATE.dialAll) return cam;
  const vb = viewportBox(), p = RENDER.pos.get(STATE.selected.length ? repOf(STATE.selected.at(-1)) : null) || { x: 0, y: 0 };
  return { k: least, x: vb.x + vb.w / 2 - p.x * least, y: vb.y + vb.h / 2 - p.y * least };
}
/** Whether the window changed so much that another number of orbits fits. */
const orbitsOutgrown = () => RENDER.orbital.count !== orbitCount();

// ---------------------------------------------------------------- motion
let ORBIT_T = 0;
let lastOrbitDraw = 0;
function tickOrbital(dt, now) {
  if (RENDER.view !== 'orbital' || !RENDER.orbital || !STATE.settings.playing || !STATE.settings.motion || dotCursor) return; // a dot that is being looked at stays where it is
  ORBIT_T += dt;
  if (now - lastOrbitDraw < 33) return;
  lastOrbitDraw = now;
  const pos = (RENDER.pos = orbitPositions(RENDER.orbital.L, ORBIT_T));
  for (const it of RENDER.items.values()) { const p = pos.get(it.id); it.x = p.x; it.y = p.y; it.el.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`); }
  for (const e of RENDER.edges) { const a = pos.get(e.s), b = pos.get(e.t); if (a && b) e.el.setAttribute('d', edgePath(a, b, e.curv, 2)); }
}
