import fs from 'node:fs';
import path from 'node:path';
import { projectFingerprint } from '../scanner/watch.js';
import { scanProject, TOOL_VERSION } from '../scanner/index.js';
import { changeImpact, hierarchy, moduleHealth, planFor, resolveNodeRef, searchGraph, traceDependencyPath } from '../graph/query.js';
import { diffImpact } from '../graph/diff-impact.js';
import { explainNode } from '../graph/explain.js';
import { guideProject } from '../graph/guide.js';
import { CHANGE_KINDS, type ChangeKind } from '../graph/plan.js';
import { queryGraph } from '../graph/query-language.js';
import { checkRules, parseRules, RULES_FILE, type ArchitectureRule } from '../graph/rules.js';
import { readProjectRules } from '../scanner/rules-file.js';
import { ALL_FORMATS, prepareOutputDir, writeExports, type ExportFormat } from '../renderer/exporter.js';
import { generateHtml } from '../renderer/html.js';
import { compareProjectScans } from '../sdk/index.js';
import { assertWithin, assertWithinAny, realpathSafe, safeFileName, SecurityError } from '../utils/paths.js';
import type { ArchitectureGraph, Issue } from '../graph/types.js';
import { DEFAULT_MAX_CHARS, FLOW_SHAPES, fitAnswer, impactAnswer, issuesAnswer, outlineOf, type Answer } from './answers.js';

export interface McpConfig {
  /** Project roots the server may scan (projectPath must be inside one of them). */
  allowedRoots: string[];
  /** Approved output directory; every generated file is written inside it. */
  outputDir: string;
  historyDir: string;
  cacheDir: string;
  log?: (msg: string) => void;
}

const VIEW_MODES = ['neural', 'universe', 'orbital', 'hierarchy', 'flow', 'deps', 'health', 'change'];
const ignoreSchema = { type: 'array', items: { type: 'string' }, description: 'Extra ignore patterns (folder names, globs like **/*.gen.ts or anchored paths like /legacy). Defaults such as node_modules, .git, dist, build are always applied.' };
const projectPathSchema = { type: 'string', description: 'Path of the repository to analyse. Must be inside one of the server\'s allowed roots.' };
const maxFilesSchema = { type: 'integer', minimum: 1, maximum: 200000, description: 'Maximum number of files to scan (default 20000).' };

const maxCharsSchema = { type: 'integer', minimum: 1000, maximum: 1000000, default: DEFAULT_MAX_CHARS, description: 'Longest answer, in characters (four are about one token). Longer lists are cut and counted in "omitted".' };

interface ToolDefinition { name: string; title: string; description: string; inputSchema: { type: string; properties: Record<string, object>; required: string[]; additionalProperties: boolean } }

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'visualize_project_universe',
    title: 'Visualize project universe',
    description: 'Scans a repository (read-only, never executes code) and generates a standalone, offline interactive HTML "universe" of its architecture: domains, modules, files, functions/endpoints, dependency and execution-flow graphs, health scores and scan history. Returns counts, health, warnings and the paths of the HTML and JSON files. To read the architecture yourself, use get_project_architecture instead.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: projectPathSchema,
        maxDepth: { type: 'integer', minimum: 1, maximum: 4, default: 4, description: 'Hierarchy depth to include: 1 domains, 2 modules, 3 files, 4 functions/endpoints.' },
        includeMetrics: { type: 'boolean', default: true, description: 'With includeGraph: include metrics and health data of each node.' },
        outputPath: { type: 'string', description: 'HTML file path or directory for the output. Must be inside the approved output directory. Defaults to the approved output directory.' },
        ignorePatterns: ignoreSchema,
        viewMode: { type: 'string', enum: VIEW_MODES, default: 'neural', description: 'Initial view of the generated HTML.' },
        maxFiles: maxFilesSchema,
        includeGraph: { type: 'boolean', default: false, description: 'Also return the graph JSON, if it fits into "maxChars". It is very large, and the JSON file is always written.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_project_architecture',
    title: 'Get project architecture',
    description: 'Returns discovered architecture: stack, languages, frameworks, entry points, databases, infrastructure, front-end/back-end boundaries, and the outline of domains, modules and files with their size and health.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, maxDepth: { type: 'integer', minimum: 1, maximum: 4, default: 2, description: '1 domains, 2 modules, 3 files, 4 functions.' }, area: { type: 'string', description: 'Only this domain, module or file, one level deeper.' }, ignorePatterns: ignoreSchema, maxFiles: maxFilesSchema }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'search_project_symbols',
    title: 'Search project symbols',
    description: 'Searches files, functions, classes, components, routes, models and domains by name, path or route. Each hit includes its full architectural path (domain › module › file › symbol).',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, query: { type: 'string', minLength: 1 }, kinds: { type: 'array', items: { type: 'string', enum: ['domain', 'module', 'file', 'symbol', 'external'] } }, types: { type: 'array', items: { type: 'string' }, description: 'Symbol/file types, e.g. route, model, component, function, controller.' }, limit: { type: 'integer', minimum: 1, maximum: 500, default: 25 } }, required: ['projectPath', 'query'], additionalProperties: false },
  },
  {
    name: 'trace_dependency_path',
    title: 'Trace dependency path',
    description: 'Finds how one file/symbol reaches another through imports, calls, injections, HTTP calls and route handlers. Every hop includes edge type, certainty (confirmed/inferred) and code evidence.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, from: { type: 'string', description: 'Node id, file path, symbol name or route ("GET /api/users").' }, to: { type: 'string' }, maxPaths: { type: 'integer', minimum: 1, maximum: 20, default: 5 }, edgeTypes: { type: 'array', items: { type: 'string' } } }, required: ['projectPath', 'from', 'to'], additionalProperties: false },
  },
  {
    name: 'analyze_change_impact',
    title: 'Analyze change impact',
    description: 'Answers "what breaks if I change this?". Call it before editing or removing a file, function, class, model, route or package. Returns the affected files and symbols by distance, the routes and pages that reach the change, and the tests to run. Every entry is marked confirmed or inferred and names the code link behind it. After editing, pass the output of "git diff" as `diff` instead of `targets` to check the edits that were made.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, targets: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 50, description: 'What is about to change: file paths, "path#symbol", symbol names, routes ("GET /api/users"), modules or packages. Several targets are analysed as one change. Give either this or diff.' }, diff: { type: 'string', minLength: 1, maxLength: 4000000, description: 'A unified diff whose edits are already in the project, such as the output of "git diff".' }, maxDistance: { type: 'integer', minimum: 1, maximum: 50, description: 'Stop after this many hops (1 = direct users only). Default: no limit.' }, limit: { type: 'integer', minimum: 1, maximum: 2000, default: 25, description: 'Maximum entries per list; "omitted" reports how many were left out.' } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'get_project_guide',
    title: 'Get project guide',
    description: 'A first tour of an unknown project: what it is, its areas and what they rely on, and which files to read in which order with the reason for each. Call it before anything else when you do not know the project. In a big project, call it again with `area` for the part you are going to work on.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, area: { type: 'string', minLength: 1, maxLength: 200, description: 'Name of one area, as the guide of the project lists them. Gives a reading order for that area only.' } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'explain_code',
    title: 'Explain code',
    description: 'Explains files, functions, classes, routes or modules in plain sentences: what each does, what it relies on, who uses it, the data and outside services it touches, its tests, and what to watch out for. "basis" says whether the summary is the author\'s comment or worked out from links in the code.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, targets: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 50, description: 'File paths, "path#symbol", symbol names, routes ("GET /api/users"), modules or domains.' } }, required: ['projectPath', 'targets'], additionalProperties: false },
  },
  {
    name: 'plan_change',
    title: 'Plan change',
    description: 'Predicts the outcome of a change before any code is written: files to create, change or check, existing code to copy from, tests to run, code it can reach, broken architecture rules, new dependency circles, and the risk with its reasons. Call it before implementing a feature. Give "request" in words, or "targets" with "change". To try out a new dependency, give "targets" and "uses". Entries are marked confirmed, inferred or suggested (a file name that follows the pattern of existing ones).',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, request: { type: 'string', minLength: 1, maxLength: 2000, description: 'The change in plain words, such as "add an endpoint to list invoices" or "remove requireAuth".' }, targets: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 50, description: 'The code to change, when it is known: file paths, "path#symbol", symbol names or routes.' }, change: { type: 'string', enum: CHANGE_KINDS, description: 'add: something new; edit: other behaviour, called as before; signature: renamed or called differently; remove; connect: a new dependency on "uses". Default: taken from the request.' }, uses: { type: 'string', minLength: 1, description: 'Code that the targets are going to depend on.' } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'query_code_graph',
    title: 'Query code graph',
    description: 'Finds files, functions, routes, models and packages by their properties and links, which a text search cannot do. Terms next to each other must all hold; combine them with OR, - (not) and parentheses. Text fields: kind (domain, module, file, symbol, external), type (function, method, class, component, route, model, service…), domain, language, tag, name, path, signature, issue, severity, is (exported, async, entry, test, tested, cyclic); * stands for any text and a,b means either. Number fields, compared with > >= < <= = !=: complexity, cognitive, loc, files, functions, fanin, fanout, health, params, issues, tests. Links: uses:X, usedby:X, reaches:X (uses it directly or through others). Shape: sort:complexity, sort:-loc, limit:20. Examples: "type:function complexity>15 tests=0 sort:complexity", "kind:file uses:axios -domain:Integrations", "type:route reaches:User".',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, query: { type: 'string', minLength: 1, maxLength: 2000 }, limit: { type: 'integer', minimum: 1, maximum: 1000, default: 50 } }, required: ['projectPath', 'query'], additionalProperties: false },
  },
  {
    name: 'check_architecture_rules',
    title: 'Check architecture rules',
    description: `Checks the project against its architecture rules and returns every violation with file, line, evidence and certainty. Call it after editing code in a project that has a ${RULES_FILE}. Pass "rules" to try out rules without saving them.`,
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, rules: { type: 'array', maxItems: 200, items: { type: 'object' }, description: 'Rules to check instead of those in the project. Each has a "name", optionally "reason", "severity" ("error" or "warning") and "tests" (also apply to test files), and one of: {"from": query, "mustNotUse": query, "indirect"?: true}, {"target": query, "onlyUsedBy": query}, {"forbid": query}, {"noCycles": true}, {"minHealth": 0-100}. Queries are those of query_code_graph.' }, limit: { type: 'integer', minimum: 1, maximum: 5000, default: 50 } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'analyze_module_health',
    title: 'Analyze module health',
    description: 'Health analysis for the whole project or one domain/module/file: scores with methodology, findings with evidence, severity, confidence and remediation, most complex functions and coupling. Static analysis only — not runtime security, performance or real coverage.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, module: { type: 'string', description: 'Domain, module, file or symbol reference. Omit for the whole project.' }, limit: { type: 'integer', minimum: 1, maximum: 5000, default: 25, description: 'Maximum findings, worst first. "byRule" always counts all.' }, ignorePatterns: ignoreSchema }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'get_application_flow',
    title: 'Get application flow',
    description: 'Returns discovered execution flows: HTTP routes, backend chains (route → middleware → controller → service → repository → model → database), cross-system UI → API → DB flows, website map, user journeys, jobs, events and integrations. Inferred steps are marked.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, kind: { type: 'string', enum: ['all', 'routes', 'backend', 'cross-system', 'website', 'journeys', 'jobs', 'events', 'integrations'], default: 'all', description: '"all" gives the number of each kind and a few examples.' }, filter: { type: 'string', description: 'Case-insensitive substring filter on flow titles / route paths.' }, limit: { type: 'integer', minimum: 1, maximum: 1000, default: 25 } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'compare_project_scans',
    title: 'Compare project scans',
    description: 'Compares two recorded scans (default: previous vs latest): added/removed/modified files and modules, dependency changes, function changes, complexity deltas and new or resolved cycles.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, baseId: { type: 'string', pattern: '^[\\w-]+$' }, targetId: { type: 'string', pattern: '^[\\w-]+$' }, rescan: { type: 'boolean', default: false, description: 'Run a fresh scan first so the latest snapshot reflects the current code.' } }, required: ['projectPath'], additionalProperties: false },
  },
  {
    name: 'export_architecture_report',
    title: 'Export architecture report',
    description: 'Writes exports into the approved output directory: standalone HTML, JSON graph, SVG, and Markdown architecture / dependency / health / flow reports.',
    inputSchema: { type: 'object', properties: { projectPath: projectPathSchema, formats: { type: 'array', items: { type: 'string', enum: ALL_FORMATS }, default: ['architecture-md', 'health-md', 'json'] }, outputPath: { type: 'string', description: 'Directory inside the approved output directory.' }, ignorePatterns: ignoreSchema, maxFiles: maxFilesSchema }, required: ['projectPath'], additionalProperties: false },
  },
];

/** MCP tool definitions with JSON Schemas (draft 2020-12 compatible). */
export const TOOL_DEFINITIONS = DEFINITIONS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, maxChars: maxCharsSchema } } }));

/** How to get what did not fit into an answer, per tool. */
const NARROWER: Record<string, string> = {
  get_project_architecture: 'use "area" for one domain', search_project_symbols: 'use a more exact query, "kinds" or "types"',
  analyze_change_impact: 'name a function instead of a file, or use "maxDistance"', query_code_graph: 'add terms to the query',
  analyze_module_health: 'use "module" for one part of the project', get_application_flow: 'use "kind" and "filter"',
  get_project_guide: 'use "area" for one area', explain_code: 'ask for fewer targets', visualize_project_universe: 'read the file at "jsonPath"',
};

export class ToolError extends Error {}

type Args = Record<string, unknown>;
const str = (a: Args, k: string, required = false): string | undefined => {
  const v = a[k];
  if (v == null) { if (required) throw new ToolError(`Missing required argument "${k}"`); return undefined; }
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`Argument "${k}" must be a non-empty string`);
  if (v.length > 4096) throw new ToolError(`Argument "${k}" is too long`);
  return v;
};
const int = (a: Args, k: string, min: number, max: number, d?: number): number | undefined => {
  const v = a[k];
  if (v == null) return d;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ToolError(`Argument "${k}" must be an integer between ${min} and ${max}`);
  return v;
};
const strArr = (a: Args, k: string): string[] | undefined => {
  const v = a[k];
  if (v == null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string') || v.length > 200) throw new ToolError(`Argument "${k}" must be an array of strings`);
  return v as string[];
};
const bool = (a: Args, k: string, d: boolean): boolean => { const v = a[k]; if (v == null) return d; if (typeof v !== 'boolean') throw new ToolError(`Argument "${k}" must be a boolean`); return v; };

/** The optional list of code references in "targets". */
function refList(a: Args): string[] {
  const targets = strArr(a, 'targets') ?? [];
  if (targets.length > 50 || targets.some((t) => !t.trim() || t.length > 4096)) throw new ToolError('Argument "targets" must list 1 to 50 non-empty references');
  return targets;
}

/** What get_application_flow can return: the name of its `kind`, and the field with the result. */
const FLOW_KINDS: [string, keyof ArchitectureGraph['flows']][] = [
  ['routes', 'routes'], ['backend', 'backend'], ['cross-system', 'crossSystem'], ['website', 'website'],
  ['journeys', 'journeys'], ['jobs', 'jobs'], ['events', 'events'], ['integrations', 'integrations'],
];

/** Stateful tool runner (holds a small scan cache). */
export class ToolRunner {
  private cache = new Map<string, { state: string; graph: Promise<ArchitectureGraph> }>();
  constructor(private cfg: McpConfig) {
    if (!cfg.allowedRoots.length) throw new Error('At least one allowed root is required');
  }

  private resolveProject(p: string): string {
    const abs = realpathSafe(path.resolve(p));
    assertWithinAny(this.cfg.allowedRoots.map((r) => realpathSafe(path.resolve(r))), abs, 'projectPath');
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new ToolError(`projectPath is not a directory: ${p}`);
    return abs;
  }
  private resolveOutput(p: string | undefined): string {
    const base = prepareOutputDir(this.cfg.outputDir);
    if (!p) return base;
    return assertWithin(base, path.resolve(base, p), 'outputPath');
  }

  /** The graph of the project as it is now: an earlier scan is used again only if no file has changed since. */
  private graphFor(projectPath: string, opts: { ignorePatterns?: string[]; maxFiles?: number; maxDepth?: number; record?: boolean } = {}): Promise<ArchitectureGraph> {
    const root = this.resolveProject(projectPath);
    const scan = { projectPath: root, ignorePatterns: opts.ignorePatterns, maxFiles: opts.maxFiles, maxDepth: opts.maxDepth, followSymlinks: false };
    const key = JSON.stringify([root, opts.ignorePatterns ?? [], opts.maxFiles ?? null, opts.maxDepth ?? 4]);
    const state = projectFingerprint(scan), known = this.cache.get(key);
    if (known && !opts.record && known.state === state) return known.graph;
    this.cfg.log?.(`scanning ${root}`);
    // the first scan of a session is recorded, and those asked for; not one for every edit in between
    const graph = scanProject({ ...scan, historyDir: this.cfg.historyDir, cacheDir: this.cfg.cacheDir, recordHistory: opts.record || !known });
    this.cache.delete(key);
    this.cache.set(key, { state, graph });
    if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
    graph.catch(() => { if (this.cache.get(key)?.graph === graph) this.cache.delete(key); });
    return graph;
  }

  private readonly tools = new Map<string, (args: Args) => Promise<Record<string, unknown>>>([
    ['visualize_project_universe', (a) => this.visualize(a)],
    ['get_project_architecture', (a) => this.architecture(a)],
    ['search_project_symbols', (a) => this.search(a)],
    ['trace_dependency_path', (a) => this.trace(a)],
    ['analyze_change_impact', (a) => this.impact(a)],
    ['get_project_guide', (a) => this.guide(a)],
    ['explain_code', (a) => this.explain(a)],
    ['plan_change', (a) => this.plan(a)],
    ['query_code_graph', (a) => this.query(a)],
    ['check_architecture_rules', (a) => this.checkRules(a)],
    ['analyze_module_health', (a) => this.health(a)],
    ['get_application_flow', (a) => this.flows(a)],
    ['compare_project_scans', (a) => this.compare(a)],
    ['export_architecture_report', (a) => this.export(a)],
  ]);

  async call(name: string, args: Args = {}): Promise<Record<string, unknown>> {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new ToolError('Arguments must be an object');
    const tool = this.tools.get(name);
    if (!tool) throw new ToolError(`Unknown tool: ${name}`);
    const maxChars = int(args, 'maxChars', 1000, 1_000_000, DEFAULT_MAX_CHARS)!;
    return fitAnswer(await tool(args), maxChars, NARROWER[name]);
  }

  private async architecture(args: Args): Promise<Answer> {
    const g = await this.graphFor(str(args, 'projectPath', true)!, { ignorePatterns: strArr(args, 'ignorePatterns'), maxFiles: int(args, 'maxFiles', 1, 200000) });
    const area = str(args, 'area'), start = area === undefined ? undefined : resolveNodeRef(g, area);
    if (start === null) throw new ToolError(`Nothing in the project matches "${area}"`);
    const outline = outlineOf(hierarchy(g, int(args, 'maxDepth', 1, 4, start ? 1 : 2), 150, start));
    if (start) return { project: g.project.name, outline };
    const { externals, envFiles, ...project } = g.project;
    return {
      tool: { name: 'repora', version: TOOL_VERSION },
      project: { ...project, envFiles: envFiles.map((f) => ({ path: f.path, keys: f.keys.length })), mostUsedPackages: externals.slice(0, 15).map((x) => `${x.name} (${x.files})`) },
      health: { score: g.health.score, grade: g.health.grade }, outline, scan: summarizeScan(g), warnings: g.warnings,
    };
  }

  private async search(args: Args): Promise<Record<string, unknown>> {
    const g = await this.graphFor(str(args, 'projectPath', true)!);
    const hits = searchGraph(g, str(args, 'query', true)!, { kinds: strArr(args, 'kinds'), types: strArr(args, 'types'), limit: int(args, 'limit', 1, 500, 25) });
    return { query: args.query, count: hits.length, hits: hits.map(({ id: _id, ...h }) => h) };
  }

  private async trace(args: Args): Promise<Record<string, unknown>> {
    const g = await this.graphFor(str(args, 'projectPath', true)!);
    return { ...traceDependencyPath(g, str(args, 'from', true)!, str(args, 'to', true)!, { maxPaths: int(args, 'maxPaths', 1, 20, 5), edgeTypes: strArr(args, 'edgeTypes') }) };
  }

  private async health(args: Args): Promise<Record<string, unknown>> {
    const g = await this.graphFor(str(args, 'projectPath', true)!, { ignorePatterns: strArr(args, 'ignorePatterns') });
    const ref = str(args, 'module'), limit = int(args, 'limit', 1, 5000, 25)!, H = g.health;
    if (ref) {
      const part = moduleHealth(g, ref) as Answer & { issues?: Issue[] };
      if (part.error) throw new ToolError(String(part.error));
      const { issues, recommendations: _advice, ...rest } = part;
      return { ...rest, ...issuesAnswer(issues ?? [], limit) };
    }
    return {
      score: H.score, grade: H.grade, methodology: H.methodology,
      categories: H.categories.map(({ name, score, weight, severity, evidence }) => ({ name, score, weight, severity, evidence })),
      ...issuesAnswer(H.issues, limit),
      cycles: H.cycles.slice(0, 10).map((c) => c.path), duplicates: H.duplicates.slice(0, 10), coverage: H.coverage, disclaimers: H.disclaimers,
    };
  }

  private async flows(args: Args): Promise<Record<string, unknown>> {
    const g = await this.graphFor(str(args, 'projectPath', true)!);
    const kind = str(args, 'kind') ?? 'all';
    const filter = (str(args, 'filter') ?? '').toLowerCase();
    const limit = int(args, 'limit', 1, 1000, kind === 'all' ? 5 : 25)!;
    const matches = (x: { title?: string; path?: string; name?: string }): boolean => !filter || (x.title ?? x.path ?? x.name ?? '').toLowerCase().includes(filter);
    const out: Answer = { project: g.project.name }, counts: Record<string, number> = {};
    for (const [name, key] of FLOW_KINDS) {
      if (kind !== 'all' && kind !== name) continue;
      const found = g.flows[key], shape = FLOW_SHAPES[key] as (x: unknown) => unknown;
      if (!Array.isArray(found)) { out[key] = shape(found); continue; }
      const wanted = (found as object[]).filter(matches);
      counts[key] = wanted.length;
      out[key] = wanted.slice(0, limit).map(shape);
    }
    return { ...out, found: counts, note: 'Worked out from the code without running it. "→" is a confirmed link, "⇢" one inferred from conventions.' };
  }

  private async compare(args: Args): Promise<Record<string, unknown>> {
    const p = str(args, 'projectPath', true)!;
    if (bool(args, 'rescan', false)) await this.graphFor(p, { record: true });
    const r = compareProjectScans(this.resolveProject(p), { historyDir: this.cfg.historyDir, baseId: str(args, 'baseId'), targetId: str(args, 'targetId') });
    return { diff: r.diff, snapshots: r.snapshots.slice(-10), snapshotCount: r.snapshots.length };
  }

  private async export(args: Args): Promise<Record<string, unknown>> {
    const g = await this.graphFor(str(args, 'projectPath', true)!, { ignorePatterns: strArr(args, 'ignorePatterns'), maxFiles: int(args, 'maxFiles', 1, 200000) });
    const formats = (strArr(args, 'formats') ?? ['architecture-md', 'health-md', 'json']) as ExportFormat[];
    for (const f of formats) if (!ALL_FORMATS.includes(f)) throw new ToolError(`Unknown format "${f}"`);
    const res = writeExports(g, { outputDir: this.resolveOutput(str(args, 'outputPath')), formats, approvedRoots: [this.cfg.outputDir] });
    return { outputDir: res.outputDir, files: res.files };
  }

  private async guide(args: Args): Promise<Record<string, unknown>> {
    return { ...guideProject(await this.graphFor(str(args, 'projectPath', true)!), str(args, 'area')) };
  }

  private async explain(args: Args): Promise<Record<string, unknown>> {
    const targets = refList(args), g = await this.graphFor(str(args, 'projectPath', true)!);
    if (!targets.length) throw new ToolError('Argument "targets" must list 1 to 50 non-empty references');
    const found = targets.map((ref) => ({ ref, x: explainNode(g, resolveNodeRef(g, ref) ?? '') }));
    return { explanations: found.flatMap(({ ref, x }) => (x ? [{ ref, ...x, points: x.points.map((p) => ({ ...p, refs: p.refs.slice(0, 25) })) }] : [])), unresolved: found.filter(({ x }) => !x).map(({ ref }) => ref) };
  }

  private async plan(args: Args): Promise<Record<string, unknown>> {
    const request = str(args, 'request'), change = str(args, 'change'), targets = refList(args);
    if (!request && !targets.length) throw new ToolError('Give a "request" in words, or "targets"');
    if (change && !CHANGE_KINDS.includes(change as ChangeKind)) throw new ToolError(`change must be one of ${CHANGE_KINDS.join(', ')}`);
    const r = planFor(await this.graphFor(str(args, 'projectPath', true)!), { text: request, targets, change: change as ChangeKind | undefined, uses: str(args, 'uses') });
    if (r.unresolved.length) throw new ToolError(`Nothing in the project matches ${r.unresolved.map((x) => `"${x}"`).join(', ')}. Use search_project_symbols to find the right name.`);
    return { ...r, totals: { steps: r.steps.length, tests: r.tests.length, files: r.reach.files.length } };
  }

  private async query(args: Args): Promise<Record<string, unknown>> {
    const q = str(args, 'query', true)!, limit = int(args, 'limit', 1, 1000, 50)!;
    const r = queryGraph(await this.graphFor(str(args, 'projectPath', true)!), q, limit);
    if (r.error) throw new ToolError(r.error);
    const nodes = r.nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, type: n.type, path: n.path, line: n.line, domain: n.domain, signature: n.signature, loc: n.metrics.loc, complexity: n.metrics.complexity, fanIn: n.metrics.fanIn, fanOut: n.metrics.fanOut, health: n.health?.score }));
    return { query: r.query, total: r.total, shown: nodes.length, nodes: nodes.map(({ id: _id, ...n }) => n) };
  }

  private async checkRules(args: Args): Promise<Record<string, unknown>> {
    const projectPath = str(args, 'projectPath', true)!, root = this.resolveProject(projectPath);
    const limit = int(args, 'limit', 1, 5000, 50)!;
    try {
      const rules: ArchitectureRule[] | undefined = args.rules == null ? readProjectRules(root) : parseRules(args.rules);
      if (!rules) throw new Error(`The project has no ${RULES_FILE}. Pass "rules" to check rules without one.`);
      return { ...checkRules(await this.graphFor(projectPath), rules, { limit }) };
    } catch (e) {
      throw e instanceof SecurityError ? e : new ToolError((e as Error).message);
    }
  }

  private async impactOfDiff(args: Args, limit: number, maxDistance: number | undefined): Promise<Record<string, unknown>> {
    const { diff } = args;
    if (args.targets != null) throw new ToolError('Give either "targets" or "diff", not both');
    if (typeof diff !== 'string' || !diff.trim() || diff.length > 4_000_000) throw new ToolError('Argument "diff" must be a unified diff of at most 4,000,000 characters');
    const r = diffImpact(await this.graphFor(str(args, 'projectPath', true)!), diff, { maxDistance });
    if (!r.changed.length && !r.notInProject.length) throw new ToolError('Argument "diff" contains no changed files; pass the output of "git diff"');
    return impactAnswer(r, limit);
  }

  private async impact(args: Args): Promise<Record<string, unknown>> {
    if (args.diff != null) return this.impactOfDiff(args, int(args, 'limit', 1, 2000, 25)!, int(args, 'maxDistance', 1, 50));
    const targets = strArr(args, 'targets') ?? [];
    if (!targets.length || targets.length > 50 || targets.some((t) => !t.trim() || t.length > 4096)) throw new ToolError('Argument "targets" must list 1 to 50 non-empty references');
    const maxDistance = int(args, 'maxDistance', 1, 50);
    const limit = int(args, 'limit', 1, 2000, 25)!;
    const r = changeImpact(await this.graphFor(str(args, 'projectPath', true)!), targets, { maxDistance });
    if (!r.targets.length) throw new ToolError(`Nothing in the project matches ${targets.map((t) => `"${t}"`).join(', ')}. Use search_project_symbols to find the right name.`);
    return impactAnswer(r, limit);
  }

  private async visualize(args: Args): Promise<Record<string, unknown>> {
    const maxDepth = int(args, 'maxDepth', 1, 4, 4)!;
    const viewMode = str(args, 'viewMode') ?? 'neural';
    if (!VIEW_MODES.includes(viewMode)) throw new ToolError(`viewMode must be one of ${VIEW_MODES.join(', ')}`);
    const g = await this.graphFor(str(args, 'projectPath', true)!, { ignorePatterns: strArr(args, 'ignorePatterns'), maxFiles: int(args, 'maxFiles', 1, 200000), maxDepth, record: true });
    const out = str(args, 'outputPath');
    let htmlPath: string;
    const base = safeFileName(g.project.name);
    if (out && /\.html?$/i.test(out)) {
      htmlPath = this.resolveOutput(out);
      prepareOutputDir(path.dirname(htmlPath), [this.cfg.outputDir]);
    } else htmlPath = path.join(prepareOutputDir(this.resolveOutput(out), [this.cfg.outputDir]), `${base}.repora.html`);
    assertWithin(this.cfg.outputDir, htmlPath, 'outputPath');
    if (fs.existsSync(htmlPath) && fs.lstatSync(htmlPath).isSymbolicLink()) throw new SecurityError('Refusing to overwrite a symbolic link');
    fs.writeFileSync(htmlPath, generateHtml(g, { view: viewMode }), 'utf8');
    const jsonPath = path.join(path.dirname(htmlPath), `${base}.repora.json`);
    fs.writeFileSync(assertWithin(this.cfg.outputDir, jsonPath, 'outputPath'), JSON.stringify(g), 'utf8');
    const graph = bool(args, 'includeGraph', false) ? JSON.stringify(bool(args, 'includeMetrics', true) ? g : stripMetrics(g)) : undefined;
    const fits = graph !== undefined && graph.length + 2000 <= int(args, 'maxChars', 1000, 1_000_000, DEFAULT_MAX_CHARS)!;
    return {
      project: { name: g.project.name, description: g.project.description, version: g.project.version, stack: g.project.stack, languages: g.project.languages, frameworks: g.project.frameworks.map((f) => f.name), totals: g.project.totals, isMonorepo: g.project.isMonorepo },
      nodeCount: g.nodes.length,
      edgeCount: g.edges.length,
      health: { score: g.health.score, grade: g.health.grade, findings: g.health.issues.length },
      scanSummary: summarizeScan(g),
      warnings: g.warnings,
      htmlPath,
      jsonPath,
      viewMode,
      graph: fits ? JSON.parse(graph) : graph && `left out: it has ${graph.length} characters. Read it from jsonPath, or raise "maxChars".`,
    };
  }
}

function stripMetrics(g: ArchitectureGraph): ArchitectureGraph {
  return { ...g, nodes: g.nodes.map(({ metrics: _m, health: _h, ...rest }) => rest as typeof g.nodes[number]), health: { ...g.health, issues: [], categories: [] } };
}
function summarizeScan(g: ArchitectureGraph) {
  const s = g.scan;
  return { durationMs: s.durationMs, filesScanned: s.filesScanned, filesParsed: s.filesParsed, filesFromCache: s.filesFromCache, parseErrors: s.parseErrors.length, oversized: s.oversized, skippedSymlinks: s.skippedSymlinks, truncated: s.truncated, unresolvedImports: s.unresolvedImports, workers: s.workers };
}
