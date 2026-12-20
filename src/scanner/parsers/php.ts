import type { ParsedFile, SymbolInfo, SymbolKind } from '../ir.js';
import { BraceDepth, LineIndex, braceNesting, lexicalComplexity, matchBrace, maskSource, normalizeUrl, scanPatterns, snippetSignature, type PatternRule } from './common.js';

const PHP_SECURITY: PatternRule[] = [
  { re: /DB::raw\s*\(\s*["'][^"']*\$|whereRaw\s*\(\s*["'][^"']*\$|DB::(select|statement|unprepared)\s*\(\s*["'][^"']*\$/, rule: 'sql-string-interpolation', message: 'Raw SQL with interpolated variables (injection risk)', severity: 'high', category: 'injection' },
  { re: /\beval\s*\(/, rule: 'dangerous-eval', message: 'eval() executes dynamic code', severity: 'high', category: 'injection' },
  { re: /\b(shell_exec|passthru|proc_open|popen)\s*\(|(?<![\w>:])(exec|system)\s*\(/, rule: 'command-execution', message: 'Executes shell commands', severity: 'medium', category: 'exec' },
  { re: /\bunserialize\s*\(/, rule: 'unsafe-deserialization', message: 'unserialize() of untrusted data is unsafe', severity: 'high', category: 'deserialization' },
  { re: /\b(md5|sha1)\s*\(\s*\$\w*pass/i, rule: 'weak-password-hash', message: 'Weak hash used for passwords', severity: 'high', category: 'crypto' },
  { re: /\{!!/, rule: 'raw-html-template', message: 'Blade {!! !!} outputs unescaped HTML', severity: 'medium', category: 'xss' },
  { re: /\$_(GET|POST|REQUEST)\[/, rule: 'superglobal-input', message: 'Direct superglobal input access', severity: 'low', category: 'injection' },
  { re: /'verify'\s*=>\s*false/, rule: 'tls-verification-disabled', message: 'TLS verification disabled', severity: 'high', category: 'config' },
];

const ELOQUENT_OPS = 'where|find|findOrFail|create|all|first|firstOrFail|query|with|firstOrCreate|updateOrCreate|paginate|destroy|insert|count|latest|orderBy|select|whereIn|findMany|get|make|forceCreate|whereHas|exists|upsert';

interface PhpScan {
  code: string;
  masked: string;
  rel: string;
  li: LineIndex;
  /** Imported alias → fully qualified name. */
  uses: Map<string, string>;
  out: ParsedFile;
}

const FACADES = /^(Route|DB|Auth|Cache|Log|Http|Event|Schema|Storage|Validator|Session|Config|Request|Response|Redirect|View|Mail|Queue|Str|Arr|Carbon|Hash|Gate|Bus|Notification|URL|Cookie|Crypt|App|Artisan|File|Lang|Password|RateLimiter|Broadcast)$/;
const ELOQUENT_CALL = new RegExp(`\\b([A-Z]\\w+)::(${ELOQUENT_OPS})\\s*\\(`, 'g');
const PHP_CLASS = /\b(?:(abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+(\w+)(?:\s*:\s*\w+)?(?:\s+extends\s+([\w\\]+))?(?:\s+implements\s+([\w\\,\s]+?))?\s*\{/g;
const PHP_METHOD = /\b((?:public|protected|private|static|final|abstract)\s+)*function\s+(\w+)\s*\(/g;
const PHP_CALL = /(\$this->\w+(?:->\w+)?|\$\w+->\w+|[A-Z]\w*::\w+|(?<![>:$\w])[a-z_]\w*)\s*\(/g;
const NOT_A_CALL = /^(if|foreach|for|while|switch|array|isset|empty|count|function|fn|return|match|list|compact|sprintf|in_array|unset)$/;

/** Last segment of a namespaced name. */
const shortName = (name: string): string => name.split('\\').pop()!;

export function parsePhp(text: string, rel: string, out: ParsedFile): void {
  const { code, masked, commentLines } = maskSource(text, { line: ['//', '#'], block: [['/*', '*/']], quotes: ['"', "'"] });
  out.commentLines = commentLines;
  const s: PhpScan = { code, masked, rel, li: new LineIndex(code), uses: new Map(), out };
  phpImports(s);
  const classRanges = phpClasses(s);
  phpFunctions(s, classRanges);
  if (/Route::/.test(code)) parseLaravelRoutes(s);
  phpModelsAndViews(s);
  phpNavigation(s);
  phpHttp(s);
  phpEventsAndJobs(s);
  phpSecurityAndRefs(s);
}

/** Resolves a class name as written in the file to its fully qualified name. */
function qualify({ uses, out }: PhpScan, short: string): string {
  const name = short.replace(/^\\/, '');
  if (name.includes('\\')) {
    const [head, ...rest] = name.split('\\');
    const base = uses.get(head);
    return base ? base + '\\' + rest.join('\\') : name;
  }
  return uses.get(name) ?? (out.namespace ? `${out.namespace}\\${name}` : name);
}

function phpImports({ code, li, uses, out }: PhpScan): void {
  const ns = code.match(/^\s*namespace\s+([\w\\]+)\s*;/m)?.[1];
  if (ns) out.namespace = ns;
  for (const m of code.matchAll(/^use\s+([\w\\]+)(?:\s+as\s+(\w+))?\s*;/gm)) {
    const fq = m[1].replace(/^\\/, '');
    const alias = m[2] ?? shortName(fq);
    uses.set(alias, fq);
    out.imports.push({ specifier: fq, kind: 'use', locals: { [alias]: shortName(fq) }, line: li.line(m.index!) });
  }
  // use App\Models\{User, Post as Article};
  for (const m of code.matchAll(/^use\s+([\w\\]+)\\\{([^}]+)\}\s*;/gm)) {
    for (const part of m[2].split(',')) {
      const [n, a] = part.trim().split(/\s+as\s+/);
      if (!n) continue;
      const fq = `${m[1]}\\${n.trim()}`;
      const alias = (a ?? n).trim();
      uses.set(shortName(alias), fq);
      out.imports.push({ specifier: fq, kind: 'use', locals: { [alias]: n.trim() }, line: li.line(m.index!) });
    }
  }
  for (const m of code.matchAll(/\b(require|include)(?:_once)?\s*\(?\s*(?:__DIR__\s*\.\s*)?["']([^"']+\.php)["']/g)) {
    out.imports.push({ specifier: m[2].startsWith('/') ? '.' + m[2] : m[2], kind: 'include', locals: {}, line: li.line(m.index!) });
  }
  out.meta.uses = Object.fromEntries(uses);
}

/** Declares every class-like type with its members; returns the source ranges they cover. */
function phpClasses(s: PhpScan): [number, number][] {
  const { masked, out } = s;
  const ranges: [number, number][] = [];
  for (const m of masked.matchAll(PHP_CLASS)) {
    const open = masked.indexOf('{', m.index! + m[0].length - 1);
    const close = matchBrace(masked, open);
    if (close < 0) continue;
    ranges.push([m.index!, close]);
    const cls = declareClass(s, m, open, close);
    if (cls.kind === 'model') eloquentModel(s, cls, s.code.slice(open, close));
    if (cls.kind === 'job') {
      out.jobs.push({ name: cls.name, kind: 'queue-worker', line: cls.line, symbol: cls.name });
      out.events.push({ kind: 'listen', name: cls.name, channel: 'queue', line: cls.line, symbol: cls.name });
    }
    phpMethods(s, cls, open + 1, close);
    cls.complexity = out.symbols.filter((x) => x.parent === cls.name).reduce((a, x) => a + x.complexity, 0);
  }
  return ranges;
}

function declareClass(s: PhpScan, m: RegExpMatchArray, open: number, close: number): SymbolInfo {
  const { masked, rel, li, out } = s;
  const name = m[3];
  const ext = m[4] ? [shortName(m[4])] : [];
  const impl = m[5] ? m[5].split(',').map((x) => shortName(x.trim())) : [];
  const line = li.line(m.index!);
  const endLine = li.line(close);
  const heritage = `${ext.length ? ' extends ' + ext[0] : ''}${impl.length ? ' implements ' + impl.join(', ') : ''}`;
  const cls: SymbolInfo = {
    name, qname: name, kind: phpClassKind(name, ext, impl, rel, masked.slice(open + 1, close)), line, endLine, signature: snippetSignature(`${m[2]} ${name}${heritage}`),
    exported: true, complexity: 0, cognitive: 0, loc: endLine - line + 1, params: 0, calls: [], renders: [], decorators: [], extends: ext.map((e) => qualify(s, e)), implements: impl,
  };
  out.declaredTypes.push(name);
  out.symbols.push(cls);
  out.exports.push({ name, kind: m[2], line });
  return cls;
}

function eloquentModel({ out }: PhpScan, cls: SymbolInfo, body: string): void {
  const relations = [...body.matchAll(/->(hasMany|hasOne|belongsTo|belongsToMany|morphMany|morphOne|morphToMany|hasManyThrough|hasOneThrough)\(\s*([\w\\]+)::class/g)].map((r) => ({ type: r[1], target: shortName(r[2]) }));
  const fillable = body.match(/\$fillable\s*=\s*\[([^\]]*)\]/)?.[1] ?? '';
  out.models.push({ name: cls.name, line: cls.line, orm: 'eloquent', table: body.match(/\$table\s*=\s*["'](\w+)["']/)?.[1], relations, fields: [...fillable.matchAll(/["'](\w+)["']/g)].map((x) => x[1]) });
}

/** Methods with a body, declared directly in the class whose body spans `start`..`close`. */
function phpMethods(s: PhpScan, cls: SymbolInfo, start: number, close: number): void {
  const { code, masked } = s;
  const body = masked.slice(start, close);
  const braces = new BraceDepth(body);
  for (const m of body.matchAll(PHP_METHOD)) {
    if (braces.advanceTo(m.index!) !== 0) continue;
    const pOpen = body.indexOf('(', m.index! + m[0].length - 1);
    const pClose = matchBrace(body, pOpen, '(', ')');
    if (pClose < 0) continue;
    const after = body.slice(pClose + 1, pClose + 200);
    const brace = after.search(/[{;]/);
    if (brace < 0 || after[brace] !== '{') continue;
    const bOpen = start + pClose + 1 + brace;
    const bClose = matchBrace(masked, bOpen);
    if (bClose <= 0) continue;
    const params = code.slice(start + pOpen + 1, start + pClose).replace(/\s+/g, ' ').trim();
    const returns = after.slice(0, brace).match(/:\s*([\w\\?|]+)/)?.[1];
    declareMethod(s, cls, { modifiers: m[1] ?? '', name: m[2], params, returns, start: start + m.index!, end: bClose, block: masked.slice(bOpen, bClose + 1) });
  }
}

interface PhpMethod { modifiers: string; name: string; params: string; returns?: string; start: number; end: number; block: string }

function phpCalls(block: string, owner: string): string[] {
  return [...block.matchAll(PHP_CALL)]
    .map((x) => x[1].replace(/^\$this->/, `${owner}.`).replace(/^\$(\w+)->/, '$1.').replace(/->|::/g, '.'))
    .filter((c) => !NOT_A_CALL.test(c));
}

function declareMethod(s: PhpScan, cls: SymbolInfo, m: PhpMethod): void {
  const { li, out } = s;
  const cx = lexicalComplexity(m.block, braceNesting(m.block));
  const line = li.line(m.start);
  const endLine = li.line(m.end);
  const qname = `${cls.name}.${m.name}`;
  out.symbols.push({
    name: m.name, qname, kind: cls.kind === 'middleware' && m.name === 'handle' ? 'middleware' : 'method', line, endLine,
    signature: snippetSignature(`${m.modifiers.trim()} function ${m.name}(${m.params})${m.returns ? ': ' + m.returns : ''}`),
    exported: !/private/.test(m.modifiers), parent: cls.name, complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: endLine - line + 1,
    params: m.params ? m.params.split(',').length : 0, calls: phpCalls(m.block, cls.name), renders: [], decorators: [],
  });
  // Listener: handle(SomeEvent $event)
  const event = m.name === 'handle' && /Listener/.test(s.rel + cls.name) && m.params.match(/^([\w\\]+)\s+\$event/);
  if (event) out.events.push({ kind: 'listen', name: shortName(event[1]), channel: 'event', line, symbol: qname });
  // Constructor injection
  if (m.name === '__construct') cls.injects = [...m.params.matchAll(/([A-Z][\w\\]*)\s+\$\w+/g)].map((x) => qualify(s, x[1]));
}

/** Functions outside any class. */
function phpFunctions({ masked, li, out }: PhpScan, classRanges: [number, number][]): void {
  for (const m of masked.matchAll(/(?:^|\n)\s*function\s+(\w+)\s*\(/g)) {
    if (classRanges.some(([a, b]) => m.index! >= a && m.index! <= b)) continue;
    const bOpen = masked.indexOf('{', m.index! + m[0].length);
    const bClose = matchBrace(masked, bOpen);
    if (bClose < 0) continue;
    const block = masked.slice(bOpen, bClose + 1);
    const cx = lexicalComplexity(block, braceNesting(block));
    const line = li.line(m.index! + 1);
    const endLine = li.line(bClose);
    out.symbols.push({ name: m[1], qname: m[1], kind: 'function', line, endLine, signature: `function ${m[1]}()`, exported: true, complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: endLine - line + 1, params: 0, calls: [], renders: [], decorators: [] });
  }
}

function phpModelsAndViews({ code, li, out }: PhpScan): void {
  for (const m of code.matchAll(ELOQUENT_CALL)) if (!FACADES.test(m[1])) out.modelUses.push({ model: m[1], line: li.line(m.index!), op: m[2] });
  for (const m of code.matchAll(/\bview\(\s*["']([\w.\-:\/]+)["']|View::make\(\s*["']([\w.\-:\/]+)["']/g)) out.views.push({ name: m[1] ?? m[2], line: li.line(m.index!) });
  for (const m of code.matchAll(/Inertia::render\(\s*["']([\w\/.-]+)["']|inertia\(\s*["']([\w\/.-]+)["']/g)) out.views.push({ name: `inertia:${m[1] ?? m[2]}`, line: li.line(m.index!) });
}

function phpNavigation({ code, li, out }: PhpScan): void {
  for (const m of code.matchAll(/(?:redirect\(\)\s*->\s*route|to_route|redirect\(\)->intended\(\s*route)\(\s*["']([\w.\-]+)["']/g)) out.navigations.push({ to: '', routeName: m[1], line: li.line(m.index!), kind: 'redirect-named' });
  for (const m of code.matchAll(/redirect\(\s*["'](\/[^"']*)["']\s*\)|redirect\(\)\s*->\s*to\(\s*["'](\/[^"']*)["']/g)) out.navigations.push({ to: m[1] ?? m[2], line: li.line(m.index!), kind: 'redirect' });
}

function phpHttp({ code, li, out }: PhpScan): void {
  const push = (m: RegExpMatchArray, client: string) => {
    const nu = normalizeUrl(m[2]);
    if (nu) out.httpCalls.push({ method: m[1] === 'request' ? 'GET' : m[1].toUpperCase(), url: nu.url, host: nu.host, line: li.line(m.index!), client, dynamic: nu.dynamic });
  };
  for (const m of code.matchAll(/Http::(?:\w+\([^)]*\)->)*(get|post|put|patch|delete)\(\s*["']([^"']+)["']/g)) push(m, 'Http');
  for (const m of code.matchAll(/->(get|post|put|patch|delete|request)\(\s*["'](https?:\/\/[^"']+)["']/g)) push(m, 'guzzle');
}

function phpEventsAndJobs({ code, li, out }: PhpScan): void {
  for (const m of code.matchAll(/\bdispatch\(\s*new\s+(\w+)|\b([A-Z]\w+)::dispatch(?:Sync|Now)?\(|\bevent\(\s*new\s+(\w+)|Event::dispatch\(\s*new\s+(\w+)/g)) {
    const event = m[3] ?? m[4];
    const name = m[1] ?? m[2] ?? event;
    out.events.push({ kind: 'emit', name, channel: event || /Event$|(ed|Created|Updated|Deleted)$/.test(name) ? 'event' : 'queue', line: li.line(m.index!) });
  }
  for (const m of code.matchAll(/Event::listen\(\s*([\w\\]+)::class/g)) out.events.push({ kind: 'listen', name: shortName(m[1]), channel: 'event', line: li.line(m.index!) });
  for (const m of code.matchAll(/\$schedule->(command|job|call|exec)\(([^;]*?)\)\s*->\s*(\w+)\(([^)]*)\)/g)) {
    out.jobs.push({ name: scheduledName(m, /["']([^"']+)["']|(\w+)::class|new\s+(\w+)/), kind: 'cron', schedule: `${m[3]}(${m[4]})`.slice(0, 60), line: li.line(m.index!) });
  }
  for (const m of code.matchAll(/Schedule::(command|job|call)\(([^;]*?)\)\s*->\s*(\w+)\(([^)]*)\)/g)) {
    out.jobs.push({ name: scheduledName(m, /["']([^"']+)["']|(\w+)::class/), kind: 'cron', schedule: `${m[3]}(${m[4]})`, line: li.line(m.index!) });
  }
}

/** Command or class named in a schedule call's arguments, else the kind of call. */
function scheduledName(m: RegExpMatchArray, target: RegExp): string {
  return (m[2].match(target)?.slice(1).find(Boolean) ?? m[1]).slice(0, 60);
}

function phpSecurityAndRefs(s: PhpScan): void {
  const { code, masked, rel, li, out } = s;
  if (/(Auth|Hash|Sanctum|Passport|Fortify|Gate)::|auth\(\)|Authenticatable|Illuminate\\Auth/.test(code) || /auth|login|register|password/i.test(rel)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / authorization code' });
  }
  out.security.push(...scanPatterns(code, li, PHP_SECURITY));
  const declared = new Set(out.declaredTypes);
  out.typeRefs = [...new Set([...masked.matchAll(/(?:new\s+|\b)([A-Z]\w+)(?=::|\s+\$|\s*\(|\))/g)].map((x) => x[1]).filter((x) => !declared.has(x)))].slice(0, 300).map((x) => qualify(s, x));
}

function phpClassKind(name: string, ext: string[], impl: string[], rel: string, body: string): SymbolKind {
  if (impl.includes('ShouldQueue') || ext.some((e) => /^(Job|ProcessJob)$/.test(e))) return 'job';
  if (ext.some((e) => /^(Model|Authenticatable|Pivot|User)$/.test(e)) && !/Controller$/.test(name)) return 'model';
  if (/Controller$/.test(name)) return 'controller';
  if (/Middleware/.test(rel) || /function\s+handle\s*\(\s*\$request\s*,\s*Closure/.test(body)) return 'middleware';
  if (/Service$/.test(name)) return 'service';
  if (/Repository$/.test(name)) return 'repository';
  if (/Listener/.test(rel) || /Listener$/.test(name)) return 'listener';
  if (ext.some((e) => /^Component$/.test(e))) return 'component';
  return 'class';
}

interface RouteAttributes { prefix: string; middleware: string[]; name: string; controller?: string }
interface GroupCtx extends RouteAttributes { start: number; end: number }

interface LaravelScan {
  s: PhpScan;
  groups: GroupCtx[];
  /** routes/api.php gets an /api prefix by convention. */
  isApi: boolean;
}

interface LaravelRoute {
  method: string;
  path: string;
  handler?: string;
  /** Offset of the declaration, which decides the enclosing groups. */
  at: number;
  /** Fluent calls that apply to this route: ->name(…)->middleware(…). */
  chain: string;
  evidence: string;
  middleware?: string[];
}

const quotedStrings = (text: string | undefined): string[] => [...(text ?? '').matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);

/** Reads prefix(), middleware(), name() and controller() from a fluent chain. */
function chainAttributes(chain: string): RouteAttributes {
  return {
    prefix: chain.match(/prefix\(\s*["']([^"']*)["']/)?.[1] ?? '',
    middleware: quotedStrings(chain.match(/middleware\(\s*(\[[^\]]*\]|["'][^"']*["'])/)?.[1]),
    name: chain.match(/(?:->|::)name\(\s*["']([^"']*)["']/)?.[1] ?? chain.match(/as\(\s*["']([^"']*)["']/)?.[1] ?? '',
    controller: chain.match(/controller\(\s*([\w\\]+)::class/)?.[1],
  };
}

function parseLaravelRoutes(s: PhpScan): void {
  const l: LaravelScan = { s, groups: laravelGroups(s), isApi: /(^|\/)routes\/api\.php$/.test(s.rel) };
  laravelVerbs(l);
  laravelResources(l);
  for (const r of s.code.matchAll(/Route::view\(\s*["']([^"']*)["']\s*,\s*["']([\w.\-]+)["']/g)) {
    addRoute(l, { method: 'GET', path: r[1], handler: `view:${r[2]}`, at: r.index!, chain: '', evidence: `Route::view('${r[1]}')` });
    s.out.views.push({ name: r[2], line: s.li.line(r.index!) });
  }
}

/** `Route::prefix('x')->middleware('auth')->group(function () {…})` and `Route::group(['prefix' => 'x'], function () {…})` */
function laravelGroups({ code, masked }: PhpScan): GroupCtx[] {
  const groups: GroupCtx[] = [];
  for (const g of masked.matchAll(/Route::((?:\w+\([^;{]*?\)\s*->\s*)*)group\s*\(/g)) {
    const argsStart = g.index! + g[0].length;
    const start = masked.indexOf('{', argsStart);
    if (start < 0) continue;
    const close = matchBrace(masked, start);
    const options = code.slice(argsStart, start);
    const chain = chainAttributes(code.slice(g.index!, argsStart));
    groups.push({
      start, end: close < 0 ? masked.length : close,
      prefix: chain.prefix || options.match(/['"]prefix['"]\s*=>\s*['"]([^'"]*)['"]/)?.[1] || '',
      middleware: [...chain.middleware, ...quotedStrings(options.match(/['"]middleware['"]\s*=>\s*(\[[^\]]*\]|['"][^'"]*['"])/)?.[1])],
      name: chain.name, controller: chain.controller,
    });
  }
  return groups;
}

/** Records a route, applying the prefix, middleware, name and controller of every enclosing group. */
function addRoute({ s, groups, isApi }: LaravelScan, r: LaravelRoute): void {
  const ctx = groups.filter((g) => g.start < r.at && r.at < g.end).sort((a, b) => a.start - b.start);
  const parts = [isApi ? '/api' : '', ...ctx.map((c) => c.prefix), r.path].filter((x) => x && x !== '/');
  const full = ('/' + parts.join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1') || '/';
  const own = chainAttributes(r.chain);
  const controller = [...ctx].reverse().find((c) => c.controller)?.controller;
  const bareMethod = r.handler && !r.handler.includes('@');
  s.out.routes.push({
    method: r.method, path: full.replace(/\{(\w+)\??\}/g, ':$1'), line: s.li.line(r.at), framework: 'laravel',
    handler: bareMethod && controller ? `${qualify(s, controller)}@${r.handler}` : r.handler,
    middleware: [...ctx.flatMap((c) => c.middleware), ...own.middleware, ...(r.middleware ?? [])],
    name: own.name ? ctx.map((c) => c.name).join('') + own.name : undefined,
    confidence: isApi && !ctx.length ? 0.85 : 0.95, evidence: r.evidence + (isApi ? ' (routes/api.php → /api prefix by Laravel convention)' : ''),
  });
}

/** `[Ctrl::class, 'method']`, `'Ctrl@method'`, `Ctrl::class`, `'method'` or a closure. */
function laravelHandler(s: PhpScan, args: string): string | undefined {
  const pair = args.match(/\[\s*([\w\\]+)::class\s*,\s*["'](\w+)["']\s*\]/) ?? args.match(/^\s*["']([\w\\]+)@(\w+)["']/);
  if (pair) return `${qualify(s, pair[1])}@${pair[2]}`;
  const invokable = args.match(/^\s*([\w\\]+)::class/);
  if (invokable) return `${qualify(s, invokable[1])}@__invoke`;
  const method = args.match(/^\s*["'](\w+)["']\s*$/);
  if (method) return method[1];
  return args.includes('function') || args.includes('fn') ? '<closure>' : undefined;
}

/** Offset just past the bracket that closes the argument list containing `start`. */
function argumentsEnd(masked: string, start: number): number {
  let depth = 1;
  let i = start;
  for (; i < masked.length && depth > 0; i++) {
    if ('([{'.includes(masked[i])) depth++;
    else if (')]}'.includes(masked[i])) depth--;
  }
  return i;
}

function routeMethods(verb: string, declaration: string): string[] {
  if (verb === 'match') return [...(declaration.match(/\[([^\]]*)\]/)?.[1] ?? 'GET').matchAll(/["'](\w+)["']/g)].map((x) => x[1].toUpperCase());
  return [verb.toUpperCase()];
}

/** Route::get('/x', …), Route::match(['get', 'post'], '/x', …) and friends. */
function laravelVerbs(l: LaravelScan): void {
  const { code, masked } = l.s;
  for (const r of code.matchAll(/Route::((?:\w+\([^;]*?\)\s*->\s*)*)(get|post|put|patch|delete|options|any|match)\s*\(\s*(?:\[[^\]]*\]\s*,\s*)?["']([^"']*)["']\s*,?\s*/g)) {
    const start = r.index! + r[0].length;
    const end = argumentsEnd(masked, start);
    const semi = masked.indexOf(';', end);
    const tail = code.slice(end, semi < 0 ? end : semi);
    const pre = chainAttributes(r[1]);
    const handler = laravelHandler(l.s, code.slice(start, end - 1));
    for (const method of routeMethods(r[2], code.slice(r.index!, start))) {
      addRoute(l, { method, path: `${pre.prefix ? pre.prefix + '/' : ''}${r[3]}`, handler, at: r.index!, chain: tail + r[1], evidence: `Route::${r[2]}('${r[3]}')`, middleware: pre.middleware });
    }
  }
}

/** Route::resource / Route::apiResource expanded to their REST actions. */
function laravelResources(l: LaravelScan): void {
  for (const r of l.s.code.matchAll(/Route::((?:\w+\([^;]*?\)\s*->\s*)*)(apiResource|resource)\s*\(\s*["']([^"']+)["']\s*,\s*([\w\\]+)::class\s*\)([^;]*)/g)) {
    const [, before, kind, res, controller, after] = r;
    const ctrl = qualify(l.s, controller);
    const keeps = resourceFilter(kind, after);
    for (const [method, suffix, action] of resourceActions(res)) {
      if (!keeps(action)) continue;
      addRoute(l, { method, path: res.replace(/\./g, '/') + suffix, handler: `${ctrl}@${action}`, at: r.index!, chain: `->name('${res}.${action}')` + before, evidence: `Route::${kind}('${res}') → ${action}` });
    }
  }
}

function resourceActions(res: string): [method: string, suffix: string, action: string][] {
  const id = `/{${(res.split('.').pop() ?? res).replace(/ies$/, 'y').replace(/s$/, '')}}`;
  return [['GET', '', 'index'], ['GET', '/create', 'create'], ['POST', '', 'store'], ['GET', id, 'show'], ['GET', `${id}/edit`, 'edit'], ['PUT', id, 'update'], ['DELETE', id, 'destroy']];
}

/** Predicate for the actions left after apiResource and only()/except() restrictions. */
function resourceFilter(kind: string, options: string): (action: string) => boolean {
  const only = options.match(/only\(\s*\[([^\]]*)\]/)?.[1];
  const except = options.match(/except\(\s*\[([^\]]*)\]/)?.[1];
  const lists = (names: string, action: string) => names.includes(`'${action}'`) || names.includes(`"${action}"`);
  return (action) => {
    if (kind === 'apiResource' && (action === 'create' || action === 'edit')) return false;
    if (only && !lists(only, action)) return false;
    return !(except && lists(except, action));
  };
}

/** Blade templates: includes/extends/components become render edges; route() links become named navigations. */
export function parseBlade(text: string, rel: string, out: ParsedFile): void {
  const li = new LineIndex(text);
  const viewName = rel.replace(/^.*resources\/views\//, '').replace(/\.blade\.php$/, '').replace(/\//g, '.');
  const renders: string[] = [];
  for (const m of text.matchAll(/@(extends|include|includeIf|includeWhen|component|livewire)\(\s*["']([\w.\-:\/]+)["']/g)) { out.views.push({ name: m[2], line: li.line(m.index!), symbol: viewName }); renders.push(m[2]); }
  for (const m of text.matchAll(/<x-([\w.\-:]+)/g)) { out.views.push({ name: `components.${m[1]}`, line: li.line(m.index!), symbol: viewName }); renders.push(`components.${m[1]}`); }
  for (const m of text.matchAll(/<livewire:([\w.\-]+)/g)) renders.push(`livewire:${m[1]}`);
  for (const m of text.matchAll(/<form\b[^>]*action\s*=\s*["']\{\{\s*route\(\s*["']([\w.\-]+)["'][^>]*>/g)) out.httpCalls.push({ method: (m[0].match(/method\s*=\s*["'](\w+)/)?.[1] ?? 'POST').toUpperCase(), url: `route:${m[1]}`, line: li.line(m.index!), client: 'form', dynamic: false });
  for (const m of text.matchAll(/href\s*=\s*["']\{\{\s*route\(\s*["']([\w.\-]+)["']/g)) out.navigations.push({ to: '', routeName: m[1], line: li.line(m.index!), kind: 'blade-link', symbol: viewName });
  for (const m of text.matchAll(/href\s*=\s*["'](\/[\w\/\-]*)["']/g)) out.navigations.push({ to: m[1], line: li.line(m.index!), kind: 'blade-link', symbol: viewName });
  const loc = text.split('\n').length;
  out.symbols.push({ name: viewName, qname: viewName, kind: 'component', line: 1, endLine: loc, signature: `@view('${viewName}')`, exported: true, complexity: 1 + (text.match(/@(if|foreach|for|while|switch|case|elseif|unless|isset|empty)\b/g)?.length ?? 0), cognitive: 0, loc, params: 0, calls: [], renders, decorators: ['blade'] });
  out.meta.viewName = viewName;
  if (/\{!!/.test(text)) out.security.push({ rule: 'raw-html-template', line: li.line(text.indexOf('{!!')), message: 'Blade {!! !!} outputs unescaped HTML', severity: 'medium', category: 'xss' });
}
