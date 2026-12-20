// Regression tests for false positives found by scanning RepoTopology with itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scanProject } from '../dist/sdk/index.js';
import { folderDomain } from '../dist/scanner/analyzers/classify.js';
import { makeRepo } from './helpers.mjs';

const scan = (dir) => scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });
const rules = (g, file) => g.health.issues.filter((i) => i.path === file && i.category === 'security').map((i) => i.rule);

test('security rules ignore comments, regex literals and message strings, but still match code', async () => {
  const dir = makeRepo({
    'package.json': '{"name":"rules"}',
    'src/rules.ts': [
      "// never call eval( on user input",
      "export const RULES = [{ re: /\\beval\\s*\\(|dangerouslySetInnerHTML|rejectUnauthorized: false/, message: 'eval() executes dynamic code; jwt.decode() does not verify' }];",
      "export const doc = `use dangerouslySetInnerHTML sparingly`;",
    ].join('\n'),
    'src/real.ts': [
      "import crypto from 'node:crypto';",
      "export function run(code: string) { return eval(code); }",
      "export const h = crypto.createHash('md5');",
      "export const agent = { rejectUnauthorized: false };",
    ].join('\n'),
  });
  try {
    const g = await scan(dir);
    assert.deepEqual(rules(g, 'src/rules.ts'), [], 'pattern definitions are not findings');
    const real = rules(g, 'src/real.ts');
    for (const r of ['dangerous-eval', 'weak-hash', 'tls-verification-disabled']) assert.ok(real.includes(r), `${r} still detected in code`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('test files: fixtures are notes, not security findings', async () => {
  const dir = makeRepo({
    'package.json': '{"name":"fixtures"}',
    'src/a.js': 'export const a = 1;\n',
    'tests/a.test.js': [
      "import { spawnSync } from 'node:child_process';",
      "const FAKE = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';",
      "const password = 'Xk29dLq8Zp3Rw7Ty';",
      "spawnSync(process.execPath, ['-v']);",
    ].join('\n'),
  });
  try {
    const g = await scan(dir);
    const found = g.health.issues.filter((i) => i.path === 'tests/a.test.js' && i.category === 'security');
    assert.ok(found.every((i) => i.rule === 'hardcoded-secret' && i.severity === 'low'), JSON.stringify(found));
    assert.ok(!JSON.stringify(g).includes('ghp_0123456789'), 'value still never leaks');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('folder-derived domain names', () => {
  assert.equal(folderDomain('src/scanner/parsers/python.ts'), 'Scanner');
  assert.equal(folderDomain('src/cli/index.ts'), 'CLI');
  assert.equal(folderDomain('lib/graphBuilder/x.ts'), 'Graph Builder');
  assert.equal(folderDomain('src/utils/hash.ts'), 'Utilities');
  assert.equal(folderDomain('src/index.ts'), null);
  assert.equal(folderDomain('packages/core/src/x.ts'), 'Core');
});

test('library / CLI projects get domains from their source folders; web apps keep role domains', async () => {
  const files = { 'package.json': '{"name":"toolkit","bin":{"tk":"dist/cli/index.js"}}' };
  for (const area of ['parser', 'graph', 'render', 'cli']) for (let i = 0; i < 3; i++) files[`src/${area}/m${i}.ts`] = `import { h } from '../utils/hash.js';\nexport function ${area}${i}() { return h('${area}'); }\n`;
  files['src/utils/hash.ts'] = "import crypto from 'node:crypto';\nexport const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex');\n";
  const dir = makeRepo(files);
  try {
    const g = await scan(dir);
    const domains = g.nodes.filter((n) => n.kind === 'domain').map((n) => n.name).sort();
    for (const d of ['CLI', 'Graph', 'Parser', 'Render']) assert.ok(domains.includes(d), `${d} in ${domains}`);
    assert.ok(!domains.includes('Authentication'), 'node:crypto alone is not authentication');
    const colors = new Set(g.nodes.filter((n) => n.kind === 'domain').map((n) => n.meta.color));
    assert.ok(colors.size >= 3, 'derived domains get distinct colours');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
