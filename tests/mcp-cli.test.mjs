// MCP stdio protocol (spawned as a real process) and CLI integration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, EXAMPLES, tmpDir } from './helpers.mjs';
import { PassThrough } from 'node:stream';
import { startMcpServer } from '../dist/mcp/server.js';
import { TOOL_DEFINITIONS } from '../dist/mcp/tools.js';

const CLI = path.join(ROOT, 'dist', 'cli', 'index.js');

class McpClient {
  constructor(args, env) {
    this.proc = spawn(process.execPath, [CLI, 'mcp', ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.buf = '';
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.proc.stderr.on('data', (d) => { this.stderr += d; });
    this.proc.stdout.on('data', (d) => {
      this.buf += d;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl); this.buf = this.buf.slice(nl + 1);
        const msg = JSON.parse(line); // stdout must only ever carry JSON-RPC
        this.pending.get(msg.id)?.(msg); this.pending.delete(msg.id);
      }
    });
  }
  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout ${method}; stderr: ${this.stderr}`)), 60_000);
      this.pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  raw(line, id) { return new Promise((resolve) => { this.pending.set(id, resolve); this.proc.stdin.write(line + '\n'); }); }
  notify(method, params) { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }
  /** `data` is the answer, which the server sends once, as text. */
  async call(name, args) {
    const m = await this.request('tools/call', { name, arguments: args });
    assert.equal(m.result.structuredContent, undefined, 'not sent twice');
    if (!m.result.isError) m.result.data = JSON.parse(m.result.content[0].text);
    return m;
  }
  close() { this.proc.kill(); }
}

test('tool definitions have valid JSON schemas', () => {
  const names = TOOL_DEFINITIONS.map((t) => t.name);
  for (const n of ['visualize_project_universe', 'get_project_architecture', 'search_project_symbols', 'trace_dependency_path', 'analyze_change_impact', 'get_project_guide', 'explain_code', 'plan_change', 'query_code_graph', 'check_architecture_rules', 'analyze_module_health', 'get_application_flow', 'compare_project_scans', 'export_architecture_report']) assert.ok(names.includes(n), n);
  for (const t of TOOL_DEFINITIONS) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.inputSchema.required.includes('projectPath'));
    for (const r of t.inputSchema.required) assert.ok(r in t.inputSchema.properties, `${t.name}.${r} declared`);
    assert.ok(t.description.length > 40);
  }
});

test('MCP server: handshake, tools, security boundaries', async () => {
  const out = tmpDir('uo-mcp-out-');
  const client = new McpClient(['--allow-root', EXAMPLES, '--output-dir', out], {});
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'repora');
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.ok(init.result.capabilities.tools);
    client.notify('notifications/initialized');

    const list = await client.request('tools/list', {});
    assert.equal(list.result.tools.length, 14);
    const app = path.join(EXAMPLES, 'node-backend');
    const answer = async (name, args) => (await client.call(name, { projectPath: app, ...args })).result;
    assert.ok((await answer('get_project_guide', {})).data.chapters.length);
    const area = (await answer('get_project_guide', {})).data.areas[0];
    assert.equal((await answer('get_project_guide', { area: area.name })).data.area, area.id);
    assert.equal((await answer('get_project_guide', { area: 'nowhere' })).isError, true);
    const explained = (await answer('explain_code', { targets: ['src/app.js', 'noSuchThing'] })).data;
    assert.equal(explained.explanations[0].path, 'src/app.js');
    assert.deepEqual(explained.unresolved, ['noSuchThing']);
    assert.ok((await answer('plan_change', { request: 'add an endpoint to list invoices' })).data.steps.length);
    assert.equal((await answer('plan_change', {})).isError, true);
    assert.equal((await answer('plan_change', { targets: ['noSuchThing'], change: 'edit' })).isError, true);

    const vis = await client.call('visualize_project_universe', { projectPath: path.join(EXAMPLES, 'fastapi-app'), viewMode: 'flow' });
    assert.equal(vis.result.isError, false, vis.result.content[0].text);
    const r = vis.result.data;
    assert.ok(r.nodeCount > 10 && r.edgeCount > 10);
    assert.ok(fs.existsSync(r.htmlPath) && r.htmlPath.startsWith(out), 'HTML written inside the approved output dir');
    assert.equal(r.graph, undefined, 'the graph is left in the file');
    const whole = await client.call('visualize_project_universe', { projectPath: path.join(EXAMPLES, 'fastapi-app'), includeGraph: true, maxChars: 1_000_000 });
    assert.equal(whole.result.data.graph.nodes.length, r.nodeCount);
    assert.match((await client.call('visualize_project_universe', { projectPath: path.join(EXAMPLES, 'fastapi-app'), includeGraph: true })).result.data.graph, /left out/);
    assert.ok(r.scanSummary.filesScanned > 0);
    assert.ok(!JSON.stringify(r).includes('change-me-in-production-9f8a7b6c5d4e3f2a1b0c'), 'no secrets in tool output');

    const search = await client.call('search_project_symbols', { projectPath: path.join(EXAMPLES, 'node-backend'), query: 'register' });
    assert.ok(search.result.data.hits.some((h) => h.breadcrumb.length >= 4));

    const trace = await client.call('trace_dependency_path', { projectPath: path.join(EXAMPLES, 'node-backend'), from: 'src/controllers/userController.js', to: 'src/repositories/userRepository.js' });
    assert.ok(trace.result.data.paths.length >= 1);
    const impact = await client.call('analyze_change_impact', { projectPath: path.join(EXAMPLES, 'node-backend'), targets: ['src/models/User.js'], limit: 2 });
    assert.equal(impact.result.data.routes.length, 2);
    assert.ok(impact.result.data.omitted.routes > 0, 'cut lists say so');
    const noTarget = await client.call('analyze_change_impact', { projectPath: path.join(EXAMPLES, 'node-backend'), targets: ['zzqqx'] });
    assert.equal(noTarget.result.isError, true, 'an unknown name is an error, not "no impact"');

    const project = path.join(EXAMPLES, 'node-backend');
    const queried = await client.call('query_code_graph', { projectPath: project, query: 'type:route reaches:User' });
    assert.ok(queried.result.data.nodes.some((n) => n.name === 'POST /api/users/login'));
    assert.match((await client.call('query_code_graph', { projectPath: project, query: 'colour:red' })).result.content[0].text, /no field "colour"/);
    const own = await client.call('check_architecture_rules', { projectPath: project });
    assert.equal(own.result.data.passed, false, 'uses the rules in the project');
    const tried = await client.call('check_architecture_rules', { projectPath: project, rules: [{ name: 'x', from: 'path:src/utils/', mustNotUse: 'path:src/routes/' }] });
    assert.equal(tried.result.data.passed, true);
    assert.equal((await client.call('check_architecture_rules', { projectPath: path.join(EXAMPLES, 'laravel-app') })).result.isError, true, 'no rules is an error, not a pass');
    const diff = '--- a/src/services/userService.js\n+++ b/src/services/userService.js\n@@ -20 +20 @@\n-a\n+b\n';
    const ofDiff = await client.call('analyze_change_impact', { projectPath: project, diff });
    assert.deepEqual(ofDiff.result.data.changed[0].symbols, ['sym:src/services/userService.js#list']);
    assert.equal((await client.call('analyze_change_impact', { projectPath: project, diff, targets: ['a'] })).result.isError, true);
    assert.equal((await client.call('analyze_change_impact', { projectPath: project, diff: 'nothing' })).result.isError, true);

    const health = await client.call('analyze_module_health', { projectPath: path.join(EXAMPLES, 'laravel-app') });
    assert.ok(health.result.data.score > 0 && health.result.data.methodology);

    const flows = await client.call('get_application_flow', { projectPath: path.join(EXAMPLES, 'laravel-app'), kind: 'journeys' });
    assert.equal(flows.result.data.journeys.length, 1);

    const arch = await client.call('get_project_architecture', { projectPath: path.join(EXAMPLES, 'monorepo') });
    assert.ok(arch.result.data.project.isMonorepo);

    const exp = await client.call('export_architecture_report', { projectPath: path.join(EXAMPLES, 'react-ts-app'), formats: ['architecture-md', 'svg'] });
    assert.equal(exp.result.data.files.length, 2);

    await client.call('visualize_project_universe', { projectPath: path.join(EXAMPLES, 'fastapi-app') });
    const cmp = await client.call('compare_project_scans', { projectPath: path.join(EXAMPLES, 'fastapi-app') });
    assert.equal(cmp.result.isError, false, cmp.result.content[0].text);
    assert.ok(cmp.result.data.snapshots.length >= 2);

    // --- security boundaries ---
    const outside = await client.call('get_project_architecture', { projectPath: ROOT });
    assert.equal(outside.result.isError, true, 'project outside allowed roots refused');
    assert.match(outside.result.content[0].text, /Security/);
    const traversal = await client.call('get_project_architecture', { projectPath: path.join(EXAMPLES, '..', 'src') });
    assert.equal(traversal.result.isError, true, 'traversal out of the root refused');
    const badOut = await client.call('export_architecture_report', { projectPath: path.join(EXAMPLES, 'react-ts-app'), outputPath: '../../escaped' });
    assert.equal(badOut.result.isError, true, 'output path escaping the approved dir refused');
    const badArg = await client.call('search_project_symbols', { projectPath: path.join(EXAMPLES, 'react-ts-app'), query: 42 });
    assert.equal(badArg.result.isError, true, 'argument validation');

    // --- protocol errors ---
    const unknown = await client.request('does/not/exist', {});
    assert.equal(unknown.error.code, -32601);
    const parse = await client.raw('{not json', null);
    assert.equal(parse.error.code, -32700);
    const ping = await client.request('ping', {});
    assert.deepEqual(ping.result, {});
  } finally {
    client.close();
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('MCP server: a character split over two chunks stays whole', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const server = startMcpServer({ allowedRoots: [EXAMPLES], outputDir: tmpDir(), input, output, log: () => undefined });
  const message = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'größe' }) + '\n');
  const inside = message.indexOf('ö') + 1;
  input.write(message.subarray(0, inside));
  input.write(message.subarray(inside));
  const answer = JSON.parse(String(await new Promise((resolve) => { output.once('data', resolve); })));
  server.close();
  assert.equal(answer.error.message, 'Method not found: größe');
});

test('CLI: scan, visualize, report, search, help', () => {
  const out = tmpDir('uo-cli-');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--output-dir', out, '--quiet'], { encoding: 'utf8', timeout: 120_000 });
  try {
    const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /visualize <path>/);

    const scan = run('scan', path.join(EXAMPLES, 'react-ts-app'), '--format', 'json', '--no-history');
    assert.equal(scan.status, 0, scan.stderr);
    const g = JSON.parse(scan.stdout);
    assert.ok(g.nodes.length > 50);

    const vis = run('visualize', path.join(EXAMPLES, 'nextjs-app'), '--depth', '3', '--metrics', '--ignore', 'node_modules,.git,dist,build', '--out', out);
    assert.equal(vis.status, 0, vis.stderr);
    const html = path.join(out, 'nimbus-store.repora.html');
    assert.ok(fs.existsSync(html), vis.stdout);
    assert.ok(fs.existsSync(path.join(out, 'nimbus-store.health.md')));
    const data = JSON.parse(fs.readFileSync(html, 'utf8').match(/<script id="repora-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.ok(!data.projects[0].nodes.some((n) => n.kind === 'symbol' && n.type === 'function'), '--depth 3 stops at files');

    const rep = run('report', path.join(EXAMPLES, 'fastapi-app'), '--formats', 'flows,health', '--out', out);
    assert.equal(rep.status, 0, rep.stderr);
    assert.match(rep.stdout, /flows-md/);

    const search = run('search', path.join(EXAMPLES, 'node-backend'), 'userRepository');
    assert.equal(search.status, 0, search.stderr);
    assert.match(search.stdout, /userRepository/);

    const bad = run('scan');
    assert.equal(bad.status, 2, 'usage error exit code');
    const missing = run('scan', path.join(out, 'nope'));
    assert.equal(missing.status, 1);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
