import fs from 'node:fs';
import path from 'node:path';
import { walkProject, type WalkedFile } from './discovery/walk.js';
import { discoverProject } from './discovery/project.js';
import { ParseCache } from './parse-cache.js';
import { parseAll } from './pool.js';
import { parseProblems, summarizeProject } from './summary.js';
import type { ParseTask } from './parsers/index.js';
import type { ParsedFile } from './ir.js';
import { applyFrameworkConventions, classifyFiles } from './analyzers/classify.js';
import { settleGoPaths } from './go-paths.js';
import { resolveDependencies } from './dependencies/resolver.js';
import { buildGraph, type BuildContext } from '../graph/builder.js';
import { computeMetrics } from '../graph/metrics.js';
import { analyzeHealth } from './metrics/health.js';
import { analyzeFlows } from './flows/flows.js';
import { makeSnapshot, SnapshotStore } from '../history/snapshots.js';
import { deepRedact } from '../utils/redact.js';
import { realpathSafe } from '../utils/paths.js';
import { pruneGraph } from '../graph/query.js';
import { checkRules } from '../graph/rules.js';
import { readProjectRules } from './rules-file.js';
import type { ArchitectureGraph, HealthReport } from '../graph/types.js';

export const TOOL_VERSION = '1.0.0';

export interface ScanOptions {
  projectPath: string;
  ignorePatterns?: string[];
  useDefaultIgnores?: boolean;
  respectGitignore?: boolean;
  maxFiles?: number;
  maxFileSize?: number;
  scanDepth?: number;
  followSymlinks?: boolean;
  /** 1 = domains, 2 = modules, 3 = files, 4 = functions/endpoints (default 4) */
  maxDepth?: number;
  workers?: boolean | number;
  cacheDir?: string | false;
  historyDir?: string | false;
  recordHistory?: boolean;
  historyInViewer?: number;
  includeAbsolutePaths?: boolean;
  onProgress?: (stage: string, detail?: string) => void;
}

type Progress = (stage: string, detail?: string) => void;

export async function scanProject(opts: ScanOptions): Promise<ArchitectureGraph> {
  const started = Date.now();
  const root = realpathSafe(path.resolve(opts.projectPath));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Project path is not a directory: ${opts.projectPath}`);
  const progress: Progress = opts.onProgress ?? (() => undefined);

  progress('discovery', root);
  const walked = walkProject(root, {
    ignorePatterns: opts.ignorePatterns, useDefaultIgnores: opts.useDefaultIgnores, respectGitignore: opts.respectGitignore,
    maxFiles: opts.maxFiles, maxFileSize: opts.maxFileSize, scanDepth: opts.scanDepth, followSymlinks: opts.followSymlinks,
  });
  const project = discoverProject(root, walked.files);
  const key = SnapshotStore.keyFor(project.name, root);
  const { parsed, parsedNow } = await parseChanged(walked.files, opts.cacheDir ? path.join(opts.cacheDir, `${key}.json`) : null, opts.workers, progress);
  // the IR is reused across scans; work on copies so convention passes don't accumulate
  const files = parsed.map((p) => structuredClone(p));

  progress('analysis', 'classifying & resolving dependencies');
  applyFrameworkConventions(files, project);
  const resolved = resolveDependencies(root, files, project);
  settleGoPaths(files, resolved.bindings);
  const classes = classifyFiles(files, project);
  progress('graph', 'building architecture graph');
  const ctx = buildGraph(project, files, classes, resolved);
  computeMetrics(ctx);
  describeFileNodes(ctx, files);
  progress('health', 'scoring architecture health');
  const health = analyzeHealth({ ctx, resolved, coverage: readCoverage(root) });
  progress('flows', 'discovering application flows');
  const flows = analyzeFlows(ctx);
  const summary = summarizeProject({ project, files, ctx, resolved, flows, root: opts.includeAbsolutePaths ? root : undefined });
  const projNode = ctx.nodes.get('project')!;
  projNode.meta = { ...(projNode.meta ?? {}), stack: summary.stack, healthScore: health.score };

  const problems = parseProblems(files);
  let graph: ArchitectureGraph = {
    schemaVersion: '1.0', generatedAt: new Date().toISOString(), tool: { name: 'repotopology', version: TOOL_VERSION },
    project: summary, nodes: [...ctx.nodes.values()], edges: [...ctx.edges.values()], flows, health,
    scan: {
      startedAt: new Date(started).toISOString(), durationMs: Date.now() - started, filesScanned: walked.files.length, filesParsed: parsedNow, filesFromCache: walked.files.length - parsedNow,
      parseErrors: problems.slice(0, 200), skippedAssets: walked.skippedAssets, skippedSymlinks: walked.skippedSymlinks.length, oversized: walked.oversized.length,
      truncated: walked.truncated, workers: opts.workers !== false && parsedNow >= 250, unresolvedImports: resolved.unresolved.length,
      options: optionsUsed(opts),
    },
    warnings: [...walked.warnings, ...analysisWarnings(problems.length, resolved.unresolved.length)],
  };
  addRules(graph, root);
  if (opts.maxDepth && opts.maxDepth < 4) graph = pruneGraph(graph, opts.maxDepth);
  graph = deepRedact(graph);
  if (opts.historyDir) addHistory(graph, new SnapshotStore(opts.historyDir), key, opts);
  graph.scan.durationMs = Date.now() - started;
  progress('done', `${graph.nodes.length} nodes, ${graph.edges.length} edges`);
  return graph;
}

/** Parses the files that changed since the last scan and takes the others from the cache. */
async function parseChanged(walked: WalkedFile[], cacheFile: string | null, workers: ScanOptions['workers'], progress: Progress): Promise<{ parsed: ParsedFile[]; parsedNow: number }> {
  const cache = new ParseCache(cacheFile);
  const tasks: ParseTask[] = [];
  const parsed: ParsedFile[] = [];
  for (const f of walked) {
    const hit = cache.get(f);
    if (hit) parsed.push(hit);
    else tasks.push({ abs: f.abs, rel: f.rel, language: f.language, size: f.size, mtime: f.mtime, oversized: f.oversized });
  }
  progress('parsing', `${tasks.length} files (${parsed.length} cached)`);
  const threads = typeof workers === 'number' ? workers : workers === false ? 0 : undefined;
  parsed.push(...await parseAll(tasks, { workers: threads, onProgress: (d, t) => progress('parsing', `${d}/${t}`) }));
  parsed.sort((a, b) => a.path.localeCompare(b.path));
  cache.save(walked, parsed);
  return { parsed, parsedNow: tasks.length };
}

function describeFileNodes(ctx: BuildContext, files: ParsedFile[]): void {
  for (const f of files) {
    const n = ctx.nodes.get(`file:${f.path}`);
    if (n) n.meta = { ...(n.meta ?? {}), hash: f.hash.slice(0, 12), mtime: f.mtime ? new Date(f.mtime).toISOString() : undefined };
  }
}

function analysisWarnings(problems: number, unresolved: number): string[] {
  const warnings: string[] = [];
  if (problems) warnings.push(`${problems} file(s) had parse problems; their analysis may be incomplete.`);
  if (unresolved) warnings.push(`${unresolved} import(s) could not be resolved to files.`);
  return warnings;
}

const optionsUsed = (opts: ScanOptions): ArchitectureGraph['scan']['options'] => ({
  maxFiles: opts.maxFiles ?? 20000, maxFileSize: opts.maxFileSize ?? 1048576, maxDepth: opts.maxDepth ?? 4, ignorePatterns: opts.ignorePatterns ?? [], followSymlinks: !!opts.followSymlinks,
});

/** Checks the project's own architecture rules, if it has any. A broken rules file is a warning, not a failed scan. */
function addRules(graph: ArchitectureGraph, root: string): void {
  try {
    const rules = readProjectRules(root);
    if (rules) graph.rules = { ...checkRules(graph, rules), definitions: rules };
  } catch (e) { graph.warnings.push(`Architecture rules were not checked: ${(e as Error).message}`); }
}

/** Records this scan and adds the recent ones, for the timeline. */
function addHistory(graph: ArchitectureGraph, store: SnapshotStore, key: string, opts: ScanOptions): void {
  const snap = makeSnapshot(graph);
  if (opts.recordHistory !== false) {
    try { store.save(key, snap); } catch (e) { graph.warnings.push(`Could not save scan snapshot: ${(e as Error).message}`); }
  }
  const recent = store.loadRecent(key, opts.historyInViewer ?? 8).filter((s) => s.id !== snap.id);
  graph.history = { snapshots: [...recent, snap], currentId: snap.id };
}

export function projectKey(graph: ArchitectureGraph, root: string): string {
  return SnapshotStore.keyFor(graph.project.name, realpathSafe(path.resolve(root)));
}

/** Reads a real coverage report if the repository contains one (never generates coverage). */
function readCoverage(root: string): HealthReport['coverage'] {
  const tryRead = (rel: string) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
  const summary = tryRead('coverage/coverage-summary.json');
  if (summary) {
    try {
      const t = JSON.parse(summary).total;
      if (t?.lines?.pct !== undefined) return { source: 'coverage/coverage-summary.json', lines: t.lines.pct, statements: t.statements?.pct, functions: t.functions?.pct, branches: t.branches?.pct };
    } catch { /* ignore */ }
  }
  const lcov = tryRead('coverage/lcov.info');
  if (lcov) {
    let lf = 0, lh = 0;
    for (const m of lcov.matchAll(/^LF:(\d+)/gm)) lf += +m[1];
    for (const m of lcov.matchAll(/^LH:(\d+)/gm)) lh += +m[1];
    if (lf) return { source: 'coverage/lcov.info', lines: Math.round((lh / lf) * 1000) / 10 };
  }
  for (const rel of ['coverage.xml', 'coverage/cobertura-coverage.xml']) {
    const x = tryRead(rel);
    const m = x?.match(/<coverage[^>]*line-rate="([\d.]+)"/);
    if (m) return { source: rel, lines: Math.round(parseFloat(m[1]) * 1000) / 10 };
  }
  return undefined;
}
