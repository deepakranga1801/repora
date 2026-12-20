import path from 'node:path';
import { plainName, type ParsedFile, type SymbolInfo } from '../scanner/ir.js';
import type { Binding } from '../scanner/dependencies/resolver.js';
import { CScope, isC } from './c-scope.js';
import type { Certainty } from './types.js';

/**
 * Works out what an expression such as `self.repo.find().save` refers to, from the types that the
 * parsers with a syntax tree record. A step that cannot be established ends the search: nothing is matched by name alone here.
 */

/** A declared symbol and the file it is in. */
export interface Located { file: string; sym: SymbolInfo }

/** What a reference points to, with the reason in words. */
export interface Target { id: string; certainty: Certainty; confidence: number; why: string }

type Value = (
  | { kind: 'object'; of: Located; many?: boolean; inheritedOnly?: boolean }
  | { kind: 'class'; of: Located }
  | { kind: 'callable'; target?: Target; of?: Located; returns: () => Value | undefined }
  | { kind: 'module'; files: string[] }
  /** C++ and C#: the first part of `ns::name`. */
  | { kind: 'namespace'; file: string }
  /** Known to live outside the project. */
  | { kind: 'external' }
) & {
  /** Set when it rests on a suggestion, such as a default value, rather than on a declaration. */
  suggested?: boolean;
};

type ValueOf<K extends Value['kind']> = Value & { kind: K };

/** What the type resolver needs from the symbol index. */
export interface SymbolLookup {
  symbol(file: string, qname: string): SymbolInfo | undefined;
  topLevel(file: string, name: string): SymbolInfo | undefined;
  bindings(file: string, local: string): Binding[];
  lookupExport(file: string, name: string): string | null;
  /** Whether any file declares a class with this name. */
  isDeclared(cls: string): boolean;
  byId(id: string): Located | undefined;
  idOf(at: Located): string;
}

export const TYPED_LANGUAGES = new Set(['python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp', 'php']);
/** Members can be used without `this`. */
const IMPLICIT_THIS = new Set(['java', 'cpp', 'csharp']);
/** Several methods of a class can have the same name. */
const OVERLOADS = new Set(['java', 'cpp', 'csharp']);
/** What is called and what is read are separate names. */
const SEPARATE_CALLS = new Set(['java', 'php', 'csharp']);
/** Methods can be written outside the file that declares their class. */
const SPLIT_CLASSES = new Set(['rust', 'cpp']);
/** A name that cannot be found may still belong to the project: a wildcard import, a macro or an include path hides it. */
const OPEN_NAMES = new Set(['java', 'csharp', 'c', 'cpp']);
const FUNCTION_KINDS = new Set(['function', 'method', 'route', 'middleware', 'job']);
const EXTERNAL: Value = { kind: 'external' };

/** Methods of a collection, query or Optional that return one of its items. */
const ITEM_METHODS = new Set(['get', 'first', 'last', 'pop', 'one', 'one_or_none', 'scalar_one', 'scalar_one_or_none', 'orElse', 'orElseGet', 'orElseThrow', 'getFirst', 'getLast', 'next', 'poll', 'peek', 'remove', 'unwrap', 'expect', 'unwrap_or', 'unwrap_or_else', 'unwrap_or_default', 'get_mut', 'first_mut', 'last_mut', 'swap_remove', 'pop_front', 'pop_back', 'at', 'front', 'back', 'top', 'value', 'First', 'FirstOrDefault', 'Last', 'LastOrDefault', 'Single', 'SingleOrDefault', 'Find', 'FirstAsync', 'FirstOrDefaultAsync', 'SingleAsync', 'SingleOrDefaultAsync', 'FindAsync', 'ElementAt', 'Dequeue', 'Pop', 'Peek', 'find', 'firstOrFail', 'findOrFail', 'sole', 'shift', 'current', 'end', 'reset']);
/** Methods that return the same items, or some of them. */
const SAME_ITEMS = new Set(['all', 'filter', 'exclude', 'order_by', 'limit', 'offset', 'distinct', 'copy', 'values', 'stream', 'parallelStream', 'sorted', 'skip', 'toList', 'findFirst', 'findAny', 'iterator', 'getContent', 'iter', 'iter_mut', 'into_iter', 'as_ref', 'as_mut', 'as_deref', 'cloned', 'copied', 'clone', 'ok', 'ok_or', 'ok_or_else', 'or_else', 'map_err', 'context', 'with_context', 'take', 'lock', 'read', 'write', 'upgrade', 'rev', 'to_vec', 'Where', 'OrderBy', 'OrderByDescending', 'ThenBy', 'Skip', 'Take', 'ToList', 'ToArray', 'ToListAsync', 'ToArrayAsync', 'AsNoTracking', 'AsQueryable', 'AsEnumerable', 'Include', 'ThenInclude', 'Distinct', 'Reverse', 'Concat', 'where', 'with', 'orderBy', 'latest', 'reverse', 'sort', 'sortBy', 'unique', 'get', 'toArray']);
const MAX_CHAIN = 600;
const MAX_BASES = 40;

const own = <T>(o: Record<string, T> | undefined, key: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);
/** Kinds also describe roles: a middleware or a job can be a function or a class. */
const isFunction = (s: SymbolInfo): boolean => FUNCTION_KINDS.has(s.kind) && !/^(class|record|enum|interface) /.test(s.signature);

/** Whether a method can be called with this many arguments. */
function acceptsCount(s: SymbolInfo, args: number): boolean {
  const required = s.params - (s.typing?.optional ?? 0);
  return s.signature.includes('...') || /\(.*\bparams\s/.test(s.signature) ? args >= required - 1 : args >= required && args <= s.params;
}

/** 1 for a Go file that a plain build leaves out, which then only counts when nothing else declares a name. */
const isExcluded = (f: ParsedFile): number => (f.meta.goExcluded ? 1 : 0);

/** One step into a collection, query or Optional. */
function itemsStep(v: ValueOf<'object'>, part: string): Value {
  const item: Value = { kind: 'object', of: v.of };
  if (part === '[]') return item;
  if (ITEM_METHODS.has(part)) return { kind: 'callable', returns: () => item };
  return SAME_ITEMS.has(part) ? { kind: 'callable', returns: () => v } : EXTERNAL;
}

/** Notes where a method was found when that is a base of the class it is called on. */
function inheritedFrom(v: Value, base: Located, cls: Located): Value {
  if (base === cls || v.kind !== 'callable' || !v.target || v.target.why) return v;
  return { ...v, target: { ...v.target, why: base.sym.name === cls.sym.name ? `${cls.sym.name} continues in ${base.file}` : `${cls.sym.name} inherits it from ${base.sym.name}` } };
}

const suggest = (v: Value | undefined): Value | undefined => v && { ...v, suggested: true };
const collectionOf = (item: Value | undefined): Value | undefined => (item?.kind === 'object' ? { ...item, many: true } : item);

/** The value of a variable assigned more than once: known only if every assignment gives the same class. */
function agreed(values: (Value | undefined)[]): Value | undefined {
  const [first] = values;
  if (first?.kind === 'external') return values.every((v) => v?.kind === 'external') ? first : undefined;
  if (first?.kind !== 'object') return undefined;
  const same = values.every((v) => v?.kind === 'object' && v.of.sym === first.of.sym && !!v.many === !!first.many);
  return same ? { ...first, suggested: values.some((v) => v!.suggested) } : undefined;
}

/** Laravel: what the methods that every Eloquent model inherits return. Suggested, since the base class cannot be read. */
function eloquentResult(of: Located, name: string): Value | undefined {
  if (/^(find|findOrFail|first|firstOrFail|firstOrCreate|firstOrNew|updateOrCreate|create|make|sole|fresh|refresh)$/.test(name)) return { kind: 'object', of, suggested: true };
  return /^(query|where\w*|with\w*|all|get|latest|oldest|orderBy|findMany|paginate)$/.test(name) ? { kind: 'object', of, many: true, suggested: true } : undefined;
}

const add = (map: Map<string, Located[]>, key: string, at: Located): void => { map.set(key, [...(map.get(key) ?? []), at]); };

export class TypeResolver {
  private readonly memo = new Map<string, Value | undefined>();
  private readonly goSymbols = new Map<string, Located>();
  private readonly paths: Set<string>;
  private implementersByBase?: Map<string, Located[]>;
  /** Go variables declared outside functions, by package and name. */
  private readonly goVars = new Map<string, { file: string; type: string }>();
  private readonly c: CScope;
  /** Methods by class and name, for languages that let them live apart from the class. */
  private readonly apart = new Map<string, Located[]>();
  /** PHP classes and functions by full name, and C# classes by name for those in several parts. */
  private readonly phpNames = new Map<string, Located>();
  private readonly parts = new Map<string, Located[]>();
  /** C# methods that can be called on a type declared elsewhere. */
  private readonly extensions = new Map<string, Located[]>();
  private goMethods?: { type: Located; methods: Map<string, Located> }[];

  constructor(private readonly files: ParsedFile[], private readonly byPath: Map<string, ParsedFile>, private readonly symbols: SymbolLookup) {
    this.paths = new Set(byPath.keys());
    this.c = new CScope(files, byPath, symbols);
    for (const f of files) this.indexSpread(f);
    const go = files.filter((f) => f.language === 'go');
    for (const f of [...go].sort((a, b) => isExcluded(a) - isExcluded(b))) {
      for (const sym of f.symbols) {
        const key = this.goKey(f, sym.qname);
        if (!this.goSymbols.has(key)) this.goSymbols.set(key, { file: f.path, sym });
      }
      for (const [name, type] of Object.entries(f.vars ?? {})) {
        const key = this.goKey(f, name);
        if (!this.goVars.has(key)) this.goVars.set(key, { file: f.path, type });
      }
    }
  }

  /** Notes what the rest of the project can use from this file without an import, or under its full name. */
  private indexSpread(f: ParsedFile): void {
    for (const sym of f.symbols) {
      const at = { file: f.path, sym };
      if (SPLIT_CLASSES.has(f.language) && sym.parent && !sym.qname.includes('#')) add(this.apart, `${f.language}|${sym.qname}`, at);
      else if (f.language === 'php' && !sym.parent) this.phpNames.set(f.namespace ? `${f.namespace}\\${sym.name}` : sym.name, at);
      else if (sym.decorators.includes('extension')) add(this.extensions, sym.name, at);
      else if (sym.typing?.partial) add(this.parts, `${f.namespace}.${sym.qname}`, at);
    }
  }

  /** Symbol that calling `chain` reaches (with `args` arguments, if known); "external" when that is known to be outside the project; undefined when unknown. */
  target(file: string, ctx: SymbolInfo | undefined, chain: string, args?: number): Target | 'external' | undefined {
    if (chain.length > MAX_CHAIN) return undefined;
    const found = this.evaluate(file, ctx, chain, true);
    const extension = !found || found.kind === 'external' ? this.extensionMethod(chain) : undefined;
    if (extension) return extension;
    if (!found) return undefined;
    const v = args === undefined ? found : this.overload(found, args);
    if (v.kind === 'class') return { id: this.symbols.idOf(v.of), certainty: 'confirmed', confidence: 0.95, why: v.of.file === file ? 'same file' : `declared in ${v.of.file}` };
    return v.kind === 'callable' && v.target ? this.functionTarget(file, ctx, chain, v, v.target) : 'external';
  }

  /** C#: `services.AddShop()`, when the project has one extension method of that name. */
  private extensionMethod(chain: string): Target | undefined {
    const dot = chain.lastIndexOf('.'), all = dot > 0 ? this.extensions.get(chain.slice(dot + 1)) : undefined;
    if (!all || new Set(all.map((m) => m.sym.qname.replace(/#\d+$/, ''))).size !== 1) return undefined;
    return { id: this.symbols.idOf(all[0]), certainty: 'inferred', confidence: 0.75, why: `the only extension method called ${all[0].sym.name}` };
  }

  private functionTarget(file: string, ctx: SymbolInfo | undefined, chain: string, v: ValueOf<'callable'>, target: Target): Target | 'external' {
    // what a class inherits from outside, or leaves to its subclasses, is not a link to itself
    const around = this.classAround(file, ctx);
    if (around && target.id === this.symbols.idOf(around)) return 'external';
    const why = this.explain(file, chain, v);
    return v.suggested ? { ...target, certainty: 'inferred', confidence: 0.75, why: `${why}, judging by a default value or a naming convention` } : { ...target, why };
  }

  /** The overload that takes this many arguments. Argument types are not compared. */
  private overload(v: Value, args: number): Value {
    if (v.kind !== 'callable' || !v.of || !v.target) return v;
    const all = this.overloads(v.of);
    const fitting = all.filter((s) => acceptsCount(s, args));
    if (all.length < 2 || !fitting.length) return v;
    const of = { file: v.of.file, sym: fitting[0] };
    const which = `${all[0].qname} with ${args} argument${args === 1 ? '' : 's'}`;
    const found: Omit<Target, 'id'> = fitting.length === 1
      ? { certainty: 'confirmed', confidence: 0.9, why: `the overload of ${which}` }
      : { certainty: 'inferred', confidence: 0.75, why: `one of ${fitting.length} overloads of ${which}` };
    return { ...v, of, target: { id: this.symbols.idOf(of), ...found } };
  }

  /** All methods of the class with the same name; the later ones are called `name#2`, `name#3` and so on. */
  private overloads({ file, sym }: Located): SymbolInfo[] {
    const all: SymbolInfo[] = [];
    if (!OVERLOADS.has(this.language(file))) return all;
    const base = sym.qname.replace(/#\d+$/, '');
    for (let s = this.symbols.symbol(file, base); s; s = this.symbols.symbol(file, `${base}#${all.length + 1}`)) all.push(s);
    return all;
  }

  /** Whether `name` is a parameter or local variable where `ctx` is. */
  isVariable(file: string, ctx: SymbolInfo | undefined, name: string): boolean {
    for (let s = ctx; s; s = this.enclosing(file, s)) if (own(s.typing?.vars, name)) return true;
    return false;
  }

  private explain(file: string, chain: string, v: Value & { kind: 'callable' }): string {
    const target = v.target!;
    if (target.why) return target.why;
    const { of } = v;
    if (!of?.sym.parent || !chain.includes('.')) return of!.file === file ? 'same file' : `declared in ${of!.file}`;
    const receiver = plainName(chain.slice(0, chain.lastIndexOf('.')));
    if (receiver === 'self' || receiver === 'this') return of.file === file ? 'same class' : `inherited from ${of.sym.parent}`;
    return receiver.split('.').pop() === of.sym.parent ? `method of ${of.sym.parent}` : `${receiver.slice(-60)} is of type ${of.sym.parent}`;
  }

  // ------------------------------------------------------------------ evaluation

  /** `called` tells that the last name is called; Java and PHP allow a variable and a method of the same name. */
  private evaluate(file: string, ctx: SymbolInfo | undefined, chain: string, called = false): Value | undefined {
    const key = `${file}|${ctx?.qname ?? ''}|${chain}${called ? '|called' : ''}`;
    if (this.memo.has(key)) return this.memo.get(key);
    this.memo.set(key, undefined); // a definition that depends on itself has no known type
    const parts = chain.match(/\(\)|\[\]|[^.()[\]]+/g) ?? [''];
    const start = this.root(file, ctx, parts[0], parts.length > 1 ? parts[1] === '()' : called);
    const v = this.follow(start, parts.slice(this.startLength(start, parts)), called);
    this.memo.set(key, v);
    return v;
  }

  /** Applies the parts one after the other; a suggestion stays one all the way. */
  private follow(start: Value | undefined, parts: string[], called: boolean): Value | undefined {
    let v = start;
    for (const [i, part] of parts.entries()) {
      if (!v || v.kind === 'external') return v;
      const next: Value | undefined = this.step(v, part, i + 1 < parts.length ? parts[i + 1] === '()' : called);
      v = next && v.suggested ? { ...next, suggested: true } : next;
    }
    return v;
  }

  /** How many parts the start of a chain takes up: more than one for `super()` and for `package.module`. */
  private startLength(start: Value | undefined, parts: string[]): number {
    if (start?.kind === 'module') return this.skipPackages(start.files[0], parts);
    return parts[0] === 'super' && parts[1] === '()' ? 2 : 1;
  }

  /** After `import a.b.c`, the module is written `a.b.c`: returns the index of the first part after it. */
  private skipPackages(file: string, parts: string[]): number {
    if (this.byPath.get(file)!.language !== 'python') return 1;
    const segments = file.replace(/(\/__init__)?\.py$/, '').split('/');
    const from = segments.lastIndexOf(parts[0]);
    if (from < 0) return 1;
    const rest = segments.slice(from);
    return rest.every((s, i) => parts[i] === s) ? rest.length : 1;
  }

  private step(v: Value, part: string, called: boolean): Value | undefined {
    switch (v.kind) {
      case 'module': return this.moduleMember(v.files, part);
      case 'namespace': return this.fileLevelName(v.file, part);
      case 'class': return this.classStep(v, part, called);
      case 'callable': return this.callableStep(v, part);
      case 'object': return v.many ? itemsStep(v, part) : this.objectStep(v, part, called);
      default: return v;
    }
  }

  private classStep(v: ValueOf<'class'>, part: string, called: boolean): Value | undefined {
    if (part === '()') return { kind: 'object', of: v.of };
    return part === '[]' ? v : this.member(v.of, part, called);
  }

  private callableStep(v: ValueOf<'callable'>, part: string): Value | undefined {
    if (part === '()') return v.returns();
    if (part === '[]') return v;
    return (v.of && this.child(v.of, part)) || EXTERNAL;
  }

  private objectStep(v: ValueOf<'object'>, part: string, called: boolean): Value | undefined {
    return part === '()' || part === '[]' ? undefined : this.member(v.of, part, called, v.inheritedOnly);
  }

  /** Value of a type as the parsers write it (see `TypeText`). */
  private typeValue(file: string, ctx: SymbolInfo | undefined, text: string | undefined): Value | undefined {
    if (!text || text === '?') return undefined;
    if (text.includes('|')) return agreed(text.split('|').map((t) => this.typeValue(file, ctx, t)));
    if (text.startsWith('=')) return this.evaluate(file, ctx, text.slice(1));
    if (text.startsWith('~')) return suggest(this.typeValue(file, ctx, text.slice(1)));
    if (text.startsWith('[]')) return collectionOf(this.typeValue(file, ctx, text.slice(2)));
    return this.instanceOf(file, text);
  }

  /** An object of the class that `name` refers to in this file. */
  private instanceOf(file: string, name: string): Value | undefined {
    const alias = this.aliasOf(file, name);
    if (alias) return this.typeValue(alias.file, undefined, alias.text);
    const v = this.evaluate(file, undefined, name);
    if (v?.kind === 'class') return { kind: 'object', of: v.of };
    return v || OPEN_NAMES.has(this.language(file)) ? undefined : EXTERNAL;
  }

  /** Where `name` is declared to be another name for a type. */
  private aliasOf(file: string, name: string): { file: string; text: string } | undefined {
    const language = this.language(file);
    if (isC(language)) return this.c.alias(file, name);
    if (language !== 'rust') return undefined;
    const from = [{ file, name }, ...this.symbols.bindings(file, name)];
    for (const b of from) {
      const text = own(this.byPath.get(b.file)!.meta.aliases as Record<string, string> | undefined, b.name);
      if (text) return { file: b.file, text };
    }
    return undefined;
  }

  // ------------------------------------------------------------------ names

  /** What a plain name means where `ctx` is: variable, member of the class around it, declaration, import. */
  private root(file: string, ctx: SymbolInfo | undefined, name: string, called: boolean): Value | undefined {
    const isMethodCall = called && SEPARATE_CALLS.has(this.language(file));
    const local = isMethodCall ? undefined : this.localName(file, ctx, name);
    if (local) return local.value;
    const cls = this.classAround(file, ctx);
    if (/^(self|this|super)$/.test(name)) return cls && { kind: 'object', of: cls, inheritedOnly: name === 'super' };
    return (cls && this.implicitMember(cls, name, called)) ?? this.fileLevelName(file, name);
  }

  /** What a name means outside classes and functions. */
  private fileLevelName(file: string, name: string): Value | undefined {
    const variable = own(this.byPath.get(file)!.vars, name);
    if (variable) return this.typeValue(file, undefined, variable);
    return this.declared(file, name) ?? this.imported(file, name) ?? this.elsewhere(file, name);
  }

  /** A name that is neither declared nor imported in the file. */
  private elsewhere(file: string, name: string): Value | undefined {
    const alias = this.aliasOf(file, name);
    if (alias && !alias.text.startsWith('[]')) return this.evaluate(alias.file, undefined, alias.text);
    const language = this.language(file);
    if (isC(language) && this.c.isNamespace(name)) return { kind: 'namespace', file };
    return OPEN_NAMES.has(language) ? undefined : EXTERNAL;
  }

  /** Java, C++ and C#: a member written without `this`, of the class or of one around it. */
  private implicitMember(cls: Located, name: string, called: boolean): Value | undefined {
    if (!IMPLICIT_THIS.has(this.language(cls.file))) return undefined;
    const seen = new Set<SymbolInfo>();
    for (let c: Located | undefined = cls; c && !seen.has(c.sym); c = this.outerClass(c)) {
      seen.add(c.sym);
      const v = this.member(c, name, called);
      if (v && v.kind !== 'external') return v;
    }
    return undefined;
  }

  private outerClass({ file, sym }: Located): Located | undefined {
    const outer = sym.typing?.outer ? this.symbols.topLevel(file, sym.typing.outer) : undefined;
    return outer && { file, sym: outer };
  }

  /** A variable or nested function of `ctx` or of a function around it. Its value may be unknown, which still hides outer names. */
  private localName(file: string, ctx: SymbolInfo | undefined, name: string): { value: Value | undefined } | undefined {
    for (let s = ctx; s; s = this.enclosing(file, s)) {
      const type = own(s.typing?.vars, name);
      if (type) return { value: this.typeValue(file, s, type) };
      const nested = isFunction(s) ? this.symbols.symbol(file, `${s.qname}.${name}`) : undefined;
      if (nested) return { value: this.symbolValue({ file, sym: nested }) };
    }
    return undefined;
  }

  private declared(file: string, name: string): Value | undefined {
    const sym = this.symbols.topLevel(file, name);
    if (sym) return this.symbolValue({ file, sym });
    const f = this.byPath.get(file)!;
    if (isC(f.language)) return this.linked(file, name);
    if (f.language === 'php') { const at = this.phpNames.get(name) ?? this.phpNames.get(name.split('\\').pop()!); return at && this.isPhpName(at, name) ? this.symbolValue(at) : undefined; }
    const samePackage = f.language === 'go' ? this.goSymbols.get(this.goKey(f, name)) : undefined;
    if (samePackage) return this.symbolValue(samePackage);
    const variable = f.language === 'go' ? this.goVars.get(this.goKey(f, name)) : undefined;
    return variable && variable.file !== file ? this.typeValue(variable.file, undefined, variable.type) : undefined;
  }

  /** PHP looks for functions, but not for classes, outside the namespace too. */
  private isPhpName(at: Located, name: string): boolean {
    return this.phpNames.get(name) === at || (isFunction(at.sym) && !this.byPath.get(at.file)!.namespace);
  }

  /** C and C++: the definition behind a name that the file or one of its headers announces. */
  private linked(file: string, name: string): Value | undefined {
    const found = this.c.lookup(file, name);
    if (!found) return undefined;
    const v = this.symbolValue(found.at);
    if (!found.choice || v.kind !== 'callable') return v;
    return { ...v, target: { ...v.target!, certainty: 'inferred', confidence: 0.6, why: `one of ${found.choice} definitions of ${name}` } };
  }

  private imported(file: string, name: string): Value | undefined {
    const bindings = this.symbols.bindings(file, name);
    if (this.language(file) === 'go') return bindings.length ? { kind: 'module', files: this.builtFirst(bindings.map((b) => b.file)) } : undefined;
    for (const b of bindings) {
      const v = this.bound(b, 0);
      if (v) return v;
    }
    for (const b of this.symbols.bindings(file, '*')) {
      const v = this.exported(b.file, name, 0);
      if (v) return v;
    }
    return undefined;
  }

  private builtFirst(files: string[]): string[] { return files.sort((a, b) => isExcluded(this.byPath.get(a)!) - isExcluded(this.byPath.get(b)!)); }

  private bound(b: Binding, depth: number): Value | undefined {
    return b.name === '*' ? { kind: 'module', files: [b.file] } : this.exported(b.file, b.name, depth);
  }

  /** `name` as another file sees it: a declaration, a module-level variable or something that file imports itself. */
  private exported(file: string, name: string, depth: number): Value | undefined {
    if (depth > 5) return undefined;
    const id = this.symbols.lookupExport(file, name);
    const at = id ? this.symbols.byId(id) : undefined;
    if (at) return this.symbolValue(at);
    const type = own(this.byPath.get(file)?.vars, name);
    if (type) return this.typeValue(file, undefined, type);
    for (const b of this.symbols.bindings(file, name)) {
      const v = this.bound(b, depth + 1);
      if (v) return v;
    }
    for (const b of this.symbols.bindings(file, '*')) {
      const v = this.exported(b.file, name, depth + 1);
      if (v) return v;
    }
    return undefined;
  }

  private moduleMember(files: string[], name: string): Value | undefined {
    for (const file of files) {
      const v = this.exported(file, name, 0);
      if (v) return v;
    }
    // a submodule reached through its package: pkg.module
    const dir = files[0].endsWith('/__init__.py') ? path.posix.dirname(files[0]) : undefined;
    const sub = dir && [`${dir}/${name}.py`, `${dir}/${name}/__init__.py`].find((p) => this.paths.has(p));
    return sub ? { kind: 'module', files: [sub] } : undefined;
  }

  // ------------------------------------------------------------------ classes

  /** Member of a class: declared by it, by its bases, or promised by an interface. */
  private member(cls: Located, name: string, called: boolean, inheritedOnly = false): Value | undefined {
    const seen = new Set<SymbolInfo>([cls.sym]);
    const queue = inheritedOnly ? [] : [cls];
    let outside = false, unresolved = false;
    const addBases = (c: Located) => {
      const bases = this.basesOf(c);
      outside ||= bases.outside;
      unresolved ||= bases.unresolved;
      for (const b of bases.known) if (!seen.has(b.sym)) { seen.add(b.sym); queue.push(b); }
    };
    if (inheritedOnly) addBases(cls);
    for (let i = 0; i < queue.length && i < MAX_BASES; i++) {
      const found = this.ownMember(queue[i], name, cls, called);
      if (found) return found.value;
      addBases(queue[i]);
    }
    return outside && !unresolved ? this.outsideMember(cls, name) : undefined;
  }

  /** Member that `c` itself declares, for a call on `cls`, which is `c` or inherits from it; its value may be unknown. */
  private ownMember(c: Located, name: string, cls: Located, called: boolean): { value: Value | undefined } | undefined {
    const isJava = SEPARATE_CALLS.has(this.language(c.file));
    const child = this.child(c, name);
    const declared = isJava && !called && child?.kind === 'callable' ? undefined : child; // a field may share its name
    if (declared) return { value: inheritedFrom(declared, c, cls) };
    const field = isJava && called ? undefined : own(c.sym.typing?.fields, name);
    if (field) return { value: this.typeValue(c.file, c.sym, field) };
    const promised = own(c.sym.typing?.abstracts, name);
    return promised ? { value: this.dispatch(c, name, promised) } : undefined;
  }

  /** Base classes and interfaces: those in the project, and whether others are outside it or could not be told apart. */
  private basesOf(c: Located): { known: Located[]; outside: boolean; unresolved: boolean } {
    const known: Located[] = [];
    const missing: string[] = [];
    const { extends: classes = [], implements: interfaces = [] } = c.sym;
    for (const text of [...classes, ...interfaces]) {
      const base = this.evaluate(c.file, undefined, text);
      if (base?.kind === 'class') known.push(base.of);
      else if (classes.includes(text)) missing.push(text);
    }
    for (const part of this.partsOf(c)) if (part.sym !== c.sym) known.push(part);
    return { known, outside: missing.length > 0, unresolved: missing.some((text) => this.symbols.isDeclared(text.split('.').pop()!)) };
  }

  /** C#: the other parts of a partial class. */
  private partsOf(c: Located): Located[] {
    return c.sym.typing?.partial ? this.parts.get(`${this.byPath.get(c.file)!.namespace}.${c.sym.qname}`) ?? [] : [];
  }

  /** What a base class outside the project provides, such as repository.findById(). */
  private outsideMember(cls: Located, name: string): Value {
    return { kind: 'callable', target: { id: this.symbols.idOf(cls), certainty: 'confirmed', confidence: 0.85, why: `${name} comes from a base class of ${cls.sym.name} outside this project` }, returns: () => this.language(cls.file) === 'php' ? eloquentResult(cls, name) : undefined };
  }

  /** Symbol declared directly inside another one. */
  private child(of: Located, name: string): Value | undefined {
    const qname = `${of.sym.qname}.${name}`;
    const f = this.byPath.get(of.file)!;
    const sym = this.symbols.symbol(of.file, qname);
    if (sym) return this.symbolValue({ file: of.file, sym });
    if (f.language === 'go') { const at = this.goSymbols.get(this.goKey(f, qname)); return at && this.symbolValue(at); }
    const apart = SPLIT_CLASSES.has(f.language) ? this.apart.get(`${f.language}|${qname}`)?.find((m) => this.belongsTo(m, of)) : undefined;
    if (apart) return this.symbolValue(apart);
    // types are recorded by simple name, nested ones included
    const nested = IMPLICIT_THIS.has(f.language) ? this.symbols.topLevel(of.file, name) : undefined;
    return nested && nested !== of.sym ? this.symbolValue({ file: of.file, sym: nested }) : undefined;
  }

  /** Whether a method written in another file is one of this class, and not of another class of the same name. */
  private belongsTo(method: Located, cls: Located): boolean {
    const v = this.evaluate(method.file, undefined, method.sym.parent!);
    return v?.kind === 'class' && v.of.sym === cls.sym;
  }

  private symbolValue(of: Located): Value {
    if (!isFunction(of.sym)) return { kind: 'class', of };
    const overloaded = OVERLOADS.has(this.language(of.file)) && !!this.symbols.symbol(of.file, `${of.sym.qname}#2`);
    const target: Target = { id: this.symbols.idOf(of), certainty: overloaded ? 'inferred' : 'confirmed', confidence: overloaded ? 0.85 : 0.95, why: overloaded ? `one of the overloads of ${of.sym.qname}` : '' };
    return { kind: 'callable', of, target, returns: () => this.typeValue(of.file, of.sym, of.sym.typing?.returns) };
  }

  // ------------------------------------------------------------------ interfaces

  /** A call through an interface: its only implementation here if there is exactly one, else the interface itself. */
  private dispatch(iface: Located, name: string, returns: string): Value {
    const targets = new Map<string, Located>();
    for (const { type, method } of this.implementers(iface, name)) targets.set(this.symbols.idOf(method), type);
    const returned = () => this.typeValue(iface.file, undefined, returns);
    const label = iface.sym.name;
    if (targets.size === 1) {
      const [[id, impl]] = targets;
      return { kind: 'callable', target: { id, certainty: 'inferred', confidence: 0.85, why: `${impl.sym.name} is the only implementation of ${label} in this project` }, returns: returned };
    }
    return { kind: 'callable', target: { id: this.symbols.idOf(iface), certainty: 'confirmed', confidence: 0.9, why: `declared by ${label}, which has ${targets.size} implementations here` }, returns: returned };
  }

  /** The types that implement an interface and the method each has for `name`. Stand-ins in tests do not count. */
  private implementers(iface: Located, name: string): { type: Located; method: Located }[] {
    const isTest = (file: string) => this.byPath.get(file)!.isTest;
    const found = this.language(iface.file) === 'go' ? this.goImplementers(iface, name) : this.declaredImplementations(iface, name);
    return found.filter((x) => isTest(iface.file) || !isTest(x.type.file));
  }

  private declaredImplementations(iface: Located, name: string): { type: Located; method: Located }[] {
    const found: { type: Located; method: Located }[] = [];
    const types = new Set(this.declaredImplementers().get(this.symbols.idOf(iface)));
    for (const type of types) {
      // an abstract class may leave the method to the classes below it, and those can also replace it
      for (const below of this.declaredImplementers().get(this.symbols.idOf(type)) ?? []) types.add(below);
      const m = this.child(type, name);
      if (m?.kind === 'callable' && m.of) found.push({ type, method: m.of });
    }
    return found;
  }

  /** Classes that name the interface (or abstract class) in their declaration. */
  private declaredImplementers(): Map<string, Located[]> {
    if (this.implementersByBase) return this.implementersByBase;
    const map = this.implementersByBase = new Map<string, Located[]>();
    const classes = this.files.filter((f) => TYPED_LANGUAGES.has(f.language) && f.language !== 'go' && f.language !== 'python').flatMap((f) => f.symbols.map((sym) => ({ file: f.path, sym })));
    for (const c of classes) for (const base of this.basesOf(c).known) {
      const id = this.symbols.idOf(base);
      map.set(id, [...(map.get(id) ?? []), c]);
    }
    return map;
  }

  /** Go: types whose methods, promoted ones included, cover every method of the interface. */
  private goImplementers(iface: Located, name: string): { type: Located; method: Located }[] {
    this.goMethods ??= this.goMethodSets();
    const required = [iface, ...this.basesOf(iface).known].flatMap((i) => Object.keys(i.sym.typing?.abstracts ?? {}));
    return this.goMethods.filter((t) => required.every((m) => t.methods.has(m))).map((t) => ({ type: t.type, method: t.methods.get(name)! }));
  }

  private goMethodSets(): { type: Located; methods: Map<string, Located> }[] {
    const declared = new Map<string, Map<string, Located>>();
    for (const [key, at] of this.goSymbols) {
      if (!at.sym.parent) continue;
      const type = key.slice(0, -(at.sym.name.length + 1));
      declared.set(type, (declared.get(type) ?? new Map()).set(at.sym.name, at));
    }
    const all = (type: Located, seen: Set<SymbolInfo>): Map<string, Located> => {
      if (seen.has(type.sym)) return new Map();
      seen.add(type.sym);
      const promoted = this.basesOf(type).known.filter((b) => b.sym.kind !== 'interface').flatMap((b) => [...all(b, seen)]);
      return new Map([...promoted, ...(declared.get(this.goKey(this.byPath.get(type.file)!, type.sym.qname)) ?? [])]);
    };
    const types = [...this.goSymbols.values()].filter((at) => at.sym.kind !== 'interface' && !isFunction(at.sym));
    return types.map((type) => ({ type, methods: all(type, new Set()) })).filter((t) => t.methods.size);
  }

  // ------------------------------------------------------------------ helpers

  private language(file: string): string { return this.byPath.get(file)!.language; }

  private goKey(f: ParsedFile, qname: string): string { return `${path.posix.dirname(f.path)}|${f.packageName}|${qname}`; }

  /** The symbol around another one, if it can see that one's variables. */
  private enclosing(file: string, s: SymbolInfo): SymbolInfo | undefined {
    return s.parent && this.language(file) !== 'go' ? this.symbols.symbol(file, s.parent) : undefined;
  }

  private classAround(file: string, ctx: SymbolInfo | undefined): Located | undefined {
    for (let s = ctx; s; s = this.enclosing(file, s)) {
      if (!isFunction(s)) return { file, sym: s };
      if (!s.parent || !SPLIT_CLASSES.has(this.language(file)) || this.enclosing(file, s)) continue;
      const v = this.evaluate(file, undefined, s.parent);
      return v?.kind === 'class' ? v.of : undefined;
    }
    return undefined;
  }
}
