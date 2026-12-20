import type { ParsedFile } from '../scanner/ir.js';
import type { Located, SymbolLookup } from './type-resolver.js';

/**
 * C and C++: what a name means in a file. A name is visible when the file, or a header it includes, declares it; the
 * function itself is usually defined in another file, which the linker finds by name and so does this.
 */
export class CScope {
  private readonly definitions = new Map<string, Located[]>();
  private readonly namespaces = new Set<string>();
  private readonly promised = new Map<string, Set<string>>();
  private visibleFrom = new Map<string, Set<string>>();

  constructor(files: ParsedFile[], private readonly byPath: Map<string, ParsedFile>, private readonly symbols: SymbolLookup) {
    for (const f of files) {
      if (!isC(f.language)) continue;
      for (const n of (f.meta.namespaces as string[] | undefined) ?? []) this.namespaces.add(n);
      this.promised.set(f.path, new Set((f.meta.promised as string[] | undefined) ?? []));
      for (const sym of f.symbols) if (!sym.parent && !sym.qname.includes('#')) this.definitions.set(sym.name, [...(this.definitions.get(sym.name) ?? []), { file: f.path, sym }]);
    }
  }

  isNamespace(name: string): boolean { return this.namespaces.has(name); }

  /** The definition that `name` refers to in `file`; `choice` is set when several files define it. */
  lookup(file: string, name: string): { at: Located; choice?: number } | undefined {
    const all = this.definitions.get(name);
    if (!all) return undefined;
    const visible = this.visible(file);
    const near = all.filter((d) => visible.has(d.file));
    const seen = near.find((d) => !d.sym.typing?.outer) ?? near[0]; // a nested class only when nothing else has the name
    if (seen && (!seen.sym.typing?.outer || seen.file === file)) return { at: seen };
    const isTest = this.byPath.get(file)!.isTest;
    const found = all.filter((d) => d.sym.exported && !d.sym.typing?.outer && (isTest || !this.byPath.get(d.file)!.isTest));
    const header = [...visible].find((v) => this.promised.get(v)?.has(name));
    if (!found.length || !header) return undefined;
    found.sort((a, b) => shared(b.file, header) - shared(a.file, header));
    return { at: found[0], ...(found.length > 1 ? { choice: found.length } : {}) };
  }

  /** Where `name` is another name for a type, as with `typedef`. */
  alias(file: string, name: string): { file: string; text: string } | undefined {
    for (const v of this.visible(file)) {
      const aliases = this.byPath.get(v)!.meta.aliases as Record<string, string> | undefined;
      if (aliases && Object.prototype.hasOwnProperty.call(aliases, name)) return { file: v, text: aliases[name] };
    }
    return undefined;
  }

  /** The file with everything it includes, directly or not. */
  visible(file: string): Set<string> {
    const known = this.visibleFrom.get(file);
    if (known) return known;
    const all = new Set([file]);
    for (const at of all) {
      if (all.size > MAX_VISIBLE) break;
      for (const b of this.symbols.bindings(at, '*')) all.add(b.file);
    }
    if (this.visibleFrom.size > 200) this.visibleFrom = new Map(); // calls are resolved file by file
    this.visibleFrom.set(file, all);
    return all;
  }
}

const MAX_VISIBLE = 2000;
export const isC = (language: string): boolean => language === 'c' || language === 'cpp';

/** How many folders two paths have in common. */
function shared(a: string, b: string): number {
  const x = a.split('/'), y = b.split('/');
  let i = 0;
  while (i < x.length - 1 && x[i] === y[i]) i++;
  return i;
}
