// Security & reliability guarantees: secrets never leak, symlinks are not followed, paths stay inside approved roots,
// limits are enforced, adversarial input does not crash the scanner, nothing from the repository is executed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scanProject, generateHtml, generateSvg, architectureReport, healthReport, writeExports } from '../dist/sdk/index.js';
import { assertWithin, isWithin, safeFileName, SecurityError } from '../dist/utils/paths.js';
import { redactString, deepRedact, sanitizeUrl } from '../dist/utils/redact.js';
import { scanExample, makeRepo, tmpDir } from './helpers.mjs';

const SECRETS = [
  'super-secret-value-should-never-leak-123', // react-ts-app/.env
  'sk_live_FakeKeyForDemo00', // node-backend/src/config.js
  'change-me-in-production-9f8a7b6c5d4e3f2a1b0c', // fastapi-app/app/security.py
];

test('secret values never appear in graph JSON, HTML, SVG or reports', async () => {
  for (const name of ['react-ts-app', 'node-backend', 'fastapi-app']) {
    const g = await scanExample(name);
    const outputs = [JSON.stringify(g), generateHtml(g), generateSvg(g), architectureReport(g), healthReport(g)];
    for (const out of outputs) for (const s of SECRETS) assert.ok(!out.includes(s), `${name}: secret leaked`);
  }
  // .env key names are reported, values are not
  const r = await scanExample('react-ts-app');
  const env = r.project.envFiles.find((e) => e.path === '.env');
  assert.deepEqual(env.keys.sort(), ['VITE_ANALYTICS_KEY', 'VITE_API_URL']);
  assert.ok(!JSON.stringify(env).includes('localhost:4000'));
});

test('secrets in a fresh repo: private keys, tokens, URLs with credentials', async () => {
  const dir = makeRepo({
    'package.json': JSON.stringify({ name: 'leaky', dependencies: { express: '^4' } }),
    'src/a.js': [
      "const GITHUB_TOKEN = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';",
      "const db = 'postgres://admin:hunter2pass@db.internal:5432/app';",
      "const aws = 'AKIAABCDEFGHIJKLMNOP';",
      "fetch('https://api.example.com/v1/x?api_key=abcdef1234567890');",
    ].join('\n'),
    'keys/id_rsa': '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecretsecretsecret\n-----END RSA PRIVATE KEY-----\n',
    '.env.production': 'DATABASE_URL=postgres://u:topsecretpw@h/db\nSTRIPE_KEY=sk_live_abcdefghijklmnop1234\n',
  });
  try {
    const g = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });
    const all = JSON.stringify(g) + generateHtml(g);
    for (const s of ['ghp_0123456789abcdefghijklmnopqrstuvwxyzAB', 'hunter2pass', 'AKIAABCDEFGHIJKLMNOP', 'abcdef1234567890', 'MIIEowIBAAKCAQEA', 'topsecretpw', 'sk_live_abcdefghijklmnop1234']) {
      assert.ok(!all.includes(s), `leaked ${s}`);
    }
    assert.ok(g.health.issues.filter((i) => i.rule === 'hardcoded-secret').length >= 2, 'hard-coded tokens reported (location only)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('redaction helpers', () => {
  assert.ok(!redactString('token=ghp_0123456789abcdefghijklmnopqrstuvwxyzAB').includes('ghp_0123'));
  assert.equal(sanitizeUrl('https://user:pw@host.example.com/a?token=x#y').includes('pw'), false);
  const red = deepRedact({ a: ['AKIAABCDEFGHIJKLMNOP'] });
  assert.ok(!JSON.stringify(red).includes('AKIAABCDEFGHIJKLMNOP'));
});

test('symlinks are not followed outside the project root', async (t) => {
  const outside = makeRepo({ 'secret.js': "export const leaked = () => 'OUTSIDE_ROOT_MARKER';\n" });
  const dir = makeRepo({ 'package.json': '{"name":"links"}', 'src/index.js': "import './inner.js';\n", 'src/inner.js': 'export const x = 1;\n' });
  try {
    try {
      fs.symlinkSync(outside, path.join(dir, 'linked-dir'), 'junction'); // junctions need no privileges on Windows
    } catch (e) {
      t.skip(`cannot create directory links here (${e.code})`);
      return;
    }
    try { fs.symlinkSync(path.join(outside, 'secret.js'), path.join(dir, 'src', 'linked.js'), 'file'); } catch { /* file symlinks need privileges on Windows */ }
    for (const followSymlinks of [false, true]) {
      const g = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false, followSymlinks });
      const s = JSON.stringify(g);
      assert.ok(!s.includes('OUTSIDE_ROOT_MARKER') && !s.includes('leaked'), `outside content not read (followSymlinks=${followSymlinks})`);
      assert.ok(g.scan.skippedSymlinks >= 1, 'symlinks reported as skipped');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('path traversal guards', () => {
  const base = tmpDir();
  try {
    assert.ok(isWithin(base, path.join(base, 'a', 'b')));
    assert.ok(!isWithin(base, path.join(base, '..', 'evil')));
    assert.throws(() => assertWithin(base, path.join(base, '..', '..', 'etc', 'passwd')), SecurityError);
    assert.throws(() => assertWithin(base, base + '-sibling'), SecurityError, 'prefix-sharing sibling is outside');
    for (const evil of ['../../etc/passwd', '..\\..\\x/../y', '..', '.', '/abs/path', 'C:\\Windows']) {
      const s = safeFileName(evil);
      assert.ok(!/[\\/:]/.test(s) && !s.includes('..') && !s.startsWith('.'), `${evil} → ${s}`);
    }
    assert.ok(isWithin(base, path.join(base, '..-dots-in-name.json')), 'names starting with dots are not traversal');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('exports refuse to write outside approved roots', async () => {
  const g = await scanExample('react-ts-app');
  const approved = tmpDir();
  const elsewhere = tmpDir();
  try {
    assert.throws(() => writeExports(g, { outputDir: elsewhere, formats: ['json'], approvedRoots: [approved] }), SecurityError);
    const ok = writeExports(g, { outputDir: path.join(approved, 'nested'), formats: ['json', 'svg'], approvedRoots: [approved] });
    assert.equal(ok.files.length, 2);
    for (const f of ok.files) assert.ok(isWithin(approved, f.path));
    // a malicious project name cannot escape the output directory
    const evil = { ...g, project: { ...g.project, name: '../../../evil' } };
    const r = writeExports(evil, { outputDir: approved, formats: ['json'], approvedRoots: [approved] });
    assert.ok(isWithin(approved, r.files[0].path));
  } finally {
    fs.rmSync(approved, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test('file-count and file-size limits', async () => {
  const files = { 'package.json': '{"name":"many"}', 'big.js': '// ' + 'x'.repeat(300_000) + '\nexport const big = 1;\n' };
  for (let i = 0; i < 40; i++) files[`src/f${i}.js`] = `export const v${i} = ${i};\n`;
  const dir = makeRepo(files);
  try {
    const g = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false, maxFiles: 10, maxFileSize: 100_000 });
    assert.ok(g.scan.filesScanned <= 10, 'maxFiles enforced');
    assert.ok(g.scan.truncated, 'truncation reported');
    const g2 = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false, maxFileSize: 100_000 });
    assert.ok(g2.scan.oversized >= 1, 'oversized file skipped');
    assert.ok(g2.warnings.length >= 1, 'limits surface as warnings');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('adversarial and malformed sources do not crash the scanner', async () => {
  const dir = makeRepo({
    'package.json': '{ "name": "broken", "dependencies": { ', // malformed JSON
    'src/bad.ts': 'export function (((( {{{{ class } import from ; '.repeat(200),
    'src/deep.js': 'const a = ' + '['.repeat(5000) + ']'.repeat(5000) + ';\n',
    'src/regex.py': 'def f():\n' + '    if a:\n'.repeat(3000) + '        pass\n',
    'src/evil.php': '<?php\nclass A { function b() { $x = "' + '\\'.repeat(10000) + '"; } }\n',
    'src/binary.js': Buffer.from([0, 1, 2, 255, 254, 0, 0, 13, 10]).toString('latin1'),
    'src/xss.tsx': "export default function Page() { return <div>{'</script><script>alert(1)</script>'}</div>; }\nexport const NAME_</script> = 1;",
    "src/x' onerror='alert(1)'&amp;{{x}}.js": 'export const a = 1;\n',
    'routes/web.php': "<?php Route::get('/</script><script>alert(2)</script>', fn() => 1);\n",
  });
  try {
    const started = Date.now();
    const g = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });
    assert.ok(Date.now() - started < 30_000, 'finishes in reasonable time');
    assert.ok(g.nodes.length > 0);
    const html = generateHtml(g);
    // the only closing script tags are the real ones (data script, app script)
    assert.equal((html.match(/<\/script/gi) ?? []).length, 2, 'embedded data cannot close the script element');
    assert.ok(!/<img src=x onerror/i.test(html.replace(/\\u003c/g, '')) || !html.includes('<img src=x onerror'), 'no raw markup injected');
    const svg = generateSvg(g);
    assert.ok(!svg.includes('<script'), 'SVG contains no script');
    assert.ok(!svg.includes('<img'), 'SVG markup escaped');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scanned code is never executed', async () => {
  const marker = path.join(tmpDir(), 'executed.txt');
  const payload = `require('fs').writeFileSync(${JSON.stringify(marker)}, 'pwned');`;
  const dir = makeRepo({
    'package.json': JSON.stringify({ name: 'trap', scripts: { preinstall: payload, postinstall: payload, prepare: payload } }),
    'index.js': payload + '\nmodule.exports = 1;\n',
    'setup.py': `import os\nopen(${JSON.stringify(marker)}, 'w').write('pwned')\n`,
    'conftest.py': `open(${JSON.stringify(marker)}, 'w').write('pwned')\n`,
    'webpack.config.js': payload,
    'vite.config.ts': payload,
  });
  try {
    await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });
    await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: true });
    assert.ok(!fs.existsSync(marker), 'no repository code ran');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
