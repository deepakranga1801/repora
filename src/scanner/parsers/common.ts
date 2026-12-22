import { fnv1a } from '../../utils/hash.js';
import { looksLikeSecretValue, sanitizeUrl, SECRET_NAME, containsSecretPattern } from '../../utils/redact.js';
import type { ParsedFile, SecurityMarker, SymbolInfo } from '../ir.js';

export class LineIndex {
  private starts: number[] = [0];
  constructor(text: string) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1);
  }
  line(idx: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
  get count(): number {
    return this.starts.length;
  }
}

export interface MaskStyle {
  line?: string[];
  block?: [string, string][];
  quotes?: string[];
  triple?: boolean;
  backtickRaw?: boolean;
  /** treat '#' as line comment only when followed by these (php allows '#[' attributes) */
}

export interface Masked {
  /** comments blanked (strings intact) */
  code: string;
  /** comments and string contents blanked (quotes kept) */
  masked: string;
  commentLines: number;
}

/** Single pass lexer that blanks comments and string bodies while preserving offsets/newlines. */
export function maskSource(text: string, style: MaskStyle): Masked {
  return new Masker(text, style).run();
}

class Masker {
  private readonly code: string[];
  private readonly masked: string[];
  private readonly commentLines = new Set<number>();
  private readonly lineMarks: string[];
  private readonly blocks: [string, string][];
  private readonly quotes: string[];
  private line = 1;
  private at = 0;

  constructor(private readonly text: string, private readonly style: MaskStyle) {
    this.code = text.split('');
    this.masked = text.split('');
    this.lineMarks = style.line ?? ['//'];
    this.blocks = style.block ?? [['/*', '*/']];
    this.quotes = style.quotes ?? ['"', "'"];
  }

  run(): Masked {
    while (this.at < this.text.length) {
      if (this.text[this.at] === '\n') { this.line++; this.at++; }
      else if (!this.lineComment() && !this.blockComment() && !this.rawString() && !this.quotedString()) this.at++;
    }
    return { code: this.code.join(''), masked: this.masked.join(''), commentLines: this.commentLines.size };
  }

  private startsWith(s: string): boolean { return this.text.startsWith(s, this.at); }

  /** Where the text that starts here ends: after the next `close`, or at the end of the file. */
  private endAfter(open: string, close: string): number {
    const j = this.text.indexOf(close, this.at + open.length);
    return j < 0 ? this.text.length : j + close.length;
  }

  private blank(from: number, to: number, comment: boolean): void {
    for (let k = from; k < to && k < this.text.length; k++) {
      if (this.text[k] === '\n') continue;
      this.masked[k] = ' ';
      if (comment) this.code[k] = ' ';
    }
  }

  private lineComment(): boolean {
    const mark = this.lineMarks.find((m) => this.startsWith(m));
    if (!mark || (mark === '#' && this.text[this.at + 1] === '[')) return false; // "#[" opens a PHP 8 attribute
    const end = this.text.indexOf('\n', this.at);
    const j = end < 0 ? this.text.length : end;
    this.blank(this.at, j, true);
    this.commentLines.add(this.line);
    this.at = j;
    return true;
  }

  private blockComment(): boolean {
    const block = this.blocks.find(([open]) => this.startsWith(open));
    if (!block) return false;
    const j = this.endAfter(...block);
    for (let k = this.at; k < j; k++) if (this.text[k] === '\n') this.commentLines.add(this.line++);
    this.commentLines.add(this.line);
    this.blank(this.at, j, true);
    this.at = j;
    return true;
  }

  /** Strings that may span lines and know no escapes: triple quotes and raw backticks. */
  private rawString(): boolean {
    const quote = this.rawQuote();
    if (!quote) return false;
    const j = this.endAfter(quote, quote);
    for (let k = this.at; k < j; k++) if (this.text[k] === '\n') this.line++;
    this.blank(this.at + quote.length, j - quote.length, false);
    this.at = j;
    return true;
  }

  private rawQuote(): string | undefined {
    if (this.style.triple && (this.startsWith('"""') || this.startsWith("'''"))) return this.text.slice(this.at, this.at + 3);
    return this.style.backtickRaw && this.startsWith('`') ? '`' : undefined;
  }

  private quotedString(): boolean {
    const { text, at } = this, quote = text[at];
    if (!this.quotes.includes(quote)) return false;
    let j = at + 1;
    while (j < text.length && text[j] !== quote && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
    this.blank(at + 1, j, false);
    this.at = j + 1;
    return true;
  }
}

/** Index of the matching closing brace for the `{` at openIdx (in masked text), or -1. */
export function matchBrace(masked: string, openIdx: number, open = '{', close = '}'): number {
  let depth = 0;
  for (let i = openIdx; i < masked.length; i++) {
    const c = masked[i];
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const CONTROL_RE = /\b(if|elif|elsif|else\s+if|elseif|for|foreach|while|until|unless|case|when|catch|except|rescue)\b|&&|\|\||\?\?|\band\b|\bor\b/g;

/**
 * Approximate cyclomatic + cognitive complexity of a masked code slice.
 * nestingOf(idx) returns the nesting depth (relative to the slice start) at an index.
 */
export function lexicalComplexity(slice: string, nestingOf?: (idx: number) => number): { cyclomatic: number; cognitive: number } {
  let cyc = 1;
  let cog = 0;
  let lastBool = '';
  CONTROL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONTROL_RE.exec(slice))) {
    const tok = m[0];
    cyc++;
    if (tok === '&&' || tok === '||' || tok === '??' || tok === 'and' || tok === 'or') {
      if (tok !== lastBool) cog++;
      lastBool = tok;
      continue;
    }
    lastBool = '';
    const nest = nestingOf ? Math.max(0, nestingOf(m.index)) : 0;
    if (/^(elif|elsif|elseif|else\s+if)$/.test(tok) || tok === 'case' || tok === 'when') cog += 1;
    else cog += 1 + nest;
  }
  // ternaries
  const tern = slice.match(/[^?\s]\s*\?\s*[^?.:>\s][^:;\n]*:/g);
  if (tern) { cyc += tern.length; cog += tern.length; }
  return { cyclomatic: cyc, cognitive: cog };
}

/** Brace-depth based nesting helper for C-like languages. */
export function braceNesting(slice: string): (idx: number) => number {
  const depthAt = new Int16Array(slice.length + 1);
  let d = 0;
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (c === '{') d++;
    else if (c === '}') d--;
    depthAt[i] = d;
  }
  return (idx: number) => Math.max(0, depthAt[idx] - 1);
}

export function countLines(text: string): { loc: number; blank: number } {
  const lines = text.split(/\r?\n/);
  let blank = 0;
  for (const l of lines) if (!l.trim()) blank++;
  return { loc: lines.length, blank };
}

/** Duplicate-code fingerprints over windows of normalized lines. */
export function fingerprints(code: string, window = 6, cap = 400): [number, number][] {
  const lines = code.split(/\r?\n/);
  const norm: { t: string; line: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim().replace(/\s+/g, ' ');
    if (t.length < 6) continue;
    if (/^(import|from|use|using|require|package|#include|export \{|\}|\{|\)|\]|<\/?\w+>$)/.test(t)) continue;
    norm.push({ t, line: i + 1 });
  }
  const out: [number, number][] = [];
  for (let i = 0; i + window <= norm.length; i++) {
    const chunk = norm.slice(i, i + window);
    const joined = chunk.map((c) => c.t).join('\n');
    if (joined.length < 140) continue;
    out.push([fnv1a(joined), chunk[0].line]);
    if (out.length >= cap) break;
  }
  return out;
}

const SECRET_ASSIGN = new RegExp(
  String.raw`(?<name>[A-Za-z0-9_$.\-]*(?:` + SECRET_NAME.source.replace(/\((?!\?)/g, '(?:') + String.raw`)[A-Za-z0-9_]*)['"]?\s*(?:=>|:=|:|=)\s*[rbf]?(?<q>['"\x60])(?<val>[^'"\x60\n]{8,})\k<q>`,
  'gi',
);

/** Secret scanning: returns location-only markers (values are never retained). */
export function scanSecrets(text: string, lines: LineIndex): SecurityMarker[] {
  const out: SecurityMarker[] = [];
  SECRET_ASSIGN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SECRET_ASSIGN.exec(text))) {
    const value = m.groups!.val;
    const name = m.groups!.name;
    if (!looksLikeSecretValue(value)) continue;
    if (/^(\/|https?:|\.\/|[A-Z_]+$)/.test(value) && !containsSecretPattern(value)) continue;
    out.push({
      rule: 'hardcoded-secret', line: lines.line(m.index), severity: 'high', category: 'secret',
      message: `Possible hardcoded credential assigned to "${name.slice(0, 40)}" (value withheld)`,
    });
    if (out.length > 50) break;
  }
  // well-known token formats anywhere in the file
  const tokenRe = /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abposr]-[A-Za-z0-9-]{10,}|(?:sk|rk)_live_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
  while ((m = tokenRe.exec(text))) {
    const line = lines.line(m.index);
    if (out.some((o) => o.line === line)) continue;
    out.push({ rule: 'hardcoded-secret', line, severity: 'critical', category: 'secret', message: 'Known credential/token format found in source (value withheld)' });
    if (out.length > 60) break;
  }
  return out;
}

export interface PatternRule {
  re: RegExp;
  rule: string;
  message: string;
  severity: SecurityMarker['severity'];
  category: SecurityMarker['category'];
}

export function scanPatterns(code: string, lines: LineIndex, rules: PatternRule[], limit = 80): SecurityMarker[] {
  const out: SecurityMarker[] = [];
  for (const r of rules) {
    const re = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      out.push({ rule: r.rule, line: lines.line(m.index), message: r.message, severity: r.severity, category: r.category });
      if (out.length >= limit) return out;
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return out;
}

/** Normalizes a URL/path literal into a route-matchable path. */
export function normalizeUrl(raw: string): { url: string; host?: string; dynamic: boolean } | null {
  let s = raw.trim();
  if (!s) return null;
  let dynamic = /:param|\{[^}]*\}|\$\{/.test(s);
  s = s.replace(/\$\{[^}]*\}/g, ':param');
  let host: string | undefined;
  const abs = s.match(/^(?:https?:)?\/\/([^/]+)(\/.*)?$/i);
  if (abs) {
    host = abs[1].toLowerCase();
    s = abs[2] || '/';
    if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/.test(host)) host = undefined;
    else if (host.includes(':param')) { dynamic = true; host = undefined; }
  } else if (s.startsWith(':param')) {
    // e.g. `${API_BASE}/users` → /users (base URL unknown statically)
    s = s.replace(/^:param/, '');
    dynamic = true;
    if (!s.startsWith('/')) return null;
  }
  if (!s.startsWith('/')) {
    if (/^[a-z0-9_-]+(\/[a-z0-9_:{}.-]*)*$/i.test(s) && s.includes('/')) s = '/' + s;
    else return null;
  }
  s = sanitizeUrl(s);
  return { url: s, host, dynamic };
}

export function finalizeSymbols(symbols: SymbolInfo[], routes: ParsedFile['routes'] = []): SymbolInfo[] {
  const seen = new Map<string, number>();
  for (const s of symbols) {
    const n = seen.get(s.qname) ?? 0;
    if (n > 0) {
      const qname = `${s.qname}#${n + 1}`;
      // a route written on an overload keeps pointing at it
      for (const r of routes) if (r.symbol === s.qname && r.line === s.line) r.symbol = r.handler = qname;
      s.qname = qname;
    }
    seen.set(s.qname.replace(/#\d+$/, ''), n + 1);
    s.calls = [...new Set(s.calls)].slice(0, 600);
    s.renders = [...new Set(s.renders)].slice(0, 100);
    if (s.signature.length > 220) s.signature = s.signature.slice(0, 217) + '...';
  }
  return symbols;
}

/** Enclosing-symbol lookup by line (innermost wins). */
export function symbolAtLine(symbols: SymbolInfo[], line: number): string | undefined {
  let best: SymbolInfo | undefined;
  for (const s of symbols) {
    if (s.line <= line && s.endLine >= line && (!best || s.endLine - s.line <= best.endLine - best.line)) best = s;
  }
  return best?.qname;
}

export function isTestPath(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|cypress|test_?\w*)\//i.test(rel) ||
    /\.(test|spec|e2e|cy)\.[a-z]+$/i.test(rel) || /(^|\/)test_[^/]+\.py$/.test(rel) || /_(test|unittest)\.(py|go|rb|dart|rs|c|cc|cpp|cxx)$/.test(rel) ||
    /(^|\/)test[-_][^/]+\.[cm]?[jt]s$/.test(rel) || /_spec\.rb$/.test(rel) || /(Test|Tests|IT)\.(java|kt|cs|php|cpp|cc)$/.test(rel) || /(^|\/)(tests?|test_[^/]+)\.(rs|c|cc|cpp)$/.test(rel);
}

export function attachSymbols(p: ParsedFile): void {
  const syms = p.symbols;
  for (const arr of [p.httpCalls, p.navigations, p.modelUses, p.events, p.jobs, p.views] as { line: number; symbol?: string }[][]) {
    for (const x of arr) if (!x.symbol) x.symbol = symbolAtLine(syms, x.line);
  }
  for (const r of p.routes) if (!r.symbol && r.handler && !r.scope) {
    const h = r.handler.split(/[.@#]/).pop();
    const found = syms.find((s) => s.qname === r.handler || s.name === h);
    if (found) r.symbol = found.qname;
  }
}

export function capitalizedRefs(masked: string, declared: Set<string>, limit = 400): string[] {
  const out = new Set<string>();
  const re = /\b([A-Z][A-Za-z0-9_]{2,})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    if (!declared.has(m[1])) out.add(m[1]);
    if (out.size >= limit) break;
  }
  return [...out];
}

export function snippetSignature(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, 220);
}

/** Tracks `{}` nesting while moving forward through a text. */
export class BraceDepth {
  private depth = 0;
  private pos = 0;
  constructor(private readonly text: string) {}
  advanceTo(end: number): number {
    for (; this.pos < end; this.pos++) {
      if (this.text[this.pos] === '{') this.depth++;
      else if (this.text[this.pos] === '}') this.depth--;
    }
    return this.depth;
  }
}
