import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanProject } from '../dist/sdk/index.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXAMPLES = path.join(ROOT, 'examples');

const cache = new Map();
/** Scans an example project once per test process (no history, no cache, main thread). */
export function scanExample(name) {
  if (!cache.has(name)) cache.set(name, scanProject({ projectPath: path.join(EXAMPLES, name), historyDir: false, cacheDir: false, workers: false }));
  return cache.get(name);
}

export function tmpDir(prefix = 'uo-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Writes a { relativePath: content } map into a fresh temp directory. */
export function makeRepo(files) {
  const dir = tmpDir();
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

export const node = (g, pred) => g.nodes.find(pred);
export const nodesOf = (g, pred) => g.nodes.filter(pred);
export const byId = (g, id) => g.nodes.find((n) => n.id === id);
export const edgesBetween = (g, fromPred, toPred, type) => {
  const ids = new Map(g.nodes.map((n) => [n.id, n]));
  return g.edges.filter((e) => (!type || e.type === type) && fromPred(ids.get(e.source) ?? {}) && toPred(ids.get(e.target) ?? {}));
};
