// Python, Java and Go: syntax trees, and calls linked by type rather than by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, makeRepo } from './helpers.mjs';
import { goProject, javaProject, pythonProject } from './fixtures/typed-projects.mjs';
import { scanProject } from '../dist/sdk/index.js';

const scan = (files, extra = {}) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false, ...extra });
const short = (id) => id.replace(/^sym:.*#/, '');
/** "Caller -> Callee" for every call of the given certainty. */
const calls = (g, certainty) => g.edges.filter((e) => e.type === 'calls' && e.certainty === certainty).map((e) => `${short(e.source)} -> ${short(e.target)}`).sort();
const routes = (g) => g.edges.filter((e) => e.type === 'routes-to').map((e) => `${e.source.replace(/^route:.*?#|@\d+$/g, '')} -> ${short(e.target)}`).sort();
const symbol = (g, name) => g.nodes.find((n) => n.kind === 'symbol' && short(n.id) === name);
const list = (text) => text.trim().split('\n').map((l) => l.trim()).sort();

test('python: calls follow declared types, imports, Depends() and inheritance', async () => {
  const g = await scan(pythonProject);
  assert.deepEqual(calls(g, 'confirmed'), list(`
    rename -> OrderService.rename
    settle -> OrderService.settle
    Order.close -> Customer.close
    OrderRepo.create -> OrderRepo
    OrderService.__init__ -> CustomerRepo
    OrderService.either -> get_db
    OrderService.either -> CustomerRepo
    OrderService.either -> OrderRepo
    OrderService.either -> OrderRepo.create
    OrderService.either -> OrderRepo.find
    OrderService.settle -> Order.close
    OrderService.settle -> BaseRepo.commit
    OrderService.settle -> OrderRepo.find
    OrderService.settle -> OrderRepo.open
    service_for -> OrderRepo
    service_for -> OrderService`));
  // `customers or CustomerRepo()` only suggests a type
  assert.deepEqual(calls(g, 'inferred'), ['OrderService.rename -> Customer.close', 'OrderService.rename -> CustomerRepo.find']);
  assert.deepEqual(routes(g), list(`
    POST /api/orders/:order_id/settle -> settle
    PUT /api/orders/:order_id/name -> rename
    PATCH /api/orders/:order_id/name -> rename`));
  assert.ok(!g.issues?.some((i) => /eval/.test(i.rule ?? i.title ?? '')), 'text in a docstring is not a finding');
});

test('java: calls follow field, local and lambda types; interfaces and overloads stay honest', async () => {
  const g = await scan(javaProject);
  assert.deepEqual(calls(g, 'confirmed'), list(`
    Order.close -> Customer.name
    Order.total -> Line.amount
    OrderController.get -> AuditLog.write
    OrderController.get -> OrderNotFound
    OrderController.get -> OrderService.find
    OrderController.list -> OrderService.findAll
    OrderController.total -> Money.round
    OrderController.total -> Order.total
    OrderController.total -> OrderService.find
    OrderService.find -> OrderRepository
    OrderService.findAll -> OrderRepository
    OrderService.nightly -> OrderService.findAll
    OrderService.nightly -> OrderService.settle
    OrderService.rename -> Customer.close
    OrderService.rename -> Customer.name
    OrderService.settle -> Notifier
    OrderService.settle -> Order.close
    OrderService.settle -> Order.isOpen
    OrderService.settle -> Order.total`));
  assert.deepEqual(calls(g, 'inferred'), ['OrderService.rename -> OrderService.log', 'OrderService.settle -> CardGateway.charge']);
  assert.deepEqual(routes(g), list(`
    GET /api/orders -> OrderController.list
    GET /api/orders/all -> OrderController.list
    GET /api/orders/:id -> OrderController.get
    GET /api/orders/:id/total -> OrderController.total
    POST /api/orders/:id/total -> OrderController.total`));
  assert.ok(g.edges.some((e) => e.type === 'relation' && short(e.source) === 'Order' && short(e.target) === 'Line'));
  assert.equal(symbol(g, 'Order.isOpen').metrics.complexity, 3, '&& and || each add a path');
});

test('go: calls follow types across the files of a package; routes keep nested prefixes', async () => {
  const g = await scan(goProject);
  assert.deepEqual(calls(g, 'confirmed'), list(`
    Orders.Create -> Order.Total
    Orders.Create -> Pricer
    Orders.List -> Customer.Greet
    Orders.List -> Order.Total
    Orders.List -> Store.Orders
    Orders.List -> writeError
    Store.Orders -> base.Close
    Users.List -> Customer.Greet
    Users.List -> Store.Customer
    main -> NewOrders
    main -> Open`));
  assert.deepEqual(calls(g, 'inferred'), ['Orders.Create -> smtp.Send'], 'the only implementation of an interface');
  assert.deepEqual(routes(g), ['GET /api/orders -> Orders.List', 'GET /api/users -> Users.List', 'POST /api/orders/:id -> Orders.Create']);
  assert.equal(symbol(g, 'Order')?.type, 'model', 'types in a `type ( … )` group are found');
});

test('a closure that is returned stays linked to the function that creates it', async () => {
  const g = await scan({ 'a.py': 'def audit(): pass\ndef logged(fn):\n    def wrapper():\n        audit()\n        return fn()\n    return wrapper\n' });
  assert.deepEqual(calls(g, 'confirmed'), ['logged -> logged.wrapper', 'logged.wrapper -> audit']);
});

test('broken, deeply nested and non-ASCII sources are contained', async () => {
  const g = await scan({
    'broken.py': 'def ok():\n    pass\n\nclass Half(\n',
    'Broken.java': 'class Ok { void a() { } } class Half { void b( {',
    'broken.go': 'package m\nfunc Ok() {}\nfunc Half( {',
    'deep.py': `x = ${'('.repeat(20000)}1${')'.repeat(20000)}\ndef after(): pass\n`,
    'Deep.java': `class Deep { static final String S = "a"${' + "b"'.repeat(20000)}; void after() { } }`,
    'deep.go': `package m\nconst s = "a"${' + "b"'.repeat(20000)}\nfunc after() {}`,
    'accents.py': '# 😀 é\ndef naïve(): pass\n',
  });
  for (const name of ['ok', 'Ok.a', 'Ok', 'after', 'Deep.after']) assert.ok(symbol(g, name), `${name} is still found`);
  assert.equal(symbol(g, 'naïve')?.line, 2);
});

// ---- cases found by scanning real projects (gin, chi, memos, gson, Spring Petclinic)

test('go: closures do not take over variables of the same name around them', async () => {
  const g = await scan({
    'go.mod': 'module x\n',
    'mux.go': 'package x\ntype Mux struct{}\nfunc NewMux() *Mux { return &Mux{} }\nfunc (m *Mux) Use(f any) {}\nfunc (m *Mux) Close() {}\ntype Conn struct{}\nfunc (c *Conn) Close() {}\n',
    'app.go': 'package x\nimport "net/http"\nfunc Setup() {\n\tr := NewMux()\n\tr.Use(func(w http.ResponseWriter, r *http.Request) { r.Close() })\n\tr.Use(func(r *Conn) { r.Close() })\n}\n',
  });
  assert.deepEqual(calls(g, 'confirmed'), ['Setup -> Conn.Close', 'Setup -> Mux.Use', 'Setup -> NewMux']);
  assert.ok(!JSON.stringify(g).includes('r$'), 'internal names do not show');
});

test('java: anonymous classes, nested classes, and methods named like variables', async () => {
  const g = await scan({
    'A.java': `class Out { void write() { } } class In { void write() { } void read() { } }
interface Job { void run(Out o); }
class A {
  In in = new In();
  Out out() { return new Out(); }
  In reader(String s) { return new In(); }
  void two() {
    Job a = new Job() { public void run(Out o) { o.write(); } };
    Object b = new Object() { void run(In o) { o.read(); } };
    In reader = reader("x");
    reader.write();
  }
  class Inner { void go() { in.read(); out(); } }
}`,
  });
  assert.deepEqual(calls(g, 'confirmed'), list(`
    A -> In
    A.out -> Out
    A.reader -> In
    A.two -> A.reader
    A.two -> In.read
    A.two -> In.write
    A.two -> Job
    A.two -> Out.write
    Inner.go -> A.out
    Inner.go -> In.read`));
});

test('classes with the role of a middleware are still classes', async () => {
  const g = await scan({
    'TokenFilter.java': 'class Repo { void find() { } } class TokenFilter extends OncePerRequestFilter { Repo repo; void run() { token(); repo.find(); } void token() { } }',
    'mw.py': 'class Repo:\n    def find(self): pass\nclass AuthMiddleware:\n    def __init__(self, repo: Repo):\n        self.repo = repo\n    def run(self):\n        self.repo.find()\n',
  });
  assert.deepEqual(calls(g, 'confirmed'), ['AuthMiddleware.run -> Repo.find', 'TokenFilter.run -> Repo.find', 'TokenFilter.run -> TokenFilter.token']);
});

test('java: overloads are told apart by the number of arguments', async () => {
  const g = await scan({ 'A.java': 'class A { void f() { f(1); f(1, 2); } void f(int a) { } void f(int a, int b) { } void f(int a, String b) { } }' });
  const edges = g.edges.filter((e) => e.type === 'calls').map((e) => `${e.target.split('#').slice(1).join('#')} ${e.certainty}`).sort();
  assert.deepEqual(edges, ['A.f#2 confirmed', 'A.f#3 inferred']);
});

test('go: new(value) is not a syntax error', async () => {
  const g = await scan({ 'a.go': 'package a\nimport "x"\nvar p = new("yes")\nvar q = new(int64(10))\nvar r = new(-1.5)\nvar s = new(a.b(c).D)\nvar t = new(map[string]int)\nvar u = new(struct{ x int })\nvar v = new([]int)\nvar w = new(5 << 30)\nfunc After() {}\n' });
  assert.ok(symbol(g, 'After'));
  assert.deepEqual(g.nodes.flatMap((n) => n.meta?.parseErrors ?? []), []);
});

test('go: package variables, build tags, embedding and test doubles decide what a call reaches', async () => {
  const g = await scan({
    'go.mod': 'module x\n',
    'vars.go': 'package x\nvar Default = &Real{}\n',
    'a_plain.go': '//go:build nojson\n\npackage x\nfunc check() {}\n',
    'b_json.go': '//go:build !nojson && (linux || ignore)\n\npackage x\nfunc check() {}\n',
    'types.go': 'package x\ntype Sender interface { Send(); Stop() }\ntype base struct{}\nfunc (b *base) Stop() {}\ntype Real struct{ base }\nfunc (r *Real) Send() {}\n',
    'fake_test.go': 'package x\ntype fake struct{}\nfunc (f fake) Send() {}\nfunc (f fake) Stop() {}\n',
    'use.go': 'package x\nfunc Use(s Sender) { s.Send(); s.Stop(); check(); Default.Send() }\n',
  });
  const edges = g.edges.filter((e) => e.type === 'calls' && e.source.endsWith('#Use')).map((e) => `${e.target.replace('sym:', '')} ${e.certainty}`).sort();
  assert.deepEqual(edges, ['b_json.go#check confirmed', 'types.go#Real.Send confirmed', 'types.go#base.Stop inferred']);
});

test('go: build conditions with negated groups are read correctly', async () => {
  const excluded = { '!(ignore) && (js)': true, '!((js) || !(unix) && (windows))': false, '!(windows) && windows || linux': false, '!!linux && !(cgo)': true, 'linux && (': false };
  for (const [condition, left] of Object.entries(excluded)) {
    const g = await scan({
      'go.mod': 'module x\n',
      'a.go': `//go:build ${condition}\n\npackage x\nfunc check() {}\n`,
      'b.go': 'package x\nfunc check() {}\n',
      'use.go': 'package x\nfunc Use() { check() }\n',
    });
    const reached = g.edges.find((e) => e.type === 'calls' && e.source.endsWith('#Use')).target;
    assert.equal(reached, `sym:${left ? 'b' : 'a'}.go#check`, condition);
  }
});

test('go: routes get the prefix under which other functions mount them, and the real handler', async () => {
  const g = await scan({
    'go.mod': 'module x\n',
    'main.go': `package main
import ("github.com/gin-gonic/gin"; "x/articles")
func main() {
	r := gin.Default()
	v1 := r.Group("/api")
	articles.Register(v1.Group("/articles"))
	r.Mount("/v1", sub()); r.Mount("/v2", sub())
}
func sub() *gin.Engine { s := gin.New(); s.GET("/ping", ping); return s }
func ping(c *gin.Context) {}
`,
    'articles/routes.go': `package articles
import ("github.com/gin-gonic/gin"; "net/http/pprof")
type API struct{}
func (a *API) list(c *gin.Context) {}
func Trace() {}
func only(next any, fallback any) any { return next }
func Register(r *gin.RouterGroup) { a := &API{}; r.GET("/", only(only(a.list, nil), nil)); nested(r) }
func nested(r *gin.RouterGroup) { r.GET("/trace", pprof.Trace) }
`,
    'articles/routes_test.go': 'package articles\nimport "github.com/gin-gonic/gin"\nfunc TestX() { r := gin.New(); Register(r.Group("/only-in-test")) }\n',
  });
  assert.deepEqual(routes(g), ['GET /api/articles -> API.list', 'GET /v1/ping -> ping', 'GET /v2/ping -> ping']);
  assert.ok(g.nodes.some((n) => n.id.includes('GET /api/articles/trace@')), 'kept, without a handler from this project');
});

test('go: route paths are read from constants, wherever the project declares them', async () => {
  const g = await scan({
    'go.mod': 'module x\n',
    'paths/paths.go': 'package paths\nconst (\n\tBase = "/api/" + Version\n\tVersion = "v2"\n\tUsers, Orders = Base + "/users", "/orders"\n)\nconst Loop = Loop2\nconst Loop2 = Loop\n',
    'paths/paths_test.go': 'package paths\nconst OnlyInTest = "/test"\n',
    'consts.go': 'package main\nconst exportRoute = "/export/{id}"\nconst admin = "/admin"\nconst name = "/wrong"\nconst cacheKey = "user-key"\nconst remote = "https://example.com/x"\n',
    'consts_windows.go': 'package main\nconst exportRoute = "/windows"\n',
    'main.go': `package main
import ("fmt"; "net/http"; "github.com/go-chi/chi/v5"; "x/paths")
func main() {
	const local = "/local"
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+exportRoute, export)
	mux.HandleFunc(http.MethodPost+" "+paths.Users, create)
	mux.HandleFunc(fmt.Sprintf("DELETE %s/{id}", paths.Users), remove)
	r := chi.NewRouter()
	r.Get(local, export)
	r.Route(admin, func(r chi.Router) { r.Get(paths.Orders, list) })
	register(r.Group(paths.Base))
	cache.Get(cacheKey, list)
	client.Post(remote, list)
	r.Get(paths.Loop, list)
	r.Get(paths.OnlyInTest, list)
	r.Get(paths.Missing, list)
}
func register(r chi.Router) { r.Get("/"+paths.Version+"/info", list) }
func dynamic(r chi.Router, name string) { r.Get(name, list) }
func shadowed(r chi.Router, paths Config) { r.Get(paths.Users, list) }
func export(w http.ResponseWriter, r *http.Request) {}
func create(w http.ResponseWriter, r *http.Request) {}
func remove(w http.ResponseWriter, r *http.Request) {}
func list(w http.ResponseWriter, r *http.Request) {}
`,
  });
  assert.deepEqual(routes(g), list(`
    GET /export/:id -> export
    POST /api/v2/users -> create
    DELETE /api/v2/users/:id -> remove
    GET /local -> export
    GET /admin/orders -> list
    GET /api/v2/v2/info -> list`));
  assert.equal(g.nodes.filter((n) => n.id.startsWith('route:')).length, 6);
  assert.ok(!JSON.stringify(g).includes('\\u0001'), 'internal marks do not show');
});

test('go: credentials in constants reach neither the graph nor the cache', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repora-cache-'));
  const files = { 'go.mod': 'module x\n', 'a.go': 'package x\nimport "net/http"\nconst botToken = "8Hq2xZ7pLm4Tn9Rk3Vw"\nconst Home = "/home"\nfunc Setup(m *http.ServeMux) { m.HandleFunc("/bot/"+botToken, h); m.HandleFunc(Home, h) }\nfunc h(w http.ResponseWriter, r *http.Request) {}\n' };
  const g = await scan(files, { cacheDir });
  const stored = fs.readdirSync(cacheDir).map((f) => fs.readFileSync(path.join(cacheDir, f), 'utf8')).join('');
  assert.ok(stored.includes('/home'));
  assert.ok(!stored.includes('8Hq2xZ7p') && !JSON.stringify(g).includes('8Hq2xZ7p'));
  assert.deepEqual(routes(g), ['ANY /bot/:param -> h', 'ANY /home -> h']);
});

test('a base class from a library is not matched to another type of the same name', async () => {
  const g = await scan({
    'go.mod': 'module x\n',
    'a.go': 'package x\nimport "io"\ntype Reader struct{}\ntype Error struct{}\ntype counting struct{ io.Reader }\n',
    'b.ts': 'export class AppError extends Error {}\n',
  });
  assert.deepEqual(g.edges.filter((e) => e.type === 'extends'), []);
});

test('worker threads give the same graph as the main thread', async () => {
  const files = { ...pythonProject };
  for (let i = 0; i < 260; i++) files[`gen/m${i}.py`] = `from shop.repo import OrderRepo\ndef use${i}(repo: OrderRepo):\n    repo.find(${i})\n`;
  const root = makeRepo(files);
  const run = (workers) => scanProject({ projectPath: root, historyDir: false, cacheDir: false, workers });
  const [a, b] = [await run(false), await run(3)];
  assert.equal(calls(a, 'confirmed').filter((c) => c.endsWith('-> OrderRepo.find')).length, 262);
  assert.deepEqual(calls(b, 'confirmed'), calls(a, 'confirmed'));
});

test('vendored grammars match their recorded checksums and licences', () => {
  for (const dir of ['src/grammars', 'dist/grammars']) {
    const readme = fs.readFileSync(path.join(ROOT, dir, 'README.md'), 'utf8');
    for (const language of ['python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp', 'php']) {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, dir, `tree-sitter-${language}.wasm`))).digest('hex');
      assert.ok(readme.includes(hash), `${dir}: ${language}`);
      assert.match(fs.readFileSync(path.join(ROOT, dir, `tree-sitter-${language}.LICENSE`), 'utf8'), /MIT License/);
    }
  }
});
