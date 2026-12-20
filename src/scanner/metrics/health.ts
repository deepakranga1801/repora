import { buildAdjacency, cycleInComponent, stronglyConnected } from '../../graph/algorithms.js';
import { DEP_TYPES, fileId, type BuildContext } from '../../graph/builder.js';
import type { CategoryScore, GraphEdge, GraphNode, HealthReport, Issue, NodeHealth, Severity } from '../../graph/types.js';
import type { ParsedFile } from '../ir.js';
import type { ResolveResult } from '../dependencies/resolver.js';
import type { FileClass } from '../analyzers/classify.js';

const SOURCE_LANGS = new Set(['typescript', 'javascript', 'vue', 'svelte', 'python', 'php', 'java', 'kotlin', 'go', 'ruby', 'csharp', 'dart', 'rust', 'c', 'cpp']);
const AST_LANGS = new Set(['typescript', 'javascript', 'vue', 'svelte']);
const NON_LOGIC_ROLES = new Set(['test', 'config', 'infra', 'style', 'types', 'migration', 'view']);
const LAYER_RANK: Record<string, number> = { entry: 7, page: 6, layout: 6, view: 6, component: 5, hook: 5, store: 5, 'api-route': 4, controller: 4, middleware: 4, job: 3, service: 3, repository: 2, model: 1, schema: 1, migration: 1 };
const FUNC_KINDS = new Set(['function', 'method', 'component', 'hook', 'route', 'middleware', 'job']);
const SEV_PENALTY: Record<Severity, number> = { critical: 30, high: 15, medium: 7, low: 3, info: 0 };
const SEV_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
/** Roles found by framework conventions (routing, DI, ORM), so a fan-in of 0 does not make them dead code. */
const FRAMEWORK_ROLES = new Set(['page', 'layout', 'api-route', 'controller', 'job', 'model', 'migration', 'middleware', 'config']);
/** Languages whose classes are loaded by name (autoloading, reflection, DI containers). */
const NAME_LOADED_LANGS = new Set(['php', 'java', 'csharp', 'ruby', 'kotlin']);
/** C and C++ sources: the build lists them, and other files use their functions by name without importing the file. */
const LINKED_BY_BUILD = /\.(c|cc|cpp|cxx|c\+\+)$/i;
const SERVER_ONLY_ROLES = new Set(['repository', 'model', 'controller', 'api-route', 'migration']);

export interface HealthInput {
  ctx: BuildContext;
  resolved: ResolveResult;
  coverage?: HealthReport['coverage'];
}

/** Collects findings, ignoring duplicates (same rule, node and line). */
class IssueLog {
  readonly list: Issue[] = [];
  private readonly seen = new Set<string>();
  add(i: Omit<Issue, 'id'>): void {
    const id = `${i.rule}:${i.nodeId}:${i.line ?? 0}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.list.push({ ...i, id });
  }
}

/** Everything the category analyses share. */
interface Scope {
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
  byPath: Map<string, ParsedFile>;
  classes: Map<string, FileClass>;
  resolved: ResolveResult;
  files: ParsedFile[];
  /** source files holding logic (not tests, config, styles, types, migrations, views) */
  srcFiles: ParsedFile[];
  /** functions, methods, components… declared in logic files */
  fns: GraphNode[];
  issues: IssueLog;
  role: (file: string) => string;
  fileNode: (file: string) => GraphNode;
}

const share = (part: number, whole: number) => (whole ? part / whole : 0);

export function analyzeHealth({ ctx, resolved, coverage }: HealthInput): HealthReport {
  const { nodes, edges, byPath, classes } = ctx;
  const files = [...byPath.values()];
  const role = (file: string) => classes.get(file)?.role ?? '';
  const s: Scope = {
    nodes, edges, byPath, classes, resolved, files, issues: new IssueLog(), role,
    srcFiles: files.filter((f) => SOURCE_LANGS.has(f.language) && !NON_LOGIC_ROLES.has(role(f.path))),
    fns: [...nodes.values()].filter((n) => n.kind === 'symbol' && FUNC_KINDS.has(n.type) && !NON_LOGIC_ROLES.has(role(n.path ?? ''))),
    fileNode: (p) => nodes.get(fileId(p))!,
  };

  const complexity = complexityCategory(s);
  const cycles = cycleAnalysis(s);
  const coupling = couplingCategory(s);
  const dup = duplicationAnalysis(s);
  const categories: CategoryScore[] = [
    complexity,
    sizeCategory(s),
    cycles.category,
    coupling,
    testsCategory(s, coverage),
    deadCodeCategory(s),
    boundariesCategory(s, cycles.depEdges),
    securityCategory(s),
    dup.category,
  ];
  structureFindings(s);

  const wsum = categories.reduce((a, c) => a + c.weight, 0);
  const score = Math.round(categories.reduce((a, c) => a + c.score * c.weight, 0) / wsum);
  applyNodeHealth(nodes, s.issues.list);
  nodes.get('project')!.health = { score, complexityScore: complexity.score, couplingScore: coupling.score, level: level(score), issues: [] };

  const issues = s.issues.list.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || b.confidence - a.confidence);
  return {
    score, grade: score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F',
    methodology: 'Weighted average of nine rule-based category scores (weights shown per category). Every issue lists its evidence, severity, confidence and a remediation. Scores reflect static structure only.',
    categories, issues: issues.slice(0, 5000), cycles: cycles.cycles, duplicates: dup.duplicates, coverage,
    disclaimers: [
      'Static analysis cannot prove runtime behaviour, actual performance, security or exploitability.',
      coverage ? 'Test score uses the coverage report found in the repository.' : 'No coverage report was found: the test score measures test presence (imports/naming), not real coverage.',
      'Relationships marked "inferred" were matched by naming, URL patterns or conventions rather than direct static references.',
    ],
  };
}

// ===================================================================== categories

function complexityCategory(s: Scope): CategoryScore {
  let over10 = 0, over20 = 0, cogHigh = 0;
  for (const n of s.fns) {
    const cx = n.metrics.complexity;
    const ast = AST_LANGS.has(n.language ?? '');
    if (cx > 10) {
      over10++;
      s.issues.add({
        rule: 'high-cyclomatic-complexity', title: 'High cyclomatic complexity', category: 'complexity', severity: cx > 35 ? 'high' : cx > 20 ? 'medium' : 'low', confidence: ast ? 0.9 : 0.7,
        nodeId: n.id, path: n.path, line: n.line, message: `${n.name} has cyclomatic complexity ${cx}`, evidence: `${ast ? 'AST' : 'lexical'} count of decision points = ${cx} (threshold 10)`,
        remediation: 'Split into smaller functions, replace nested conditionals with guard clauses or lookup tables, and add targeted tests for each branch.',
      });
    }
    if (cx > 20) over20++;
    if (n.metrics.cognitive > 15) {
      cogHigh++;
      s.issues.add({ rule: 'high-cognitive-complexity', title: 'High cognitive complexity', category: 'complexity', severity: n.metrics.cognitive > 30 ? 'medium' : 'low', confidence: ast ? 0.85 : 0.6, nodeId: n.id, path: n.path, line: n.line, message: `${n.name} has cognitive complexity ${n.metrics.cognitive}`, evidence: `nesting-weighted control-flow increments = ${n.metrics.cognitive} (threshold 15)`, remediation: 'Reduce nesting depth (early returns), extract nested loops/conditions into named helpers.' });
    }
  }
  const total = s.fns.length;
  const score = clamp(100 - (share(over10, total) * 220 + share(over20, total) * 400 + share(cogHigh, total) * 80));
  const lexicalShare = share(s.srcFiles.filter((f) => !AST_LANGS.has(f.language)).length, s.srcFiles.length);
  const confidence = Math.round((0.9 - lexicalShare * 0.25) * 100) / 100;
  return cat('complexity', 'Complexity', score, 15, `Share of functions with cyclomatic complexity >10 (${over10}/${total}) and >20 (${over20}); cognitive complexity >15 (${cogHigh}). Score = 100 − (220·p10 + 400·p20 + 80·pCog). JS/TS uses the TypeScript AST; other languages use lexical decision-point counts.`, [`${over10} functions >10`, `${over20} functions >20`, `${cogHigh} functions cognitive >15`], confidence, 'Refactor the highest-complexity functions first (see issues list).');
}

function sizeCategory(s: Scope): CategoryScore {
  let bigFiles = 0, longFns = 0;
  for (const f of s.srcFiles) {
    if (f.sloc <= 400) continue;
    bigFiles++;
    s.issues.add({ rule: 'large-file', title: 'Large file', category: 'size', severity: f.sloc > 1500 ? 'high' : f.sloc > 800 ? 'medium' : 'low', confidence: 0.95, nodeId: fileId(f.path), path: f.path, message: `${f.path} has ${f.sloc} source lines`, evidence: `SLOC ${f.sloc} (threshold 400; comments/blank lines excluded)`, remediation: 'Split by responsibility (feature or layer) into cohesive modules.' });
  }
  for (const n of s.fns) {
    if (n.metrics.loc <= 80) continue;
    longFns++;
    s.issues.add({ rule: 'long-function', title: 'Excessive function length', category: 'size', severity: n.metrics.loc > 200 ? 'medium' : 'low', confidence: 0.9, nodeId: n.id, path: n.path, line: n.line, message: `${n.name} spans ${n.metrics.loc} lines`, evidence: `lines ${n.line}-${n.endLine} (threshold 80)`, remediation: 'Extract cohesive steps into well-named functions.' });
  }
  const score = clamp(100 - (share(bigFiles, s.srcFiles.length) * 250 + share(longFns, s.fns.length) * 300));
  return cat('size', 'Size', score, 10, `Files over 400 SLOC (${bigFiles}/${s.srcFiles.length}) and functions over 80 lines (${longFns}/${s.fns.length}). Score = 100 − (250·pFiles + 300·pFns).`, [`${bigFiles} large files`, `${longFns} long functions`], 0.95, 'Split large files and functions by responsibility.');
}

/** Runtime file-to-file dependency edges (type-only imports, mounts and ORM model associations excluded). */
function runtimeDependencyEdges(s: Scope): GraphEdge[] {
  // Bidirectional ORM associations (hasMany/belongsTo between model classes) are expected and are
  // not treated as dependency cycles; only real code dependencies are considered.
  const isModelFile = (id: string) => { const r = s.role(s.nodes.get(id)?.path ?? ''); return r === 'model' || r === 'schema'; };
  const isFile = (id: string) => s.nodes.get(id)?.kind === 'file';
  return [...s.edges.values()].filter((e) =>
    DEP_TYPES.has(e.type) && e.type !== 'type-import' && e.type !== 'mounts' && isFile(e.source) && isFile(e.target)
    && !(e.type === 'references' && isModelFile(e.source) && isModelFile(e.target)));
}

function cycleAnalysis(s: Scope): { category: CategoryScore; cycles: HealthReport['cycles']; depEdges: GraphEdge[] } {
  const depEdges = runtimeDependencyEdges(s);
  const { out } = buildAdjacency(s.files.map((f) => fileId(f.path)), depEdges.map((e) => ({ from: e.source, to: e.target })));
  const cycles = stronglyConnected(out).map((c) => ({ nodes: c, path: cycleInComponent(out, c) }));
  let inCycles = 0;
  for (const c of cycles) {
    inCycles += c.nodes.length;
    const names = c.path.map((id) => s.nodes.get(id)?.path ?? id);
    const members = new Set(c.nodes);
    const allConfirmed = depEdges.every((e) => !(members.has(e.source) && members.has(e.target)) || e.certainty === 'confirmed');
    for (const id of c.nodes) {
      s.issues.add({ rule: 'circular-dependency', title: 'Circular dependency', category: 'cycles', severity: c.nodes.length > 5 ? 'high' : 'medium', confidence: allConfirmed ? 0.95 : 0.7, nodeId: id, path: s.nodes.get(id)?.path, message: `Part of a ${c.nodes.length}-file import cycle`, evidence: names.join(' → '), remediation: 'Break the cycle by extracting shared code into a lower-level module, inverting a dependency (interfaces/events), or merging tightly-bound files.' });
    }
  }
  const score = clamp(100 - (cycles.length * 6 + share(inCycles, s.srcFiles.length) * 150));
  const category = cat('cycles', 'Circular dependencies', score, 15, `Tarjan SCC over the runtime import graph (type-only imports excluded): ${cycles.length} cycle(s) covering ${inCycles} files. Score = 100 − (6·cycles + 150·shareOfFilesInCycles).`, cycles.slice(0, 5).map((c) => c.path.map((id) => s.nodes.get(id)?.name).join(' → ')), 0.9, 'Break cycles by extracting shared abstractions or inverting dependencies.');
  return { category, cycles, depEdges };
}

function couplingCategory(s: Scope): CategoryScore {
  let coupled = 0;
  const inbound = new Map<string, number>();
  for (const f of s.srcFiles) {
    const n = s.fileNode(f.path);
    const { fanIn, fanOut } = n.metrics;
    if (fanOut > 15 || fanIn >= 15 && fanOut >= 10) {
      coupled++;
      s.issues.add({ rule: 'high-coupling', title: 'Highly coupled module', category: 'coupling', severity: fanOut > 25 || fanIn + fanOut > 50 ? 'high' : 'medium', confidence: 0.9, nodeId: n.id, path: f.path, message: `${f.path}: fan-in ${fanIn}, fan-out ${fanOut}`, evidence: `distinct internal files importing it = ${fanIn}; distinct internal files it imports = ${fanOut}`, remediation: 'Introduce a facade or split responsibilities; depend on abstractions rather than many concrete modules.' });
    }
    inbound.set(n.parent!, (inbound.get(n.parent!) ?? 0) + fanIn);
  }
  const concentration = dependencyConcentration(s, inbound);
  const avgFanOut = share(s.srcFiles.reduce((a, f) => a + s.fileNode(f.path).metrics.fanOut, 0), s.srcFiles.length);
  const score = clamp(100 - (share(coupled, s.srcFiles.length) * 400 + Math.max(0, avgFanOut - 6) * 5 + Math.max(0, concentration - 0.3) * 60));
  return cat('coupling', 'Coupling', score, 12, `Files with fan-out >15 or (fan-in ≥15 and fan-out ≥10): ${coupled}; average fan-out ${avgFanOut.toFixed(1)}; top module receives ${Math.round(concentration * 100)}% of inbound edges.`, [`${coupled} highly coupled files`, `avg fan-out ${avgFanOut.toFixed(1)}`], 0.85, 'Reduce fan-out through facades and clearer module boundaries.');
}

/** Share of inbound file dependencies that target the single most-depended-on module (flagged above 30%). */
function dependencyConcentration(s: Scope, inbound: Map<string, number>): number {
  const total = [...inbound.values()].reduce((a, b) => a + b, 0);
  const top = [...inbound.entries()].sort((a, b) => b[1] - a[1])[0];
  const concentration = total && top ? top[1] / total : 0;
  if (top && concentration > 0.3 && total > 20) s.issues.add({ rule: 'dependency-concentration', title: 'Dependency concentration', category: 'coupling', severity: 'info', confidence: 0.8, nodeId: top[0], message: `${Math.round(concentration * 100)}% of internal inbound dependencies target ${s.nodes.get(top[0])?.name}`, evidence: `${top[1]} of ${total} inbound file edges`, remediation: 'Verify this module is a stable, well-tested core; consider splitting it if it changes often.' });
  return concentration;
}

function testsCategory(s: Scope, coverage: HealthReport['coverage']): CategoryScore {
  const testFiles = s.files.filter((f) => f.isTest);
  const tested = new Set<string>();
  for (const e of s.edges.values()) if (e.type === 'tests') tested.add(e.target);
  for (const f of s.files) if (f.flags.includes('inline-tests')) tested.add(fileId(f.path)); // Rust keeps unit tests in the file they test
  const testable = s.srcFiles.filter((f) => !['page', 'layout', 'entry', 'component'].includes(s.role(f.path)) || f.symbols.some((x) => x.complexity > 3));
  const untested = testable.filter((f) => !tested.has(fileId(f.path)));
  for (const f of untested) {
    const maxCx = s.fileNode(f.path).metrics.complexity;
    if (maxCx <= 5 && !['service', 'controller', 'api-route', 'repository', 'middleware'].includes(s.role(f.path))) continue;
    s.issues.add({ rule: 'missing-tests', title: 'No test uses this file directly', category: 'tests', severity: maxCx > 15 ? 'medium' : 'low', confidence: 0.6, nodeId: fileId(f.path), path: f.path, message: `No test file imports or is named after ${f.path}`, evidence: `heuristic: no test→source import edge and no naming-convention match (max complexity ${maxCx})`, remediation: 'Add unit tests for this module, prioritising its most complex functions.' });
  }
  const covered = testable.length - untested.length;
  const ratio = testable.length ? covered / testable.length : 1;
  const score = coverage ? clamp(coverage.lines) : clamp(testFiles.length ? 20 + ratio * 80 : 0);
  const methodology = coverage
    ? `Coverage report (${coverage.source}): ${coverage.lines}% of lines covered.`
    : `Heuristic only — NOT coverage: ${covered}/${testable.length} testable source files are imported by, or named after, a test file (${testFiles.length} test files). Score = 20 + 80·ratio (0 when no tests exist).`;
  return cat('tests', 'Test presence', score, 12, methodology, [`${testFiles.length} test files`, `${untested.length} source files without associated tests`], coverage ? 0.95 : 0.55, 'Add tests for untested services, controllers and complex functions.');
}

function deadCodeCategory(s: Scope): CategoryScore {
  const used = new Set<string>();
  const namespaceUsed = new Set<string>();
  for (const [, m] of s.resolved.bindings) for (const [, arr] of m) for (const b of arr) {
    used.add(`${b.file}|${b.name}`);
    if (b.name === '*') namespaceUsed.add(b.file);
  }
  const referenced = new Set<string>();
  for (const e of s.edges.values()) if (e.type !== 'tests') referenced.add(e.target);
  let orphans = 0;
  const exportsSeen = { total: 0, unused: 0 };
  for (const f of s.srcFiles) {
    const c = s.classes.get(f.path)!;
    const discovered = c.isEntry || c.pagePath !== undefined || FRAMEWORK_ROLES.has(c.role) || f.routes.length > 0 || f.flags.includes('entry');
    if (isOrphan(s, f, discovered, referenced)) orphans++;
    if (AST_LANGS.has(f.language) && !discovered && !namespaceUsed.has(f.path)) unusedExports(s, f, used, exportsSeen);
  }
  const score = clamp(100 - (share(orphans, s.srcFiles.length) * 200 + share(exportsSeen.unused, exportsSeen.total) * 80));
  return cat('dead-code', 'Dead code', score, 8, `Orphan files (fan-in 0, not framework-discovered): ${orphans}; JS/TS exports never imported: ${exportsSeen.unused}/${exportsSeen.total}. Dynamic imports, reflection and external consumers are invisible to static analysis.`, [`${orphans} orphan files`, `${exportsSeen.unused} potentially unused exports`], 0.55, 'Verify and remove dead modules/exports.');
}

function isOrphan(s: Scope, f: ParsedFile, discovered: boolean, referenced: Set<string>): boolean {
  const n = s.fileNode(f.path);
  const referencedElsewhere = referenced.has(n.id) || f.symbols.some((x) => referenced.has(`sym:${f.path}#${x.qname}`));
  if (n.metrics.fanIn !== 0 || discovered || referencedElsewhere || NAME_LOADED_LANGS.has(f.language) || LINKED_BY_BUILD.test(f.path)) return false;
  s.issues.add({ rule: 'orphan-file', title: 'Orphan module (potential dead code)', category: 'dead-code', severity: 'low', confidence: 0.6, nodeId: n.id, path: f.path, message: `${f.path} is not imported by any scanned file`, evidence: 'fan-in 0; not an entry point, page, route or framework-discovered file', remediation: 'Confirm it is loaded dynamically or by tooling; otherwise remove it.' });
  return true;
}

function unusedExports(s: Scope, f: ParsedFile, used: Set<string>, counts: { total: number; unused: number }): void {
  for (const ex of f.exports) {
    if (ex.kind === 'reexport' || ex.name === 'default' || ex.name === '*') continue;
    counts.total++;
    if (used.has(`${f.path}|${ex.name}`)) continue;
    counts.unused++;
    const sym = f.symbols.find((x) => x.name === ex.name && !x.parent);
    s.issues.add({ rule: 'unused-export', title: 'Potentially unused export', category: 'dead-code', severity: 'info', confidence: 0.55, nodeId: sym ? `sym:${f.path}#${sym.qname}` : fileId(f.path), path: f.path, line: ex.line, message: `Export "${ex.name}" is not imported by any scanned file`, evidence: 'no static import binding references this export (dynamic or external consumers are not visible)', remediation: 'Remove the export or the symbol if it is truly unused; keep it if it is a public API.' });
  }
}

function boundariesCategory(s: Scope, depEdges: GraphEdge[]): CategoryScore {
  let violations = 0;
  for (const e of depEdges) {
    const a = s.byPath.get(s.nodes.get(e.source)?.path ?? '');
    const b = s.byPath.get(s.nodes.get(e.target)?.path ?? '');
    if (!a || !b || a.isTest) continue;
    if (boundaryViolation(s, e, a, b)) violations++;
  }
  const score = clamp(100 - (share(violations, depEdges.length) * 500 + violations * 1.5));
  return cat('boundaries', 'Architectural boundaries', score, 10, `Imports from a lower layer to a higher layer (ui > api > service > repository > model) and client→server-only imports: ${violations} of ${depEdges.length} dependency edges.`, [`${violations} violations`], 0.7, 'Keep dependencies pointing downward; communicate upward via events/callbacks.');
}

/** Records a client→server-only import or an upward layer dependency for edge a → b. */
function boundaryViolation(s: Scope, e: GraphEdge, a: ParsedFile, b: ParsedFile): boolean {
  const ca = s.classes.get(a.path)!;
  const cb = s.classes.get(b.path)!;
  const clientToServer = ca.side === 'client' && cb.side === 'server' && SERVER_ONLY_ROLES.has(cb.role)
    && !a.flags.includes('use-server') && !b.flags.includes('use-server') && SOURCE_LANGS.has(a.language) && !['php', 'python', 'ruby'].includes(a.language);
  if (clientToServer) {
    s.issues.add({ rule: 'client-imports-server', title: 'Frontend imports server-only code', category: 'boundaries', severity: 'high', confidence: 0.75, nodeId: e.source, path: a.path, message: `${a.path} (client) imports ${b.path} (${cb.role})`, evidence: e.evidence, remediation: 'Call the backend through its API (or a server action) instead of importing server modules into client code.' });
    return true;
  }
  const ra = LAYER_RANK[ca.role];
  const rb = LAYER_RANK[cb.role];
  const upward = ra !== undefined && rb !== undefined && ra < rb && ra >= 1 && ca.role !== 'entry' && cb.role !== 'entry' && !(ca.role === 'middleware' && cb.role === 'controller');
  if (!upward) return false;
  s.issues.add({ rule: 'layer-violation', title: 'Architectural layer violation', category: 'boundaries', severity: rb - ra >= 2 ? 'medium' : 'low', confidence: Math.min(ca.confidence, cb.confidence, 0.8), nodeId: e.source, path: a.path, message: `${ca.role} "${a.path}" depends on higher-layer ${cb.role} "${b.path}"`, evidence: `layer order: ui > api > service > repository > model; ${e.evidence}`, remediation: 'Invert the dependency (pass data/callbacks down, emit events) so lower layers do not depend on upper layers.' });
  return true;
}

function securityCategory(s: Scope): CategoryScore {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of s.files) {
    for (const m of f.security) {
      counts[m.severity]++;
      // attach to the innermost symbol containing the line
      const sym = f.symbols.filter((x) => x.line <= m.line && x.endLine >= m.line).sort((x, y) => (x.endLine - x.line) - (y.endLine - y.line))[0];
      const confidence = m.category === 'secret' ? 0.7 : m.severity === 'info' ? 0.8 : 0.65;
      s.issues.add({ rule: m.rule, title: m.severity === 'info' ? 'Security-sensitive area' : 'Security-sensitive code', category: 'security', severity: m.severity, confidence, nodeId: sym ? `sym:${f.path}#${sym.qname}` : fileId(f.path), path: f.path, line: m.line, message: m.message, evidence: `pattern rule "${m.rule}" at line ${m.line} (${m.category})`, remediation: SECURITY_FIX[m.category] ?? 'Review this code path for safe handling of untrusted input.' });
    }
  }
  const score = clamp(100 - (counts.critical * 25 + counts.high * 10 + counts.medium * 3 + counts.low));
  return cat('security', 'Security hygiene', score, 13, `Pattern-based detection of risky APIs and hardcoded credentials (critical ${counts.critical}, high ${counts.high}, medium ${counts.medium}, low ${counts.low}). Score = 100 − (25·critical + 10·high + 3·medium + low). Static patterns do not prove exploitability or runtime security.`, [`${counts.critical + counts.high} critical/high findings`, `${counts.info} security-sensitive areas (auth/crypto)`], 0.6, 'Review each finding; move secrets to a secret manager/env, parameterise queries, escape output.');
}

function duplicationAnalysis(s: Scope): { category: CategoryScore; duplicates: HealthReport['duplicates'] } {
  const duplicates = duplicatePairs(s.srcFiles);
  const dupFiles = new Set<string>();
  for (const d of duplicates) {
    dupFiles.add(d.a);
    dupFiles.add(d.b);
    s.issues.add({ rule: 'duplicate-code', title: 'Duplicate code candidate', category: 'duplication', severity: d.lines > 25 ? 'medium' : 'low', confidence: 0.7, nodeId: fileId(d.a), path: d.a, line: d.aLine, message: `~${d.lines} similar lines shared with ${d.b}${d.a === d.b ? ' (within file)' : ''}`, evidence: `${d.lines - 5} matching 6-line normalized windows (${d.a}:${d.aLine} ≈ ${d.b}:${d.bLine})`, remediation: 'Extract the shared logic into a reusable function/module.' });
  }
  const score = clamp(100 - share(dupFiles.size, s.srcFiles.length) * 150);
  const category = cat('duplication', 'Duplication', score, 5, `Files sharing ≥2 identical normalized 6-line windows: ${dupFiles.size}/${s.srcFiles.length}.`, duplicates.slice(0, 3).map((d) => `${d.a} ≈ ${d.b}`), 0.7, 'Extract duplicated logic into shared helpers.');
  return { category, duplicates };
}

/** File pairs sharing at least two identical normalized 6-line windows, most similar first. */
function duplicatePairs(srcFiles: ParsedFile[]): HealthReport['duplicates'] {
  const byHash = new Map<number, { file: string; line: number }[]>();
  for (const f of srcFiles) {
    for (const [h, line] of f.fingerprints) {
      const occ = byHash.get(h) ?? [];
      if (occ.length < 6) occ.push({ file: f.path, line });
      byHash.set(h, occ);
    }
  }
  const pairs = new Map<string, { a: string; b: string; windows: number; aLine: number; bLine: number }>();
  for (const occ of byHash.values()) {
    for (let i = 0; i < occ.length; i++) {
      for (let j = i + 1; j < occ.length; j++) {
        const [x, y] = occ[i].file <= occ[j].file ? [occ[i], occ[j]] : [occ[j], occ[i]];
        const k = `${x.file}|${y.file}`;
        const p = pairs.get(k) ?? { a: x.file, b: y.file, windows: 0, aLine: x.line, bLine: y.line };
        p.windows++;
        pairs.set(k, p);
      }
    }
  }
  return [...pairs.values()].filter((p) => p.windows >= 2).sort((a, b) => b.windows - a.windows).slice(0, 100)
    .map((p) => ({ a: p.a, b: p.b, lines: p.windows + 5, aLine: p.aLine, bLine: p.bLine }));
}

/** Informational findings: parse problems and imports that resolve to nothing. */
function structureFindings(s: Scope): void {
  for (const f of s.files) for (const pe of f.parseErrors.slice(0, 1)) s.issues.add({ rule: 'parse-error', title: 'File could not be fully analysed', category: 'structure', severity: 'info', confidence: 1, nodeId: fileId(f.path), path: f.path, message: pe, evidence: 'parser diagnostics', remediation: 'Check the file for syntax errors or unsupported syntax; results for this file may be incomplete.' });
  for (const u of s.resolved.unresolved.slice(0, 300)) s.issues.add({ rule: 'unresolved-import', title: 'Unresolved reference', category: 'structure', severity: 'low', confidence: 0.8, nodeId: fileId(u.from), path: u.from, line: u.line, message: `Cannot resolve "${u.specifier}"`, evidence: 'no matching file in the scanned tree (alias, generated file or missing module)', remediation: 'Fix the import path, add the alias to tsconfig/jsconfig, or include the generated sources in the scan.' });
}

// ===================================================================== node health

const level = (score: number): NodeHealth['level'] => (score >= 75 ? 'good' : score >= 50 ? 'warn' : 'bad');

/** Health of one symbol or file from its complexity, coupling and the penalty of its findings. */
function healthOf(n: GraphNode, own: Issue[]): NodeHealth {
  const cxScore = clamp(100 - Math.max(0, n.metrics.complexity - 5) * 4);
  const cpScore = clamp(100 - Math.max(0, n.metrics.fanIn + n.metrics.fanOut - 10) * 3);
  const penalty = own.reduce((a, i) => a + SEV_PENALTY[i.severity] * i.confidence, 0);
  const s = clamp(Math.min(cxScore, cpScore) - penalty * 0.6);
  return { score: Math.round(s), complexityScore: Math.round(cxScore), couplingScore: Math.round(cpScore), level: level(s), issues: own.map((i) => i.id) };
}

/** Symbols, then files (including their symbols' findings), then LOC-weighted module and domain rollups. */
function applyNodeHealth(nodes: Map<string, GraphNode>, issues: Issue[]): void {
  const byNode = new Map<string, Issue[]>();
  for (const i of issues) pushTo(byNode, i.nodeId, i);
  const childrenOf = new Map<string, GraphNode[]>();
  for (const c of nodes.values()) if (c.parent) pushTo(childrenOf, c.parent, c);
  const withSymbols = (id: string): Issue[] => {
    const out = [...(byNode.get(id) ?? [])];
    for (const c of childrenOf.get(id) ?? []) if (c.kind === 'symbol') out.push(...withSymbols(c.id));
    return out;
  };
  for (const n of nodes.values()) if (n.kind === 'symbol') n.health = healthOf(n, byNode.get(n.id) ?? []);
  for (const n of nodes.values()) {
    if (n.kind !== 'file') continue;
    const own = withSymbols(n.id);
    const worstSym = (childrenOf.get(n.id) ?? []).reduce((a, c) => (c.health ? Math.min(a, c.health.score) : a), 100);
    const h = healthOf(n, own);
    n.health = { ...h, score: Math.min(h.score, worstSym) };
  }
  for (const kind of ['module', 'domain'] as const) {
    for (const n of nodes.values()) if (n.kind === kind) n.health = rollup((childrenOf.get(n.id) ?? []).filter((c) => c.health), byNode.get(n.id) ?? []);
  }
}

function rollup(kids: GraphNode[], own: Issue[]): NodeHealth {
  const loc = kids.reduce((a, c) => a + Math.max(1, c.metrics.loc), 0);
  const avg = loc ? kids.reduce((a, c) => a + c.health!.score * Math.max(1, c.metrics.loc), 0) / loc : 100;
  const worst = kids.reduce((a, c) => Math.min(a, c.health!.score), 100);
  const score = Math.round(avg * 0.75 + worst * 0.25);
  const mean = (f: (h: NodeHealth) => number) => Math.round(kids.reduce((a, c) => a + f(c.health!), 0) / (kids.length || 1));
  return { score, complexityScore: mean((h) => h.complexityScore), couplingScore: mean((h) => h.couplingScore), level: level(score), issues: own.map((i) => i.id) };
}

// ===================================================================== helpers

const SECURITY_FIX: Record<string, string> = {
  secret: 'Remove the credential from source control, rotate it, and load it from environment variables or a secret manager.',
  injection: 'Use parameterised queries / safe APIs and never build code or SQL from untrusted input.',
  xss: 'Escape output or sanitise HTML with a vetted sanitizer before rendering raw markup.',
  crypto: 'Use modern algorithms (bcrypt/argon2 for passwords, SHA-256+ for integrity).',
  config: 'Restore secure defaults (TLS verification, CSRF, restrictive CORS) for production.',
  exec: 'Avoid shells; pass argument arrays and validate inputs against an allow-list.',
  deserialization: 'Never deserialize untrusted data with unsafe loaders; use safe formats (JSON) or safe loaders.',
  auth: 'Authentication/crypto code: ensure it is covered by tests and security review.',
};

function cat(key: CategoryScore['key'], name: string, score: number, weight: number, methodology: string, evidence: string[], confidence: number, remediation: string): CategoryScore {
  const s = Math.round(clamp(score));
  return { key, name, score: s, weight, methodology, evidence, severity: s >= 85 ? 'info' : s >= 70 ? 'low' : s >= 50 ? 'medium' : 'high', confidence, remediation };
}

function pushTo<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const a = m.get(k);
  if (a) a.push(v); else m.set(k, [v]);
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, n));
}
