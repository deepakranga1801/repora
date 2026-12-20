/* Repora viewer — the chart without a mouse: a cursor that goes from dot to dot, says what it is on, and does what a click does. */

/** The dot the keyboard is on, and where it was, for when that dot is gone after a redraw. */
let dotCursor = null;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const cursorItem = () => (dotCursor ? RENDER.items.get(dotCursor.id) : null) || null;
function nearestDot(x, y) {
  let best = null, least = Infinity;
  for (const it of RENDER.items.values()) { const d = Math.hypot(it.x - x, it.y - y); if (d < least) { least = d; best = it; } }
  return best;
}
/** Where the cursor starts: at the selection, else at the centre of a round chart, else at the first dot. */
function firstDot() {
  const at = STATE.focus && (RENDER.items.get(repOf(STATE.focus)) || [...RENDER.items.values()].find((it) => it.nodeId === STATE.focus));
  return at || (RENDER.dial || RENDER.view === 'orbital' ? nearestDot(0, 0) : RENDER.items.values().next().value) || null;
}
/** The nearest dot in a direction: within a quarter turn of it, and rather straight ahead than aside. */
function dotTowards(from, [dx, dy]) {
  let best = null, least = Infinity;
  for (const it of RENDER.items.values()) {
    const x = it.x - from.x, y = it.y - from.y, ahead = x * dx + y * dy, aside = Math.abs(x * dy - y * dx);
    if (it === from || ahead <= 0 || aside > ahead) continue;
    if (ahead + aside < least) { least = ahead + aside; best = it; }
  }
  return best;
}
function dotWords(it) {
  return (it.node ? nodeTip(it.node) : it.tip || [it.label, it.sub]).filter(Boolean);
}
/** Marks the dot after a redraw, or the closest one to where it was. */
function markCursor() {
  if (!dotCursor) return;
  hideTooltip(); // it would point at where the dot was
  if (dotCursor.view !== RENDER.view || !RENDER.items.size) { dotCursor = null; return; }
  const it = cursorItem() || (STATE.focus && firstDot()) || nearestDot(dotCursor.x, dotCursor.y);
  dotCursor = { id: it.id, x: it.x, y: it.y, view: RENDER.view };
  it.el.classList.add('here');
}
function putCursor(it, { tip = true } = {}) {
  const old = cursorItem();
  if (old) old.el.classList.remove('here');
  dotCursor = { id: it.id, x: it.x, y: it.y, view: RENDER.view };
  it.el.classList.add('here');
  updateLOD();
  const at = bringIntoSight(it), words = dotWords(it);
  $('dot-said').textContent = words.join('. ');
  if (tip && !it.el.querySelector('.row-hit')) showTooltip(words.map((text, i) => h('div', { class: i ? 'tt-s' : 'tt-t', text })), at.x, at.y + it.r * at.k);
  else hideTooltip();
}
/** Moves the chart only when the dot is outside the part that can be seen. Returns where on the screen it will be. */
function bringIntoSight(it) {
  const cam = { ...cameraGoal() }, vb = viewportBox(), x = cam.x + it.x * cam.k, y = cam.y + it.y * cam.k, edge = 24;
  const to = { x: clamp(x, vb.x + edge, vb.x + vb.w - edge), y: clamp(y, vb.y + edge, vb.y + vb.h - edge), k: cam.k };
  if (x < 0 || y < 0 || x > vb.x + vb.w || y > vb.y + vb.h) {
    fitted = false;
    animateCamera({ k: cam.k, x: cam.x + to.x - x, y: cam.y + to.y - y }, 220);
    return to;
  }
  return { x, y, k: cam.k };
}
function removeCursor() {
  const it = cursorItem();
  if (it) it.el.classList.remove('here');
  dotCursor = null;
}
function startCursor() {
  const it = cursorItem() || firstDot();
  if (it) putCursor(it);
}
function moveCursor(key) {
  const from = cursorItem();
  if (!from) { startCursor(); return; }
  putCursor(dotTowards(from, ARROWS[key]) || from);
}
/** Enter does what a click does; on what is already open it goes on to the details. With Shift it goes inside, with Ctrl it adds to the selection. */
function pressDot(ev) {
  const it = cursorItem();
  if (!it) { startCursor(); return; }
  hideTooltip();
  if (ev.shiftKey) { onItemDouble(it); return; }
  const id = it.nodeId || (it.node && it.node.id), open = $('app').classList.contains('insp-open');
  if (!ev.ctrlKey && !ev.metaKey && open && STATE.selected.length === 1 && STATE.focus === id) { $('inspector').focus(); return; }
  onItemClick(it, { shiftKey: false, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey });
}

/** With Shift the arrows move the chart itself: a round one turns by one domain, any other is pushed along. */
function moveChart(key) {
  hideTooltip();
  const [dx, dy] = ARROWS[key];
  if (dx && RENDER.dial) {
    stepSector(dx);
    const it = STATE.focus && RENDER.items.get(STATE.focus);
    if (it && dotCursor) putCursor(it, { tip: false });
    return;
  }
  fitted = false;
  const at = cameraGoal();
  animateCamera({ k: at.k, x: at.x - dx * 90, y: at.y - dy * 90 }, 160);
}
/** Keys for the chart, while nothing else on the page has the focus. Returns true when the key was one of them. */
function chartKey(ev) {
  if (ev.target !== stage && ev.target !== document.body) return false;
  if (ev.key === 'Enter') { pressDot(ev); return true; }
  if (!ARROWS[ev.key] || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  if (ev.shiftKey) moveChart(ev.key); else if (RENDER.columns) columnKey(ev.key); else moveCursor(ev.key);
  return true;
}

/** What lies behind the summary or the code cannot be reached with Tab. */
const BEHIND = ['stage', 'title-plate', 'tools', 'dock', 'chips', 'crumbs', 'side-panel', 'inspector', 'minimap'];
function coverChart() {
  const covered = homeOpen() || codeOpen();
  for (const id of BEHIND) if (covered) $(id).setAttribute('inert', ''); else $(id).removeAttribute('inert');
}

stage.addEventListener('keyup', (ev) => { if (ev.key === 'Tab') startCursor(); });
stage.addEventListener('blur', hideTooltip);
stage.addEventListener('pointerdown', removeCursor);
