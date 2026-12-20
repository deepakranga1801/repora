// Acceptance tests against the example repositories (React+TS, Next.js, Laravel, FastAPI, Node backend, monorepo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanExample, node, nodesOf, edgesBetween } from './helpers.mjs';

const fw = (g) => g.project.frameworks.map((f) => f.name);
const routePaths = (g) => g.flows.routes.map((r) => `${r.method} ${r.path}`);
const flowTitles = (g, k) => g.flows[k].map((f) => f.title);
const hasDomain = (g, name) => g.nodes.some((n) => n.kind === 'domain' && n.name === name);

function commonInvariants(g) {
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.equal(ids.size, g.nodes.length, 'node ids are unique');
  for (const e of g.edges) {
    assert.ok(ids.has(e.source), `edge source exists: ${e.source}`);
    assert.ok(ids.has(e.target), `edge target exists: ${e.target}`);
    assert.ok(e.confidence > 0 && e.confidence <= 1, 'confidence in (0,1]');
    assert.ok(e.certainty === 'confirmed' || e.certainty === 'inferred');
  }
  for (const n of g.nodes) if (n.parent) assert.ok(ids.has(n.parent), `parent exists for ${n.id}`);
  assert.ok(g.nodes.some((n) => n.kind === 'project'), 'has a core node');
  assert.ok(g.health.score >= 0 && g.health.score <= 100);
  assert.ok(g.health.methodology.length > 20, 'health methodology documented');
  for (const i of g.health.issues) {
    assert.ok(i.evidence && i.severity && i.remediation, `issue ${i.id} has evidence, severity, remediation`);
    assert.ok(i.confidence > 0 && i.confidence <= 1);
  }
}

test('React + TypeScript app', async () => {
  const g = await scanExample('react-ts-app');
  commonInvariants(g);
  assert.ok(fw(g).includes('React'));
  assert.ok(g.project.languages.some((l) => l.name === 'typescript'));
  assert.ok(g.project.entryPoints.some((e) => /main\.tsx$/.test(e.path)), 'entry point main.tsx');
  assert.ok(g.project.envFiles.some((e) => e.path === '.env'), '.env discovered');
  // components and their render relationships
  assert.ok(nodesOf(g, (n) => n.type === 'component').length >= 5);
  assert.ok(edgesBetween(g, (n) => n.kind === 'symbol', (n) => n.type === 'component', 'renders').length > 0, 'renders edges');
  // orphan file and unused export are reported
  const issues = g.health.issues.map((i) => `${i.rule} ${i.path}`).join('\n');
  assert.match(issues, /orphan-file src\/utils\/legacy\.ts/, 'orphan legacy.ts reported');
  assert.match(issues, /unused-export/);
  // user journey reconstructed from navigation
  assert.ok(flowTitles(g, 'journeys').some((t) => /\/login.*\/users/.test(t)), 'journey /login → … → /users');
});

test('Next.js app (app router, API routes, Prisma, webhook)', async () => {
  const g = await scanExample('nextjs-app');
  commonInvariants(g);
  assert.ok(fw(g).includes('Next.js'));
  assert.ok(g.project.databases.some((d) => d.name === 'Prisma'), 'Prisma detected');
  assert.ok(routePaths(g).length >= 3, 'API route handlers found');
  assert.ok(g.flows.website.children.length >= 4, 'website pages discovered');
  assert.ok(g.flows.crossSystem.some((f) => /POST \/api\/orders/.test(f.title)), 'UI → API cross-system flow');
  assert.ok(flowTitles(g, 'journeys').some((t) => /checkout/.test(t)), 'checkout journey');
  assert.ok(g.flows.integrations.some((i) => i.name === 'stripe'), 'stripe integration');
});

test('Laravel app (routes, controllers, DI services, Eloquent, jobs)', async () => {
  const g = await scanExample('laravel-app');
  commonInvariants(g);
  assert.ok(fw(g).includes('Laravel'));
  assert.ok(routePaths(g).length >= 10, '11 routes from routes/web.php + api.php');
  assert.ok(routePaths(g).some((r) => /POST .*proposals.*pay/.test(r)));
  assert.ok(g.project.databases.some((d) => d.name === 'Eloquent ORM'), 'Eloquent detected');
  const pay = g.flows.backend.find((f) => /proposals.*\/pay$/.test(f.title));
  assert.ok(pay, 'payment backend flow');
  const steps = JSON.stringify(pay);
  assert.match(steps, /PaymentController/);
  assert.match(steps, /PaymentGateway/, 'constructor-injected service resolved');
  assert.equal(g.health.cycles.length, 0, 'Eloquent model relations are not reported as cycles');
  assert.ok(g.health.issues.some((i) => i.rule === 'sql-string-interpolation'), 'raw SQL interpolation flagged');
  assert.ok(g.health.issues.some((i) => i.rule === 'raw-html-template'), 'unescaped Blade output flagged');
  assert.ok(g.flows.jobs.length >= 1, 'queued job / scheduler discovered');
  assert.ok(hasDomain(g, 'Database') && hasDomain(g, 'API'));
});

test('FastAPI app (routers with prefixes, SQLAlchemy, Celery)', async () => {
  const g = await scanExample('fastapi-app');
  commonInvariants(g);
  assert.ok(fw(g).includes('FastAPI'));
  assert.ok(routePaths(g).length >= 6);
  assert.ok(routePaths(g).some((r) => r.startsWith('GET /api/accounts/')), 'router prefix applied');
  assert.ok(g.project.databases.some((d) => d.name === 'SQLAlchemy'));
  assert.ok(g.flows.jobs.length >= 1, 'celery task discovered');
  assert.ok(g.flows.backend.some((f) => f.nodes.some((n) => n.layer === 'database')), 'flow reaches the database');
  assert.ok(g.health.issues.some((i) => i.rule === 'hardcoded-secret' && i.path === 'app/security.py'), 'hard-coded SECRET_KEY flagged');
});

test('Node backend (Express, Mongoose, cycle, cron, events)', async () => {
  const g = await scanExample('node-backend');
  commonInvariants(g);
  assert.ok(fw(g).includes('Express'));
  assert.ok(g.health.cycles.some((c) => c.nodes.includes('file:src/utils/format.js') && c.nodes.includes('file:src/utils/strings.js')), 'format.js ↔ strings.js cycle');
  const reg = g.flows.backend.find((f) => /register/.test(f.title));
  assert.ok(reg, 'register flow');
  const s = JSON.stringify(reg);
  for (const part of ['userController', 'userService', 'userRepository', 'User']) assert.ok(s.includes(part), `flow contains ${part}`);
  assert.ok(g.flows.jobs.some((j) => /cron/.test(j.title)), 'cron discovered');
  assert.ok(g.flows.events.length >= 1, 'event emit/listen discovered');
  assert.ok(g.health.issues.some((i) => i.rule === 'weak-hash'), 'weak hash flagged');
  assert.ok(g.health.issues.some((i) => i.rule === 'hardcoded-secret' && i.path === 'src/config.js'), 'sk_live key flagged');
});

test('Monorepo (workspaces, cross-system UI → API → DB)', async () => {
  const g = await scanExample('monorepo');
  commonInvariants(g);
  assert.ok(g.project.isMonorepo);
  assert.ok(g.project.workspaces.length >= 3, 'apps/web, apps/api, packages/shared');
  const cross = g.flows.crossSystem.find((f) => /complete/.test(f.title));
  assert.ok(cross, 'cross-system complete-task flow');
  const s = JSON.stringify(cross);
  assert.match(s, /TaskService/);
  assert.match(s, /TaskRepository/);
});

test('every flow step references an existing node and inferred steps are marked', async () => {
  for (const name of ['react-ts-app', 'laravel-app', 'node-backend']) {
    const g = await scanExample(name);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const f of [...g.flows.backend, ...g.flows.crossSystem]) {
      // unresolved middleware aliases (mw:) and client call sites (call:) are explicit virtual steps; every other step must be a real node
      for (const st of f.nodes) assert.ok(ids.has(st.id) || /^(mw|call):/.test(st.id), `${name}: ${f.title} step ${st.id}`);
      for (const e of f.edges ?? []) assert.ok(e.certainty === 'confirmed' || e.certainty === 'inferred', 'flow hop certainty');
    }
  }
});

test('hierarchy is Core → Domains → Modules → Files → Symbols', async () => {
  const g = await scanExample('laravel-app');
  const ids = new Map(g.nodes.map((n) => [n.id, n]));
  for (const n of g.nodes) {
    if (!n.parent) continue;
    const p = ids.get(n.parent);
    const ok = { domain: ['project'], module: ['domain'], file: ['module'], symbol: ['file', 'symbol'] }[n.kind];
    if (ok) assert.ok(ok.includes(p.kind), `${n.kind} ${n.id} has parent ${p.kind}`);
  }
  assert.ok(node(g, (n) => n.kind === 'domain'));
});
