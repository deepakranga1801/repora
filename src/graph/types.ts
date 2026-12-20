import type { EdgeType } from '../scanner/dependencies/resolver.js';
import type { ArchitectureRule } from './rules.js';
export type { EdgeType };

export type NodeKind = 'project' | 'domain' | 'module' | 'file' | 'symbol' | 'external';
export type Certainty = 'confirmed' | 'inferred';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface NodeMetrics {
  loc: number;
  sloc: number;
  size: number;
  files: number;
  functions: number;
  classes: number;
  complexity: number;
  totalComplexity: number;
  cognitive: number;
  fanIn: number;
  fanOut: number;
  transitive: number;
  children: number;
  exports?: number;
  imports?: number;
}

export interface NodeHealth {
  score: number;
  complexityScore: number;
  couplingScore: number;
  level: 'good' | 'warn' | 'bad';
  issues: string[];
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  name: string;
  type: string;
  parent?: string;
  path?: string;
  line?: number;
  endLine?: number;
  domain?: string;
  workspace?: string;
  language?: string;
  description?: string;
  signature?: string;
  metrics: NodeMetrics;
  health?: NodeHealth;
  tags?: string[];
  meta?: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  certainty: Certainty;
  confidence: number;
  evidence: string;
  count: number;
  line?: number;
}

export interface Issue {
  id: string;
  rule: string;
  title: string;
  category: 'complexity' | 'coupling' | 'cycles' | 'size' | 'tests' | 'dead-code' | 'boundaries' | 'security' | 'duplication' | 'structure';
  severity: Severity;
  confidence: number;
  nodeId: string;
  path?: string;
  line?: number;
  message: string;
  evidence: string;
  remediation: string;
}

export interface CategoryScore {
  key: Issue['category'];
  name: string;
  score: number;
  weight: number;
  methodology: string;
  evidence: string[];
  severity: Severity;
  confidence: number;
  remediation: string;
}

export interface HealthReport {
  score: number;
  grade: string;
  methodology: string;
  categories: CategoryScore[];
  issues: Issue[];
  cycles: { nodes: string[]; path: string[] }[];
  duplicates: { a: string; b: string; lines: number; aLine: number; bLine: number }[];
  coverage?: { source: string; lines: number; statements?: number; functions?: number; branches?: number };
  disclaimers: string[];
}

export type FlowLayer =
  | 'page' | 'section' | 'component' | 'function' | 'api-call' | 'route' | 'middleware' | 'controller' | 'service'
  | 'repository' | 'model' | 'database' | 'external' | 'job' | 'event' | 'queue';

export interface FlowNode {
  id: string;
  label: string;
  layer: FlowLayer;
  nodeId?: string;
  detail?: string;
}

export interface FlowEdge {
  from: string;
  to: string;
  type: string;
  certainty: Certainty;
  evidence: string;
}

export interface Flow {
  id: string;
  kind: 'backend' | 'cross-system' | 'job' | 'event' | 'integration';
  title: string;
  subtitle?: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  certainty: Certainty;
}

export interface TreeNode {
  id: string;
  label: string;
  type: 'website' | 'page' | 'section' | 'component' | 'function' | 'api' | 'route' | 'model' | 'database' | 'external';
  nodeId?: string;
  route?: string;
  certainty?: Certainty;
  children: TreeNode[];
}

export interface Journey {
  id: string;
  title: string;
  steps: { label: string; route?: string; nodeId?: string; evidence?: string }[];
  certainty: Certainty;
}

export interface Integration {
  name: string;
  kind: 'external-api' | 'sdk' | 'webhook' | 'queue' | 'cron' | 'event' | 'database';
  detail: string;
  nodeIds: string[];
}

export interface FlowsResult {
  routes: { id: string; method: string; path: string; nodeId: string; file: string; handler?: string; framework: string; middleware: string[]; confidence: number }[];
  backend: Flow[];
  crossSystem: Flow[];
  website: TreeNode;
  journeys: Journey[];
  integrations: Integration[];
  jobs: Flow[];
  events: Flow[];
}

export interface ProjectSummary {
  name: string;
  description: string;
  version: string;
  root?: string;
  stack: string[];
  languages: { name: string; files: number; loc: number }[];
  frameworks: { name: string; category: string; evidence: string; version?: string }[];
  packageManagers: string[];
  entryPoints: { path: string; evidence: string }[];
  buildConfig: string[];
  envFiles: { path: string; keys: string[] }[];
  databases: { name: string; category: string; evidence: string }[];
  apiFrameworks: string[];
  testFrameworks: string[];
  infrastructure: { name: string; path: string }[];
  workspaces: { name: string; path: string; manifest: string; ecosystem: string }[];
  isMonorepo: boolean;
  boundaries: { client: number; server: number; shared: number; infra: number };
  totals: {
    files: number; loc: number; sloc: number; domains: number; modules: number; functions: number; classes: number;
    routes: number; models: number; externalDependencies: number; declaredDependencies: number; internalEdges: number;
  };
  externals: { name: string; ecosystem: string; files: number }[];
}

export interface ScanSummary {
  startedAt: string;
  durationMs: number;
  filesScanned: number;
  filesParsed: number;
  filesFromCache: number;
  parseErrors: { path: string; message: string }[];
  skippedAssets: number;
  skippedSymlinks: number;
  oversized: number;
  truncated: boolean;
  workers: boolean;
  unresolvedImports: number;
  options: Record<string, unknown>;
}

export interface SnapshotSlim {
  id: string;
  createdAt: string;
  score: number;
  files: Record<string, [string, number, number]>; // hash, loc, maxComplexity
  modules: string[];
  deps: string[];
  symbols: Record<string, [string, number]>; // signature hash, complexity
  cycles: string[];
  totals: { files: number; loc: number; edges: number };
}

export interface RuleViolation {
  /** Stays the same between scans, so that known violations can be accepted. */
  id: string;
  rule: string;
  reason?: string;
  severity: 'error' | 'warning';
  /** The node that breaks the rule. */
  from: string;
  /** The node it must not use. */
  to?: string;
  path?: string;
  line?: number;
  message: string;
  evidence: string;
  certainty: Certainty;
}

/** Result of checking a project against its own architecture rules. */
export interface RulesReport {
  file: string;
  /** No violation with severity "error" is left. */
  passed: boolean;
  errors: number;
  warnings: number;
  /** Violations that were accepted before and are not listed. */
  accepted: number;
  /** `note` says when a rule cannot find anything, such as for a misspelt domain. */
  rules: { name: string; reason?: string; severity: 'error' | 'warning'; violations: number; note?: string }[];
  violations: RuleViolation[];
  /** The rules themselves, so that a planned dependency can be checked against them. */
  definitions?: ArchitectureRule[];
}

export interface ArchitectureGraph {
  schemaVersion: string;
  generatedAt: string;
  tool: { name: string; version: string };
  project: ProjectSummary;
  nodes: GraphNode[];
  edges: GraphEdge[];
  flows: FlowsResult;
  health: HealthReport;
  scan: ScanSummary;
  warnings: string[];
  /** Present when the project has a universe.rules.json. */
  rules?: RulesReport;
  history?: { snapshots: SnapshotSlim[]; currentId: string };
}
