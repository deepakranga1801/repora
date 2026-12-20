// Generates the example outputs in examples/output from the example repositories in examples/.
// Usage: npm run build && node scripts/generate-examples.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanProject, writeExports, generateHtml, makeSnapshot, ALL_FORMATS } from '../dist/sdk/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const examples = path.join(root, 'examples');
const out = path.join(examples, 'output');
fs.mkdirSync(out, { recursive: true });

const projects = ['react-ts-app', 'nextjs-app', 'laravel-app', 'fastapi-app', 'node-backend', 'monorepo'];
const graphs = [];
for (const name of projects) {
  const dir = path.join(examples, name);
  const graph = await scanProject({ projectPath: dir, historyDir: false, cacheDir: false, workers: false });

  // Demo history for the "Changes" view: scan an older variant of the project (a copy with one file removed,
  // one file trimmed and one module missing) and attach its snapshot as the previous scan.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uo-example-'));
  try {
    fs.cpSync(dir, tmp, { recursive: true });
    const files = graph.nodes.filter((n) => n.kind === 'file' && /\.(ts|tsx|js|php|py)$/.test(n.path) && !n.meta?.isTest).map((n) => n.path).sort();
    if (files.length > 3) {
      fs.rmSync(path.join(tmp, files[files.length - 1]));
      const f2 = path.join(tmp, files[Math.floor(files.length / 2)]);
      fs.writeFileSync(f2, fs.readFileSync(f2, 'utf8').split('\n').slice(0, -3).join('\n'));
    }
    const before = await scanProject({ projectPath: tmp, historyDir: false, cacheDir: false, workers: false });
    const prev = makeSnapshot({ ...before, generatedAt: new Date(Date.parse(graph.generatedAt) - 86400000 * 3).toISOString() });
    const cur = makeSnapshot(graph);
    graph.history = { snapshots: [prev, cur], currentId: cur.id };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const res = writeExports(graph, { outputDir: out, formats: ALL_FORMATS, baseName: name });
  graphs.push(graph);
  console.log(`${name.padEnd(14)} ${graph.nodes.length} nodes, ${graph.edges.length} edges, health ${graph.health.score} → ${res.files.length} files`);
}
fs.writeFileSync(path.join(out, 'all-examples.universe.html'), generateHtml(graphs, { title: 'RepoTopology — example projects' }));
console.log('wrote', path.relative(root, path.join(out, 'all-examples.universe.html')));
