import type { SymbolInfo } from '../ir.js';
import { paramPath } from './jvm.js';
import { rustChain, rustString, type RouteCall, type RustAttribute, type RustFile } from './rust-base.js';
import { child, joinUrl, namedChildren, ofType, type Syn } from './syntax.js';

/** Routes of axum, actix-web and Rocket, with the prefixes under which routers are put together. */

const VERBS = /^(get|post|put|patch|delete|head|options|any)$/;

/** `/users/{id}`, `/users/:id` and Rocket's `/users/<id>` are all written `/users/:id`. */
const routePath = (path: string): string => paramPath(path.split('?')[0].replace(/<(\w+)(?:\.\.)?>/g, ':$1').replace(/\{\*(\w+)\}/g, ':$1'));

const methodName = (n: Syn | undefined): string | undefined => child(child(n, 'function'), 'field')?.text;
const argumentsOf = (n: Syn | undefined): Syn[] => namedChildren(child(n, 'arguments'));
/** What a method is called on. */
const receiverOf = (n: Syn): Syn | undefined => child(child(n, 'function'), 'value');
/** Last name of the function that a plain call names: `get` in `web::get()`. */
function functionName(n: Syn | undefined): string | undefined {
  const fn = child(n, 'function');
  return fn?.type === 'identifier' ? fn.text : fn?.type === 'scoped_identifier' ? child(fn, 'name')?.text : undefined;
}

/** `#[get("/users/{id}")]` above a function, in actix-web and Rocket. */
export function rustAttributeRoute(f: RustFile, sym: SymbolInfo, a: RustAttribute): void {
  const verb = a.name === 'route' ? a.text.match(/method\s*=\s*"?(\w+)/i)?.[1] ?? a.text.match(/\b(GET|POST|PUT|PATCH|DELETE)\b/)?.[1] : VERBS.test(a.name) ? a.name : undefined;
  const path = verb && rustString(namedChildren(a.args).find((t) => /string_literal$/.test(t.type)));
  if (path === undefined || !path) return;
  f.out.routes.push({
    method: verb!.toUpperCase(), path: routePath(joinUrl(path)), line: sym.line, framework: f.framework === 'axum' ? 'actix' : f.framework, handler: sym.qname, symbol: sym.qname, scope: sym.qname,
    middleware: [], confidence: 0.95, evidence: `#[${a.text.slice(0, 60)}] on ${sym.qname}`,
  });
}

/** Keeps calls that add or combine routes for `rustRoutes`. */
export function rustMounts(f: RustFile, n: Syn, sym: SymbolInfo | null): void {
  if (sym && n.type === 'call_expression' && /^(route|nest|nest_service|merge|service|configure|mount|fallback)$/.test(methodName(n) ?? '')) f.routeCalls.push({ n, sym });
}

/** Records the routes of every router in the file, and which functions return the routers put inside another. */
export function rustRoutes(f: RustFile): void {
  if (!f.routeCalls.length) return;
  const placed = placedVariables(f.routeCalls);
  for (const { n, sym } of f.routeCalls) {
    const prefix = () => prefixAround(n, sym, placed);
    const name = methodName(n)!, args = argumentsOf(n);
    if (name === 'route') route(f, n, sym, args, prefix());
    else if (name === 'mount') for (const handler of rocketHandlers(f, args[1])) mount(f, n, sym, joinUrl(prefix(), rustString(args[0]) ?? ''), handler);
    else if (name === 'nest') mount(f, n, sym, joinUrl(prefix(), rustString(args[0]) ?? ''), routerFunction(f, args[1]));
    else if (/^(merge|configure)$/.test(name)) mount(f, n, sym, joinUrl(prefix(), ownScope(receiverOf(n))), routerFunction(f, args[0]));
    else if (name === 'service') mount(f, n, sym, joinUrl(prefix(), ownScope(receiverOf(n))), serviceFunction(f, args[0]));
  }
}

const key = (sym: SymbolInfo, name: string): string => `${sym.qname}|${name}`;

/** Local routers that are put inside another one: `.nest("/api", api)`. */
function placedVariables(calls: RouteCall[]): Map<string, Syn> {
  const placed = new Map<string, Syn>();
  for (const { n, sym } of calls) for (const a of argumentsOf(n)) if (a.type === 'identifier') placed.set(key(sym, a.text), a);
  return placed;
}

/** The path under which the router that `n` adds to is reached, as far as this function tells. */
function prefixAround(n: Syn, sym: SymbolInfo, placed: Map<string, Syn>): string {
  let prefix = '';
  const seen = new Set<Syn>();
  for (let at: Syn | null | undefined = n; at && !seen.has(at); ) {
    seen.add(at);
    const { parent }: Syn = at;
    if (!parent || parent.type === 'function_item') return prefix;
    if (parent.type === 'arguments') {
      const around = parent.parent!;
      if (methodName(around) === 'nest') prefix = joinUrl(rustString(argumentsOf(around)[0]) ?? '', prefix);
      else if (methodName(around) === 'service') prefix = joinUrl(ownScope(receiverOf(around)), prefix);
    }
    const variable: string | undefined = parent.type === 'let_declaration' ? child(parent, 'pattern')?.text.replace(/^mut\s+/, '') : undefined;
    const use: Syn | undefined = variable ? placed.get(key(sym, variable)) : undefined;
    if (variable && !use) return prefix;
    at = use ?? parent;
  }
  return prefix;
}

/** actix-web: the path in `web::scope("/api")` or `web::resource("/x")`, at the start of a chain of calls. */
function ownScope(n: Syn | undefined): string {
  let at = n;
  while (at && methodName(at)) at = receiverOf(at);
  return at && /^(scope|resource)$/.test(functionName(at) ?? '') ? rustString(argumentsOf(at)[0]) ?? '' : '';
}

/** `.route("/x", get(list).post(create))`, or `.route(web::get().to(list))` on a resource. */
function route(f: RustFile, n: Syn, sym: SymbolInfo, args: Syn[], prefix: string): void {
  const path = rustString(args[0]);
  const methods = path === undefined ? args[0] : args[1];
  const framework = f.framework === 'rocket' ? 'axum' : f.framework;
  for (const { verb, handler } of methodsIn(f, methods)) {
    const full = joinUrl(prefix, ownScope(receiverOf(n)), path ?? '');
    f.out.routes.push({
      method: verb === 'any' ? 'ANY' : verb.toUpperCase(), path: routePath(full), line: methods!.line, framework, handler, scope: sym.qname, middleware: [],
      confidence: 0.95, evidence: `.route("${path ?? full}", ${verb}(${handler ?? '…'})) in ${sym.qname}`,
    });
  }
}

/** Every verb of a method router with its handler. */
function methodsIn(f: RustFile, start: Syn | undefined): { verb: string; handler: string | undefined }[] {
  const found: { verb: string; handler: string | undefined }[] = [];
  const handler = (n: Syn) => { const h = argumentsOf(n)[0]; return h?.type === 'closure_expression' ? '<closure>' : rustChain(f, h); };
  for (let n = start; n?.type === 'call_expression'; n = receiverOf(n)) {
    const name = methodName(n), verb = name ?? functionName(n) ?? '';
    const from = receiverOf(n);
    if (name === 'to' && from) { found.unshift({ verb: functionName(from) ?? methodName(from) ?? 'any', handler: handler(n) }); return found; }
    if (VERBS.test(verb) && argumentsOf(n).length) found.unshift({ verb, handler: handler(n) });
  }
  return found;
}

/** The function whose router is used: `users::router` in `users::router().layer(…)` or in `.configure(users::router)`. */
function routerFunction(f: RustFile, n: Syn | undefined): string | undefined {
  let at = n;
  while (at && methodName(at)) at = receiverOf(at);
  const name = rustChain(f, at?.type === 'call_expression' ? child(at, 'function') : at);
  return name && !/(^|\.)Router\.new$/.test(name) ? name : undefined;
}

/** actix-web: `.service(list_users)`, a function with a route attribute. */
const serviceFunction = (f: RustFile, n: Syn | undefined): string | undefined => (n && /identifier$/.test(n.type) ? rustChain(f, n) : undefined);

/** Names inside Rocket's `routes![index, users::list]`. */
function rocketHandlers(f: RustFile, n: Syn | undefined): string[] {
  if (n?.type !== 'macro_invocation') return [];
  const text = ofType(n, 'token_tree')[0]?.text.slice(1, -1) ?? '';
  return text.split(',').map((h) => h.trim().split(/\s*::\s*/)).filter((p) => p.every((s) => /^\w+$/.test(s))).map((p) => {
    if (!/^(crate|super)$/.test(p[0])) return p.join('.');
    const specifier = p.join('::');
    f.out.imports.push({ specifier, kind: 'use', locals: { [specifier]: p[p.length - 1] }, line: n.line });
    return specifier;
  });
}

function mount(f: RustFile, n: Syn, sym: SymbolInfo, prefix: string, target: string | undefined): void {
  if (target) f.out.mounts.push({ prefix: prefix === '/' ? '' : prefix, target, line: n.line, framework: f.framework, scope: sym.qname });
}
