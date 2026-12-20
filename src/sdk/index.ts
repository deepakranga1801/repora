/**
 * Repora — programmatic SDK.
 *
 *   import { Repora } from 'repora';
 *   const repora = new Repora({ outputDir: './repora-output' });
 *   const graph = await repora.scan('./my-project');
 *   const { files } = repora.export(graph, ['html', 'json']);
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanProject, TOOL_VERSION, type ScanOptions } from '../scanner/index.js';
import { diffSnapshots, makeSnapshot, SnapshotStore, type SnapshotDiff } from '../history/snapshots.js';
import { changeImpact, hierarchy, moduleHealth, planFor, pruneGraph, resolveNodeRef, searchGraph, traceDependencyPath } from '../graph/query.js';
import { explainNode } from '../graph/explain.js';
import { guideProject } from '../graph/guide.js';
import { planChange } from '../graph/plan.js';
import { readQuestion, routeBetween } from '../graph/ask.js';
import { explainText, guideText, planText } from '../renderer/learn.js';
import { diffImpact, parseDiff } from '../graph/diff-impact.js';
import { reviewChange } from '../graph/review.js';
import { reviewMarkdown } from '../renderer/review.js';
import { projectFingerprint, watchProject, type WatchOptions } from '../scanner/watch.js';
import { isQuery, queryGraph } from '../graph/query-language.js';
import { checkRules, parseRules, RULES_FILE } from '../graph/rules.js';
import { readRules } from '../scanner/rules-file.js';
import { rulesMarkdown, rulesSarif, rulesText } from '../renderer/rules.js';
import { generateHtml } from '../renderer/html.js';
import { collectCode } from '../scanner/source-code.js';
import { generateSvg } from '../renderer/svg.js';
import { architectureReport, dependencyReport, diffReport, flowReport, healthReport, textSummary } from '../renderer/markdown.js';
import { ALL_FORMATS, prepareOutputDir, renderFormat, writeExports, type ExportFormat, type ExportResult } from '../renderer/exporter.js';
import { realpathSafe } from '../utils/paths.js';
import { shortHash } from '../utils/hash.js';
import type { ArchitectureGraph, SnapshotSlim } from '../graph/types.js';

export * from '../graph/types.js';
export type { ScanOptions } from '../scanner/index.js';
export type { SnapshotDiff } from '../history/snapshots.js';
export type { ChangeImpact, ChangePlan } from '../graph/query.js';
export type { Explanation, ExplainPoint, ExplainRef } from '../graph/explain.js';
export type { GuideArea, GuideChapter, GuideStop, ProjectGuide } from '../graph/guide.js';
export type { ChangeKind, PlanRequest, PlanResult, PlanStep } from '../graph/plan.js';
export type { ImpactFile, ImpactItem, ImpactOptions, ImpactPage, ImpactResult, ImpactStep, ImpactTest } from '../graph/impact.js';
export type { FoundRoute, Question, QuestionKind, RouteStep } from '../graph/ask.js';
export type { ChangeReview } from '../graph/review.js';
export type { CodeOptions, ProjectCode } from '../scanner/source-code.js';
export type { WatchOptions } from '../scanner/watch.js';
export type { ChangedFile, DiffFile, DiffImpact } from '../graph/diff-impact.js';
export type { QueryResult } from '../graph/query-language.js';
export type { AccessRule, ArchitectureRule, CheckOptions, CycleRule, DependencyRule, ForbidRule, HealthRule } from '../graph/rules.js';
export type { ExportFormat, ExportResult } from '../renderer/exporter.js';
export {
  scanProject, TOOL_VERSION, collectCode, generateHtml, generateSvg, architectureReport, dependencyReport, healthReport, flowReport, diffReport, textSummary,
  searchGraph, traceDependencyPath, changeImpact, hierarchy, moduleHealth, resolveNodeRef, pruneGraph, diffSnapshots, makeSnapshot, writeExports, renderFormat, ALL_FORMATS,
  queryGraph, isQuery, diffImpact, parseDiff, checkRules, parseRules, readRules, rulesText, rulesMarkdown, rulesSarif, RULES_FILE,
  reviewChange, reviewMarkdown, watchProject, projectFingerprint,
  explainNode, guideProject, planChange, planFor, readQuestion, routeBetween, explainText, guideText, planText,
};

export interface ReporaOptions {
  /** Where HTML/JSON/reports are written. Default: ./repora-output */
  outputDir?: string;
  /** Scan history location. Default: <outputDir>/.repora-history. false disables history. */
  historyDir?: string | false;
  /** Incremental parse cache. Default: <outputDir>/.repora-cache. false disables caching. */
  cacheDir?: string | false;
  /** Restrict outputs to these roots (used by the MCP server). */
  approvedOutputRoots?: string[];
}

export function defaultDirs(outputDir?: string) {
  const out = path.resolve(outputDir ?? path.join(process.cwd(), 'repora-output'));
  return { outputDir: out, historyDir: path.join(out, '.repora-history'), cacheDir: path.join(out, '.repora-cache') };
}

/** Finds the history key for a project root (keys end with a hash of the resolved root path). */
export function historyKeyFor(historyDir: string, projectPath: string): string | null {
  if (!fs.existsSync(historyDir)) return null;
  const suffix = '-' + shortHash(path.resolve(realpathSafe(path.resolve(projectPath))).toLowerCase(), 8);
  const hit = fs.readdirSync(historyDir).find((d) => d.endsWith(suffix));
  return hit ?? null;
}

export interface CompareOptions { historyDir: string; baseId?: string; targetId?: string }
export interface CompareResult { diff: SnapshotDiff; snapshots: { id: string; createdAt: string; score: number; files: number }[]; markdown: string }

/** Compares two recorded scans of a project (defaults: previous vs latest). */
export function compareProjectScans(projectPath: string, opts: CompareOptions): CompareResult {
  const key = historyKeyFor(opts.historyDir, projectPath);
  if (!key) throw new Error(`No scan history found for ${projectPath} in ${opts.historyDir}. Run a scan first (history is recorded automatically).`);
  const store = new SnapshotStore(opts.historyDir);
  const list = store.list(key);
  if (list.length < 1) throw new Error('No snapshots recorded yet.');
  const targetId = opts.targetId ?? list[list.length - 1].id;
  const baseId = opts.baseId ?? (list.length > 1 ? list[list.length - 2].id : list[0].id);
  const a = store.load(key, baseId), b = store.load(key, targetId);
  if (!a) throw new Error(`Snapshot not found: ${baseId}`);
  if (!b) throw new Error(`Snapshot not found: ${targetId}`);
  const diff = diffSnapshots(a, b);
  return { diff, snapshots: list, markdown: diffReport(diff, key.replace(/-[0-9a-f]{8}$/, '')) };
}
export function compareGraphs(a: ArchitectureGraph, b: ArchitectureGraph): SnapshotDiff { return diffSnapshots(makeSnapshot(a), makeSnapshot(b)); }
export function compareSnapshots(a: SnapshotSlim, b: SnapshotSlim): SnapshotDiff { return diffSnapshots(a, b); }

/** Convenience facade bundling scan → analyse → export. */
export class Repora {
  readonly outputDir: string;
  readonly historyDir: string | false;
  readonly cacheDir: string | false;
  private approved?: string[];

  constructor(opts: ReporaOptions = {}) {
    const d = defaultDirs(opts.outputDir);
    this.outputDir = d.outputDir;
    this.historyDir = opts.historyDir === undefined ? d.historyDir : opts.historyDir;
    this.cacheDir = opts.cacheDir === undefined ? d.cacheDir : opts.cacheDir;
    this.approved = opts.approvedOutputRoots;
  }

  scan(projectPath: string, options: Omit<ScanOptions, 'projectPath'> = {}): Promise<ArchitectureGraph> {
    return scanProject({ historyDir: this.historyDir, cacheDir: this.cacheDir, ...options, projectPath });
  }

  export(graph: ArchitectureGraph, formats: ExportFormat[] = ['html', 'json'], baseName?: string): ExportResult {
    return writeExports(graph, { outputDir: this.outputDir, formats, baseName, approvedRoots: this.approved });
  }

  /** Scan and write the standalone HTML universe; returns the graph and generated file paths. */
  async visualize(projectPath: string, options: Omit<ScanOptions, 'projectPath'> & { formats?: ExportFormat[] } = {}) {
    const graph = await this.scan(projectPath, options);
    const result = this.export(graph, options.formats ?? ['html', 'json']);
    return { graph, ...result, html: result.files.find((f) => f.format === 'html')?.path };
  }

  /** Scans now and after every change of the files, until `close` is called. */
  watch(projectPath: string, options: Omit<WatchOptions, 'projectPath'>): ReturnType<typeof watchProject> {
    return watchProject({ historyDir: this.historyDir, cacheDir: this.cacheDir, ...options, projectPath });
  }
  compare(projectPath: string, baseId?: string, targetId?: string): CompareResult {
    if (!this.historyDir) throw new Error('History is disabled for this instance');
    return compareProjectScans(projectPath, { historyDir: this.historyDir, baseId, targetId });
  }

  search = searchGraph;
  trace = traceDependencyPath;
  impact = changeImpact;
  diffImpact = diffImpact;
  review = reviewChange;
  query = queryGraph;
  check = checkRules;
  explain = explainNode;
  guide = guideProject;
  plan = planFor;
  health = moduleHealth;
  hierarchy = hierarchy;
  html = generateHtml;
  svg = generateSvg;
  ensureOutputDir(): string { return prepareOutputDir(this.outputDir, this.approved); }
}

export default Repora;
