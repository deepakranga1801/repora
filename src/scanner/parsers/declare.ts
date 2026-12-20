import type { ParsedFile, SymbolInfo, TypeText } from '../ir.js';
import { LineIndex, scanPatterns, snippetSignature, type PatternRule } from './common.js';
import { VarTypes, blankOut, commentLineCount, complexityOf, walk, type ComplexityRules, type Syn } from './syntax.js';

/** What the parsers for Rust, C, C++, C# and PHP share: how a declaration becomes a symbol, and what its members need. */

/** A class-like type while its members are being read. */
export interface TypeScope {
  sym: SymbolInfo;
  fields: VarTypes;
  abstracts: Record<string, TypeText>;
  injects: Set<string>;
  /** The type it is declared in. */
  outer?: string;
  /** C#: the rest of the class is declared elsewhere. */
  partial?: boolean;
}

/** What has been declared so far in one file. */
export class Declarations {
  readonly types: TypeScope[] = [];
  private readonly locals = new Map<SymbolInfo, VarTypes>();
  constructor(readonly out: ParsedFile) {}

  type(n: Syn, s: { name: string; kind: SymbolInfo['kind']; keyword: string; heritage?: string; exported?: boolean; extends?: string[]; implements?: string[]; decorators?: string[]; line?: number }): TypeScope {
    const line = s.line ?? n.line;
    const sym: SymbolInfo = {
      name: s.name, qname: s.name, kind: s.kind, line, endLine: n.endLine, signature: snippetSignature(`${s.keyword} ${s.name}${s.heritage ?? ''}`), exported: s.exported ?? true,
      complexity: 0, cognitive: 0, loc: n.endLine - line + 1, params: 0, calls: [], renders: [], decorators: s.decorators ?? [], extends: s.extends ?? [], implements: s.implements ?? [],
    };
    this.out.declaredTypes.push(s.name);
    this.out.symbols.push(sym);
    this.out.exports.push({ name: s.name, kind: s.keyword, line });
    const type: TypeScope = { sym, fields: new VarTypes(), abstracts: {}, injects: new Set() };
    this.types.push(type);
    return type;
  }

  /** A function, or a method when `parent` is given. `around` holds the variables that its body can also see. */
  callable(n: Syn, rules: ComplexityRules, s: { name: string; parent?: string; signature: string; params: number; optional?: number; returns?: TypeText; exported?: boolean; decorators?: string[]; async?: boolean; line?: number }, around?: VarTypes): { sym: SymbolInfo; vars: VarTypes } {
    const line = s.line ?? n.line;
    const cx = complexityOf(n.children.find((c) => c.field === 'body'), rules);
    const sym: SymbolInfo = {
      name: s.name, qname: s.parent ? `${s.parent}.${s.name}` : s.name, kind: s.parent ? 'method' : 'function', line, endLine: n.endLine, signature: snippetSignature(s.signature), exported: s.exported ?? true,
      complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: n.endLine - line + 1, params: s.params, calls: [], renders: [], decorators: s.decorators ?? [], async: s.async ?? false,
      typing: { returns: s.returns, ...(s.optional ? { optional: s.optional } : {}) },
    };
    if (s.parent) sym.parent = s.parent;
    this.out.symbols.push(sym);
    const vars = new VarTypes(around);
    this.locals.set(sym, vars);
    return { sym, vars };
  }

  /** Fills in what is only known once the whole file has been read. */
  finish(): void {
    for (const [sym, vars] of this.locals) sym.typing!.vars = vars.record();
    for (const { sym, fields, abstracts, injects, outer, partial } of this.types) {
      sym.injects = [...injects];
      sym.typing = { fields: fields.record(), ...(outer ? { outer } : {}), ...(partial ? { partial } : {}), ...(Object.keys(abstracts).length ? { abstracts } : {}) };
      sym.complexity = this.out.symbols.filter((s) => s.parent === sym.qname).reduce((a, s) => a + s.complexity, 0);
    }
  }
}

/** Comments, risky calls and authentication code. Returns the source without its comments. */
export function plainFacts(out: ParsedFile, text: string, root: Syn, rules: PatternRule[], auth: RegExp): string {
  const comments: Syn[] = [];
  walk(root, (n) => { if (/comment$/.test(n.type)) comments.push(n); });
  out.commentLines = commentLineCount(comments);
  const code = blankOut(text, comments);
  if (auth.test(code)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / authorization code' });
  }
  out.security.push(...scanPatterns(code, new LineIndex(code), rules));
  return code;
}
