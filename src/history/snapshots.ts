import fs from 'node:fs';
import path from 'node:path';
import { shortHash } from '../utils/hash.js';
import type { ArchitectureGraph, SnapshotSlim } from '../graph/types.js';

/** Compact, comparable representation of a scan. */
export function makeSnapshot(g: ArchitectureGraph): SnapshotSlim {
  const files: SnapshotSlim['files'] = {};
  const symbols: SnapshotSlim['symbols'] = {};
  const fileNodes = g.nodes.filter((n) => n.kind === 'file');
  for (const n of fileNodes) files[n.path!] = [String(n.meta?.hash ?? shortHash(`${n.metrics.size}:${n.metrics.loc}`)), n.metrics.loc, n.metrics.complexity];
  for (const n of g.nodes) {
    if (n.kind !== 'symbol' || !n.path) continue;
    const key = n.id.replace(/^sym:/, '');
    symbols[key] = [shortHash(`${n.signature ?? ''}|${n.metrics.loc}|${n.metrics.complexity}|${n.type}`, 8), n.metrics.complexity];
  }
  const fileIdToPath = new Map(fileNodes.map((n) => [n.id, n.path!]));
  const deps = g.edges.filter((e) => fileIdToPath.has(e.source) && fileIdToPath.has(e.target) && /imports|requires|includes|references|re-exports|dynamic-import/.test(e.type)).map((e) => `${fileIdToPath.get(e.source)}->${fileIdToPath.get(e.target)}`);
  return {
    id: g.generatedAt.replace(/[:.]/g, '-'),
    createdAt: g.generatedAt,
    score: g.health.score,
    files,
    modules: g.nodes.filter((n) => n.kind === 'module').map((n) => n.id.replace(/^module:/, '')),
    deps: [...new Set(deps)],
    symbols,
    cycles: g.health.cycles.map((c) => c.nodes.map((id) => id.replace(/^file:/, '')).sort().join(' | ')),
    totals: { files: fileNodes.length, loc: g.project.totals.loc, edges: g.edges.length },
  };
}

export interface SnapshotDiff {
  base: { id: string; createdAt: string; score: number };
  target: { id: string; createdAt: string; score: number };
  files: { added: string[]; removed: string[]; modified: string[]; unchanged: number };
  modules: { added: string[]; removed: string[] };
  dependencies: { added: string[]; removed: string[] };
  functions: { added: string[]; removed: string[]; changed: string[] };
  complexity: { symbol: string; from: number; to: number }[];
  cycles: { introduced: string[]; resolved: string[] };
  scoreDelta: number;
  locDelta: number;
}

export function diffSnapshots(a: SnapshotSlim, b: SnapshotSlim): SnapshotDiff {
  const fa = new Set(Object.keys(a.files));
  const fb = new Set(Object.keys(b.files));
  const added = [...fb].filter((f) => !fa.has(f));
  const removed = [...fa].filter((f) => !fb.has(f));
  const modified = [...fb].filter((f) => fa.has(f) && a.files[f][0] !== b.files[f][0]);
  const ma = new Set(a.modules);
  const mb = new Set(b.modules);
  const da = new Set(a.deps);
  const db = new Set(b.deps);
  const sa = Object.keys(a.symbols);
  const sb = Object.keys(b.symbols);
  const sas = new Set(sa);
  const sbs = new Set(sb);
  const strip = (k: string) => k.replace(/@\d+$/, '');
  const complexity: SnapshotDiff['complexity'] = [];
  const changed: string[] = [];
  for (const k of sb) {
    if (!sas.has(k)) continue;
    if (a.symbols[k][0] !== b.symbols[k][0]) changed.push(strip(k));
    if (a.symbols[k][1] !== b.symbols[k][1]) complexity.push({ symbol: strip(k), from: a.symbols[k][1], to: b.symbols[k][1] });
  }
  complexity.sort((x, y) => Math.abs(y.to - y.from) - Math.abs(x.to - x.from));
  const ca = new Set(a.cycles);
  const cb = new Set(b.cycles);
  return {
    base: { id: a.id, createdAt: a.createdAt, score: a.score },
    target: { id: b.id, createdAt: b.createdAt, score: b.score },
    files: { added, removed, modified, unchanged: fb.size - added.length - modified.length },
    modules: { added: [...mb].filter((m) => !ma.has(m)), removed: [...ma].filter((m) => !mb.has(m)) },
    dependencies: { added: [...db].filter((d) => !da.has(d)), removed: [...da].filter((d) => !db.has(d)) },
    functions: { added: sb.filter((k) => !sas.has(k)).map(strip), removed: sa.filter((k) => !sbs.has(k)).map(strip), changed },
    complexity: complexity.slice(0, 200),
    cycles: { introduced: [...cb].filter((c) => !ca.has(c)), resolved: [...ca].filter((c) => !cb.has(c)) },
    scoreDelta: b.score - a.score,
    locDelta: b.totals.loc - a.totals.loc,
  };
}

export class SnapshotStore {
  constructor(private dir: string) {}

  static keyFor(name: string, root: string): string {
    return `${name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60)}-${shortHash(path.resolve(root).toLowerCase(), 8)}`;
  }

  private projectDir(key: string): string {
    return path.join(this.dir, key);
  }

  save(key: string, snap: SnapshotSlim, keep = 50): string {
    const d = this.projectDir(key);
    fs.mkdirSync(d, { recursive: true });
    const file = path.join(d, `${snap.id}.json`);
    fs.writeFileSync(file, JSON.stringify(snap));
    const all = this.list(key);
    for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(d, `${old.id}.json`), { force: true });
    return file;
  }

  list(key: string): { id: string; createdAt: string; score: number; files: number }[] {
    const d = this.projectDir(key);
    if (!fs.existsSync(d)) return [];
    const out: { id: string; createdAt: string; score: number; files: number }[] = [];
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.json')).sort()) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')) as SnapshotSlim;
        out.push({ id: s.id, createdAt: s.createdAt, score: s.score, files: s.totals.files });
      } catch { /* skip corrupt snapshot */ }
    }
    return out.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  }

  load(key: string, id: string): SnapshotSlim | null {
    if (!/^[\w-]+$/.test(id)) return null;
    const f = path.join(this.projectDir(key), `${id}.json`);
    try { return JSON.parse(fs.readFileSync(f, 'utf8')) as SnapshotSlim; } catch { return null; }
  }

  loadRecent(key: string, n: number): SnapshotSlim[] {
    return this.list(key).slice(-n).map((s) => this.load(key, s.id)).filter((s): s is SnapshotSlim => !!s);
  }
}
