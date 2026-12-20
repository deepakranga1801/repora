/* Repora viewer — light and dark. Dark is the night sky; light is the same plate as a negative, with ink on pale paper.
 * The styles take their colours from variables in viewer.css. Colours that come with the data are made for the dark plate:
 * everything drawn passes through `tone`, which darkens them until they stand out on paper. */

const PAPER = '#e7eff4', THEME_KEY = 'repora-theme';
const THEME = { choice: 'auto', light: false };

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** How far a colour stands out from the light paper: 3 is enough for a shape, 4.5 for text. */
const onPaper = (rgb) => (luminance(channels(PAPER)) + 0.05) / (luminance(rgb) + 0.05);
const TONES = new Map();
/** Colours that stand for good, middling and bad next to each other: only darkened, they would look alike. */
const BY_HAND = { '#8fd6a8': '#23875a', '#c5dd8a': '#6d8a1c', '#f2c46d': '#b27c00', '#f2a06a': '#c9560f', '#ff7a5c': '#a81f2d' };
/** A colour as the current theme shows it. The hue stays, so it still means the same. */
function tone(color, least = 3.2) {
  if (!THEME.light || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return color;
  const key = color + least;
  if (!TONES.has(key)) {
    let rgb = channels(BY_HAND[color] || color);
    while (onPaper(rgb) < least) rgb = rgb.map((c) => c * 0.96);
    TONES.set(key, '#' + rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join(''));
  }
  return TONES.get(key);
}
/** The colours in a style attribute; letters have to stand out more than shapes. */
const toneStyle = (style) => String(style).replace(/(^|[;\s])(color:\s*)?([^;#]*)(#[0-9a-f]{6})\b/gi, (_, start, letters, rest, color) => start + (letters || '') + rest + tone(color, letters ? 4.6 : 3.2));

/** Elements remember the colour they were given, so that a change of theme can paint them again. */
const PAINTED = new WeakMap();
function paint(el, name, value) {
  if (!PAINTED.has(el)) PAINTED.set(el, {});
  PAINTED.get(el)[name] = value;
  if (name.startsWith('--')) el.style.setProperty(name, tone(value));
  else el.setAttribute(name, name === 'style' ? toneStyle(value) : tone(value));
}
function repaint() {
  for (const name of ['fill', 'stroke', 'style']) for (const el of document.querySelectorAll(`[${name}]`)) {
    const given = PAINTED.get(el);
    if (given) for (const k of Object.keys(given)) if (k === name || (name === 'style' && k.startsWith('--'))) paint(el, k, given[k]);
  }
}

const systemLight = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : { matches: false };
/** Some browsers keep nothing for pages opened from a file; the choice then lasts as long as the page. */
function savedTheme() {
  try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'auto'; } catch (e) { return 'auto'; }
}
function saveTheme(choice) {
  try { if (choice === 'auto') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, choice); } catch (e) { /* not kept */ }
}
function applyTheme(choice) {
  THEME.choice = choice;
  THEME.light = choice === 'light' || (choice === 'auto' && systemLight.matches);
  document.documentElement.setAttribute('data-theme', THEME.light ? 'light' : 'dark');
}
function setTheme(choice) {
  saveTheme(choice);
  applyTheme(choice);
  repaint();
  drawStars();
  if (CUR) drawMinimap();
  showThemeButton();
}
const switchTheme = () => setTheme(THEME.light ? 'dark' : 'light');
function showThemeButton() {
  const to = THEME.light ? 'dark' : 'light', b = $('theme-btn');
  clear(b).append(icon(THEME.light ? 'moon' : 'sun'));
  b.setAttribute('title', `Switch to ${to} (T)`);
  b.setAttribute('aria-label', `Switch to the ${to} theme`);
}
applyTheme(savedTheme());
if (systemLight.addEventListener) systemLight.addEventListener('change', () => { if (THEME.choice === 'auto') setTheme('auto'); });
