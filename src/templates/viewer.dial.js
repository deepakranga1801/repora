/* RepoTopology viewer — planisphere: the rotating star chart used by the Universe, Health and Changes views.
 * Each domain owns a sector; depth grows outward from the sun; the rim carries domain names and one graduation per file. */

const TOP = -Math.PI / 2;
const SECTOR_GAP = 0.022;
/** Typical radius of each depth relative to the first ring, used to share out angles fairly. */
const DEPTH_REACH = [0, 1, 1.8, 2.6, 3.5, 4.2];
const DEPTH_STEP = [0, 88, 84, 74, 62, 56];
const MAX_TICKS = 360;

const polar = (a, r) => ({ x: Math.cos(a) * r, y: Math.sin(a) * r });
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const at = (list, i) => list[Math.min(i, list.length - 1)];

/** Visible nodes grouped by depth below the project. */
function dialLevels(V) {
  const levels = [[V.centre || CUR.root]];
  for (let d = 0; levels[d].length; d++) levels.push(levels[d].flatMap((n) => V.kidsOf.get(n.id) || []));
  levels.pop();
  return levels;
}

/** Angles and radii at rotation zero. */
function dialLayout(V) {
  const levels = dialLevels(V), centre = levels[0][0];
  const kids = (n) => V.kidsOf.get(n.id) || [];
  const names = levels.flat().filter((n) => !kids(n).length).length, tight = names > 40 && !STATE.dialAll;
  const most = !tight ? 99 : names > 60 ? 4.6 : 7; // smaller dots leave more room for names
  const radius = (n) => (n === centre ? nodeRadius(CUR.root) : kids(n).length ? Math.min(5.5, most) : Math.min(V.outer && V.outer.has(n.id) ? 8 : 99, most, nodeRadius(n)));
  // crowded depths are staggered over several rows
  const rows = levels.map((l, d) => (d < 3 ? 1 : clamp(Math.ceil(l.length / 130), 1, 6)));
  const rowStep = levels.map((l) => 2 * Math.max(...l.map(radius)) + 6);

  const weight = new Map();
  for (let d = levels.length - 1; d > 0; d--) for (const n of levels[d]) {
    const own = Math.max(2 * radius(n) + 7, 16) / (rows[d] * at(DEPTH_REACH, d));
    weight.set(n.id, Math.max(own, kids(n).reduce((a, k) => a + weight.get(k.id), 0)));
  }
  const domains = levels[1] || [];
  reserveNameRoom(domains, weight);
  const total = domains.reduce((a, n) => a + weight.get(n.id), 0) || 1;
  const unit = total / (TAU - SECTOR_GAP * domains.length);

  const span = new Map([[centre.id, [0, TAU]]]);
  for (const level of levels) for (const n of level) {
    const ks = kids(n);
    if (!ks.length) continue;
    const gap = n === centre ? SECTOR_GAP : 0;
    let [a, end] = span.get(n.id);
    const scale = (end - a - gap * ks.length) / ks.reduce((s, k) => s + weight.get(k.id), 0);
    for (const k of ks) { const w = weight.get(k.id) * scale; span.set(k.id, [a, a + w]); a += w + gap; }
  }

  const base = new Map([[centre.id, { a: 0, R: 0, r: radius(centre) }]]);
  const rings = [], sectorOf = new Map(domains.map((n) => [n.id, n.id]));
  for (const level of levels.slice(1)) for (const n of level) for (const k of kids(n)) sectorOf.set(k.id, sectorOf.get(n.id));
  let edge = 0, labelled = 0;
  for (let d = 1; d < levels.length; d++) {
    const R = Math.max(edge + (tight ? 58 : at(DEPTH_STEP, d)), at(DEPTH_REACH, d) * unit);
    rings.push(R);
    levels[d].forEach((n, i) => {
      const [a0, a1] = span.get(n.id);
      const p = { a: (a0 + a1) / 2, R: R + (i % rows[d]) * rowStep[d], r: radius(n), radial: rows[d] === 1 && d > 1 && !kids(n).length, room: rows[d] === 1 && d > 1 ? (a1 - a0) * R : 0 };
      base.set(n.id, p);
      if (p.radial) labelled = Math.max(labelled, p.R + p.r + 6 + Math.min(22, displayName(n).length) * 6);
    });
    edge = R + (rows[d] - 1) * rowStep[d];
  }
  const rim = Math.max(130, edge + 30, labelled + 16);
  return { centre, sectorOf, base, rings, rim, sectors: domains.map((n) => dialSector(n, span.get(n.id), rim)) };
}

/** Widens small domains enough for their name to fit along the rim. */
function reserveNameRoom(domains, weight) {
  const total = domains.reduce((a, n) => a + weight.get(n.id), 0);
  const want = domains.map((n) => (Math.min(24, displayName(n).length) + 2) * 0.026);
  const sum = want.reduce((a, b) => a + b, 0);
  const squeeze = Math.min(1, 3.4 / sum);
  domains.forEach((n, i) => weight.set(n.id, weight.get(n.id) + (want[i] * squeeze * total) / TAU));
}

function dialSector(n, [a0, a1], rim) {
  const name = trunc(displayName(n), 24);
  const size = Math.min(rim * 0.046, ((a1 - a0) * rim * 1.12) / ((name.length + 1) * 0.6));
  return { n, name, a0, a1, mid: (a0 + a1) / 2, size, textR: rim + 34 + rim * 0.012 };
}

// ---------------------------------------------------------------- drawing
function arcPath(r, a0, a1, reverse) {
  const p = polar(a0, r), q = polar(a1, r);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const f = (v) => v.toFixed(2);
  return reverse ? `M${f(q.x)},${f(q.y)} A${f(r)},${f(r)} 0 ${large} 0 ${f(p.x)},${f(p.y)}` : `M${f(p.x)},${f(p.y)} A${f(r)},${f(r)} 0 ${large} 1 ${f(q.x)},${f(q.y)}`;
}

/** Files below a domain in path order; very large domains are binned, keeping the longest file of each bin, or one that changed. */
function tickFiles(domain) {
  if (domain.kind === 'group') return domain.kids.filter((k) => k.kind === 'file');
  const files = [];
  const walk = (id) => { for (const k of CUR.kids.get(id) || []) if (k.kind === 'file') { if (passNode(k)) files.push(k); } else if (k.kind !== 'symbol') walk(k.id); };
  walk(domain.id);
  files.sort((a, b) => String(a.path).localeCompare(String(b.path)));
  if (files.length <= MAX_TICKS) return files;
  const bins = [], weight = (f) => (f.metrics.loc || 0) + (STATE.view === 'change' && changeStatusOf(f) !== 'unchanged' ? 1e9 : 0);
  files.forEach((f, i) => { const b = Math.floor((i * MAX_TICKS) / files.length); if (!bins[b] || weight(f) > weight(bins[b])) bins[b] = f; });
  return bins;
}

/** One graduation per file: length shows lines of code, colour follows the current view. */
function drawTicks(g, s, rim, longest, mode) {
  const files = tickFiles(s.n);
  const byColor = new Map();
  files.forEach((f, i) => {
    const a = s.a0 + ((i + 0.5) / files.length) * (s.a1 - s.a0);
    const p = polar(a, rim + 4), q = polar(a, rim + 7 + 20 * Math.sqrt((f.metrics.loc || 0) / longest));
    const color = itemColor(f, mode);
    byColor.set(color, `${byColor.get(color) || ''}M${p.x.toFixed(1)},${p.y.toFixed(1)}L${q.x.toFixed(1)},${q.y.toFixed(1)}`);
  });
  const width = clamp(((s.a1 - s.a0) * rim) / Math.max(1, files.length) / 2.6, 0.5, 2.2).toFixed(2);
  for (const [color, d] of byColor) g.append(sv('path', { class: 'tick', d, stroke: color, 'stroke-width': width }));
}

function drawDial(R, D, mode) {
  const { rim } = D;
  for (const r of D.rings) L_ORBITS.append(sv('circle', { class: 'orbit', r: r.toFixed(1), pathLength: 1 }));
  for (const r of [rim, rim + 30]) L_ORBITS.append(sv('circle', { class: 'limb', r: r.toFixed(1), pathLength: 1 }));
  D.group = sv('g', { class: 'rim' });
  const longest = Math.max(1, ...CUR.G.nodes.filter((n) => n.kind === 'file').map((n) => n.metrics.loc || 0));
  D.sectors.forEach((s, i) => {
    const g = sv('g', { class: 'sector', 'data-id': s.n.id });
    const color = itemColor(s.n, mode);
    const edge = polar(s.a0 - SECTOR_GAP / 2, 1);
    g.append(
      sv('path', { class: 'sector-hit', d: arcPath(rim + 30, s.a0 - SECTOR_GAP / 2, s.a1 + SECTOR_GAP / 2), 'stroke-width': Math.max(64, rim * 0.16).toFixed(0) }),
      sv('line', { class: 'meridian', x1: edge.x * 60, y1: edge.y * 60, x2: edge.x * (rim + 30), y2: edge.y * (rim + 30) }),
      sv('path', { class: 'sector-arc', d: arcPath(rim, s.a0, s.a1), stroke: color }));
    drawTicks(g, s, rim, longest, mode);
    s.path = sv('path', { id: `rim${i}`, fill: 'none' });
    const label = sv('text', { class: 'rim-name', 'font-size': s.size.toFixed(1) });
    label.append(sv('textPath', { href: `#rim${i}`, startOffset: '50%', 'text-anchor': 'middle' }, s.name));
    g.append(s.path, label);
    s.el = g;
    D.group.append(g);
  });
  L_ORBITS.append(D.group);
  const outer = rim + 46 + rim * 0.06;
  R.bounds = { x0: -outer, y0: -outer, x1: outer, y1: outer };
}

/** Dependency line pulled toward the sun, so links between distant sectors gather into bundles. */
function dialEdgePath(a, b) {
  const apart = Math.min(1, Math.abs(wrapAngle(a.a - b.a)) / 1.7);
  const pull = clamp(STATE.settings.curvature * 4, 0, 0.96);
  const cr = Math.min(a.R, b.R) * (1 - pull * (0.12 + 0.88 * apart));
  const ua = { x: a.x / (a.R || 1), y: a.y / (a.R || 1) }, ub = { x: b.x / (b.R || 1), y: b.y / (b.R || 1) };
  const ra = Math.max(0, a.R - a.r - 2), rb = Math.max(0, b.R - b.r - 2);
  const pt = (u, r) => `${(u.x * r).toFixed(1)},${(u.y * r).toFixed(1)}`;
  return `M${pt(ua, ra)} C${pt(ua, cr)} ${pt(ub, cr)} ${pt(ub, rb)}`;
}

/** Hairlines from each group to its members: the constellation figure. */
function drawFigure(R, V) {
  for (const n of V.vis) {
    if (n === R.dial.centre || n.parent === R.dial.centre.id || !R.pos.has(n.parent)) continue;
    const el = sv('path', { class: 'edge figure' });
    L_LANES.append(el);
    R.figure.push({ el, s: n.parent, t: n.id });
  }
}

// ---------------------------------------------------------------- rotation
function dialPoint(id, rot) {
  const b = RENDER.dial && RENDER.dial.base.get(id);
  if (!b) return null;
  const a = b.a + rot;
  return { ...polar(a, b.R), a, R: b.R, r: b.r };
}

function dialPositions(D, rot) {
  const pos = new Map();
  for (const [id, b] of D.base) pos.set(id, { ...polar(b.a + rot, b.R), a: b.a + rot, R: b.R, r: b.r, radial: b.radial });
  return pos;
}

/** Keeps names readable: on the left half radial labels flip, on the lower half rim names run the other way. */
function orientLabel(it, a) {
  const flip = Math.cos(a) < 0;
  it.lab.setAttribute('transform', `rotate(${((a * 180) / Math.PI + (flip ? 180 : 0)).toFixed(2)})`);
  if (it.flipped === flip) return;
  it.flipped = flip;
  const t = it.lab.firstChild;
  t.setAttribute('x', flip ? -(it.r + 6) : it.r + 6);
  t.setAttribute('text-anchor', flip ? 'end' : 'start');
}
function orientRimName(s, rot) {
  const low = Math.sin(s.mid + rot) > 0.15;
  if (s.low === low) return;
  s.low = low;
  s.path.setAttribute('d', arcPath(low ? s.textR + s.size * 0.68 : s.textR, s.a0 - 0.03, s.a1 + 0.03, low));
}

/** Moves everything on the plate to rotation `rot`. */
function placeDial(rot) {
  const R = RENDER, D = R.dial;
  D.rot = rot;
  STATE.dialRot = rot;
  R.pos = dialPositions(D, rot);
  D.group.setAttribute('transform', `rotate(${((rot * 180) / Math.PI).toFixed(3)})`);
  for (const s of D.sectors) orientRimName(s, rot);
  for (const it of R.items.values()) {
    const p = R.pos.get(it.id);
    it.x = p.x; it.y = p.y;
    it.el.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
    if (it.radial) orientLabel(it, p.a);
  }
  for (const e of R.edges) e.el.setAttribute('d', dialEdgePath(R.pos.get(e.s), R.pos.get(e.t)));
  for (const f of R.figure) { const a = R.pos.get(f.s), b = R.pos.get(f.t); f.el.setAttribute('d', `M${a.x.toFixed(1)},${a.y.toFixed(1)}L${b.x.toFixed(1)},${b.y.toFixed(1)}`); }
}

/** While a crowded plate is moving it turns as one picture; names and links are redrawn when it stops. */
const CROWDED = 400;
function spinDial(rot) {
  if (RENDER.items.size + RENDER.edges.length < CROWDED) { placeDial(rot); return; }
  RENDER.dial.spin = rot;
  const turn = `rotate(${(((rot - RENDER.dial.rot) * 180) / Math.PI).toFixed(3)})`;
  for (const layer of [L_ORBITS, L_LANES, L_EDGES, L_PACKETS, L_NODES]) layer.setAttribute('transform', turn);
}
function settleDial(rot) {
  for (const layer of [L_ORBITS, L_LANES, L_EDGES, L_PACKETS, L_NODES]) layer.removeAttribute('transform');
  if (!RENDER.dial) return;
  placeDial(rot);
  RENDER.dial.spin = null;
  updateLOD();
  drawMinimap();
}
/** Where the plate is right now, including a turn in progress. */
const dialAngle = () => RENDER.dial.spin ?? RENDER.dial.rot;

let dialTween = null;
function turnDial(to, ms = 700) {
  if (!RENDER.dial) return;
  RENDER.dial.target = to;
  if (!STATE.settings.motion || !ms) { dialTween = null; settleDial(to); return; }
  dialTween = { from: dialAngle(), to, t0: performance.now(), ms };
}
function tickDial(now) {
  if (!dialTween) return;
  if (!RENDER.dial) { dialTween = null; return; }
  const t = clamp((now - dialTween.t0) / dialTween.ms, 0, 1);
  if (t < 1) { spinDial(dialTween.from + (dialTween.to - dialTween.from) * ease(t)); return; }
  const { to } = dialTween;
  dialTween = null;
  settleDial(to);
}

/** Radial names need only height; names written level need enough arc to clear their neighbours. */
function dialLabelFits(it, k, emphasised) {
  const px = 12 * k;
  if (it.radial || emphasised) return px > 6;
  return px > 7 && it.room > String(it.label).length * 7;
}

/** Follows a hand turning the rim, at most one redraw per frame. */
let dialDrag = null;
function dragDial(rot) {
  if (dialDrag == null) requestAnimationFrame(() => { const to = dialDrag; dialDrag = null; if (to != null && RENDER.dial) spinDial(to); });
  dialDrag = rot;
}
function endDialDrag() {
  const to = dialDrag ?? dialAngle();
  dialDrag = null;
  settleDial(to);
}

/** Turns the plate so a node sits at three o'clock, where radial names read level. Returns where it will be. */
function bringToSide(rep) {
  const b = RENDER.dial && RENDER.dial.base.get(rep);
  if (!b || !b.R) return null;
  const rot = dialAngle() + wrapAngle(-b.a - dialAngle());
  turnDial(rot);
  return dialPoint(rep, rot);
}

/** Turns the plate the short way round until the sector holding `id` is at the top. */
function bringToTop(id) {
  const D = RENDER.dial;
  const b = D && D.base.get(D.base.has(id) ? id : repOf(id));
  if (!b || !b.R) return;
  turnDial(dialAngle() + wrapAngle(TOP - b.a - dialAngle()));
}

/** Selects the neighbouring domain: the arrow keys work like turning the plate by hand. */
function stepSector(dir) {
  const D = RENDER.dial;
  if (!D || !D.sectors.length) return;
  const current = STATE.focus && D.sectorOf.get(repOf(STATE.focus));
  const n = D.sectors.length;
  const i = D.sectors.findIndex((s) => s.n.id === current);
  selectSector(D.sectors[i < 0 ? 0 : (i + dir + n) % n].n.id);
}
function onSectorClick(id, ev) {
  if (ev.shiftKey || ev.ctrlKey || ev.metaKey) onItemClick(RENDER.items.get(id), ev); else selectSector(id);
}
function selectSector(id) {
  if (!CUR.byId.has(id)) { STATE.focus = null; bringToTop(id); return; } // parts that only share a sector
  STATE.selected = [id]; STATE.focus = id;
  applyHighlight();
  openInspector(id);
  fitted = true; // a sector is read against the whole chart
  refitSoon();
  bringToTop(id);
}

/** The one opening moment: the plate is inscribed and swings into place. */
function openingTurn() {
  if (!RENDER.dial || !STATE.settings.motion) return;
  const app = $('app');
  app.classList.add('entering');
  setTimeout(() => app.classList.remove('entering'), 1900);
  placeDial(-1.1);
  turnDial(0, 1700);
}
