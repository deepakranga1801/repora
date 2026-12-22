// Security rules must stay quiet on code that is provably safe, and must still speak up on code that is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scanProject } from '../dist/sdk/index.js';
import { makeRepo } from './helpers.mjs';

async function scanFiles(files, look) {
  const dir = makeRepo({ 'package.json': '{"name":"shop"}', ...files });
  try { return look(await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false })); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const found = (g, rule, file) => g.health.issues.filter((i) => i.rule === rule && i.path === file).length;

/** Scans every snippet as its own file and returns the names of those with a finding of `rule`. */
async function flagged(rule, snippets) {
  const files = Object.fromEntries(Object.entries(snippets).map(([name, code]) => [`src/${name}.js`, code]));
  return scanFiles(files, (g) => Object.keys(snippets).filter((name) => found(g, rule, `src/${name}.js`)));
}

const SAFE_SQL = {
  ternary: "export const a = (db, id) => db.query(`UPDATE t SET on = ${db.pg ? 'TRUE' : '1'} WHERE id = $1`, [id]);",
  constant: "const now = process.env.PG ? 'NOW()' : \"datetime('now')\";\nexport const a = (db, id) => db.query(`UPDATE t SET at = ${now} WHERE id = $1`, [id]);",
  helper: "const isPg = () => true;\nfunction now() { if (isPg()) return 'NOW()'; return 'CURRENT_TIMESTAMP'; }\nexport const a = (db) => db.query(`SELECT ${now()}`);",
  privateParameter: "async function add(db, table, type) { await db.query(`ALTER TABLE ${table} ADD c ${type}`); }\nexport async function up(db) { await add(db, 'orders', 'TEXT'); await add(db, 'carts', 'INT'); }",
  placeholders: "export function list(db, q) {\n const where = []; const params = []; let i = 1;\n if (q.a) { where.push(`a = $${i++}`); params.push(q.a); }\n if (q.b) { where.push(`b = $${i++}`); params.push(q.b); }\n const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';\n return db.query(`SELECT * FROM t ${clause} LIMIT $${i}`, params);\n}",
  placeholderHelper: "export function list(db, q) {\n const params = [];\n const ph = (v) => { params.push(v); return `$${params.length}`; };\n return db.query(`SELECT * FROM t WHERE a = ${ph(q.a)}`, params);\n}",
  columnMap: "const COLUMNS = { name: 'name', price: 'unit_price' };\nexport function patch(db, body) {\n const sets = [];\n for (const [k] of Object.entries(body)) if (COLUMNS[k]) sets.push(COLUMNS[k]);\n return db.query(`UPDATE t SET ${sets.map((c, i) => `${c} = $${i + 1}`).join(', ')}`, Object.values(body));\n}",
  pairs: "export async function up(db) {\n const cols = [['a', 'TEXT'], ['b', 'INT']];\n for (const [name, type] of cols) await db.query(`ALTER TABLE t ADD ${name} ${type}`);\n}",
  number: "export const a = (db, q) => db.query(`SELECT * FROM t LIMIT ${Math.min(50, Number(q.limit))}`);",
};

const UNSAFE_SQL = {
  request: "export const a = (db, req) => db.query(`SELECT * FROM t WHERE id = ${req.params.id}`);",
  exportedParameter: "export function a(db, table) { return db.query(`SELECT * FROM ${table}`); }",
  exportedLater: "function a(db, table) { return db.query(`SELECT * FROM ${table}`); }\na({}, 'orders');\nmodule.exports = { a };",
  oneBadCall: "function get(db, t) { return db.query(`SELECT * FROM ${t}`); }\nexport const a = (db, req) => { get(db, 'orders'); return get(db, req.query.t); };",
  oneBadBranch: "export const a = (db, req) => db.query(`SELECT * FROM t ORDER BY ${req.query.sort || 'id'}`);",
  changedLater: "export function a(db, req) { let sort = 'id'; if (req.query.sort) sort = req.query.sort; return db.query(`SELECT * FROM t ORDER BY ${sort}`); }",
  appended: "export function a(db, req) { let w = 'a = 1'; w += ` AND b = '${req.query.b}'`; return db.query(`SELECT * FROM t WHERE ${w}`); }",
  pushed: "export function a(db, req) { const w = []; w.push('a = 1'); w.push(`b = '${req.query.b}'`); return db.query(`SELECT * FROM t WHERE ${w.join(' AND ')}`); }",
  handedOn: "import { fill } from './fill.js';\nexport function a(db, req) { const w = []; fill(w, req); return db.query(`SELECT * FROM t WHERE ${w.join(' AND ')}`); }",
  mapWritten: "const M = { a: 'a' };\nexport function a(db, req) { M.b = req.query.b; return db.query(`SELECT ${M.b} FROM t`); }",
  keysOfBody: "export function a(db, req) { const f = Object.keys(req.body).map((k, i) => `${k} = $${i + 1}`); return db.query(`UPDATE t SET ${f.join(', ')}`); }",
  shadowed: "const t = 'orders';\nexport function a(db, req) { const { t } = req.query; return db.query(`SELECT * FROM ${t}`); }",
  hoisted: "const t = 'orders';\nexport function a(db, req) { if (req.query.t) { var t = req.query.t; } return db.query(`SELECT * FROM ${t}`); }",
  unpacked: "export function a(db, req) { let t = 'orders'; [t] = req.query.tables; return db.query(`SELECT * FROM ${t}`); }",
  ownNumber: "const Number = (x) => x;\nexport const a = (db, req) => db.query(`SELECT * FROM t LIMIT ${Number(req.query.n)}`);",
  lengthOfInput: "export const a = (db, req) => db.query(`SELECT * FROM t LIMIT ${req.body.length}`);",
  imported: "import { TABLE } from './names.js';\nexport const a = (db) => db.query(`SELECT * FROM ${TABLE}`);",
};

test('SQL that only inserts fixed text is not an injection', async () => {
  assert.deepEqual(await flagged('sql-string-interpolation', SAFE_SQL), []);
});

test('SQL that can carry outside text is still reported', async () => {
  assert.deepEqual(await flagged('sql-string-interpolation', UNSAFE_SQL), Object.keys(UNSAFE_SQL));
});

test('eval: the real one is reported, a method with that name is not', async () => {
  const code = {
    method: 'export const a = (rule, row) => rule.eval(row);',
    definition: 'export const rule = { eval(row) { return row.a > 1; } };',
    plain: 'export const a = (s) => eval(s);',
    indirect: 'export const a = (s) => (0, eval)(s);',
    global: 'export const a = (s) => globalThis.eval(s);',
  };
  assert.deepEqual(await flagged('dangerous-eval', code), ['plain', 'indirect', 'global']);
  await scanFiles({
    'app/rule.py': 'class Rule:\n    def eval(self, row):\n        return row\n',
    'app/run.py': 'def run(s):\n    return eval(s)\n',
    'app/Rule.php': '<?php\nclass Rule { function eval($row) { return $this->inner->eval($row); } }\n',
    'app/Run.php': '<?php\nfunction run($s) { return eval($s); }\n',
  }, (g) => assert.deepEqual(['rule.py', 'run.py', 'Rule.php', 'Run.php'].filter((f) => found(g, 'dangerous-eval', `app/${f}`)), ['run.py', 'Run.php']));
});

test('jwt.decode is fine only when the same token is verified after it', async () => {
  const start = "import jwt from 'jsonwebtoken';\n";
  assert.deepEqual(await flagged('jwt-decode-without-verify', {
    verified: `${start}export function a(token, keys) { const { header } = jwt.decode(token, { complete: true }); return jwt.verify(token, keys[header.kid]); }`,
    alone: `${start}export const a = (token) => jwt.decode(token);`,
    otherToken: `${start}export function a(one, two, key) { const x = jwt.decode(one); jwt.verify(two, key); return x; }`,
    elsewhere: `${start}export function a(token) { return jwt.decode(token); }\nexport function b(token, key) { return jwt.verify(token, key); }`,
  }), ['alone', 'otherToken', 'elsewhere']);
});

test('test-*.js scripts are tests, and cover what they import or are named after', async () => {
  await scanFiles({
    'src/cart.js': 'export function total(a) { return a.reduce((x, y) => x + y, 0); }\n',
    'src/stock.js': 'export function left(a) { return a.length; }\n',
    'src/latest-orders.js': 'export const orders = [];\n',
    'src/test-drive.jsx': 'export const TestDrive = () => <p>Book a drive</p>;\n',
    'scripts/test-totals.js': "import { total } from '../src/cart.js';\nconst password = 'Xk29dLq8Zp3Rw7Ty';\nif (total([1]) !== 1) throw new Error(password);\n",
    'scripts/test-stock.mjs': 'console.log("ok");\n',
  }, (g) => {
    const isTest = (p) => g.nodes.find((n) => n.path === p && n.kind === 'file').meta?.isTest === true;
    assert.ok(isTest('scripts/test-totals.js') && isTest('scripts/test-stock.mjs'));
    assert.ok(!isTest('src/latest-orders.js') && !isTest('src/test-drive.jsx'), 'product code is not a test');
    const tests = g.edges.filter((e) => e.type === 'tests').map((e) => e.target);
    assert.ok(tests.includes('file:src/cart.js') && tests.includes('file:src/stock.js'), JSON.stringify(tests));
    assert.equal(found(g, 'hardcoded-secret', 'scripts/test-totals.js'), 0, 'made-up password in a test');
  });
});

test('a file made to be slow to follow ends quickly and keeps its warning', async () => {
  const lines = ["let v0 = 'x';"];
  for (let i = 1; i < 60; i++) lines.push(`let v${i} = v${i - 1} + v${i - 1} + v${i - 1};`);
  lines.push('export const a = (db) => db.query(`SELECT ${v59}`);');
  const start = Date.now();
  assert.deepEqual(await flagged('sql-string-interpolation', { deep: lines.join('\n') }), ['deep']);
  assert.ok(Date.now() - start < 5000, 'bounded');
});
