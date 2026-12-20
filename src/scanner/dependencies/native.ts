import path from 'node:path';
import type { ImportRef, ParsedFile } from '../ir.js';
import type { ProjectInfo } from '../discovery/project.js';
import type { Binding, EdgeType, FileEdge, ResolveResult } from './resolver.js';

/** Finds the files behind `#include` in C and C++, and behind `mod` and `use` in Rust. */

/** Where the links are recorded; the `Linker` of the resolver. */
interface Sink {
  readonly res: ResolveResult;
  addEdge(e: FileEdge): void;
  confirmed(f: ParsedFile, to: string, type: EdgeType, evidence: string, line: number | undefined, confidence?: number): void;
  addExternal(name: string, ecosystem: string, from: string): void;
  bind(from: string, local: string, b: Binding): void;
  unresolved(f: ParsedFile, imp: ImportRef): void;
}
type LinkImport = (f: ParsedFile, imp: ImportRef, type: EdgeType, ev: string) => void;

const { dirname, join, basename } = path.posix;

// ===================================================================== C and C++

const SYSTEM_HEADER = /^(?:sys|linux|asm|arpa|net|netinet|mach|bits|experimental)\/|^(?:assert|complex|ctype|errno|fenv|float|inttypes|iso646|limits|locale|math|setjmp|signal|stdalign|stdarg|stdatomic|stdbool|stddef|stdint|stdio|stdlib|stdnoreturn|string|strings|tgmath|threads|time|uchar|wchar|wctype|unistd|fcntl|pthread|dirent|dlfcn|getopt|glob|grp|libgen|netdb|poll|pwd|sched|semaphore|spawn|syslog|termios|ucontext|utime|malloc|alloca|memory|io|direct|process|conio|windows|winsock2?|ws2tcpip|intrin|tchar|shlobj|shellapi|xmmintrin|emmintrin|immintrin|arm_neon)\.h$|^[a-z_]+$/i;

export class Includes {
  private readonly paths: Set<string>;
  private readonly byName = new Map<string, string[]>();

  constructor(files: ParsedFile[]) {
    const c = files.filter((f) => f.language === 'c' || f.language === 'cpp');
    this.paths = new Set(c.map((f) => f.path));
    for (const { path: p } of c) this.byName.set(basename(p), [...(this.byName.get(basename(p)) ?? []), p]);
  }

  linker(sink: Sink): LinkImport {
    return (f, imp, _type, ev) => {
      const quoted = !imp.specifier.startsWith('<'), wanted = imp.specifier.replace(/^<|>$/g, '');
      const beside = quoted ? join(dirname(f.path), wanted) : '';
      const found = this.paths.has(beside) ? [beside] : SYSTEM_HEADER.test(wanted) && !quoted ? [] : this.onPath(wanted, f.path);
      if (found.length) {
        const only = found.length === 1;
        sink.addEdge({ from: f.path, to: found[0], type: 'includes', certainty: only ? 'confirmed' : 'inferred', confidence: only ? 1 : 0.7, evidence: only ? `#${ev}` : `#${ev}, the closest of ${found.length} files with this name`, line: imp.line });
        sink.bind(f.path, '*', { file: found[0], name: '*', guess: !only });
      } else if (SYSTEM_HEADER.test(wanted)) sink.res.builtins++;
      else if (!quoted || wanted.includes('/')) sink.addExternal(wanted.split('/')[0].replace(/\.\w+$/, ''), 'c', f.path);
      else sink.unresolved(f, imp);
    };
  }

  /** Files that some include directory would make available under this name, the closest first. */
  private onPath(wanted: string, from: string): string[] {
    const name = wanted.replace(/^(?:\.\.?\/)+/, '');
    const near = (p: string) => { const a = p.split('/'), b = from.split('/'); let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
    return (this.byName.get(basename(name)) ?? []).filter((p) => p !== from && (p === name || p.endsWith(`/${name}`))).sort((a, b) => near(b) - near(a) || a.length - b.length);
  }
}

// ===================================================================== Rust

const RUST_BUILTIN = new Set(['std', 'core', 'alloc', 'proc_macro', 'test']);
/** Files that hold the root of their own crate, or are `mod.rs`: their modules lie beside them. */
const isRoot = (file: string): boolean => /(^|\/)(lib|main|build)\.rs$|(^|\/)(tests|examples|benches|src\/bin)\/[^/]+\.rs$/.test(file);

export class RustModules {
  private readonly paths: Set<string>;
  /** Modules placed elsewhere with `#[path = "…"]`, by file and name. */
  private readonly moved = new Map<string, string>();
  private readonly crates: Map<string, string>;

  constructor(files: ParsedFile[], project: ProjectInfo) {
    const rust = files.filter((f) => f.language === 'rust');
    this.paths = new Set(rust.map((f) => f.path));
    this.crates = new Map(project.cargoCrates.map((c) => [c.name, c.lib]));
    for (const f of rust) for (const imp of f.imports) {
      const target = imp.specifier.startsWith('file:') ? join(dirname(f.path), imp.specifier.slice(5)) : '';
      if (this.paths.has(target)) this.moved.set(`${f.path}|${Object.keys(imp.locals)[0]}`, target);
    }
  }

  linker(sink: Sink): LinkImport {
    return (f, imp) => {
      const [local, name] = Object.entries(imp.locals)[0];
      if (/^(mod|file):/.test(imp.specifier)) { this.declared(sink, f, imp, local); return; }
      const segments = imp.specifier.split('::');
      const found = this.follow(f.path, segments);
      if (!found) { this.outside(sink, f, imp, segments[0]); return; }
      const { file, rest } = found;
      const named = rest.find((s) => /^[A-Z]/.test(s)) ?? rest[rest.length - 1];
      // a module uses and passes on what lies in its own submodules, which makes up the module rather than a cycle
      sink.confirmed(f, file, this.within(file, f.path) ? 'mounts' : 'imports', `use ${imp.specifier}${name === '*' ? '::*' : ''}`, imp.line);
      if (!rest.length) sink.bind(f.path, local, { file, name: '*' });
      else if (local !== '*') sink.bind(f.path, local, { file, name: named });
    };
  }

  private declared(sink: Sink, f: ParsedFile, imp: ImportRef, name: string): void {
    const file = this.child(f.path, name);
    if (!file) { sink.unresolved(f, { ...imp, specifier: `mod ${name}` }); return; }
    sink.confirmed(f, file, 'mounts', `mod ${name}`, imp.line);
    sink.bind(f.path, name, { file, name: '*' });
  }

  private outside(sink: Sink, f: ParsedFile, imp: ImportRef, first: string): void {
    if (RUST_BUILTIN.has(first)) sink.res.builtins++;
    else if (/^(crate|self|super)$/.test(first)) sink.unresolved(f, imp);
    else if (/^[a-z]/.test(first) && !Object.prototype.hasOwnProperty.call(f.meta.aliases ?? {}, first)) sink.addExternal(first, 'cargo', f.path);
  }

  /** The file that a path leads to, and the names left over, which that file declares. */
  private follow(from: string, segments: string[]): { file: string; rest: string[] } | undefined {
    let file: string | undefined = from, i = 0;
    if (segments[0] === 'crate') { file = this.rootOf(from); i = 1; }
    else if (segments[0] === 'self') i = 1;
    else if (segments[0] === 'super') for (; segments[i] === 'super'; i++) file = file && this.parent(file);
    else if (!this.child(from, segments[0])) {
      const lib = this.crates.get(segments[0]);
      file = lib && this.paths.has(lib) ? lib : undefined;
      i = 1;
    }
    for (; file && i < segments.length; i++) {
      const next = this.child(file, segments[i]);
      if (!next) break;
      file = next;
    }
    return file ? { file, rest: segments.slice(i) } : undefined;
  }

  private child(file: string, name: string): string | undefined {
    const moved = this.moved.get(`${file}|${name}`);
    if (moved) return moved;
    const dir = isRoot(file) || basename(file) === 'mod.rs' ? dirname(file) : file.slice(0, -3);
    return [join(dir, `${name}.rs`), join(dir, name, 'mod.rs')].find((p) => p !== file && this.paths.has(p));
  }

  private parent(file: string): string | undefined {
    if (isRoot(file)) return undefined;
    const dir = basename(file) === 'mod.rs' ? dirname(dirname(file)) : dirname(file);
    return [join(dir, 'mod.rs'), dir === '.' ? '' : `${dir}.rs`, join(dir, 'lib.rs'), join(dir, 'main.rs')].find((p) => p !== file && this.paths.has(p));
  }

  private within(file: string, module: string): boolean {
    let at = file;
    for (let up = this.parent(at), i = 0; up && i < 50; up = this.parent(at), i++) { if (up === module) return true; at = up; }
    return false;
  }

  private rootOf(file: string): string {
    let at = file;
    for (let up = this.parent(at), i = 0; up && i < 50; up = this.parent(at), i++) at = up;
    return at;
  }
}
