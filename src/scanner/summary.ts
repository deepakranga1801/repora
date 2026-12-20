import type { ArchitectureGraph, FlowsResult, GraphNode, ProjectSummary } from '../graph/types.js';
import type { BuildContext } from '../graph/builder.js';
import type { ResolveResult } from './dependencies/resolver.js';
import type { ProjectInfo } from './discovery/project.js';
import type { ParsedFile } from './ir.js';

/** The overview of a scanned project: what it is made of, and how much of each. */

export interface SummaryInput {
  project: ProjectInfo;
  files: ParsedFile[];
  ctx: BuildContext;
  resolved: ResolveResult;
  flows: FlowsResult;
  /** Absolute path, when the caller asked to include it. */
  root: string | undefined;
}

const NOT_PROGRAMMING = new Set(['json', 'yaml', 'toml', 'xml', 'env', 'other']);
/** Kinds of framework that name the stack, the most telling first. */
const STACK_ORDER = ['frontend', 'mobile', 'api', 'backend', 'orm', 'database'];
const FUNCTION_TYPES = new Set(['function', 'method', 'component', 'hook', 'route', 'middleware', 'job']);
const CLASS_TYPES = new Set(['class', 'controller', 'service', 'repository', 'model', 'struct']);

export function summarizeProject(input: SummaryInput): ProjectSummary {
  const { project, files, ctx, resolved, root } = input;
  const languages = languageTotals(files);
  return {
    name: project.name, description: project.description, version: project.version, root,
    stack: stackOf(project, languages[0]?.name), languages, frameworks: project.frameworks, packageManagers: project.packageManagers, entryPoints: project.entryPoints,
    buildConfig: project.buildConfig, envFiles: project.envFiles, databases: project.databases, apiFrameworks: project.apiFrameworks,
    testFrameworks: [...new Set(project.testFrameworks)], infrastructure: project.infrastructure, workspaces: project.workspaces, isMonorepo: project.isMonorepo,
    boundaries: boundariesOf(ctx),
    totals: totalsOf(input),
    externals: [...resolved.externals.entries()].map(([name, v]) => ({ name, ecosystem: v.ecosystem, files: v.files.size })).sort((a, b) => b.files - a.files),
  };
}

function languageTotals(files: ParsedFile[]): ProjectSummary['languages'] {
  const totals = new Map<string, { files: number; loc: number }>();
  for (const f of files) {
    if (NOT_PROGRAMMING.has(f.language)) continue;
    const l = totals.get(f.language) ?? { files: 0, loc: 0 };
    l.files++;
    l.loc += f.loc;
    totals.set(f.language, l);
  }
  return [...totals.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.loc - a.loc);
}

/** The main language, followed by the frameworks. */
function stackOf(project: ProjectInfo, language: string | undefined): string[] {
  const rank = (f: { category: string }): number => STACK_ORDER.indexOf(f.category);
  const frameworks = project.frameworks.filter((f) => rank(f) >= 0).sort((a, b) => rank(a) - rank(b)).map((f) => f.name);
  return [...(language ? [language] : []), ...new Set(frameworks)].slice(0, 8);
}

function boundariesOf(ctx: BuildContext): ProjectSummary['boundaries'] {
  const boundaries = { client: 0, server: 0, shared: 0, infra: 0 };
  for (const c of ctx.classes.values()) boundaries[c.side]++;
  return boundaries;
}

function totalsOf({ project, files, ctx, resolved, flows }: SummaryInput): ProjectSummary['totals'] {
  const nodes = [...ctx.nodes.values()];
  const count = (matches: (n: GraphNode) => boolean): number => nodes.filter(matches).length;
  return {
    files: files.length, loc: files.reduce((a, f) => a + f.loc, 0), sloc: files.reduce((a, f) => a + f.sloc, 0),
    domains: count((n) => n.kind === 'domain'), modules: count((n) => n.kind === 'module'),
    functions: count((n) => n.kind === 'symbol' && FUNCTION_TYPES.has(n.type)),
    classes: count((n) => n.kind === 'symbol' && CLASS_TYPES.has(n.type)),
    routes: flows.routes.length, models: count((n) => n.type === 'model'), externalDependencies: resolved.externals.size,
    declaredDependencies: project.dependencies.length, internalEdges: [...ctx.edges.values()].filter((e) => !e.target.startsWith('ext:')).length,
  };
}

/** Files that could not be parsed completely, with the first reason. */
export const parseProblems = (files: ParsedFile[]): ArchitectureGraph['scan']['parseErrors'] =>
  files.filter((f) => f.parseErrors.length).map((f) => ({ path: f.path, message: f.parseErrors[0] }));
