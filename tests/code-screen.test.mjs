// The code screen: what code gets into a page, what is kept out of it, and how a reader walks through it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, makeRepo, tmpDir } from './helpers.mjs';
import { openPage } from './page.mjs';
import { scanProject, generateHtml, collectCode, writeExports } from '../dist/sdk/index.js';
import { redactCode } from '../dist/utils/redact.js';

const SECRET = 'Hunter2Hunter2';
const SHOP = {
  'package.json': '{"name":"shop"}',
  'src/price.ts': '/** Adds tax to a price. */\nexport function withTax(n: number) {\n  return n * 1.2;\n}\n\nexport class Till {\n  open() { return withTax(1); }\n  close() { return 0; }\n}\n',
  'src/order.ts': [
    "import { withTax, Till } from './price';",
    '',
    '// what an order costs',
    'export function total(items: number[]) {',
    '  // withTax( is only named in this comment',
    "  const label = 'withTax(1)';",
    '  const sum = items.reduce((a, b) => a + b, 0);',
    '  const till = new Till();',
    '  till.open();',
    '  return withTax(sum) + withTax(1);',
    '}',
    "export const note = '</script><script>alert(1)</script>';",
  ].join('\n'),
};
const scan = async (files) => { const projectPath = makeRepo(files); return { projectPath, g: await scanProject({ projectPath, historyDir: false, cacheDir: false, workers: false }) }; };
const openWith = async (files, at) => {
  const { projectPath, g } = await scan(files), html = generateHtml(g, { code: collectCode(projectPath, g) });
  return { g, html, p: openPage(html, { hash: at ? `#code=${encodeURIComponent(at)}` : '' }) };
};
const shown = (p) => !p.$('#code-screen').classList.contains('hidden');
const title = (p) => p.text('.code-title h2');
const TOTAL = 'sym:src/order.ts#total', TAX = 'sym:src/price.ts#withTax';

// ===================================================================== what gets into the page

test('code: a page holds no source code unless it is asked for', async () => {
  const { projectPath, g } = await scan(SHOP), out = tmpDir();
  assert.ok(!generateHtml(g).includes('sum = items.reduce((a, b)'));
  const cli = (...more) => execFileSync(process.execPath, [path.join(ROOT, 'dist/cli/index.js'), 'visualize', projectPath, '--quiet', '--formats', 'all', '--output-dir', out, ...more], { encoding: 'utf8' });
  const said = cli(), files = () => fs.readdirSync(out, { recursive: true }).map((f) => path.join(out, f)).filter((f) => fs.statSync(f).isFile());
  for (const f of files()) assert.ok(!fs.readFileSync(f, 'utf8').includes('sum = items.reduce((a, b)'), f);
  assert.doesNotMatch(said, /source code/);
  assert.match(cli('--include-code'), /holds the source code of 2 files[\s\S]*cannot find every secret[\s\S]*Share the file only/);
  // with the option, only the page holds it: not the JSON, the history, the cache or the reports
  assert.deepEqual(files().filter((f) => fs.readFileSync(f, 'utf8').includes('sum = items.reduce((a, b)')).map((f) => path.basename(f)), ['shop.repora.html']);
});

test('code: settings, data and shell files stay out, and so does what lies outside the project', async () => {
  const { projectPath, g } = await scan({ ...SHOP, '.env': `DB_PASSWORD=${SECRET}`, '.env.local': `X=${SECRET}`, 'config.json': `{"a":"${SECRET}"}`, 'app.yml': `a: ${SECRET}`, 'run.sh': `export A=${SECRET}`, 'Dockerfile': `FROM x\nENV A=${SECRET}` });
  const code = collectCode(projectPath, g);
  assert.deepEqual(Object.keys(code.files).sort(), ['src/order.ts', 'src/price.ts']);
  assert.ok(!JSON.stringify(code).includes(SECRET));
  const beside = path.join(path.dirname(projectPath), 'beside-the-project.ts');
  fs.writeFileSync(beside, 'export const outside = 1;');
  const file = g.nodes.find((n) => n.path === 'src/price.ts' && n.kind === 'file');
  const forged = { ...g, nodes: [{ ...file, path: '../beside-the-project.ts' }, { ...file, path: beside }, { ...file, path: 'src/missing.ts' }] };
  assert.deepEqual(collectCode(projectPath, forged), { files: {}, removed: {}, leftOut: 3 });
  fs.rmSync(beside);
  assert.equal(collectCode(projectPath, g, { maxFileSize: 10 }).leftOut, g.nodes.filter((n) => n.kind === 'file').length);
  assert.equal(Object.keys(collectCode(projectPath, g, { maxTotalSize: 300 }).files).length, 1);
});

test('code: secrets are removed in the ways that languages write them, and lines keep their numbers', () => {
  const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\nxyz\n-----END RSA PRIVATE KEY-----';
  for (const source of [
    `const password = "${SECRET}";`, `password: string = '${SECRET}'`, `{ "dbPassword": "${SECRET}" }`, `define('DB_PASSWORD', '${SECRET}');`, `env('API_KEY', '${SECRET}')`,
    `let password: &str = "${SECRET}";`, `char password[] = "${SECRET}";`, `const char *password = "${SECRET}";`, `SECRET = """\n${SECRET}\n"""\nx = 1`, `:password => '${SECRET}'`,
    `if (pwd === "${SECRET}") go()`, `# password: ${SECRET}`, `// api key = ${SECRET}`, `Password = @"${SECRET}"`, `config['secret'] = '${SECRET}'`, `c = "postgres://u:${SECRET}@h/db"`,
    `h = 'Authorization: Bearer ${SECRET}abc'`, `const token = '${SECRET}'`, `password := "${SECRET}"`, `setPassword("${SECRET}")`, `PASSWORD = f"${SECRET}"`, `password =\n  "${SECRET}"`,
    `a = "Server=db;User=sa;Password=${SECRET};"`, 'const k = `' + key + '`;\nconst next = 1;',
  ]) {
    const { text, removed } = redactCode(source);
    assert.ok(!/Hunter2|MIIabc/.test(text), text);
    assert.ok(removed > 0 && text.includes('[REDACTED]'), text);
    assert.equal(text.split('\n').length, source.split('\n').length, text);
  }
  for (const value of ['aB3dE5fG7hJ9kL1mN3pQ5rS7', '9f86d081884c7d659a2feaa0c55ad015']) assert.equal(redactCode(`x = "${value}"`).text, 'x = "[REDACTED]"', 'a random key under a plain name');
});

test('code: ordinary code is left as it is, and hostile text does not slow the check down', () => {
  for (const source of ["type Token = 'identifier';", "if (token.type === 'string-literal') x();", "passwordField.focus(); say('hello');", "import x from './secret-names.js';", "const path = 'src/components/UserProfileCard2.tsx';", "const tokens = line.split(' ');"])
    assert.deepEqual(redactCode(source), { text: source, removed: 0 });
  const started = Date.now();
  for (const bad of ['password'.repeat(40000), '# ' + 'a-'.repeat(60000), '"'.repeat(100000), '//'.repeat(80000), 'a://'.repeat(50000), '"""a'.repeat(40001), '`a'.repeat(40001)]) redactCode(bad);
  assert.ok(Date.now() - started < 8000, `${Date.now() - started} ms`);
});

// ===================================================================== the screen

test('code screen: shows who uses the code, the code, and what it uses on which line', async () => {
  const { p, html } = await openWith(SHOP, TOTAL);
  assert.ok(!html.includes('<script>alert(1)'), 'code cannot end the script it is stored in');
  assert.ok(shown(p));
  assert.equal(title(p), 'total');
  assert.match(p.text('.code-title'), /src\/order\.ts, lines 3 to 11/, 'the comment above belongs to it');
  const lines = p.all('.code-line');
  assert.deepEqual(lines.map((l) => +l.getAttribute('data-line')), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const source = SHOP['src/order.ts'].split('\n');
  for (const l of lines) assert.equal(l.querySelector('code').textContent, source[l.getAttribute('data-line') - 1]);
  // a name in a comment or a text is not a call
  const linked = lines.filter((l) => l.querySelector('.code-link')).map((l) => +l.getAttribute('data-line'));
  assert.ok(linked.includes(10) && linked.includes(8) && !linked.includes(5) && !linked.includes(6), linked.join());
  const tax = p.all('.code-cards .code-card').find((c) => c.textContent.startsWith('withTax'));
  assert.match(tax.textContent, /line 10/);
  assert.equal(p.all('.code-wires path').length, p.all('.code-cards .code-card').length);
  p.send(tax, 'pointerenter');
  assert.deepEqual(p.all('.code-line.lit').map((l) => l.getAttribute('data-line')), ['10']);
  p.send(tax, 'pointerleave');
  assert.equal(p.all('.code-line.lit').length, 0);
});

test('code screen: a reader walks from code to code and back, and the address follows', async () => {
  const { p } = await openWith(SHOP, TOTAL);
  p.all('.code-link').find((b) => b.textContent === 'withTax').click();
  assert.equal(title(p), 'withTax');
  assert.deepEqual(p.all('.code-trail button').map((b) => b.textContent), ['total', 'withTax']);
  assert.match(decodeURIComponent(p.globals.location.hash), new RegExp(`code=${TAX}`));
  const caller = p.all('.code-caller').find((c) => c.textContent.startsWith('total'));
  assert.match(caller.querySelector('.code-excerpt').textContent, /^10return withTax\(sum\)/);
  p.press('b');
  assert.equal(title(p), 'total');
  p.all('.code-link').find((b) => b.textContent === 'withTax').click();
  p.all('.code-excerpt').find((b) => /withTax\(sum\)/.test(b.textContent)).click();
  assert.equal(title(p), 'total');
  assert.equal(p.$('.code-line.here').getAttribute('data-line'), '10');
  assert.equal(p.all('.code-trail button').length, 0, 'going back to where one came from does not make the way longer');
  p.press('Escape'); p.wait(1000);
  assert.ok(!shown(p));
  assert.equal(p.text('#inspector h2'), 'total', 'the chart is at the code that was read last');
  p.press('c');
  assert.ok(shown(p));
  p.named('#map-shapes button', 'Orbits').click();
  assert.ok(!shown(p), 'opening a view leaves the code');
  p.globals.location.hash = `#view=neural&code=${encodeURIComponent(TAX)}`;
  p.send(p.window, 'hashchange'); p.wait(1000);
  assert.ok(shown(p) && title(p) === 'withTax', 'a link opened in the same page leads to its code');
});

test('code screen: the whole file and a class show what is declared in them', async () => {
  const { p } = await openWith(SHOP, TAX);
  p.named('.code-acts button', 'Whole file').click();
  assert.equal(p.all('.code-line').length, SHOP['src/price.ts'].split('\n').length);
  assert.deepEqual(p.all('.code-line.own').map((l) => l.getAttribute('data-line')), ['2', '3', '4']);
  assert.deepEqual(p.all('.code-card b').map((b) => b.textContent), ['withTax', 'Till']);
  p.all('.code-card')[1].click();
  assert.equal(title(p), 'Till');
  assert.deepEqual(p.all('.code-card b').map((b) => b.textContent), ['open', 'close']);
});

test('code screen: says how many secrets were removed, and long code and long lists come in parts', async () => {
  const body = Array.from({ length: 3200 }, (_, i) => `  x += ${i};`).join('\n');
  const callers = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/use${i}.ts`, `import { big } from './big';\nexport function use${i}() { return big(); }\n`]));
  const { p } = await openWith({ 'package.json': '{"name":"long"}', 'src/big.ts': `const password = '${SECRET}';\nexport function big() {\n  let x = 0;\n${body}\n  return x;\n}\n`, ...callers }, 'sym:src/big.ts#big');
  assert.match(p.text('.code-gone'), /1 likely secret removed/);
  assert.equal(p.all('.code-line').length, 1500);
  p.$('.code-more').click(); p.$('.code-more').click();
  assert.equal(p.all('.code-line').length, 3204);
  assert.equal(p.all('.code-more').length, 0);
  assert.match(p.text('.code-callers h3'), /Used by 30/);
  while (p.all('.code-callers .more').length) p.$('.code-callers .more').click();
  assert.equal(p.all('.code-caller').length, 30);
});

test('code screen: without code the page says how to include it, and a link to code opens the chart', async () => {
  const { g } = await scan(SHOP), p = openPage(generateHtml(g), { hash: `#at=${encodeURIComponent(TOTAL)}&code=${encodeURIComponent(TOTAL)}` });
  assert.ok(!shown(p));
  assert.ok(!p.all('#inspector button').some((b) => b.textContent === 'See the code'));
  p.named('#inspector button', 'Code').click();
  assert.match(p.text('#inspector'), /holds no source code.*--include-code/);
  p.press('c');
  assert.ok(!shown(p));
});

test('code screen: reads each language well enough to find the calls', async () => {
  const call = async (files, at) => { const { p } = await openWith(files, at); assert.ok(shown(p), at); return p.all('.code-line.calls').map((l) => +l.getAttribute('data-line')); };
  assert.deepEqual(await call({ 'go.mod': 'module x\n', 'a.go': 'package x\n\nfunc help() int { return 1 }\n\nfunc run() int {\n\ts := `C:\\`\n\t// help() in a comment\n\t_ = s\n\treturn help()\n}\n' }, 'sym:a.go#run'), [9], 'Go: a backslash ends nothing in a raw text');
  assert.deepEqual(await call({ 'Cargo.toml': '[package]\nname="x"\n', 'src/main.rs': "fn help(a: &str) -> u8 { 1 }\n\nfn run<'a>(s: &'a str) -> u8 {\n  /* outer /* inner */ help(s) */\n  help(s)\n}\n" }, 'sym:src/main.rs#run'), [5], 'Rust: comments nest, and lifetimes are not texts');
  assert.deepEqual(await call({ 'a.py': 'def help():\n  return 1\n\ndef run():\n  # help()\n  x = "help()"\n  return help()\n' }, 'sym:a.py#run'), [7], 'Python');
  assert.deepEqual(await call({ 'package.json': '{}', 'a.js': 'function help() { return 1 }\nfunction run(s) {\n  const r = /["\'`]/.test(s);\n  return `${s} ${{ a: help() }.a} help()` + r;\n}\n' }, 'sym:a.js#run'), [4], 'JavaScript: quotes in a regular expression, and calls inside a template');
});
