import fs from 'node:fs';
import path from 'node:path';
import type { ImportRef, ParsedFile } from '../ir.js';
import type { ProjectInfo } from '../discovery/project.js';
import { parseJsonLoose } from '../discovery/project.js';
import { Includes, RustModules } from './native.js';

export type EdgeType =
  | 'imports' | 'dynamic-import' | 'requires' | 're-exports' | 'type-import' | 'includes' | 'references'
  | 'calls' | 'renders' | 'extends' | 'implements' | 'injects' | 'routes-to' | 'uses-middleware' | 'http-call'
  | 'uses-model' | 'relation' | 'navigates' | 'event' | 'queue' | 'mounts' | 'tests' | 'renders-view';

export interface FileEdge {
  from: string;
  to: string;
  type: EdgeType;
  certainty: 'confirmed' | 'inferred';
  confidence: number;
  evidence: string;
  line?: number;
}

export interface Binding {
  file: string;
  name: string; // imported name ('default', '*', exported name)
  /** The file was found by convention, so whatever is read from it is inferred. */
  guess?: boolean;
}

export interface ResolveResult {
  edges: FileEdge[];
  externals: Map<string, { ecosystem: string; files: Set<string> }>;
  unresolved: { from: string; specifier: string; line: number }[];
  bindings: Map<string, Map<string, Binding[]>>;
  builtins: number;
  /** Resolve a JS-like module specifier from a file (used for lazy route components). */
  resolve: (from: string, spec: string) => string | undefined;
  /** The script that a file names by path, such as `./../src/cli.js`, or the source of a built one, such as `dist/cli.js`. */
  scriptSource: (from: string, spec: string) => string | undefined;
  /** Fully-qualified class name index (PHP/Java/C#) */
  fqcn: Map<string, string>;
  /** Short type name -> declaring files */
  declaredByName: Map<string, string[]>;
  /** Python dotted module -> file (best match) */
  pyModule: (from: string, dotted: string) => string | undefined;
}

const JS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.d.ts', '.json'];
const NODE_BUILTINS = new Set(['assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto', 'dgram', 'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib', 'test']);
const PY_STDLIB = new Set(['os', 'sys', 're', 'json', 'typing', 'datetime', 'collections', 'itertools', 'functools', 'pathlib', 'logging', 'asyncio', 'uuid', 'math', 'random', 'time', 'dataclasses', 'enum', 'abc', 'subprocess', 'hashlib', 'hmac', 'base64', 'io', 'csv', 'copy', 'unittest', 'contextlib', 'decimal', 'http', 'urllib', 'socket', 'threading', 'traceback', 'inspect', 'warnings', 'tempfile', 'shutil', 'glob', 'string', 'textwrap', 'operator', 'secrets', 'pickle', 'struct', 'signal', 'queue', 'heapq', 'bisect', 'weakref', 'types', 'statistics', 'email', 'smtplib', 'argparse', 'configparser', 'platform', 'zoneinfo', 'concurrent', 'multiprocessing', 'sqlite3', 'xml', 'html', 'gzip', 'zipfile', 'calendar', 'pprint', 'getpass', 'locale', 'mimetypes', 'numbers', 'fractions', 'array', 'codecs', 'ssl', 'select', 'selectors', 'ast', 'dis', 'importlib', 'pkgutil', 'builtins', '__future__', 'typing_extensions', 'unittest.mock']);
const GO_STDLIB_FIRST = /^[a-z]+$/;
const EDGE_TYPE_OF_KIND = new Map<string, EdgeType>([['dynamic', 'dynamic-import'], ['require', 'requires'], ['reexport', 're-exports'], ['type', 'type-import'], ['include', 'includes']]);
/** Languages whose type references link files without an import (same namespace/package, autoloading, usings). */
const TYPE_REF_LANGS = new Set(['php', 'java', 'kotlin', 'csharp', 'ruby']);

function stripExt(p: string): string {
  return p.replace(/\.(d\.ts|[cm]?[jt]sx?|vue|svelte|py|php|rb|dart|go|java|kt|cs|rs)$/, '');
}

function pushTo<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const a = m.get(k);
  if (a) a.push(v); else m.set(k, [v]);
}

const dirOf = (file: string) => (path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file));

// ===================================================================== file lookup

/** Case-insensitive lookup of scanned files, with JS-style extension and index resolution. */
class FileIndex {
  private readonly set: Set<string>;
  private readonly lower: Map<string, string>;
  constructor(files: ParsedFile[]) {
    this.set = new Set(files.map((f) => f.path));
    this.lower = new Map(files.map((f) => [f.path.toLowerCase(), f.path]));
  }

  exists(p: string): string | null {
    const n = path.posix.normalize(p).replace(/^\.\//, '');
    if (this.set.has(n)) return n;
    return this.lower.get(n.toLowerCase()) ?? null;
  }

  /** `base` as written, with a JS-family extension, or as a directory with an index file. */
  js(base: string): string | null {
    const n = path.posix.normalize(base);
    const direct = this.exists(n);
    if (direct && !/\/$/.test(n)) return direct;
    const noJs = n.replace(/\.(m|c)?js$/, '').replace(/\.jsx$/, '');
    for (const ext of JS_EXT) {
      const c = this.exists(noJs + ext);
      if (c) return c;
    }
    for (const ext of JS_EXT) {
      const c = this.exists(`${n}/index${ext}`);
      if (c) return c;
    }
    return null;
  }
}

// ===================================================================== JS / TS

interface TsConfigInfo {
  dir: string;
  baseUrl?: string;
  paths: [string, string[]][];
}

interface LoadedTsConfig { baseUrl?: string; paths?: Record<string, string[]>; dir: string; outDir?: string; declarationDir?: string; rootDir?: string }

/** Reads a tsconfig/jsconfig, following relative `extends` chains (up to 4 deep). */
function loadTsConfig(root: string, rel: string, depth = 0): LoadedTsConfig | null {
  if (depth > 4) return null;
  let json: any;
  try { json = parseJsonLoose(fs.readFileSync(path.join(root, rel), 'utf8')); } catch { return null; }
  if (!json) return null;
  const dir = dirOf(rel);
  let inherited: LoadedTsConfig | null = null;
  if (typeof json.extends === 'string' && json.extends.startsWith('.')) {
    let ext = path.posix.normalize(path.posix.join(dir, json.extends));
    if (!ext.endsWith('.json')) ext += '.json';
    inherited = loadTsConfig(root, ext, depth + 1);
  }
  const co = json.compilerOptions ?? {};
  const baseUrl = co.baseUrl !== undefined ? path.posix.normalize(path.posix.join(dir, co.baseUrl)).replace(/^\.$/, '') : inherited?.baseUrl;
  const paths: Record<string, string[]> | undefined = co.paths ?? inherited?.paths;
  // paths are relative to baseUrl (or to the config that declares them)
  const pathsBase = co.paths ? (co.baseUrl !== undefined ? baseUrl : dir) : inherited ? (inherited.baseUrl ?? inherited.dir) : dir;
  const rebased = paths ? Object.fromEntries(Object.entries(paths).map(([k, v]) => [k, v.map((t) => path.posix.normalize(path.posix.join(pathsBase ?? '', t)))])) : undefined;
  const own = (value: unknown) => (typeof value === 'string' && !value.includes('${') ? path.posix.normalize(path.posix.join(dir, value)).replace(/\/$/, '').replace(/^\.$/, '') : undefined);
  return { baseUrl, paths: rebased, dir, outDir: own(co.outDir) ?? inherited?.outDir, declarationDir: own(co.declarationDir) ?? inherited?.declarationDir, rootDir: own(co.rootDir) ?? inherited?.rootDir };
}

/** Folders that builds usually write to, and the folders for module formats inside them. */
const BUILD_DIR = /^((?:.*?\/)?)(?:dist|build|lib|out)(?:\/(.*))?$/;
const FORMAT_DIR = /^(?:cjs|esm|es|commonjs|module)(?:\/|$)/;

interface Output { dir: string; roots: string[]; config: string; sure: boolean }

/** Finds the source of a built file. Build output is not scanned, but tests and start scripts often import it. */
class BuildOutput {
  private readonly outputs: Output[] = [];
  constructor(private readonly fx: FileIndex) {}

  /** Without a `rootDir` the compiler works out the source folder itself, so the usual ones are tried. */
  addConfig(config: string, c: LoadedTsConfig): void {
    const roots = c.rootDir !== undefined ? [c.rootDir] : [path.posix.join(c.dir, 'src'), c.dir];
    for (const dir of [c.outDir, c.declarationDir]) if (dir && !roots.includes(dir)) this.outputs.push({ dir, roots, config, sure: c.rootDir !== undefined });
    this.outputs.sort((a, b) => b.dir.length - a.dir.length || Number(b.sure) - Number(a.sure));
  }

  sourceOf(target: string): JsResolution | undefined {
    const built = path.posix.normalize(target).replace(/\/$/, '').replace(/\.d\.([cm]?)ts$/, '.$1js');
    for (const o of this.outputs) {
      if (built !== o.dir && !built.startsWith(o.dir + '/')) continue;
      const file = this.firstOf(o.roots.map((root) => path.posix.join(root, built.slice(o.dir.length))));
      if (file) return { file, via: `build output of ${o.config}`, guess: !o.sure };
    }
    const [, before, inside = ''] = built.match(BUILD_DIR) ?? [];
    if (before === undefined) return undefined;
    const plain = inside.replace(FORMAT_DIR, '');
    const file = this.firstOf([`${before}src/${inside}`, `${before}src/${plain}`, ...(plain.startsWith('src/') ? [before + plain] : [])]);
    return file ? { file, via: 'usual build folder', guess: true } : undefined;
  }

  private firstOf(candidates: string[]): string | undefined {
    for (const c of candidates) { const f = this.fx.js(c); if (f) return f; }
    return undefined;
  }
}

interface JsResolution { file?: string; external?: string; builtin?: boolean; via?: string; guess?: boolean }

/** Resolves JS/TS module specifiers: relative (also into build output), root-absolute, tsconfig paths, workspace packages, conventional aliases, baseUrl. */
class JsResolver {
  private readonly tsconfigs: TsConfigInfo[] = [];
  private readonly npmPkgs: ProjectInfo['npmPackages'];
  private readonly built: BuildOutput;

  constructor(root: string, private readonly project: ProjectInfo, private readonly fx: FileIndex) {
    this.built = new BuildOutput(fx);
    for (const rel of project.tsconfigs) {
      const c = loadTsConfig(root, rel);
      if (!c) continue;
      this.tsconfigs.push({ dir: c.dir, baseUrl: c.baseUrl, paths: Object.entries(c.paths ?? {}) });
      this.built.addConfig(rel, c);
    }
    this.tsconfigs.sort((a, b) => b.dir.length - a.dir.length);
    this.npmPkgs = [...project.npmPackages].sort((a, b) => b.name.length - a.name.length);
  }

  resolve(from: string, spec: string): JsResolution {
    if (spec.startsWith('.')) return this.relative(path.posix.join(path.posix.dirname(from), spec));
    if (spec.startsWith('/')) return this.found(this.fx.js(spec.slice(1)));
    if (spec.startsWith('node:') || NODE_BUILTINS.has(spec.replace(/^node:/, '').split('/')[0])) return { builtin: true };
    const ts = this.tsconfigs.find((t) => t.dir === '' || from.startsWith(t.dir + '/'));
    const local = (ts && this.viaPaths(ts, spec)) ?? this.viaWorkspace(spec) ?? this.viaConventionalAlias(from, spec) ?? (ts && this.viaBaseUrl(ts, spec));
    if (local) return local;
    return { external: spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0] };
  }

  /**
   * A path below an unknown folder is taken to start at the package of the file, then at the root. That folder may as
   * well be a fixture, so such a path has to lead into build output.
   */
  scriptSource(from: string, spec: string): string | undefined {
    const relative = spec.startsWith('./');
    const starts = relative ? [path.posix.dirname(from)] : [this.nearestPkgDir(from), ''];
    for (const start of starts) {
      const target = path.posix.join(start, spec), scanned = this.fx.exists(target);
      const file = scanned ? relative && scanned : this.built.sourceOf(target)?.file;
      if (file) return file;
    }
    return undefined;
  }

  /** Resolution for CSS/HTML references: relative to the file, then to the root. */
  resolveAsset(from: string, spec: string): JsResolution {
    const beside = path.posix.join(path.posix.dirname(from), spec);
    // Sass: `@import "variables"` also means `_variables.scss`
    const partial = path.posix.join(path.posix.dirname(beside), `_${path.posix.basename(beside).replace(/\.s[ac]ss$/, '')}`);
    return { file: this.fx.js(beside) ?? this.fx.js(spec.replace(/^\.\//, '')) ?? (/\.s[ac]ss$/.test(from) ? this.fx.exists(`${partial}.scss`) ?? this.fx.exists(`${partial}.sass`) : null) ?? undefined };
  }

  private found(file: string | null): JsResolution {
    return file ? { file } : {};
  }

  /** A scanned file, else the source of a built one, else the main file of the package in that folder. */
  private relative(target: string): JsResolution {
    const direct = this.fx.js(target);
    if (direct) return { file: direct };
    const dir = target.replace(/\/$/, '').replace(/^\.$/, '');
    const pkg = this.npmPkgs.find((p) => p.main && p.dir === dir), main = pkg && path.posix.join(dir, pkg.main!);
    return this.built.sourceOf(target) ?? (main ? this.mainOf(main, pkg.name) : {});
  }

  private mainOf(main: string, name: string): JsResolution {
    const file = this.fx.js(main);
    return file ? { file, via: `main file of ${name}` } : this.built.sourceOf(main) ?? {};
  }

  private viaPaths(ts: TsConfigInfo, spec: string): JsResolution | undefined {
    for (const [pattern, targets] of ts.paths) {
      const candidates = patternTargets(pattern, targets, spec);
      for (const t of candidates) {
        const f = this.fx.js(t);
        if (f) return { file: f, via: `tsconfig paths "${pattern}"` };
      }
    }
    return undefined;
  }

  private viaWorkspace(spec: string): JsResolution | undefined {
    for (const p of this.npmPkgs) {
      if (spec !== p.name && !spec.startsWith(p.name + '/')) continue;
      const sub = spec.slice(p.name.length).replace(/^\//, '');
      const cands = sub
        ? [path.posix.join(p.dir, sub), path.posix.join(p.dir, 'src', sub)]
        : [p.main ? path.posix.join(p.dir, p.main) : '', path.posix.join(p.dir, 'src/index'), path.posix.join(p.dir, 'index'), path.posix.join(p.dir, 'src/main')];
      for (const c of cands) {
        if (!c) continue;
        const f = this.fx.js(c) ?? this.built.sourceOf(c)?.file;
        if (f) return { file: f, via: `workspace package ${p.name}` };
      }
    }
    return undefined;
  }

  /** `@/x`, `~/x`, `#/x` without a tsconfig mapping: try the usual source roots. */
  private viaConventionalAlias(from: string, spec: string): JsResolution | undefined {
    if (!/^[@~#]\//.test(spec)) return undefined;
    const pkgDir = this.nearestPkgDir(from);
    for (const base of [path.posix.join(pkgDir, 'src'), pkgDir, path.posix.join(pkgDir, 'app'), 'src', '']) {
      const f = this.fx.js(path.posix.join(base, spec.slice(2)));
      if (f) return { file: f, via: `alias ${spec.slice(0, 2)} (conventional)`, guess: true };
    }
    return undefined;
  }

  private viaBaseUrl(ts: TsConfigInfo, spec: string): JsResolution | undefined {
    if (ts.baseUrl === undefined) return undefined;
    const f = this.fx.js(path.posix.join(ts.baseUrl, spec));
    return f ? { file: f, via: 'tsconfig baseUrl' } : undefined;
  }

  private nearestPkgDir(file: string): string {
    let best = '';
    for (const p of this.project.npmPackages) if ((p.dir === '' || file.startsWith(p.dir + '/')) && p.dir.length >= best.length) best = p.dir;
    return best;
  }
}

/** Targets of a tsconfig `paths` entry matching `spec` (with `*` substituted), or none. */
function patternTargets(pattern: string, targets: string[], spec: string): string[] {
  const star = pattern.indexOf('*');
  if (star < 0) return pattern === spec ? targets : [];
  const pre = pattern.slice(0, star);
  const post = pattern.slice(star + 1);
  if (!spec.startsWith(pre) || !spec.endsWith(post) || spec.length < pre.length + post.length) return [];
  const mid = spec.slice(pre.length, spec.length - post.length);
  return targets.map((t) => t.replace('*', mid));
}

// ===================================================================== Python

interface PyResolution { file?: string; sub?: Map<string, string>; external?: string; builtin?: boolean }

const pyDotted = (file: string) => stripExt(file).replace(/\/__init__$/, '');

function commonPrefix(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

/** Python modules indexed by every dotted suffix of their path, so `app.models` finds `src/app/models.py`. */
class PyResolver {
  private readonly bySuffix = new Map<string, string[]>();
  constructor(files: ParsedFile[], private readonly fx: FileIndex) {
    for (const f of files) {
      if (f.language !== 'python') continue;
      const parts = pyDotted(f.path).split('/');
      for (let i = 0; i < parts.length; i++) pushTo(this.bySuffix, parts.slice(i).join('.'), f.path);
    }
  }

  /** Best file for a dotted module: exact full-path match first, then closest to the importer. */
  module(from: string, dotted: string): string | undefined {
    const cands = this.bySuffix.get(dotted);
    if (!cands?.length) return undefined;
    const exact = (f: string) => (pyDotted(f).replace(/\//g, '.').endsWith(dotted) ? 0 : 1);
    return [...cands].sort((a, b) => exact(a) - exact(b) || commonPrefix(b, from) - commonPrefix(a, from) || a.length - b.length)[0];
  }

  resolve(from: string, spec: string, names: string[]): PyResolution {
    if (spec.startsWith('.')) return this.relative(from, spec, names);
    const sub = new Map<string, string>();
    for (const n of names) {
      const c = this.module(from, `${spec}.${n}`);
      if (c) sub.set(n, c);
    }
    const file = this.module(from, spec);
    if (file || sub.size) return { file, sub };
    const top = spec.split('.')[0];
    if (PY_STDLIB.has(top) || PY_STDLIB.has(spec)) return { builtin: true };
    return { external: top };
  }

  /** `from ..pkg import x`: one leading dot is the importer's package, each further dot goes up a level. */
  private relative(from: string, spec: string, names: string[]): PyResolution {
    const dots = spec.match(/^\.+/)![0].length;
    let base = path.posix.dirname(from).split('/');
    if (base[0] === '.') base = [];
    base = base.slice(0, base.length - (dots - 1));
    const rest = spec.slice(dots);
    const rel = [...base, ...(rest ? rest.split('.') : [])].join('/');
    const sub = new Map<string, string>();
    for (const n of names) {
      const c = this.fx.exists(`${rel}/${n}.py`) ?? this.fx.exists(`${rel}/${n}/__init__.py`);
      if (c) sub.set(n, c);
    }
    return { file: this.fx.exists(`${rel}.py`) ?? this.fx.exists(`${rel}/__init__.py`) ?? undefined, sub };
  }
}

// ===================================================================== PHP / JVM / .NET types

/** Declared types by fully-qualified name, by namespace and by short name; JVM files by package. */
class TypeIndex {
  readonly fqcn = new Map<string, string>();
  readonly nsTypes = new Map<string, Map<string, string>>(); // namespace -> type -> file
  readonly pkgFiles = new Map<string, string[]>();
  readonly declaredByName = new Map<string, string[]>();

  constructor(files: ParsedFile[], private readonly project: ProjectInfo, private readonly fx: FileIndex) {
    for (const f of files) {
      const sep = f.language === 'php' ? '\\' : '.';
      for (const t of f.declaredTypes) {
        if (f.namespace) {
          this.fqcn.set(`${f.namespace}${sep}${t}`, f.path);
          const m = this.nsTypes.get(f.namespace) ?? new Map<string, string>();
          if (!m.has(t)) m.set(t, f.path);
          this.nsTypes.set(f.namespace, m);
        }
        pushTo(this.declaredByName, t, f.path);
      }
      if (f.packageName && (f.language === 'java' || f.language === 'kotlin')) pushTo(this.pkgFiles, f.packageName, f.path);
    }
  }

  /** Whether the project declares types in a C# namespace or below it. */
  hasNamespace(name: string): boolean {
    return this.nsTypes.has(name) || [...this.nsTypes.keys()].some((n) => n.startsWith(`${name}.`));
  }

  /** PHP class file via composer PSR-4 prefixes, falling back to the Laravel `App\` → `app/` convention. */
  psr4(fq: string): string | null {
    for (const p of this.project.composerPsr4) {
      if (!fq.startsWith(p.prefix)) continue;
      const c = this.fx.exists(`${p.dir ? p.dir + '/' : ''}${fq.slice(p.prefix.length).replace(/\\/g, '/')}.php`);
      if (c) return c;
    }
    return this.fx.exists(`${fq.replace(/^App\\/, 'app/').replace(/\\/g, '/')}.php`);
  }

  php(fq: string): string | null {
    return this.fqcn.get(fq) ?? this.psr4(fq);
  }
}

/** `A.B.C`, `A.B` and `A`: code in a C# namespace sees the types of those around it. */
function enclosingNamespaces(name: string): string[] {
  const parts = name.split('.');
  return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('.')), ''];
}

// ===================================================================== linking

interface TypeRefTarget { target: string; certainty: 'confirmed' | 'inferred'; confidence: number; why: string }

/** Turns each file's imports and type references into file edges, bindings, externals and unresolved entries. */
class Linker {
  readonly res: ResolveResult = { edges: [], externals: new Map(), unresolved: [], bindings: new Map(), builtins: 0, resolve: () => undefined, scriptSource: () => undefined, fqcn: new Map(), declaredByName: new Map(), pyModule: () => undefined };
  private readonly edgeKeys = new Set<string>();
  private readonly byPath: Map<string, ParsedFile>;
  /** C#: namespaces that one file opens for the whole project. */
  private readonly globalUsings: string[];
  private readonly goDirFiles = new Map<string, string[]>();
  private readonly linkers: Map<string, (f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string) => void>;

  constructor(files: ParsedFile[], private readonly project: ProjectInfo, private readonly fx: FileIndex, private readonly js: JsResolver, private readonly py: PyResolver, private readonly types: TypeIndex) {
    this.byPath = new Map(files.map((f) => [f.path, f]));
    this.globalUsings = files.flatMap((f) => (f.meta.globalUsings as string[] | undefined) ?? []);
    for (const f of files) if (f.language === 'go' && !f.isTest) pushTo(this.goDirFiles, dirOf(f.path), f.path);
    const jsLike = this.linkJs.bind(this);
    const jvm = this.linkJvm.bind(this);
    const includes = new Includes(files).linker(this);
    this.linkers = new Map(Object.entries({
      typescript: jsLike, javascript: jsLike, vue: jsLike, svelte: jsLike, css: jsLike, html: jsLike, erb: jsLike,
      python: this.linkPython.bind(this), php: this.linkPhp.bind(this), java: jvm, kotlin: jvm,
      csharp: this.linkCsharp.bind(this), go: this.linkGo.bind(this), ruby: this.linkRuby.bind(this),
      dart: this.linkDart.bind(this), rust: new RustModules(files, project).linker(this), c: includes, cpp: includes,
    }));
  }

  link(f: ParsedFile): void {
    const linkImport = this.linkers.get(f.language) ?? this.linkRelative.bind(this);
    for (const imp of f.imports) linkImport(f, imp, EDGE_TYPE_OF_KIND.get(imp.kind) ?? 'imports', `${imp.kind} "${imp.specifier}" (line ${imp.line})`);
    if (f.typeRefs.length && TYPE_REF_LANGS.has(f.language)) this.linkTypeRefs(f);
  }

  // ---------------------------------------------------------------- recording

  addEdge(e: FileEdge): void {
    if (e.from === e.to) return;
    const k = `${e.from}|${e.to}|${e.type}`;
    if (this.edgeKeys.has(k)) return;
    this.edgeKeys.add(k);
    this.res.edges.push(e);
  }

  confirmed(f: ParsedFile, to: string, type: EdgeType, evidence: string, line: number | undefined, confidence = 1): void {
    this.addEdge({ from: f.path, to, type, certainty: 'confirmed', confidence, evidence, line });
  }

  addExternal(name: string, ecosystem: string, from: string): void {
    const ex = this.res.externals.get(name) ?? { ecosystem, files: new Set<string>() };
    ex.files.add(from);
    this.res.externals.set(name, ex);
  }

  bind(from: string, local: string, b: Binding): void {
    let m = this.res.bindings.get(from);
    if (!m) this.res.bindings.set(from, (m = new Map()));
    pushTo(m, local, b);
  }

  unresolved(f: ParsedFile, imp: ImportRef): void {
    this.res.unresolved.push({ from: f.path, specifier: imp.specifier, line: imp.line });
  }

  // ---------------------------------------------------------------- per language

  private linkJs(f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string): void {
    const r = f.language === 'css' || f.language === 'html' ? this.js.resolveAsset(f.path, imp.specifier) : this.js.resolve(f.path, imp.specifier);
    if (r.file) {
      this.addEdge({ from: f.path, to: r.file, type, certainty: r.guess ? 'inferred' : 'confirmed', confidence: r.guess ? 0.8 : 1, evidence: r.via ? `${ev} via ${r.via}` : ev, line: imp.line });
      for (const [local, name] of Object.entries(imp.locals)) this.bind(f.path, local, { file: r.file, name, guess: r.guess });
    } else if (r.builtin) this.res.builtins++;
    else if (r.external) this.addExternal(r.external, 'npm', f.path);
    else if (imp.specifier.startsWith('.')) this.unresolved(f, imp);
  }

  private linkPython(f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string): void {
    const r = this.py.resolve(f.path, imp.specifier, Object.values(imp.locals).filter((n) => n !== '*'));
    if (r.builtin) { this.res.builtins++; return; }
    if (r.external) { this.addExternal(r.external, 'pypi', f.path); return; }
    if (!r.file && !r.sub?.size) { this.unresolved(f, imp); return; }
    if (r.file) this.confirmed(f, r.file, type, ev, imp.line);
    for (const [n, file] of r.sub ?? []) this.confirmed(f, file, type, `from ${imp.specifier} import ${n}`, imp.line);
    for (const [local, name] of Object.entries(imp.locals)) {
      // `from pkg import submodule` binds the module itself; otherwise the name inside the module
      const subFile = r.sub?.get(name);
      if (subFile) this.bind(f.path, local, { file: subFile, name: '*' });
      else if (r.file) this.bind(f.path, local, { file: r.file, name });
    }
  }

  private linkPhp(f: ParsedFile, imp: ImportRef, _type: EdgeType, ev: string): void {
    if (imp.kind === 'include') {
      const c = this.fx.exists(path.posix.join(path.posix.dirname(f.path), imp.specifier));
      if (c) this.confirmed(f, c, 'includes', ev, imp.line);
      return;
    }
    const target = this.types.php(imp.specifier);
    if (!target) { this.addExternal(imp.specifier.split('\\').slice(0, 2).join('\\'), 'composer', f.path); return; }
    this.confirmed(f, target, 'imports', `use ${imp.specifier}`, imp.line);
    for (const local of Object.keys(imp.locals)) this.bind(f.path, local, { file: target, name: imp.specifier.split('\\').pop()! });
  }

  private linkJvm(f: ParsedFile, imp: ImportRef): void {
    if (imp.specifier.endsWith('.*')) { this.linkJvmWildcard(f, imp); return; }
    // a nested type, `a.b.Outer.Inner`, is declared in the package of its outer type
    const target = this.types.fqcn.get(imp.specifier) ?? this.types.fqcn.get(imp.specifier.replace(/\.[A-Z]\w*(?=\.[A-Z]\w*$)/, ''));
    if (target) {
      this.confirmed(f, target, 'imports', `import ${imp.specifier}`, imp.line);
      for (const [local, name] of Object.entries(imp.locals)) this.bind(f.path, local, { file: target, name });
    } else if (!/^(java|javax|kotlin|jakarta|android)\./.test(imp.specifier)) this.addExternal(imp.specifier.split('.').slice(0, 3).join('.'), 'maven', f.path);
  }

  /** `import pkg.*` links only the package files whose types this file references. */
  private linkJvmWildcard(f: ParsedFile, imp: ImportRef): void {
    const pkg = imp.specifier.slice(0, -2);
    const pf = this.types.pkgFiles.get(pkg);
    if (!pf) {
      if (!/^(java|javax|kotlin|jakarta)\./.test(pkg)) this.addExternal(pkg.split('.').slice(0, 3).join('.'), 'maven', f.path);
      return;
    }
    for (const t of pf) {
      const used = this.byPath.get(t)!.declaredTypes.filter((d) => f.typeRefs.includes(d));
      if (!used.length) continue;
      this.confirmed(f, t, 'imports', `import ${imp.specifier} (type referenced)`, imp.line, 0.9);
      // a type of the file's own package has precedence over a wildcard import
      for (const name of used) if (!this.types.fqcn.has(`${f.packageName}.${name}`)) this.bind(f.path, name, { file: t, name });
    }
  }

  private linkCsharp(f: ParsedFile, imp: ImportRef): void {
    const type = this.types.fqcn.get(imp.specifier); // `using Money = Shop.Core.Money` and `using static Shop.Core.Money`
    if (type) {
      this.confirmed(f, type, 'imports', `using ${imp.specifier}`, imp.line);
      for (const [local, name] of Object.entries(imp.locals)) this.bind(f.path, local, { file: type, name });
    } else if (!this.types.hasNamespace(imp.specifier) && !/^(System|Microsoft)(\.|$)/.test(imp.specifier)) this.addExternal(imp.specifier.split('.').slice(0, 2).join('.'), 'nuget', f.path);
  }

  private linkGo(f: ParsedFile, imp: ImportRef): void {
    const mod = this.project.goModules.find((m) => imp.specifier === m.module || imp.specifier.startsWith(m.module + '/'));
    if (!mod) {
      if (!GO_STDLIB_FIRST.test(imp.specifier.split('/')[0])) this.addExternal(imp.specifier.split('/').slice(0, 3).join('/'), 'go', f.path);
      else this.res.builtins++;
      return;
    }
    const dir = path.posix.join(mod.dir, imp.specifier.slice(mod.module.length).replace(/^\//, '')).replace(/^\.$/, '');
    const pfiles = this.goDirFiles.get(dir) ?? [];
    if (!pfiles.length) { this.unresolved(f, imp); return; }
    const alias = Object.keys(imp.locals)[0];
    const referenced = new Set(f.selectorRefs.filter((s) => s.startsWith(alias + '.')).map((s) => s.split('.')[1]));
    let linked = 0;
    for (const pf of pfiles) {
      // a Go package spans its directory: link the files declaring the selectors this file uses
      const target = this.byPath.get(pf)!;
      const names = new Set([...target.symbols.filter((s) => s.exported).map((s) => s.name), ...target.declaredTypes]);
      const hit = [...referenced].filter((r) => names.has(r));
      if (hit.length) {
        this.confirmed(f, pf, 'imports', `import "${imp.specifier}" uses ${hit.slice(0, 3).join(', ')}`, imp.line);
        linked++;
      }
      this.bind(f.path, alias, { file: pf, name: '*' });
    }
    if (!linked) for (const pf of pfiles) this.addEdge({ from: f.path, to: pf, type: 'imports', certainty: 'inferred', confidence: 0.5, evidence: `import "${imp.specifier}" (package-level; no symbol reference resolved)`, line: imp.line });
  }

  private linkRuby(f: ParsedFile, imp: ImportRef, _type: EdgeType, ev: string): void {
    const base = imp.specifier.startsWith('.') ? path.posix.join(path.posix.dirname(f.path), imp.specifier) : imp.specifier;
    const c = this.fx.exists(base.endsWith('.rb') ? base : base + '.rb') ?? this.fx.exists(`lib/${imp.specifier}.rb`) ?? this.fx.exists(`app/${imp.specifier}.rb`);
    if (c) this.confirmed(f, c, 'requires', ev, imp.line);
    else if (!imp.specifier.startsWith('.')) this.addExternal(imp.specifier.split('/')[0], 'gem', f.path);
    else this.unresolved(f, imp);
  }

  private linkDart(f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string): void {
    let target: string | null;
    const pm = imp.specifier.match(/^package:([\w_]+)\/(.+)$/);
    if (pm) {
      const pkg = this.project.dartPackages.find((p) => p.name === pm[1]);
      if (!pkg) { this.addExternal(pm[1], 'pub', f.path); return; }
      target = this.fx.exists(path.posix.join(pkg.dir, 'lib', pm[2]));
    } else target = this.fx.exists(path.posix.join(path.posix.dirname(f.path), imp.specifier));
    if (!target) { this.unresolved(f, imp); return; }
    this.confirmed(f, target, type, ev, imp.line);
    // Dart imports expose every declared type of the library
    for (const t of this.byPath.get(target)!.declaredTypes) this.bind(f.path, t, { file: target, name: t });
  }

  private linkRelative(f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string): void {
    const c = imp.specifier.startsWith('.') ? this.fx.exists(path.posix.join(path.posix.dirname(f.path), imp.specifier)) : null;
    if (c) this.confirmed(f, c, type, ev, imp.line);
  }

  // ---------------------------------------------------------------- type references

  /** Type references (same namespace/package, Rails autoload, C# usings) link files without an import. */
  private linkTypeRefs(f: ParsedFile): void {
    const usings = f.language === 'csharp' ? new Set([...enclosingNamespaces(f.namespace ?? ''), ...f.imports.map((i) => i.specifier), ...this.globalUsings]) : new Set<string>();
    for (const ref of f.typeRefs) {
      const t = this.typeRefTarget(f, ref, usings);
      if (!t || t.target === f.path) continue;
      if (!this.edgeKeys.has(`${f.path}|${t.target}|imports`)) this.addEdge({ from: f.path, to: t.target, type: 'references', certainty: t.certainty, confidence: t.confidence, evidence: t.why });
      const name = ref.split('\\').pop()!;
      this.bind(f.path, name, { file: t.target, name });
    }
  }

  private typeRefTarget(f: ParsedFile, ref: string, usings: Set<string>): TypeRefTarget | undefined {
    switch (f.language) {
      case 'php': {
        const target = this.types.php(ref);
        return target ? { target, certainty: 'confirmed', confidence: 0.9, why: `class reference ${ref}` } : undefined;
      }
      case 'java': case 'kotlin': {
        const target = f.packageName ? this.types.fqcn.get(`${f.packageName}.${ref}`) : undefined;
        return target ? { target, certainty: 'confirmed', confidence: 0.9, why: `same-package type ${ref}` } : undefined;
      }
      case 'csharp': {
        for (const ns of usings) {
          const target = this.types.nsTypes.get(ns)?.get(ref);
          if (target) return { target, certainty: 'confirmed', confidence: 0.9, why: `type ${ref} via namespace ${ns || '(same)'}` };
        }
        return undefined;
      }
      case 'ruby': {
        const c = this.types.declaredByName.get(ref);
        return c?.length === 1 ? { target: c[0], certainty: 'inferred', confidence: 0.7, why: `constant ${ref} (Rails autoload convention)` } : undefined;
      }
      default:
        return undefined;
    }
  }
}

export function resolveDependencies(root: string, files: ParsedFile[], project: ProjectInfo): ResolveResult {
  const fx = new FileIndex(files);
  const js = new JsResolver(root, project, fx);
  const py = new PyResolver(files, fx);
  const types = new TypeIndex(files, project, fx);
  const linker = new Linker(files, project, fx, js, py, types);
  for (const f of files) linker.link(f);
  const res = linker.res;
  res.resolve = (from, spec) => js.resolve(from, spec).file;
  res.scriptSource = (from, spec) => js.scriptSource(from, spec);
  res.fqcn = types.fqcn;
  res.declaredByName = types.declaredByName;
  res.pyModule = (from, dotted) => py.module(from, dotted);
  return res;
}
