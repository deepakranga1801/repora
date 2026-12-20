import type { ParsedFile, SymbolInfo, SymbolKind } from '../ir.js';
import { LineIndex, braceNesting, lexicalComplexity, matchBrace, maskSource, normalizeUrl, scanPatterns, snippetSignature, type PatternRule } from './common.js';

const RUBY_SECURITY: PatternRule[] = [
  { re: /(?<![\w.])eval\s*[( ]|instance_eval|class_eval\s*\(/, rule: 'dangerous-eval', message: 'Dynamic code evaluation', severity: 'high', category: 'injection' },
  { re: /(?<![\w.])(system|exec|spawn)\s*[( ]|`[^`]*#\{/, rule: 'command-execution', message: 'Executes shell commands', severity: 'medium', category: 'exec' },
  { re: /\.html_safe|(?<![\w.])raw\s*\(/, rule: 'raw-html-template', message: 'Marks content as safe HTML', severity: 'medium', category: 'xss' },
  { re: /(where|find_by_sql|order|joins|execute)\s*\(\s*"[^"]*#\{/, rule: 'sql-string-interpolation', message: 'SQL with string interpolation (injection risk)', severity: 'high', category: 'injection' },
  { re: /Marshal\.load|YAML\.load\s*\(/, rule: 'unsafe-deserialization', message: 'Unsafe deserialization', severity: 'high', category: 'deserialization' },
  { re: /skip_before_action\s+:verify_authenticity_token/, rule: 'csrf-disabled', message: 'CSRF verification skipped', severity: 'medium', category: 'config' },
];

const pascal = (s: string) => s.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
const singular = (s: string) => s.replace(/ies$/, 'y').replace(/(ss)es$/, '$1').replace(/s$/, '');

/** Capitalised names that the file uses but does not declare. */
function typeRefsIn(masked: string, out: ParsedFile): string[] {
  const declared = new Set(out.declaredTypes);
  return [...new Set([...masked.matchAll(/\b([A-Z][A-Za-z0-9_]{2,})\b/g)].map((x) => x[1]).filter((x) => !declared.has(x)))].slice(0, 300);
}

/** An open `class`/`def`/`do`/… waiting for its `end`. `ns` holds the route namespace or resource name. */
interface RubyBlock { kind: string; sym?: SymbolInfo; ns?: string }

interface RubyScan {
  code: string;
  masked: string;
  /** Masked source split into lines, for lexical measurements. */
  mlines: string[];
  li: LineIndex;
  isRoutes: boolean;
  stack: RubyBlock[];
  nsStack: string[];
  out: ParsedFile;
}

/** One non-empty source line: masked (`t`) and with string contents (`raw`), both trimmed. */
interface RubyLine { t: string; raw: string; ln: number; opensDo: boolean }

export function parseRuby(text: string, rel: string, out: ParsedFile): void {
  const { code, masked, commentLines } = maskSource(text.replace(/^=begin[\s\S]*?^=end/gm, (m) => m.replace(/[^\n]/g, ' ')), { line: ['#'], block: [], quotes: ['"', "'"] });
  out.commentLines = commentLines;
  const s: RubyScan = { code, masked, mlines: masked.split('\n'), li: new LineIndex(code), isRoutes: /config\/routes(\.rb|\/)/.test(rel), stack: [], nsStack: [], out };
  rubyStructure(s);
  rubyMeasure(s);
  rubyRails(s);
  rubyMessagingAndViews(s);
  rubyHttp(s);
  rubySecurityAndRefs(s);
}

function rubyStructure(s: RubyScan): void {
  const lines = s.code.split('\n');
  for (let i = 0; i < s.mlines.length; i++) {
    const t = s.mlines[i].trim();
    if (!t) continue;
    const l: RubyLine = { t, raw: lines[i].trim(), ln: i + 1, opensDo: /\bdo\s*(\|[^|]*\|)?\s*$/.test(t) };
    if (rubyType(s, l) || rubyDef(s, l) || rubyNamespace(s, l) || rubyBlocks(s, l)) continue;
    if (s.isRoutes) rubyRoute(s, l);
  }
}

const enclosingType = (s: RubyScan): SymbolInfo | undefined =>
  [...s.stack].reverse().find((b) => b.sym && (b.kind === 'class' || b.kind === 'module'))?.sym;

function rubyTypeKind(keyword: string, name: string, parent: string | undefined): SymbolKind {
  if (parent === 'ApplicationRecord' || parent === 'ActiveRecord::Base') return 'model';
  if (/Controller$/.test(name)) return 'controller';
  if (parent === 'ApplicationJob' || parent === 'ActiveJob::Base' || /Job$|Worker$/.test(name)) return 'job';
  if (/(Service|Mailer)$/.test(name)) return 'service';
  return keyword === 'module' ? 'module' : 'class';
}

function rubyType(s: RubyScan, { raw, ln }: RubyLine): boolean {
  const m = raw.match(/^(class|module)\s+([\w:]+)(?:\s*<\s*([\w:]+))?/);
  if (!m) return false;
  const { out } = s;
  const name = m[2].split('::').pop()!;
  const outer = enclosingType(s);
  const kind = rubyTypeKind(m[1], name, m[3]);
  const sym: SymbolInfo = { name, qname: outer ? `${outer.qname}::${name}` : name, kind, line: ln, endLine: ln, signature: snippetSignature(raw), exported: true, complexity: 0, cognitive: 0, loc: 1, params: 0, calls: [], renders: [], decorators: [], extends: m[3] ? [m[3]] : [] };
  out.symbols.push(sym);
  out.declaredTypes.push(name);
  s.stack.push({ kind: m[1], sym });
  if (kind === 'model') out.models.push({ name, line: ln, orm: 'activerecord', relations: [], fields: [] });
  if (kind === 'job') {
    out.jobs.push({ name, kind: 'queue-worker', line: ln, symbol: name });
    out.events.push({ kind: 'listen', name, channel: 'queue', line: ln, symbol: name });
  }
  return true;
}

function rubyDef(s: RubyScan, { t, raw, ln }: RubyLine): boolean {
  const m = raw.match(/^def\s+(self\.)?([\w?!=]+)\s*(\(([^)]*)\))?/);
  if (!m) return false;
  const cls = enclosingType(s);
  const oneLiner = /\bend\s*$/.test(t) && !/^def\s+\S+\s*$/.test(t) || /^def\s+[\w?!]+(\([^)]*\))?\s*=/.test(t);
  const sym: SymbolInfo = { name: m[2], qname: cls ? `${cls.qname}.${m[2]}` : m[2], kind: cls ? 'method' : 'function', line: ln, endLine: ln, signature: snippetSignature(raw), exported: true, parent: cls?.qname, complexity: 1, cognitive: 0, loc: 1, params: m[4] ? m[4].split(',').length : 0, calls: [], renders: [], decorators: [] };
  s.out.symbols.push(sym);
  if (!oneLiner) s.stack.push({ kind: 'def', sym });
  return true;
}

/** `namespace :api do` / `scope "/v1" do` (routes) */
function rubyNamespace(s: RubyScan, { raw, opensDo }: RubyLine): boolean {
  const m = opensDo && raw.match(/^(namespace|scope)\s+(?::(\w+)|["']\/?([\w\/]+)["'])(?:.*path:\s*["']\/?([\w\/]*)["'])?/);
  if (!m) return false;
  const ns = m[4] ?? m[2] ?? m[3];
  s.nsStack.push(ns);
  s.stack.push({ kind: 'ns', ns });
  return true;
}

/** Opens anonymous blocks and closes the innermost one; true when the line was an `end`. */
function rubyBlocks(s: RubyScan, { t, ln, opensDo }: RubyLine): boolean {
  if (/^(if|unless|while|until|case|begin|for)\b/.test(t) && !/\bend\s*$/.test(t)) s.stack.push({ kind: 'block' });
  if (opensDo) s.stack.push({ kind: 'block' });
  if (!/^end\b/.test(t)) return false;
  const top = s.stack.pop();
  if (top?.sym) top.sym.endLine = ln;
  if (top?.kind === 'ns') s.nsStack.pop();
  return true;
}

function rubyRoute(s: RubyScan, l: RubyLine): void {
  const { raw, ln } = l;
  const { routes } = s.out;
  const prefix = s.nsStack.length ? '/' + s.nsStack.join('/') : '';
  const ctrlNs = s.nsStack.length ? s.nsStack.map(pascal).join('::') + '::' : '';
  let m = raw.match(/^(get|post|put|patch|delete|match)\s+["']([^"']+)["'](?:\s*(?:,|=>)\s*(?:to:\s*)?["'](\w+)#(\w+)["'])?/);
  if (m) {
    const p = (prefix + '/' + m[2]).replace(/\/+/g, '/');
    routes.push({ method: m[1] === 'match' ? 'ANY' : m[1].toUpperCase(), path: p, line: ln, framework: 'rails', handler: m[3] ? `${ctrlNs}${pascal(m[3])}Controller#${m[4]}` : undefined, middleware: [], confidence: 0.9, evidence: raw.slice(0, 100), name: raw.match(/as:\s*:?["']?(\w+)/)?.[1] });
    return;
  }
  m = raw.match(/^root\s+(?:to:\s*)?["'](\w+)#(\w+)["']/);
  if (m) {
    routes.push({ method: 'GET', path: prefix || '/', line: ln, framework: 'rails', handler: `${ctrlNs}${pascal(m[1])}Controller#${m[2]}`, middleware: [], confidence: 0.9, evidence: raw.slice(0, 100), name: 'root' });
    return;
  }
  m = raw.match(/^(resources|resource)\s+:(\w+)(.*)$/);
  if (m) rubyResource(s, l, m, prefix, ctrlNs);
}

type RestAction = [verb: string, suffix: string, action: string];
const PLURAL_ACTIONS: RestAction[] = [['GET', '', 'index'], ['GET', '/new', 'new'], ['POST', '', 'create'], ['GET', '/:id', 'show'], ['GET', '/:id/edit', 'edit'], ['PATCH', '/:id', 'update'], ['DELETE', '/:id', 'destroy']];
const SINGULAR_ACTIONS: RestAction[] = [['GET', '/new', 'new'], ['POST', '', 'create'], ['GET', '', 'show'], ['GET', '/edit', 'edit'], ['PATCH', '', 'update'], ['DELETE', '', 'destroy']];

/** Predicate for the actions a `resources` line keeps after its only:/except: options. */
function actionFilter(options: string): (action: string) => boolean {
  const only = options.match(/only:\s*(?:\[([^\]]*)\]|:(\w+))/);
  const except = options.match(/except:\s*(?:\[([^\]]*)\]|:(\w+))/);
  const lists = (opt: RegExpMatchArray, action: string) => new RegExp(`:${action}\\b`).test(opt[1] ?? '') || opt[2] === action;
  return (action) => !(only && !lists(only, action)) && !(except && lists(except, action));
}

function routeName(res: string, action: string): string {
  const base = action === 'index' || action === 'create' ? res : singular(res);
  return action === 'new' || action === 'edit' ? `${base}_${action}` : base;
}

function rubyResource(s: RubyScan, { ln, opensDo }: RubyLine, m: RegExpMatchArray, prefix: string, ctrlNs: string): void {
  const res = m[2];
  const plural = m[1] === 'resources';
  const ctrl = `${ctrlNs}${pascal(plural ? res : res + 's')}Controller`;
  const parentRes = [...s.stack].reverse().find((b) => b.kind === 'res')?.ns;
  const base = parentRes ? `${prefix}/${parentRes}/:${singular(parentRes)}_id/${res}` : `${prefix}/${res}`;
  const keeps = actionFilter(m[3]);
  for (const [verb, suffix, action] of plural ? PLURAL_ACTIONS : SINGULAR_ACTIONS) {
    if (!keeps(action)) continue;
    s.out.routes.push({ method: verb, path: (base + suffix).replace(/\/+/g, '/'), line: ln, framework: 'rails', handler: `${ctrl}#${action}`, middleware: [], confidence: 0.9, evidence: `${m[1]} :${res} → ${action}`, name: routeName(res, action) });
  }
  // the generic block pushed for this line's `do` becomes a resource scope
  if (opensDo) { s.stack.pop(); s.stack.push({ kind: 'res', ns: res }); }
}

const isCallable = (x: SymbolInfo): boolean => x.kind === 'method' || x.kind === 'function';

function rubyMeasure({ mlines, out }: RubyScan): void {
  for (const x of out.symbols) {
    x.loc = x.endLine - x.line + 1;
    if (!isCallable(x)) continue;
    const body = mlines.slice(x.line - 1, x.endLine).join('\n');
    const cx = lexicalComplexity(body);
    x.complexity = cx.cyclomatic;
    x.cognitive = cx.cognitive;
    x.calls = [...body.matchAll(/\b([a-zA-Z_][\w.]*[?!]?)\s*[(]/g)].map((c) => c[1]).filter((c) => !/^(if|unless|while|def|puts|p|raise|return|render|redirect_to|lambda|proc)$/.test(c));
  }
  for (const x of out.symbols) if (!x.parent && !isCallable(x)) x.complexity = out.symbols.filter((c) => c.parent === x.qname).reduce((a, c) => a + c.complexity, 0);
}

/** Requires, ActiveRecord associations and queries, controller filters. */
function rubyRails({ code, li, out }: RubyScan): void {
  for (const m of code.matchAll(/^\s*require(_relative)?\s+["']([^"']+)["']/gm)) out.imports.push({ specifier: m[1] ? './' + m[2].replace(/^\.\//, '') : m[2], kind: m[1] ? 'static' : 'require', locals: {}, line: li.line(m.index!) });
  const model = out.models[out.models.length - 1];
  if (model) for (const m of code.matchAll(/^\s*(has_many|has_one|belongs_to|has_and_belongs_to_many)\s+:(\w+)(?:.*class_name:\s*["'](\w+)["'])?/gm)) {
    const many = m[1] === 'has_many' || m[1] === 'has_and_belongs_to_many';
    model.relations.push({ type: m[1], target: m[3] ?? pascal(many ? singular(m[2]) : m[2]) });
  }
  const controller = out.symbols.find((x) => x.kind === 'controller');
  if (controller) for (const m of code.matchAll(/^\s*(before_action|before_filter|around_action)\s+:(\w+)/gm)) controller.decorators.push(`${m[1]}:${m[2]}`);
  for (const m of code.matchAll(/\b([A-Z]\w+)\.(where|find|find_by|find_by!|create|create!|all|first|last|update|destroy|order|includes|joins|find_or_create_by|exists\?|count|pluck)\b/g)) out.modelUses.push({ model: m[1], line: li.line(m.index!), op: m[2] });
}

function rubyMessagingAndViews({ code, li, out }: RubyScan): void {
  for (const m of code.matchAll(/\b([A-Z]\w+)\.(perform_later|perform_async|perform_in|set\([^)]*\)\.perform_later)/g)) out.events.push({ kind: 'emit', name: m[1], channel: 'queue', line: li.line(m.index!) });
  for (const m of code.matchAll(/\brender\s+(?:template:\s*)?["']([\w\/]+)["']/g)) out.views.push({ name: m[1], line: li.line(m.index!) });
  for (const m of code.matchAll(/\bredirect_to\s+(\w+)_(?:path|url)/g)) out.navigations.push({ to: '', routeName: m[1], line: li.line(m.index!), kind: 'redirect-named' });
  for (const m of code.matchAll(/\bredirect_to\s+["'](\/[^"']*)["']/g)) out.navigations.push({ to: m[1], line: li.line(m.index!), kind: 'redirect' });
}

function rubyHttp({ code, li, out }: RubyScan): void {
  for (const m of code.matchAll(/(?:Net::HTTP|HTTParty|Faraday|RestClient)\.(get|post|put|delete|patch)\(\s*(?:URI\()?["']([^"']+)["']/g)) {
    const nu = normalizeUrl(m[2].replace(/#\{[^}]*\}/g, ':param'));
    if (nu) out.httpCalls.push({ method: m[1].toUpperCase(), url: nu.url, host: nu.host, line: li.line(m.index!), client: 'ruby-http', dynamic: nu.dynamic });
  }
}

function rubySecurityAndRefs({ code, masked, li, out }: RubyScan): void {
  if (/devise|has_secure_password|authenticate|BCrypt|JWT/.test(code)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication code' });
  }
  out.security.push(...scanPatterns(code, li, RUBY_SECURITY));
  out.typeRefs = typeRefsIn(masked, out);
}

// ===================================================================== Dart

interface DartScan {
  code: string;
  /** The code with strings and comments blanked out. */
  masked: string;
  li: LineIndex;
  out: ParsedFile;
}

export function parseDart(text: string, _rel: string, out: ParsedFile): void {
  const { code, masked, commentLines } = maskSource(text, { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'"], triple: true });
  out.commentLines = commentLines;
  const s: DartScan = { code, masked, li: new LineIndex(code), out };
  dartImports(s);
  dartClasses(s);
  flutterNavigation(s);
  dartHttp(s);
  if (/void\s+main\s*\(/.test(code)) out.flags.push('entry');
  if (/FirebaseAuth|signIn|login|password/i.test(code)) out.flags.push('auth');
  out.typeRefs = typeRefsIn(masked, out);
}

function dartImports({ code, li, out }: DartScan): void {
  for (const m of code.matchAll(/^\s*(import|export)\s+["']([^"']+)["'](?:\s+as\s+(\w+))?/gm)) {
    if (m[2].startsWith('dart:')) continue;
    out.imports.push({ specifier: m[2], kind: m[1] === 'export' ? 'reexport' : 'static', locals: m[3] ? { [m[3]]: '*' } : {}, line: li.line(m.index!) });
  }
}

const DART_CLASS = /\b(?:abstract\s+|sealed\s+|base\s+|final\s+)*class\s+(\w+)(?:<[^>{]*>)?(?:\s+extends\s+([\w<>]+))?(?:\s+with\s+([\w, <>]+?))?(?:\s+implements\s+([\w, <>]+?))?\s*\{/g;
const WIDGET_BASE = /^(StatelessWidget|StatefulWidget|State|ConsumerWidget|ConsumerStatefulWidget|HookWidget|GetView|GetWidget)$/;
const STORE_BASE = /^(Bloc|Cubit|ChangeNotifier|StateNotifier|GetxController)$/;

/** Role of a class, judging by what it extends and by its name. */
function dartClassKind(name: string, base: string): SymbolKind {
  if (WIDGET_BASE.test(base)) return 'component';
  if (STORE_BASE.test(base) || /(Bloc|Cubit|Provider|Notifier|Controller|Store)$/.test(name)) return 'store';
  if (/(Service|Api|Client)$/.test(name)) return 'service';
  return /Repository$/.test(name) ? 'repository' : 'class';
}

function dartClasses(s: DartScan): void {
  const { masked, li, out } = s;
  for (const m of masked.matchAll(DART_CLASS)) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(masked, open);
    if (close < 0) continue;
    const [, name, parent] = m;
    const base = parent?.replace(/<.*$/, '');
    const line = li.line(m.index), endLine = li.line(close);
    const cls: SymbolInfo = {
      name, qname: name, kind: dartClassKind(name, base ?? ''), line, endLine, signature: snippetSignature(`class ${name}${parent ? ' extends ' + parent : ''}`),
      exported: !name.startsWith('_'), complexity: 0, cognitive: 0, loc: endLine - line + 1, params: 0, calls: [], renders: [], decorators: [], extends: base === undefined ? [] : [base],
    };
    out.declaredTypes.push(name);
    out.symbols.push(cls);
    if (cls.exported) out.exports.push({ name, kind: 'class', line });
    dartMethods(s, cls, open + 1, close);
    cls.complexity = out.symbols.filter((x) => x.parent === name).reduce((a, x) => a + x.complexity, 0);
  }
}

const DART_METHOD = /(?:^|\n)\s*(?:@override\s+)?(?:static\s+|final\s+|const\s+)*(?:(?:Future|Stream|FutureOr)<[^>]*>|[\w<>?,\s]+?)\s+(\w+)\s*\(/g;

/** Methods written between two offsets, which are those of the class body. */
function dartMethods(s: DartScan, cls: SymbolInfo, from: number, to: number): void {
  const body = s.masked.slice(from, to);
  const nesting = nestingIn(body);
  const methods = new RegExp(DART_METHOD);
  for (let m = methods.exec(body); m; m = methods.exec(body)) {
    if (nesting(m.index) !== 0 || /^(if|for|while|switch|return|catch)$/.test(m[1])) continue;
    const close = matchBrace(body, m.index + m[0].length - 1, '(', ')');
    const found = close < 0 ? undefined : dartBody(body, close);
    if (!found) continue;
    if (found.braces) {
      nesting(found.end + 1);
      methods.lastIndex = found.end + 1;
    }
    const start = m.index + (m[0].length - m[0].trimStart().length);
    s.out.symbols.push(dartMethod(s, cls, m[1], { start: from + start, close: from + close, end: from + found.end }, found.text));
  }
}

/** Tells how many braces are open at an offset. Offsets are asked for in rising order. */
function nestingIn(text: string): (offset: number) => number {
  let depth = 0, at = 0;
  return (offset) => {
    for (; at < offset; at++) depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0;
    return depth;
  };
}

interface DartBody { text: string; end: number; braces: boolean }

/** What follows the parameters: `{ … }` or `=> …;`. Undefined for a declaration without a body. */
function dartBody(text: string, close: number): DartBody | undefined {
  const gap = text.slice(close + 1, close + 80).search(/[{;=]/);
  const start = close + 1 + gap;
  if (gap < 0 || text[start] === ';') return undefined;
  if (text[start] === '{') {
    const end = matchBrace(text, start);
    return end < 0 ? undefined : { text: text.slice(start, end + 1), end, braces: true };
  }
  const semicolon = text.indexOf(';', close);
  const end = semicolon < 0 ? close : semicolon;
  return { text: text.slice(close + 1, end), end, braces: false };
}

function dartMethod({ code, li }: DartScan, cls: SymbolInfo, name: string, at: { start: number; close: number; end: number }, body: string): SymbolInfo {
  const cx = lexicalComplexity(body, braceNesting(body));
  const line = li.line(at.start), endLine = li.line(at.end);
  const renders = name === 'build' || cls.kind === 'component' ? [...new Set([...body.matchAll(/\b([A-Z]\w+)\s*\(/g)].map((x) => x[1]))] : [];
  cls.renders.push(...renders);
  return {
    name, qname: `${cls.name}.${name}`, kind: 'method', line, endLine, signature: snippetSignature(code.slice(at.start, at.close + 1)), exported: !name.startsWith('_'), parent: cls.name,
    complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: endLine - line + 1, params: 0, calls: [...body.matchAll(/\b((?:\w+\.)?\w+)\s*\(/g)].map((x) => x[1]), renders, decorators: [],
  };
}

function flutterNavigation({ code, li, out }: DartScan): void {
  for (const r of code.matchAll(/["'](\/[^"']*)["']\s*:\s*\([^)]*\)\s*=>\s*(?:const\s+)?(\w+)\s*\(/g)) out.pageRoutes.push({ path: r[1], component: r[2], line: li.line(r.index!), framework: 'flutter-routes' });
  for (const r of code.matchAll(/GoRoute\(\s*(?:name:\s*["'][^"']*["']\s*,\s*)?path:\s*["']([^"']+)["'][\s\S]{0,300}?builder:[^=]*=>\s*(?:const\s+)?(\w+)\s*\(/g)) out.pageRoutes.push({ path: r[1].startsWith('/') ? r[1] : '/' + r[1], component: r[2], line: li.line(r.index!), framework: 'go_router' });
  for (const r of code.matchAll(/Navigator\.(?:of\(context\)\.)?pushNamed\(\s*(?:context\s*,\s*)?["'](\/[^"']*)["']|context\.(?:go|push|pushNamed)\(\s*["'](\/[^"']*)["']/g)) out.navigations.push({ to: r[1] ?? r[2], line: li.line(r.index!), kind: 'navigator' });
  for (const r of code.matchAll(/MaterialPageRoute\(\s*builder:[^=]*=>\s*(?:const\s+)?(\w+)\s*\(/g)) out.navigations.push({ to: `component:${r[1]}`, line: li.line(r.index!), kind: 'navigator-push' });
}

function dartHttp({ code, li, out }: DartScan): void {
  for (const r of code.matchAll(/(?:http|client|_client)\.(get|post|put|delete|patch)\(\s*Uri\.parse\(\s*["']([^"']+)["']|(?:dio|_dio)\.(get|post|put|delete|patch)\(\s*["']([^"']+)["']/g)) {
    const nu = normalizeUrl((r[2] ?? r[4]).replace(/\$\{?\w+\}?/g, ':param'));
    if (nu) out.httpCalls.push({ method: (r[1] ?? r[3]).toUpperCase(), url: nu.url, host: nu.host, line: li.line(r.index!), client: r[1] ? 'http' : 'dio', dynamic: nu.dynamic });
  }
}
