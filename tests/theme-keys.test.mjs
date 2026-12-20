import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scanExample } from './helpers.mjs';
import { openPage } from './page.mjs';
import { generateHtml } from '../dist/renderer/html.js';

const css = fs.readFileSync(new URL('../src/templates/viewer.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const brightness = (hex) => { const [r, g, b] = channels(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
function contrast(a, b) { const [x, y] = [brightness(a), brightness(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
const palette = (selector) => Object.fromEntries([...css.split(`${selector} {\n`)[1].split('\n}')[0].matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
const theme = (p) => p.globals.document.documentElement.getAttribute('data-theme');
const here = (p) => p.all('.node.here').map((n) => n.getAttribute('data-id'));
const fills = (p) => p.all('.node .body').map((b) => b.getAttribute('fill'));
const PAPER = '#e7eff4';

// ===================================================================== light and dark

test('theme: both palettes are complete and every text colour can be read on every ground', () => {
  const dark = palette(':root'), light = palette(':root[data-theme="light"]');
  assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort());
  for (const [name, c] of [['dark', dark], ['light', light]]) {
    for (const ink of ['chalk', 'faded', 'faint', 'brass', 'alarm', 'good', 'amber', 'sky']) for (const ground of ['deep', 'plate', 'panel', 'raised']) {
      const least = ink === 'faint' && ground === 'raised' ? 4 : 4.5;
      assert.ok(contrast(c[ink], c[ground]) >= least, `${name}: ${ink} on ${ground} is ${contrast(c[ink], c[ground]).toFixed(2)}`);
    }
    for (const ink of ['code-ink', 'comment', 'keyword', 'faint', 'good', 'amber', 'sky']) assert.ok(contrast(c[ink], c.page) >= 4.5, `${name}: ${ink} in code`);
    assert.ok(contrast(c.deep, c['brass-hot']) >= 4.5 && contrast(c['tip-small'], c.chalk) >= 4.5, name);
  }
  const rules = css.slice(css.indexOf('* { box-sizing'));
  assert.deepEqual(rules.match(/#[0-9a-f]{6}\b|rgba\(\d/g), null, 'colours outside the palettes would not change with the theme');
});

test('theme: a page follows the computer until the reader chooses, and keeps the choice', async () => {
  const html = generateHtml(await scanExample('node-backend')), kept = new Map();
  assert.equal(theme(openPage(html)), 'dark');
  const p = openPage(html, { light: true, kept });
  assert.equal(theme(p), 'light');
  assert.match(p.$('#theme-btn').getAttribute('aria-label'), /dark/);
  p.$('#theme-btn').click();
  assert.equal(theme(p), 'dark');
  assert.equal(theme(openPage(html, { light: true, kept })), 'dark', 'kept for the next page');
  p.press('1'); p.press('t');
  assert.equal(theme(p), 'light');
  p.$('#settings-btn').click();
  const pick = p.all('#popover select').find((s) => s.textContent.includes('Same as this computer'));
  p.choose(pick, 'dark'); assert.equal(theme(p), 'dark');
  p.choose(pick, 'auto'); assert.equal(theme(p), 'light');
  assert.equal(kept.size, 0);
  assert.equal(theme(openPage(html, { kept: new Map([['repora-theme', 'nonsense']]) })), 'dark');
});

test('theme: what is drawn stands out on paper, and going back gives the same colours', async () => {
  for (const example of ['node-backend', 'react-ts-app', 'monorepo']) {
    const p = openPage(generateHtml(await scanExample(example)));
    for (const view of ['neural', 'universe', 'orbital', 'hierarchy', 'flow', 'deps', 'health', 'change']) {
      p.globals.location.hash = `#view=${view}`; p.send(p.window, 'hashchange'); p.wait(1000);
      const before = fills(p), strokes = p.all('.edge').map((e) => e.getAttribute('stroke'));
      p.press('t');
      for (const c of fills(p)) assert.ok(contrast(c, PAPER) >= 3, `${example} ${view}: ${c}`);
      for (const c of p.all('.edge').map((e) => e.getAttribute('stroke')).filter(Boolean)) assert.ok(contrast(c, PAPER) >= 3, `${example} ${view}: link ${c}`);
      p.press('t');
      assert.deepEqual(fills(p), before, `${example} ${view}`);
      assert.deepEqual(p.all('.edge').map((e) => e.getAttribute('stroke')), strokes);
    }
  }
});

test('theme: an exported picture has the colours of the screen', async () => {
  const p = openPage(generateHtml(await scanExample('node-backend'), { view: 'circle' }));
  const picture = () => { p.$('#export-btn').click(); p.all('#popover button').find((b) => /SVG/.test(b.textContent)).click(); p.wait(500); return p.lastFile().text; };
  assert.match(picture(), /<rect[^>]*fill="#0c2c4d"/);
  p.press('t');
  assert.match(picture(), /<rect[^>]*fill="#edf4f7"/);
});

// ===================================================================== the chart without a mouse

test('keys: the arrows reach every dot of every view', async () => {
  for (const example of ['node-backend', 'react-ts-app', 'monorepo']) {
    const html = generateHtml(await scanExample(example));
    for (const view of ['neural', 'universe', 'orbital', 'flow', 'deps', 'health']) {
      const p = openPage(html, { hash: `#view=${view}` });
      const at = new Map(p.all('.node').map((n) => [n.getAttribute('data-id'), n.getAttribute('transform').match(/-?[\d.]+/g).map(Number)]));
      p.press('ArrowDown');
      assert.equal(here(p).length, 1, `${example} ${view}`);
      // the rule the page follows, checked against the page on the way
      const step = (id, key) => {
        const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key], [fx, fy] = at.get(id);
        let best = id, least = Infinity;
        for (const [other, [ox, oy]] of at) { const x = ox - fx, y = oy - fy, ahead = x * dx + y * dy, aside = Math.abs(x * dy - y * dx); if (other !== id && ahead > 0 && aside <= ahead && ahead + aside < least - 0.2) { least = ahead + aside; best = other; } }
        return best;
      };
      const seen = new Set(here(p)), todo = [...seen];
      while (todo.length) { const id = todo.pop(); for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) { const to = step(id, key); if (!seen.has(to)) { seen.add(to); todo.push(to); } } }
      assert.deepEqual([...at.keys()].filter((id) => !seen.has(id)), [], `${example} ${view}: out of reach`);
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight']) { p.press(key); assert.equal(here(p).length, 1); }
    }
  }
});

test('keys: a dot is named, opened, gone into and left without a mouse', async () => {
  const g = await scanExample('node-backend'), p = openPage(generateHtml(g), { hash: '#view=universe' }), stage = p.$('#stage');
  stage.focus(); p.send(stage, 'keyup', { key: 'Tab' });
  assert.equal(here(p).length, 1, 'Tab to the chart shows where the keyboard is');
  assert.ok(p.text('#dot-said').includes(g.project.name));
  p.press('ArrowRight', { on: stage }); p.wait(400);
  const [id] = here(p), n = g.nodes.find((x) => x.id === id);
  assert.ok(n && p.text('#dot-said').includes(n.name.split('/').pop()), p.text('#dot-said'));
  assert.ok(p.$('#tooltip').classList.contains('show'));
  p.press('Enter', { on: stage }); p.wait(1000);
  assert.ok(p.$('#inspector').classList.contains('open'));
  assert.deepEqual(here(p), [id]);
  p.press('Enter', { on: stage });
  assert.equal(p.document.activeElement, p.$('#inspector'), 'a second Enter goes to the details');
  p.press('Escape', { on: p.$('#inspector') });
  assert.equal(p.document.activeElement, stage, 'Esc comes back');
  assert.ok(!p.$('#inspector').classList.contains('open'));
  p.press('Enter', { on: stage }); p.press('ArrowLeft', { on: stage }); p.press('Enter', { on: stage, ctrlKey: true }); p.wait(500);
  assert.equal(p.all('.node.selected').length, 2, 'Ctrl Enter adds to the selection');
  p.send(stage, 'pointerdown'); p.send(stage, 'pointerup');
  assert.deepEqual(here(p), [], 'the mouse takes over');
});

test('keys: Shift Enter goes inside, Shift and an arrow turn the chart, buttons keep their own Enter', async () => {
  const g = await scanExample('node-backend'), p = openPage(generateHtml(g), { hash: '#view=universe' });
  p.press('ArrowDown', { shiftKey: true }); p.press('ArrowRight', { shiftKey: true }); p.wait(1000);
  const chosen = p.all('.sector.selected').map((s) => s.getAttribute('data-id'));
  assert.equal(chosen.length, 1);
  p.press('Escape');
  const domain = p.all('.sector').map((s) => s.getAttribute('data-id')).find((id) => g.nodes.some((x) => x.parent === id));
  p.press('ArrowRight');
  for (let i = 0; i < 80 && here(p)[0] !== domain; i++) p.press(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'][(i * 7 + (i >> 2)) % 4]);
  const [from] = here(p);
  p.press('Enter', { shiftKey: true }); p.wait(1500);
  assert.equal(here(p).length, 1, 'the cursor is still on a dot');
  if (g.nodes.some((x) => x.parent === from)) assert.ok(p.isShown('crumbs'));
  const before = here(p), button = p.$('#zoom-in');
  p.press('Enter', { on: button }); p.press('ArrowRight', { on: button });
  assert.deepEqual(here(p), before);
});

test('keys: what the summary or the code covers is out of reach of Tab', async () => {
  const p = openPage(generateHtml(await scanExample('node-backend'))), shut = () => ['stage', 'dock', 'tools', 'inspector'].map((id) => p.$(`#${id}`).hasAttribute('inert'));
  assert.deepEqual(shut(), [true, true, true, true]);
  p.press('1');
  assert.deepEqual(shut(), [false, false, false, false]);
  p.press('0');
  assert.deepEqual(shut(), [true, true, true, true]);
  p.press('Escape');
  assert.deepEqual(shut(), [false, false, false, false]);
});
