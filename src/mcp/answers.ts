/**
 * Answers for AI assistants. Whatever a tool returns ends up in the context window of the model that reads it, so an
 * answer carries each fact once, leaves out what can be asked for, and stays within a size. What is left out is counted.
 */
import type { ImpactItem, ImpactResult } from '../graph/impact.js';
import type { DiffImpact } from '../graph/diff-impact.js';
import type { HierarchyNode } from '../graph/query.js';
import type { ArchitectureGraph, Flow, Issue, TreeNode } from '../graph/types.js';

/** About 5,000 tokens. */
export const DEFAULT_MAX_CHARS = 20_000;
/** Room for "omitted" and the note about it. */
const NOTE_SIZE = 600;
const LONG_TEXT = 2_000;

export type Answer = Record<string, unknown>;
interface Found { list: unknown[]; path: string; size: number }

const sizeOf = (v: unknown): number => JSON.stringify(v)?.length ?? 0;

/** Every list in `value` with more than `least` entries. Lists inside the entries of another list share one path, "a[].b". */
function listsIn(value: unknown, least: number, path = '', found: Found[] = []): Found[] {
  if (Array.isArray(value)) {
    if (value.length > least) found.push({ list: value, path, size: sizeOf(value) });
    for (const x of value) listsIn(x, least, `${path}[]`, found);
  } else if (value && typeof value === 'object') {
    for (const [k, x] of Object.entries(value)) listsIn(x, least, path ? `${path}.${k}` : k, found);
  }
  return found;
}

function shortenTexts(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [k, x] of Object.entries(value)) {
    if (typeof x === 'string' && x.length > LONG_TEXT) (value as Answer)[k] = `${x.slice(0, LONG_TEXT)}… (${x.length - LONG_TEXT} more characters)`;
    else shortenTexts(x);
  }
}

/** Shortens the longest lists, and only then the shorter ones, until the answer fits. */
function shortenLists(answer: Answer, room: number, omitted: Map<string, number>): void {
  for (const least of [5, 1, 0]) {
    for (let size = sizeOf(answer); size > room; size = sizeOf(answer)) {
      const longest = listsIn(answer, least).sort((a, b) => b.size - a.size)[0];
      if (!longest) break;
      const { list, path } = longest, wanted = Math.floor(list.length * (1 - (size - room) / longest.size));
      const keep = Math.max(least, Math.min(list.length - 1, wanted));
      omitted.set(path, (omitted.get(path) ?? 0) + list.length - keep);
      list.length = keep;
    }
  }
}

/** The same answer within `maxChars`. "omitted" counts the entries left out of each list; `more` says how to get them. */
export function fitAnswer(full: Answer, maxChars: number, more = 'narrow the question'): Answer {
  const answer = JSON.parse(JSON.stringify(full)) as Answer;
  if (sizeOf(answer) <= maxChars) return answer;
  const omitted = new Map(Object.entries((answer.omitted ?? {}) as Record<string, number>));
  delete answer.omitted;
  shortenTexts(answer);
  shortenLists(answer, Math.max(200, maxChars - NOTE_SIZE), omitted);
  return { ...answer, omitted: Object.fromEntries([...omitted].slice(0, 12)), toSeeMore: `This answer was shortened to ${maxChars} characters. To see the rest, ${more}, or call again with a higher "maxChars".` };
}

/** Cuts the named lists to `limit` entries and counts what is left out. */
export function cutLists(answer: Answer, keys: readonly string[], limit: number): Answer {
  const omitted: Record<string, number> = {}, out = { ...answer };
  for (const key of keys) {
    const list = answer[key];
    if (!Array.isArray(list) || list.length <= limit) continue;
    omitted[key] = list.length - limit;
    out[key] = list.slice(0, limit);
  }
  return Object.keys(omitted).length ? { ...out, omitted } : out;
}

// ---------------------------------------------------------------- shapes

const affectedItem = (a: ImpactItem): Answer => ({
  name: a.name, type: a.type, path: a.path === a.name ? undefined : a.path, line: a.line, distance: a.distance, certainty: a.certainty,
  because: `${a.via.type}: ${a.via.evidence}`,
});

export function impactAnswer(r: ImpactResult & Partial<DiffImpact>, limit: number): Answer {
  return cutLists({
    ...r,
    targets: r.targets.map(({ name, type, path, line }) => ({ name, type, path, line })),
    affected: r.affected.filter((a) => a.kind !== 'file').map(affectedItem),
    files: r.files.map(({ path, distance, certainty }) => ({ path, distance, certainty })),
    routes: r.routes.map(affectedItem),
    pages: r.pages.map(({ path, route, distance, certainty }) => ({ path, route, distance, certainty })),
    tests: r.tests.map(({ path, reason, certainty }) => ({ path, reason, certainty })),
    unresolvedImporters: r.unresolvedImporters.map((x) => x.path),
  }, ['affected', 'files', 'routes', 'pages', 'tests', 'unresolvedImporters', 'changed', 'notInProject'], limit);
}

interface OutlineNode { name: string; type?: string; path?: string; lines: number; health?: number; inside?: OutlineNode[]; contains?: number }

/** The hierarchy without ids: those follow from kind and path. */
export function outlineOf(n: HierarchyNode & { childCount?: number }): OutlineNode {
  return {
    name: n.name, type: n.type === n.kind ? undefined : n.type, path: n.path === n.name ? undefined : n.path, lines: n.loc, health: n.health,
    inside: n.children?.map(outlineOf), contains: n.childCount,
  };
}

const issueItem = ({ rule, severity, confidence, path, line, message, evidence }: Issue): Answer => ({ rule, severity, confidence, path, line, message, evidence });
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];

/** Findings, worst first, with the advice once per rule. */
export function issuesAnswer(issues: Issue[], limit: number): Answer {
  const rules = new Map<string, { rule: string; title: string; count: number; remediation: string }>();
  for (const i of issues) {
    const known = rules.get(i.rule);
    if (known) known.count++; else rules.set(i.rule, { rule: i.rule, title: i.title, count: 1, remediation: i.remediation });
  }
  const worst = [...issues].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.confidence - a.confidence);
  return { issueCount: issues.length, byRule: [...rules.values()].sort((a, b) => b.count - a.count), issues: worst.slice(0, limit).map(issueItem) };
}

/** A flow as its links, "A → B", each end with its layer. "⇢" marks an inferred link. */
export function flowAnswer(f: Flow): Answer {
  const label = new Map(f.nodes.map((n) => [n.id, `${n.label} [${n.layer}]`]));
  const linked = new Set(f.edges.flatMap((e) => [e.from, e.to]));
  return {
    title: f.title, certainty: f.certainty,
    links: f.edges.map((e) => `${label.get(e.from) ?? e.from} ${e.certainty === 'inferred' ? '⇢' : '→'} ${label.get(e.to) ?? e.to}`),
    alone: f.nodes.filter((n) => !linked.has(n.id)).map((n) => label.get(n.id)),
  };
}

interface PageAnswer { label: string; type: string; route?: string; inside?: PageAnswer[]; contains?: number }
function pageAnswer(t: TreeNode, depth: number): PageAnswer {
  const open = depth > 0 && t.children.length > 0;
  return { label: t.label, type: t.type, route: t.route, inside: open ? t.children.map((c) => pageAnswer(c, depth - 1)) : undefined, contains: open ? undefined : t.children.length || undefined };
}

type Flows = ArchitectureGraph['flows'];
type Shape = (x: never) => unknown;
/** How one entry of each kind of flow is returned. */
export const FLOW_SHAPES: { [K in keyof Flows]: Shape } = {
  routes: ((r: Flows['routes'][number]) => ({ route: `${r.method} ${r.path}`, file: r.file, handler: r.handler, middleware: r.middleware.length ? r.middleware : undefined, framework: r.framework })) as Shape,
  backend: flowAnswer as Shape, crossSystem: flowAnswer as Shape, jobs: flowAnswer as Shape, events: flowAnswer as Shape,
  website: ((t: TreeNode) => pageAnswer(t, 2)) as Shape,
  journeys: ((j: Flows['journeys'][number]) => ({ title: j.title, certainty: j.certainty, steps: j.steps.map((s) => s.label) })) as Shape,
  integrations: ((i: Flows['integrations'][number]) => ({ name: i.name, kind: i.kind, detail: i.detail, usedIn: i.nodeIds.length })) as Shape,
};
