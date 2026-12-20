import type { ParsedFile, SymbolInfo, SymbolKind } from '../ir.js';
import { BraceDepth, LineIndex, braceNesting, lexicalComplexity, matchBrace, maskSource, normalizeUrl, scanPatterns, snippetSignature, type PatternRule } from './common.js';

/** Lexical parser for Kotlin (partial), and what it shares with the Java and C# parsers. */

export const JAVA_SECURITY: PatternRule[] = [
  { re: /(createQuery|execute(Query|Update)?|prepareStatement|createNativeQuery)\s*\(\s*"[^"]*"\s*\+/, rule: 'sql-string-concatenation', message: 'SQL built by string concatenation (injection risk)', severity: 'high', category: 'injection' },
  { re: /Runtime\.getRuntime\(\)\.exec|new\s+ProcessBuilder/, rule: 'command-execution', message: 'Executes OS processes', severity: 'medium', category: 'exec' },
  { re: /MessageDigest\.getInstance\(\s*"(MD5|SHA-?1)"/, rule: 'weak-hash', message: 'Weak hash algorithm', severity: 'low', category: 'crypto' },
  { re: /new\s+ObjectInputStream/, rule: 'unsafe-deserialization', message: 'Java deserialization of untrusted data', severity: 'high', category: 'deserialization' },
  { re: /\.csrf\(\)\.disable\(\)|csrf\s*\(\s*\w+\s*->\s*\w+\.disable\(\)\)/, rule: 'csrf-disabled', message: 'CSRF protection disabled', severity: 'medium', category: 'config' },
  { re: /FromSqlRaw\s*\(\s*\$"|ExecuteSqlRaw\s*\(\s*\$"|SqlCommand\s*\(\s*\$"/, rule: 'sql-string-interpolation', message: 'Raw SQL with interpolation (injection risk)', severity: 'high', category: 'injection' },
  { re: /Process\.Start\s*\(/, rule: 'command-execution', message: 'Executes OS processes', severity: 'medium', category: 'exec' },
  { re: /\b(MD5|SHA1)\.Create\(\)/, rule: 'weak-hash', message: 'Weak hash algorithm', severity: 'low', category: 'crypto' },
  { re: /BinaryFormatter/, rule: 'unsafe-deserialization', message: 'BinaryFormatter deserialization is unsafe', severity: 'high', category: 'deserialization' },
  { re: /AllowAnyOrigin\(\)|allowedOrigins\(\s*"\*"\s*\)/, rule: 'permissive-cors', message: 'CORS allows any origin', severity: 'low', category: 'config' },
];

export const VERB_ANN = new Map([['GetMapping', 'GET'], ['PostMapping', 'POST'], ['PutMapping', 'PUT'], ['PatchMapping', 'PATCH'], ['DeleteMapping', 'DELETE'], ['HttpGet', 'GET'], ['HttpPost', 'POST'], ['HttpPut', 'PUT'], ['HttpPatch', 'PATCH'], ['HttpDelete', 'DELETE']]);

interface Annotation { name: string; args: string }

function annotationsBefore(code: string, idx: number): Annotation[] {
  // walk backwards over annotation/attribute lines
  const before = code.slice(Math.max(0, idx - 1500), idx);
  const lines = before.split('\n');
  const anns: Annotation[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t) continue;
    if (/^@/.test(t)) {
      for (const m of t.matchAll(/@(\w+)(?:\(([^)]*(?:\([^)]*\)[^)]*)*)\))?/g)) anns.unshift({ name: m[1], args: m[2] ?? '' });
      continue;
    }
    // modifiers on the same line as annotations (e.g. "@Override public void x()") are handled by the caller
    if (/^(public|private|protected|internal|static|final|abstract|sealed|partial|override|virtual|async|open|data)\b/.test(t)) continue;
    break;
  }
  // inline annotations on the declaration line
  const lastLine = lines[lines.length - 1] ?? '';
  for (const m of lastLine.matchAll(/@(\w+)(?:\(([^)]*)\))?/g)) anns.push({ name: m[1], args: m[2] ?? '' });
  return anns;
}

function annPath(args: string): string {
  return args.match(/(?:value|path|template)?\s*=?\s*\{?\s*"([^"]*)"/)?.[1] ?? '';
}

interface JvmScan {
  code: string;
  masked: string;
  li: LineIndex;
  out: ParsedFile;
}

/** One class/interface/record being parsed, with everything its members need to know about it. */
interface TypeScope {
  name: string;
  kind: SymbolKind;
  cls: SymbolInfo;
  anns: Annotation[];
  /** Offset of the first character of the type body in the file. */
  bodyStart: number;
  body: string;
  bodyCode: string;
  routePrefix: string | null;
  middleware: string[];
  injects: Set<string>;
}

const JVM_TYPE = /\b(?:(?:public|private|protected|static|final|abstract|sealed|open|data|internal)\s+)*(class|interface|enum|record|object|@interface)\s+(\w+)(?:<[^>{]*>)?(?:\s*\([^)]*\))?(?:\s+extends\s+([\w.<>, ]+?))?(?:\s+implements\s+([\w.<>, ]+?))?(?:\s*:\s*([^{]+?))?\s*\{/g;

const METHOD = /\bfun\s+(?:<[^>]*>\s*)?(?:([\w.]+)\.)?(\w+)\s*\(/g;

const NOT_A_METHOD = /^(if|for|while|switch|catch|return|new|else|throw|using|lock|foreach|synchronized)$/;
const NOT_A_CALL = /^(if|for|while|switch|catch|return|new|super|this|foreach|using|lock|nameof|typeof|sizeof)$/;
export const COMMON_TYPES = /^(String|Integer|Long|Boolean|Object|List|Map|Set|Optional|Override|Void|Double|Float|Task|IActionResult|ActionResult|Exception|DateTime|Guid|Int32|Int64|ResponseEntity|HttpStatus|Autowired|Component|Service)$/;

export function parseKotlin(text: string, out: ParsedFile): void {
  const { code, masked, commentLines } = maskSource(text, { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'"], triple: true });
  out.commentLines = commentLines;
  const s: JvmScan = { code, masked, li: new LineIndex(code), out };
  jvmImports(s);
  parseTypes(s);
  httpClients(s);
  messaging(s);
  securityAndRefs(s);
}

function jvmImports({ code, li, out }: JvmScan): void {
  const pkg = code.match(/^\s*package\s+([\w.]+)/m)?.[1];
  if (pkg) out.packageName = pkg;
  out.namespace = pkg;
  for (const m of code.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;?/gm)) {
    const local = m[1].split('.').pop()!;
    out.imports.push({ specifier: m[1], kind: 'static', locals: { [local]: local }, line: li.line(m.index!) });
  }
}

function parseTypes(s: JvmScan): void {
  const { masked, out } = s;
  const seenOpen = new Set<number>();
  for (const m of masked.matchAll(JVM_TYPE)) {
    const open = masked.indexOf('{', m.index! + m[0].length - 1);
    if (seenOpen.has(open)) continue;
    seenOpen.add(open);
    const close = matchBrace(masked, open);
    if (close < 0) continue;
    const t = declareType(s, m, open, close);
    if (t.kind === 'model') entityModel(s, t);
    fieldInjection(s, t);
    parseMethods(s, t);
    t.cls.injects = [...t.injects];
    t.cls.complexity = out.symbols.filter((x) => x.parent === t.name).reduce((a, x) => a + x.complexity, 0);
  }
}

const commaList = (text: string | undefined, strip?: RegExp): string[] =>
  (text ?? '').split(',').map((x) => (strip ? x.trim().replace(strip, '') : x.trim())).filter(Boolean);

function supertypes(m: RegExpMatchArray): { ext: string[]; impl: string[] } {
  return { ext: [...commaList(m[3]), ...commaList(m[5], /\(.*$/)], impl: commaList(m[4]) };
}

function typeSignature(m: RegExpMatchArray, ext: string[], impl: string[]): string {
  const extPart = ext.length ? ' extends ' + ext.join(', ') : '';
  const implPart = impl.length ? ' implements ' + impl.join(', ') : '';
  return snippetSignature(`${m[1]} ${m[2]}${extPart}${implPart}`);
}

function declareType(s: JvmScan, m: RegExpMatchArray, open: number, close: number): TypeScope {
  const { code, masked, li, out } = s;
  const name = m[2];
  const { ext, impl } = supertypes(m);
  const anns = annotationsBefore(code, m.index!);
  const annNames = anns.map((a) => a.name);
  const kind = jvmKind(name, annNames, ext, impl, false);
  const line = li.line(m.index!);
  const endLine = li.line(close);
  const cls: SymbolInfo = {
    name, qname: name, kind, line, endLine, signature: typeSignature(m, ext, impl),
    exported: !/\bprivate\b/.test(m[0]), complexity: 0, cognitive: 0, loc: endLine - line + 1, params: 0, calls: [], renders: [], decorators: annNames, extends: ext, implements: impl,
  };
  out.declaredTypes.push(name);
  out.symbols.push(cls);
  out.exports.push({ name, kind: m[1], line });

  // repository generics: JpaRepository<User, Long>
  const repoGen = [...ext, ...impl].join(',').match(/(?:Jpa|Crud|PagingAndSorting|Mongo)Repository<\s*(\w+)/);
  if (repoGen) out.modelUses.push({ model: repoGen[1], line, symbol: name, op: 'repository' });

  return {
    name, kind, cls, anns, bodyStart: open + 1, body: masked.slice(open + 1, close), bodyCode: code.slice(open + 1, close),
    routePrefix: classRoutePrefix(name, anns),
    middleware: anns.filter((a) => /^(Authorize|PreAuthorize|Secured|RolesAllowed|UseGuards)$/.test(a.name)).map((a) => a.name + (a.args ? `(${a.args})` : '')),
    injects: new Set(),
  };
}

/** Spring/ASP.NET class-level route prefix; null when the class declares none. */
function classRoutePrefix(name: string, anns: Annotation[]): string | null {
  const rm = anns.find((a) => a.name === 'RequestMapping' || a.name === 'Route' || a.name === 'Path');
  return rm ? annPath(rm.args).replace(/\[controller\]/g, name.replace(/Controller$/, '').toLowerCase()) : null;
}

function entityModel({ out }: JvmScan, t: TypeScope): void {
  const relations: { type: string; target: string }[] = [];
  for (const r of t.bodyCode.matchAll(/@(OneToMany|ManyToOne|OneToOne|ManyToMany)[^;]*?\s([\w<>, ]+?)\s+\w+\s*;/g)) relations.push({ type: r[1], target: r[2].replace(/^.*<\s*/, '').replace(/[>\s]/g, '') });
  out.models.push({ name: t.name, line: t.cls.line, orm: 'jpa', table: t.anns.find((a) => a.name === 'Table')?.args.match(/"(\w+)"/)?.[1], relations, fields: [] });
}

/** `@Autowired private UserService userService;` */
function fieldInjection(_: JvmScan, t: TypeScope): void {
  const patterns = [/@(?:Autowired|Inject)\s+(?:private\s+|protected\s+)?(?:final\s+)?([A-Z]\w+)/g, /private\s+final\s+([A-Z]\w+)(?:<[^>]+>)?\s+\w+\s*;/g];
  for (const re of patterns) for (const f of t.bodyCode.matchAll(re)) t.injects.add(f[1]);
}

/** `block` is null for expression-bodied members. */
interface MethodExtent { pOpen: number; pClose: number; end: number; block: string | null }

/** Parameter list and body of the method matched at `m`; null for calls, body-less declarations and unbalanced code. */
function methodExtent(body: string, m: RegExpExecArray): MethodExtent | null {
  const pOpen = body.indexOf('(', m.index + m[0].length - 1);
  const pClose = matchBrace(body, pOpen, '(', ')');
  if (pClose < 0) return null;
  const after = body.slice(pClose + 1, pClose + 300);
  const bIdx = after.search(/[{;=]/);
  if (bIdx < 0) return null;
  const start = pClose + 1 + bIdx;
  if (after[bIdx] === '=' && after[bIdx + 1] === '>') return { pOpen, pClose, end: start, block: null };
  if (after[bIdx] !== '{') return null;
  const end = matchBrace(body, start);
  return end < 0 ? null : { pOpen, pClose, end, block: body.slice(start, end + 1) };
}

/** Methods at depth 0 of the type body. */
function parseMethods(s: JvmScan, t: TypeScope): void {
  const { body } = t;
  const re = new RegExp(METHOD);
  const braces = new BraceDepth(body);
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (braces.advanceTo(m.index) !== 0) continue;
    if (NOT_A_METHOD.test(m[2]) || /^(return|new|else|throw)$/.test((m[1] ?? '').trim())) continue;
    const extent = methodExtent(body, m);
    if (!extent) continue;
    if (extent.block !== null) {
      // advance past the body so nested braces aren't misread
      braces.advanceTo(extent.end + 1);
      re.lastIndex = extent.end + 1;
    }
    declareMethod(s, t, m, extent);
  }
}

function methodCalls(block: string, owner: string): string[] {
  return [...block.matchAll(/((?:this\.|_?\w+\.)?\w+)\s*\(/g)].map((x) => x[1].replace(/^this\./, `${owner}.`)).filter((c) => !NOT_A_CALL.test(c));
}

function declareMethod(s: JvmScan, t: TypeScope, m: RegExpExecArray, extent: MethodExtent): void {
  const { code, li, out } = s;
  const { block } = extent;
  const name = m[2];
  const cx = block === null ? { cyclomatic: 1, cognitive: 0 } : lexicalComplexity(block, braceNesting(block));
  const start = t.bodyStart + m.index;
  const anns = annotationsBefore(code, start + (m[0].match(/^\s*/)?.[0].length ?? 0));
  const params = code.slice(t.bodyStart + extent.pOpen + 1, t.bodyStart + extent.pClose).replace(/\s+/g, ' ').trim();
  const line = li.line(start);
  const endLine = li.line(t.bodyStart + extent.end);
  const sym: SymbolInfo = {
    name, qname: `${t.name}.${name}`, kind: 'method', line, endLine, signature: snippetSignature(`${(m[1] ?? '').trim()} ${name}(${params})`),
    exported: !/private/.test(m[0]), parent: t.name, complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: endLine - line + 1,
    params: params ? params.split(',').length : 0, calls: block === null ? [] : methodCalls(block, t.name), renders: [], decorators: anns.map((a) => a.name), async: /async/.test(m[0]),
  };
  out.symbols.push(sym);
  // constructor injection
  if (name === t.name) for (const p of params.matchAll(/([A-Z]\w+)(?:<[^>]+>)?\s+\w+/g)) t.injects.add(p[1]);
  for (const a of anns) {
    annotatedRoute(s, t, sym, a, anns);
    annotatedListener(s, sym, a, params);
  }
}

function routeVerb(a: Annotation): string | undefined {
  const mapped = VERB_ANN.get(a.name);
  if (mapped) return mapped;
  if (a.name === 'RequestMapping') return a.args.match(/RequestMethod\.(\w+)/)?.[1] ?? 'ANY';
  return /^(GET|POST|PUT|DELETE|PATCH)$/.test(a.name) ? a.name : undefined; // JAX-RS
}

export const paramPath = (p: string): string => p.replace(/\{(\w+)(?::[^}]*)?\}/g, ':$1');

function annotatedRoute({ out }: JvmScan, t: TypeScope, sym: SymbolInfo, a: Annotation, anns: Annotation[]): void {
  const verb = routeVerb(a);
  if (!verb || !(t.kind === 'controller' || t.routePrefix !== null)) return;
  const sub = annPath(a.args) || annPath(anns.find((x) => x.name === 'Route' || x.name === 'Path')?.args ?? '');
  const full = `/${t.routePrefix ?? ''}/${sub}`;
  out.routes.push({
    method: verb, path: paramPath(full.replace(/\/+/g, '/').replace(/(.)\/$/, '$1') || '/'), line: sym.line, framework: 'spring', handler: sym.qname, symbol: sym.qname,
    middleware: [...t.middleware, ...anns.filter((x) => /^(Authorize|PreAuthorize|Secured|RolesAllowed)$/.test(x.name)).map((x) => x.name)],
    confidence: 0.95, evidence: `@${a.name}(${a.args.slice(0, 40)}) on ${sym.qname}`,
  });
}

function annotatedListener({ out }: JvmScan, sym: SymbolInfo, a: Annotation, params: string): void {
  const at = { line: sym.line, symbol: sym.qname };
  switch (a.name) {
    case 'Scheduled':
      out.jobs.push({ name: sym.qname, kind: 'scheduled', schedule: a.args.slice(0, 60), ...at });
      break;
    case 'KafkaListener':
    case 'RabbitListener':
    case 'JmsListener':
    case 'SqsListener':
      for (const t of a.args.matchAll(/"([^"]+)"/g)) out.events.push({ kind: 'listen', name: t[1], channel: a.name === 'KafkaListener' ? 'topic' : 'queue', ...at });
      break;
    case 'EventListener':
    case 'TransactionalEventListener': {
      const t = params.match(/^([A-Z]\w+)/)?.[1];
      if (t) out.events.push({ kind: 'listen', name: t, channel: 'event', ...at });
      break;
    }
  }
}

function clientMethod(call: string): string {
  if (/post/i.test(call)) return 'POST';
  if (/put/i.test(call)) return 'PUT';
  return /delete/i.test(call) ? 'DELETE' : 'GET';
}

function httpClients({ code, li, out }: JvmScan): void {
  const push = (r: RegExpMatchArray, method: string, client: string) => {
    const nu = normalizeUrl(r[2].replace(/\{[^}]*\}/g, ':param'));
    if (nu) out.httpCalls.push({ method, url: nu.url, host: nu.host, line: li.line(r.index!), client, dynamic: nu.dynamic });
  };
  for (const r of code.matchAll(/\.(getForObject|getForEntity|postForObject|postForEntity|put|delete|exchange)\(\s*\$?"([^"]+)"/g)) push(r, clientMethod(r[1]), 'RestTemplate');
  for (const r of code.matchAll(/\.(get|post|put|delete|patch)\(\)\s*\.uri\(\s*"([^"]+)"/g)) push(r, r[1].toUpperCase(), 'WebClient');
}

function messaging({ code, li, out }: JvmScan): void {
  for (const r of code.matchAll(/(?:kafkaTemplate|template)\.send\(\s*"([^"]+)"/g)) out.events.push({ kind: 'emit', name: r[1], channel: 'topic', line: li.line(r.index!) });
  for (const r of code.matchAll(/publish(?:Event)?\(\s*new\s+(\w+)/g)) out.events.push({ kind: 'emit', name: r[1], channel: 'event', line: li.line(r.index!) });
}

function securityAndRefs({ code, masked, li, out }: JvmScan): void {
  if (/(Authorize|PreAuthorize|SecurityFilterChain|PasswordEncoder|JwtBearer|Authentication|UserDetailsService|BCrypt)/.test(code)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / authorization code' });
  }
  out.security.push(...scanPatterns(code, li, JAVA_SECURITY));
  const declared = new Set(out.declaredTypes);
  out.typeRefs = [...new Set([...masked.matchAll(/\b([A-Z][A-Za-z0-9_]{2,})\b/g)].map((x) => x[1]).filter((x) => !declared.has(x) && !COMMON_TYPES.test(x)))].slice(0, 300);
  if (/\bstatic\s+void\s+main\s*\(|SpringApplication\.run|WebApplication\.CreateBuilder|fun\s+main\s*\(/.test(code)) out.flags.push('entry');
}

export function jvmKind(name: string, anns: string[], ext: string[], impl: string[], cs: boolean): SymbolKind {
  const a = new Set(anns);
  if (a.has('RestController') || a.has('Controller') || a.has('ApiController') || ext.some((e) => /^(Controller|ControllerBase|ApiController)$/.test(e)) || /Controller$/.test(name) && !cs) return 'controller';
  if (cs && /Controller$/.test(name)) return 'controller';
  if (a.has('Entity') || a.has('Document') || a.has('Table') && !cs) return 'model';
  if (a.has('Repository') || /Repository$/.test(name) || ext.some((e) => /Repository/.test(e))) return 'repository';
  if (a.has('Service') || /Service$/.test(name)) return 'service';
  if (/(Middleware|Filter|Interceptor|Guard)$/.test(name) || impl.some((i) => /(Filter|HandlerInterceptor|IMiddleware|IActionFilter)/.test(i))) return 'middleware';
  if (ext.some((e) => /^DbContext$/.test(e))) return 'repository';
  if (/Job$|Worker$/.test(name) || ext.some((e) => /BackgroundService/.test(e))) return 'job';
  if (a.has('Component') || a.has('Configuration')) return 'class';
  return 'class';
}
