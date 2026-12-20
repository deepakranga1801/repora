import { queryGraph } from './query-language.js';
import type { ArchitectureGraph, Certainty, GraphEdge, GraphNode, RulesReport, RuleViolation } from './types.js';

/**
 * Architecture rules that a project sets for itself in `universe.rules.json`. Rules pick files and functions with the
 * query language, so whatever can be searched for can also be ruled out.
 */

export const RULES_FILE = 'universe.rules.json';

interface RuleBase {
  name: string;
  /** Why the rule exists; shown with every violation. */
  reason?: string;
  /** Only an "error" makes the check fail. Default: "error". */
  severity?: 'error' | 'warning';
  /** Also apply the rule to test files. Default: false. */
  tests?: boolean;
}
/** What `from` matches must not use what `mustNotUse` matches; with `indirect`, not through other files either. */
export interface DependencyRule extends RuleBase { from: string; mustNotUse: string; indirect?: boolean }
/** What `target` matches may be used only by itself and by what `onlyUsedBy` matches. */
export interface AccessRule extends RuleBase { target: string; onlyUsedBy: string }
/** Nothing may match the query, as in `type:function complexity>30`. */
export interface ForbidRule extends RuleBase { forbid: string }
export interface CycleRule extends RuleBase { noCycles: true }
export interface HealthRule extends RuleBase { minHealth: number }
export type ArchitectureRule = DependencyRule | AccessRule | ForbidRule | CycleRule | HealthRule;

const MAX_RULES = 200;
const MAX_LISTED = 500;

// ===================================================================== reading rules

const KINDS = {
  from: ['from', 'mustNotUse', 'indirect'],
  target: ['target', 'onlyUsedBy'],
  forbid: ['forbid'],
  noCycles: ['noCycles'],
  minHealth: ['minHealth'],
} as const;
type RuleKind = keyof typeof KINDS;
const COMMON_KEYS = ['name', 'reason', 'severity', 'tests'];

const kindOf = (rule: object): RuleKind | undefined => (Object.keys(KINDS) as RuleKind[]).find((k) => k in rule);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Checks the content of a rules file. Throws an Error that says which rule is wrong and how. */
export function parseRules(content: unknown): ArchitectureRule[] {
  const list = Array.isArray(content) ? content : (content as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(list)) throw new Error('Expected { "rules": [ … ] }');
  if (list.length > MAX_RULES) throw new Error(`More than ${MAX_RULES} rules`);
  const names = new Set<string>();
  list.forEach((rule: unknown, i) => {
    const problem = rule && typeof rule === 'object' ? ruleProblem(rule as Record<string, unknown>) : 'it must be an object';
    const name = (rule as { name?: unknown } | null)?.name;
    if (problem) throw new Error(`Rule ${i + 1}${isText(name) ? ` ("${name}")` : ''}: ${problem}`);
    if (names.has(name as string)) throw new Error(`Two rules are called "${name}"`);
    names.add(name as string);
  });
  return list as ArchitectureRule[];
}

function ruleProblem(rule: Record<string, unknown>): string | undefined {
  if (!isText(rule.name)) return '"name" is missing';
  const kind = kindOf(rule);
  if (!kind) return `it needs one of ${Object.keys(KINDS).map((k) => `"${k}"`).join(', ')}`;
  const allowed: readonly string[] = [...COMMON_KEYS, ...KINDS[kind]];
  const extra = Object.keys(rule).find((k) => !allowed.includes(k));
  if (extra) return `"${extra}" is not known in a rule with "${kind}"`;
  if (rule.severity !== undefined && rule.severity !== 'error' && rule.severity !== 'warning') return '"severity" must be "error" or "warning"';
  return valueProblem(kind, rule);
}

function valueProblem(kind: RuleKind, rule: Record<string, unknown>): string | undefined {
  if (kind === 'noCycles') return rule.noCycles === true ? undefined : '"noCycles" must be true';
  if (kind === 'minHealth') return typeof rule.minHealth === 'number' && rule.minHealth >= 0 && rule.minHealth <= 100 ? undefined : '"minHealth" must be a number from 0 to 100';
  const missing = KINDS[kind].find((k) => k !== 'indirect' && !isText(rule[k]));
  return missing && `"${missing}" must be a query, such as "domain:Database"`;
}

// ===================================================================== checking them

interface Link { from: string; to: string; edge: GraphEdge; count: number }
type Found = Omit<RuleViolation, 'id' | 'rule' | 'severity' | 'reason'>;

class Checker {
  private readonly byId: Map<string, GraphNode>;
  private fileLinks?: Link[];

  constructor(private readonly g: ArchitectureGraph) { this.byId = new Map(g.nodes.map((n) => [n.id, n])); }

  violations(rule: ArchitectureRule): Found[] {
    if ('from' in rule) return rule.indirect ? this.indirect(rule) : this.direct(rule, this.matching(rule.from), this.matching(rule.mustNotUse));
    if ('target' in rule) return this.intruders(rule);
    if ('forbid' in rule) return this.forbidden(rule);
    if ('noCycles' in rule) return this.g.health.cycles.map((c) => ({ from: c.nodes[0], path: this.place(c.nodes[0]).path, message: `Cycle: ${[...c.nodes, c.nodes[0]].map((id) => this.place(id).name).join(' → ')}`, evidence: `${c.nodes.length} files depend on each other`, certainty: 'confirmed' }));
    const { score } = this.g.health;
    return score >= rule.minHealth ? [] : [{ from: 'project', message: `Health is ${score}, below ${rule.minHealth}`, evidence: 'overall health score', certainty: 'confirmed' }];
  }

  /** Tells when a query of the rule finds no code at all: a misspelt domain would otherwise look like a rule that holds. */
  note(rule: ArchitectureRule): string | undefined {
    const queries = 'from' in rule ? [rule.from, rule.mustNotUse] : 'target' in rule ? [rule.target, rule.onlyUsedBy] : [];
    const empty = queries.filter((q) => ![...this.matching(q)].some((id) => /^(file|symbol|external)$/.test(this.byId.get(id)!.kind)));
    return empty.length ? `${empty.map((q) => `"${q}"`).join(' and ')} matches no code in this project` : undefined;
  }

  private matching(query: string): Set<string> {
    const r = queryGraph(this.g, query);
    if (r.error) throw new Error(`"${query}": ${r.error}`);
    return new Set(r.nodes.map((n) => n.id));
  }

  /** The file around a symbol; files and packages stand for themselves. */
  private ownerOf(id: string): GraphNode | undefined {
    let n = this.byId.get(id);
    for (let i = 0; n?.kind === 'symbol' && i < 50; i++) n = this.byId.get(n.parent ?? '');
    return n;
  }

  private includes(set: Set<string>, id: string): boolean {
    for (let n = this.byId.get(id), i = 0; n && i < 50; n = this.byId.get(n.parent ?? ''), i++) {
      if (set.has(n.id)) return true;
      if (n.kind === 'file') return false;
    }
    return false;
  }

  private applies(rule: RuleBase, id: string): boolean { return !!rule.tests || this.ownerOf(id)?.meta?.isTest !== true; }

  private place(id: string): { name: string; path?: string } {
    const n = this.byId.get(id);
    return { name: n?.path ?? n?.name ?? id, path: n?.path };
  }

  /** Links that one set of nodes has to another, once for each pair of files. */
  private direct(rule: RuleBase, from: Set<string>, to: Set<string>): Found[] {
    const pairs = this.linksWhere((e) => this.includes(from, e.source) && this.includes(to, e.target) && this.applies(rule, e.source));
    return pairs.map((l) => this.linkViolation(l));
  }

  private intruders(rule: AccessRule): Found[] {
    const target = this.matching(rule.target), allowed = this.matching(rule.onlyUsedBy);
    const pairs = this.linksWhere((e) => this.includes(target, e.target) && !this.includes(target, e.source) && !this.includes(allowed, e.source) && this.applies(rule, e.source));
    return pairs.map((l) => this.linkViolation(l));
  }

  private linkViolation({ from, to, edge, count }: Link): Found {
    const more = count > 1 ? ` (and ${count - 1} more link${count > 2 ? 's' : ''})` : '';
    return { from, to, path: this.place(from).path, line: edge.line, message: `${this.place(from).name} uses ${this.place(to).name}`, evidence: `${edge.type}: ${edge.evidence}${more}`, certainty: edge.certainty };
  }

  /** Dependencies between files, and from files to packages. A confirmed link is kept over an inferred one. */
  private linksWhere(wanted: (e: GraphEdge) => boolean): Link[] {
    const links = new Map<string, Link>();
    for (const e of this.g.edges) {
      const from = this.ownerOf(e.source), to = this.ownerOf(e.target);
      if (e.type === 'tests' || !from || !to || from === to || !wanted(e)) continue;
      const key = `${from.id}\n${to.id}`, known = links.get(key);
      if (!known) links.set(key, { from: from.id, to: to.id, edge: e, count: 1 });
      else {
        known.count++;
        if (known.edge.certainty === 'inferred' && e.certainty === 'confirmed') known.edge = e;
      }
    }
    return [...links.values()];
  }

  /** The shortest way from each matching file to something it must not use. */
  private indirect(rule: DependencyRule): Found[] {
    const from = this.matching(rule.from), to = this.matching(rule.mustNotUse);
    const next = new Map<string, Link[]>();
    for (const l of this.fileLinks ??= this.linksWhere(() => true)) {
      const known = next.get(l.from);
      if (known) known.push(l); else next.set(l.from, [l]);
    }
    const ends = new Set([...to].map((id) => this.ownerOf(id)?.id));
    const starts = new Set([...from].map((id) => this.ownerOf(id)).filter((n) => n?.kind === 'file' && this.applies(rule, n.id)).map((n) => n!.id));
    return [...starts].flatMap((start) => {
      const way = ends.has(start) ? undefined : shortestWay(next, start, ends);
      return way ? [this.wayViolation(start, way)] : [];
    });
  }

  private wayViolation(start: string, way: Link[]): Found {
    const to = way[way.length - 1].to;
    const certainty: Certainty = way.every((l) => l.edge.certainty === 'confirmed') ? 'confirmed' : 'inferred';
    return {
      from: start, to, path: this.place(start).path, line: way[0].edge.line, certainty,
      message: `${this.place(start).name} reaches ${this.place(to).name}`, evidence: [start, ...way.map((l) => l.to)].map((id) => this.place(id).name).join(' → '),
    };
  }

  private forbidden(rule: ForbidRule): Found[] {
    return [...this.matching(rule.forbid)].filter((id) => this.applies(rule, id)).map((id) => {
      const n = this.byId.get(id)!;
      return { from: id, path: n.path, line: n.line, message: `${n.kind === 'file' ? n.path : n.name} is not allowed by this rule`, evidence: `matches ${rule.forbid}`, certainty: 'confirmed' };
    });
  }
}

function shortestWay(next: Map<string, Link[]>, start: string, ends: Set<string | undefined>): Link[] | undefined {
  const cameBy = new Map<string, Link | null>([[start, null]]);
  for (const at of cameBy.keys()) { // grows while it is walked, which makes this a breadth-first search
    if (ends.has(at)) {
      const way: Link[] = [];
      for (let l = cameBy.get(at); l; l = cameBy.get(l.from)) way.unshift(l);
      return way;
    }
    for (const l of next.get(at) ?? []) if (!cameBy.has(l.to)) cameBy.set(l.to, l);
  }
  return undefined;
}

export interface CheckOptions {
  file?: string;
  /** Ids of violations that are known and tolerated. */
  accepted?: Iterable<string>;
  /** Most violations to list; the counts always cover all of them. Default: 500. */
  limit?: number;
}

/** Checks a project against its rules. */
export function checkRules(g: ArchitectureGraph, rules: ArchitectureRule[], opts: CheckOptions = {}): RulesReport {
  const checker = new Checker(g), accepted = new Set(opts.accepted);
  const violations: RuleViolation[] = [];
  let tolerated = 0;
  const checked = rules.map((rule) => {
    const found = violationsOf(checker, rule);
    const open = found.filter((v) => !accepted.has(v.id));
    tolerated += found.length - open.length;
    violations.push(...open);
    return { name: rule.name, reason: rule.reason, severity: rule.severity ?? 'error', violations: open.length, note: checker.note(rule) };
  });
  const errors = violations.filter((v) => v.severity === 'error').length;
  return {
    file: opts.file ?? RULES_FILE, passed: !errors, errors, warnings: violations.length - errors, accepted: tolerated, rules: checked,
    violations: violations.sort((a, b) => a.severity.localeCompare(b.severity)).slice(0, opts.limit ?? MAX_LISTED),
  };
}

/** A violation that rests on an inferred link is only a warning: the link may not exist. */
function violationsOf(checker: Checker, rule: ArchitectureRule): RuleViolation[] {
  try {
    return checker.violations(rule).map((v) => ({
      id: [rule.name, v.from, v.to].filter(Boolean).join(' | '), rule: rule.name, reason: rule.reason,
      severity: v.certainty === 'inferred' ? 'warning' : rule.severity ?? 'error', ...v,
    }));
  } catch (e) {
    throw new Error(`Rule "${rule.name}": ${(e as Error).message}`);
  }
}
