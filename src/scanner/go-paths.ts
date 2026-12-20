import path from 'node:path';
import type { Binding } from './dependencies/resolver.js';
import type { ParsedFile, RouteDecl } from './ir.js';
import { joinUrl } from './parsers/syntax.js';

/**
 * Go route paths that are built from constants, as in `mux.Handle("GET "+routes.Users, …)`. The parser sees one file at
 * a time, so it writes the names of constants into the text between two marks. They get their values here, once the
 * files of every package are known.
 */

const MARK = '\u0001';
const NAMES = /\u0001([^\u0001]*)\u0001/g;
const LONGEST = 500;
const DEEPEST = 40;

/** Text that stands for the value of a constant. */
export const constantNamed = (name: string): string => `${MARK}${name}${MARK}`;
export const namesConstants = (text: string): boolean => text.includes(MARK);

/** Text in which each constant has its value. Others show as ":param"; undefined when nothing of it is known. */
export function withConstants(text: string, valueOf: (name: string) => string | undefined): string | undefined {
  if (!namesConstants(text)) return text;
  let unknown = false;
  const value = text.replace(NAMES, (_, name: string) => {
    const v = valueOf(name);
    if (v === undefined) unknown = true;
    return v ?? ':param';
  }).replaceAll(MARK, '');
  return value.length > LONGEST || (unknown && !value.replaceAll(':param', '')) ? undefined : value;
}

/** A path prefix adds nothing when it is not known at all. */
const prefixWith = (prefixes: string[], valueOf: (name: string) => string | undefined): string => prefixes.map((p) => withConstants(p, valueOf) ?? '').join('');

// ===================================================================== what a route call registers

type RoutePath = Pick<RouteDecl, 'method' | 'path' | 'evidence'>;

/** What `router.call(pattern, …)` registers; undefined when it is not a route. */
export function routePath(router: string, call: string, prefix: string, pattern: string): RoutePath | undefined {
  if (!isRoutePattern(call, pattern)) return undefined;
  const { method, path: at } = routeTarget(call, pattern);
  return { method, path: joinUrl(prefix, at).replace(/\{(\w+)(?:\.\.\.|:[^}]*)?\}/g, ':$1'), evidence: `${router}.${call}("${pattern}")` };
}

/** Tells `r.Get("/users", …)` from other calls, such as `client.Post("https://…", …)` or `cache.Get("key", …)`. */
function isRoutePattern(call: string, pattern: string): boolean {
  if (pattern.includes('://')) return false;
  return /^(GET|POST|PUT|PATCH|DELETE)$/.test(call) || /^(\/|\*|$|[A-Z]+ \S*\/)/.test(pattern);
}

/** net/http patterns may carry the verb in the path: HandleFunc("GET /users", …). */
function routeTarget(call: string, pattern: string): { method: string; path: string } {
  if (!call.startsWith('Handle')) return { method: call.toUpperCase(), path: pattern };
  const m = pattern.match(/^([A-Z]+)\s+(\S+)/);
  return m ? { method: m[1], path: m[2] } : { method: 'ANY', path: pattern };
}

// ===================================================================== constants of the whole project

/** Completes the routes and prefixes that name constants. */
export function settleGoPaths(files: ParsedFile[], bindings: Map<string, Map<string, Binding[]>>): void {
  const open = files.filter((f) => f.language === 'go' && (f.routes.some((r) => r.written) || f.mounts.some((m) => m.written)));
  if (!open.length) return;
  const constants = new GoConstants(files, bindings);
  for (const f of open) {
    const valueOf = (name: string): string | undefined => constants.value(f, name);
    for (const m of f.mounts) if (m.written) m.prefix = prefixWith(m.written, valueOf);
    f.routes = f.routes.flatMap((r) => {
      if (!r.written) return [r];
      const { router, call, prefix, pattern } = r.written;
      const text = withConstants(pattern, valueOf);
      const found = text === undefined ? undefined : routePath(router, call, prefixWith(prefix, valueOf), text);
      return found ? [{ ...r, ...found }] : [];
    });
  }
}

class GoConstants {
  private readonly packages = new Map<string, ParsedFile[]>();
  private readonly byPath: Map<string, ParsedFile>;
  private readonly known = new Map<string, string | undefined>();

  constructor(files: ParsedFile[], private readonly bindings: Map<string, Map<string, Binding[]>>) {
    this.byPath = new Map(files.map((f) => [f.path, f]));
    for (const f of files) {
      if (f.language !== 'go' || !f.constants) continue;
      const key = this.packageOf(f);
      this.packages.set(key, [...(this.packages.get(key) ?? []), f]);
    }
  }

  private packageOf(f: ParsedFile): string { return `${path.posix.dirname(f.path)}|${f.packageName}`; }

  /** Value of `Users` or `routes.Users` as seen from a file. */
  value(from: ParsedFile, name: string, depth = 0): string | undefined {
    if (depth > DEEPEST) return undefined;
    const [local, pkg] = name.split('.').reverse();
    const f = this.declaring(from, pkg, local);
    if (!f) return undefined;
    const key = `${f.path}|${local}`;
    if (!this.known.has(key)) {
      this.known.set(key, undefined); // in case it refers to itself
      this.known.set(key, withConstants(f.constants![local], (n) => this.value(f, n, depth + 1)));
    }
    return this.known.get(key);
  }

  /** The file that declares the constant: one that a plain build uses, if there is a choice. */
  private declaring(from: ParsedFile, pkg: string | undefined, name: string): ParsedFile | undefined {
    const candidates = pkg
      ? (this.bindings.get(from.path)?.get(pkg) ?? []).map((b) => this.byPath.get(b.file)).filter((f) => f && !f.isTest)
      : [from, ...(this.packages.get(this.packageOf(from)) ?? [])].filter((f) => from.isTest || !f.isTest);
    const declaring = candidates.filter((f): f is ParsedFile => !!f?.constants && Object.hasOwn(f.constants, name));
    return declaring.find((f) => !f.meta.goExcluded) ?? declaring[0];
  }
}
