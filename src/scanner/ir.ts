/**
 * Normalized intermediate representation (IR) produced by every language parser.
 * Everything downstream (dependency resolution, flows, health, graph) consumes only this IR,
 * so adding a language means writing one parser that fills these structures.
 */

export type Language =
  | 'typescript' | 'javascript' | 'vue' | 'svelte' | 'python' | 'php' | 'blade' | 'java' | 'kotlin'
  | 'go' | 'ruby' | 'csharp' | 'dart' | 'rust' | 'c' | 'cpp' | 'prisma' | 'sql' | 'css' | 'html' | 'erb'
  | 'json' | 'yaml' | 'toml' | 'xml' | 'env' | 'docker' | 'terraform' | 'shell' | 'graphql' | 'other';

export type SymbolKind =
  | 'function' | 'method' | 'class' | 'component' | 'hook' | 'interface' | 'type' | 'enum'
  | 'variable' | 'route' | 'model' | 'controller' | 'service' | 'repository' | 'middleware'
  | 'job' | 'listener' | 'module' | 'struct' | 'trait' | 'store' | 'constant';

export interface ImportRef {
  specifier: string;
  kind: 'static' | 'dynamic' | 'require' | 'reexport' | 'type' | 'include' | 'use';
  /** local binding -> imported name ('default', '*', or the exported name) */
  locals: Record<string, string>;
  line: number;
}

export interface ExportRef {
  name: string;
  kind: string;
  line: number;
  fromSpecifier?: string;
}

/**
 * A type as far as a parser with a syntax tree can tell:
 *   - `User`, `models.User` or `[]User` (a collection of `User`), as named in the file;
 *   - `=repo.find()`, the type of that expression, worked out once every file is known;
 *   - `~=Repo()` when it is only suggested, for instance by a default value;
 *   - several of these joined by `|` when there is more than one assignment: they count only if all agree;
 *   - `?` when it is unknown.
 */
export type TypeText = string;

/**
 * Variables of a closure or anonymous class carry a number, as in `r$2`, so that they cannot be mistaken for a variable
 * of the same name around it. Names are shown without it.
 */
export const plainName = (text: string): string => text.replace(/\$\d+/g, '');

export interface Typing {
  /** Parameters and local variables. */
  vars?: Record<string, TypeText>;
  /** Fields of a class or struct. */
  fields?: Record<string, TypeText>;
  /** What a function or method returns. */
  returns?: TypeText;
  /** How many of the last parameters may be left out. */
  optional?: number;
  /** C#: one of several parts of the same class. */
  partial?: boolean;
  /** Java and C#: the class around a nested class, whose members it can use. */
  outer?: string;
  /** Set on interfaces: methods declared without a body, with what they return. */
  abstracts?: Record<string, TypeText>;
}

export interface SymbolInfo {
  name: string;
  /** Qualified name inside the file, e.g. `UserController.index` */
  qname: string;
  kind: SymbolKind;
  line: number;
  endLine: number;
  signature: string;
  exported: boolean;
  parent?: string;
  complexity: number;
  cognitive: number;
  loc: number;
  params: number;
  calls: string[];
  renders: string[];
  decorators: string[];
  extends?: string[];
  implements?: string[];
  injects?: string[];
  async?: boolean;
  doc?: string;
  typing?: Typing;
}

export interface RouteDecl {
  method: string;
  path: string;
  line: number;
  framework: string;
  handler?: string;
  /** Functions passed to `handler`, when that is a call: the first real one handles the route. */
  wrapped?: string[];
  /** symbol qname inside this file that handles the route, when known */
  symbol?: string;
  middleware: string[];
  /** qname of the function that registers the route, whose variables the handler may use */
  scope?: string;
  router?: string;
  name?: string;
  confidence: number;
  evidence: string;
  /** Go: the call as written, when its path names constants whose values `settleGoPaths` fills in. */
  written?: { router: string; call: string; prefix: string[]; pattern: string };
}

export interface MountDecl {
  prefix: string;
  target: string;
  router?: string;
  line: number;
  framework: string;
  middleware?: string[];
  /** Set when `target` is a function that registers routes (Go): qname of the function that calls it. */
  scope?: string;
  /** Go: the parts of the prefix as written, when they name constants. */
  written?: string[];
}

export interface HttpCallDecl {
  method: string;
  url: string;
  host?: string;
  line: number;
  client: string;
  symbol?: string;
  dynamic: boolean;
}

export interface PageRouteDecl {
  path: string;
  component: string;
  specifier?: string;
  line: number;
  framework: string;
}

export interface NavDecl {
  to: string;
  line: number;
  symbol?: string;
  kind: string;
  /** named-route navigation (e.g. Laravel `redirect()->route('x')`) */
  routeName?: string;
}

export interface ModelDecl {
  name: string;
  line: number;
  orm: string;
  table?: string;
  relations: { type: string; target: string }[];
  fields: string[];
}

export interface ModelUse {
  model: string;
  line: number;
  symbol?: string;
  op?: string;
}

export interface EventDecl {
  kind: 'emit' | 'listen';
  name: string;
  channel: 'event' | 'queue' | 'topic' | 'signal';
  line: number;
  symbol?: string;
}

export interface JobDecl {
  name: string;
  kind: 'cron' | 'queue-worker' | 'task' | 'interval' | 'scheduled';
  schedule?: string;
  line: number;
  symbol?: string;
}

export interface SecurityMarker {
  rule: string;
  line: number;
  message: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  category: 'secret' | 'injection' | 'xss' | 'crypto' | 'auth' | 'config' | 'exec' | 'deserialization';
}

export interface ParsedFile {
  path: string;
  language: Language;
  loc: number;
  sloc: number;
  commentLines: number;
  size: number;
  hash: string;
  mtime?: number;
  imports: ImportRef[];
  exports: ExportRef[];
  symbols: SymbolInfo[];
  routes: RouteDecl[];
  mounts: MountDecl[];
  httpCalls: HttpCallDecl[];
  pageRoutes: PageRouteDecl[];
  navigations: NavDecl[];
  models: ModelDecl[];
  modelUses: ModelUse[];
  events: EventDecl[];
  jobs: JobDecl[];
  security: SecurityMarker[];
  /** Templates rendered by name (Laravel `view('a.b')`, Rails `render 'x'`, Blade `@include`) */
  views: { name: string; line: number; symbol?: string }[];
  /** What the comment that opens the file says about it. */
  doc?: string;
  namespace?: string;
  packageName?: string;
  /** Types/classes declared in the file (for FQCN indexing in Java/PHP/C#/Ruby) */
  declaredTypes: string[];
  /** Capitalised identifiers referenced in the file (for inferred type-reference linking) */
  typeRefs: string[];
  /** `alias.Name` selector references (Go) */
  selectorRefs: string[];
  /** Imported third-party libraries detected while parsing (bare specifiers) */
  isTest: boolean;
  /** Script files that a test names by path, for example to start them: `./` when relative to the test, otherwise below an unknown folder. */
  scriptPaths?: string[];
  /** Folders that a test names in the same way, and the bare script names it mentions, which may be files in them. */
  scriptFolders?: { folders: string[]; names: string[] };
  parseErrors: string[];
  /** duplicate-code fingerprints: [hash, line] */
  fingerprints: [number, number][];
  flags: string[];
  /** Types of module-level variables. */
  vars?: Record<string, TypeText>;
  /** Go: text of string constants, which may name other constants (see `go-paths.ts`). */
  constants?: Record<string, string>;
  meta: Record<string, unknown>;
}

export function emptyParsed(path: string, language: Language): ParsedFile {
  return {
    path, language, loc: 0, sloc: 0, commentLines: 0, size: 0, hash: '',
    imports: [], exports: [], symbols: [], routes: [], mounts: [], httpCalls: [], pageRoutes: [],
    navigations: [], models: [], modelUses: [], events: [], jobs: [], security: [], views: [],
    declaredTypes: [], typeRefs: [], selectorRefs: [], isTest: false, parseErrors: [], fingerprints: [],
    flags: [], meta: {},
  };
}

export const PARSER_VERSION = '1.7.0';
