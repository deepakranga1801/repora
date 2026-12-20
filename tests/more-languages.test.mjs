// Rust, C, C++, C# and PHP: calls, routes and file links, on projects small enough to check by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.mjs';
import { cProject, cppProject, rustProject } from './fixtures/native-projects.mjs';
import { csharpProject, phpProject } from './fixtures/web-projects.mjs';
import { scanProject } from '../dist/sdk/index.js';

const scan = (files) => scanProject({ projectPath: makeRepo(files), historyDir: false, cacheDir: false, workers: false });
const short = (id) => id.replace(/^sym:[^#]*#/, '').replace(/^file:/, '');
const edges = (g, type, certainty) => g.edges.filter((e) => e.type === type && (!certainty || e.certainty === certainty)).map((e) => `${short(e.source)} -> ${short(e.target)}`).sort();
const routes = (g) => g.edges.filter((e) => e.type === 'routes-to').map((e) => `${e.source.replace(/^route:.*?#|@\d+$/g, '')} -> ${short(e.target)}`).sort();
const list = (text) => text.trim().split('\n').map((l) => l.trim()).sort();

test('rust: calls through modules, crates, traits, closures and patterns', async () => {
  const g = await scan(rustProject);
  assert.deepEqual(edges(g, 'calls', 'inferred'), list(`
    show -> MemoryStore.find
    load -> MemoryStore.find
    Store.exists -> MemoryStore.find
  `), 'a trait with one implementation');
  assert.deepEqual(edges(g, 'calls', 'confirmed').filter((c) => !/^(sums|router|main) /.test(c)), list(`
    show -> Order.sum
    show -> Order.rounded
    show -> load
    Order.sum -> Line.cents
    Order.rounded -> round
    MemoryStore.new -> MemoryStore
    round -> Money.to_cents
    Money.new -> Money
    Money.to_cents -> Money.new
  `));
  assert.deepEqual(routes(g), list(`
    GET /health -> health
    GET /api/orders -> list
    POST /api/orders -> create
    GET /api/orders/:id -> show
  `), 'nested routers add their prefixes');
});

test('rust: module files are linked, without making a module and its parent a cycle', async () => {
  const g = await scan(rustProject);
  assert.ok(edges(g, 'mounts').includes('app/src/orders/mod.rs -> app/src/orders/model.rs'));
  assert.ok(edges(g, 'imports', 'confirmed').includes('app/src/orders/model.rs -> shop-core/src/lib.rs'), 'a crate of the same workspace');
  assert.equal(g.health.issues.filter((i) => /cycl|circular/.test(i.rule)).length, 0);
  assert.ok(!g.health.issues.some((i) => i.rule === 'missing-tests' && i.path === 'app/src/orders/model.rs'), 'tests inside the file count');
});

test('c++: overloads, inheritance, smart pointers, and methods declared in a header', async () => {
  const g = await scan(cppProject);
  assert.deepEqual(edges(g, 'calls', 'confirmed'), list(`
    main -> Order.create
    main -> helper
    main -> Order.total#2
    main -> Order
    main -> Entity.id
    main -> round_up
    MemoryStore.put -> Order.total
    Order.total -> Line.amount
    Order.total -> helper
    Order.total -> round_up
    Order.total#2 -> Order.total
    Order.save -> Entity.id
    Order.save -> Order.total#2
    Order.create -> Order.Order
  `));
  assert.deepEqual(edges(g, 'calls', 'inferred'), ['Order.save -> MemoryStore.put'], 'the only implementation');
  const helper = g.edges.filter((e) => e.type === 'calls' && short(e.target) === 'helper');
  assert.ok(helper.length === 2 && helper.every((e) => e.source.split('#')[0] === e.target.split('#')[0]), 'static functions stay in their own file');
  assert.deepEqual(edges(g, 'extends'), ['MemoryStore -> Store', 'Order -> Entity']);
});

test('c: functions are found through headers, and several definitions stay a suggestion', async () => {
  const g = await scan(cProject);
  assert.deepEqual(edges(g, 'calls', 'confirmed').filter((c) => !c.startsWith('each')), list(`
    list_push -> check
    main -> list_push
    main -> check
    main -> each
    main -> show
    main -> list_sum
  `));
  assert.deepEqual(edges(g, 'calls', 'inferred'), ['main -> platform_init']);
  assert.equal(g.nodes.find((n) => n.path === 'list.h' && n.kind === 'file').language, 'c', 'extern "C" does not make a header C++');
  assert.equal(g.health.issues.filter((i) => i.rule === 'orphan-file').length, 0, 'the build links .c files, no include does');
});

test('c#: injected services, partial classes, overloads, properties and extension methods', async () => {
  const g = await scan(csharpProject);
  assert.deepEqual(edges(g, 'calls', 'confirmed'), list(`
    OrdersController.Get -> Line.Amount
    OrdersController.Get -> Order.Show
    Endpoints.MapReports -> Endpoints.Daily
    Order.Total -> Line.Amount
    Order.Total#2 -> Order.Total
    Order.Show -> Order.Total
    OrderService.FindAsync -> Order.Show
    OrderService.Close -> Order.Total#2
    OrderService.Close -> OrderService.Check
    OrderService.Close -> OrderClosed
    OrderService.Check -> Order.Total
  `));
  assert.deepEqual(edges(g, 'calls', 'inferred'), list(`
    OrdersController.Get -> OrderService.FindAsync
    OrdersController.Delete -> OrderService.Close
    Main -> Endpoints.AddShop
    Main -> Endpoints.MapReports
  `));
  assert.deepEqual(routes(g), list(`
    GET /api/orders/:id -> OrdersController.Get
    DELETE /api/orders/:id -> OrdersController.Delete
    GET /reports/daily -> Endpoints.Daily
  `));
  assert.ok(g.nodes.some((n) => n.id.startsWith('route:Program.cs#GET /health')), 'a route with a lambda');
  assert.deepEqual(edges(g, 'event'), ['OrderService.Close -> ClosedHandler']);
  assert.ok(edges(g, 'references', 'confirmed').includes('Services/OrderService.cs -> Models/Order.cs'), 'through a global using');
});

test('php: full class names, traits, doc comments, interfaces and the container', async () => {
  const g = await scan(phpProject);
  assert.deepEqual(edges(g, 'calls', 'confirmed').filter((c) => c.startsWith('OrderService.')), list(`
    OrderService.close -> Order.close
    OrderService.close -> HasTotal.total
    OrderService.close -> Mailer.send
    OrderService.close -> Customer.greet
    OrderService.close -> cents
  `));
  assert.ok(edges(g, 'calls', 'confirmed').includes('OrderController.close -> OrderService.close'));
  assert.ok(edges(g, 'calls', 'confirmed').includes('Customer.greet -> Mailer.send'), 'a static method that returns its own class');
  assert.deepEqual(edges(g, 'calls', 'inferred'), list(`
    EloquentOrderRepository.find -> Order.close
    OrderService.close -> EloquentOrderRepository.find
    OrderService.close -> EloquentOrderRepository.open
  `), 'what Eloquent returns and what an interface leads to are suggestions');
  assert.deepEqual(routes(g), ['POST /api/orders/:id/close -> OrderController.close']);
});

test('php: classes of the same name in two namespaces are kept apart', async () => {
  const cls = (ns) => `<?php\nnamespace ${ns};\nclass Order { public function pay() {} }\n`;
  const g = await scan({
    'composer.json': '{"autoload":{"psr-4":{"App\\\\":"app/"}}}',
    'app/A/Order.php': cls('App\\A'), 'app/B/Order.php': cls('App\\B'),
    'app/Run.php': '<?php\nnamespace App;\nuse App\\B\\Order;\nclass Run { public function go(Order $o, $unknown) { $o->pay(); $unknown->pay(); } }\n',
  });
  assert.deepEqual(g.edges.filter((e) => e.type === 'calls').map((e) => `${e.target} ${e.certainty}`), ['sym:app/B/Order.php#Order.pay confirmed']);
});

test('c: code stays readable when #if splits braces, strings and initializers', async () => {
  const g = await scan({
    'a.c': `static void one(void) {}
static void two(void) {}
static void three(void) {}
static const char *help = "a"
#ifdef WIN32
  "b"
#endif
  "c";
#ifdef WIN32
int wide(void) {
#else
int narrow(void) {
#endif
  struct pair p = {
#ifdef BIG
    1, 2 };
#else
    1 };
#endif
  one();
#if 0
  three();
#endif
  return 0;
}
int after(int x) {
#ifdef A
  if (x) {
#else
  if (!x) {
#endif
    two();
  }
#ifdef B
  one();
#else
  two();
#endif
  return x;
}
`,
  });
  assert.deepEqual(edges(g, 'calls'), ['after -> one', 'after -> two', 'wide -> one']);
  assert.ok(!g.health.issues.some((i) => i.rule === 'parse-error'));
});

test('c++: a nested class is not taken for a class of the same name elsewhere', async () => {
  const g = await scan({
    'list.h': '#include <vector>\nstruct List { struct Cursor { void next() {} }; };\n',
    'db.h': 'struct Cursor { virtual void seek() {} };\n',
    'a.cpp': '#include "list.h"\n#include "db.h"\nvoid run() { List::Cursor l; l.next(); Cursor c; c.seek(); }\n',
  });
  assert.deepEqual(g.edges.filter((e) => e.type === 'calls' && /seek|next/.test(e.target)).map((e) => e.target).sort(), ['sym:db.h#Cursor.seek', 'sym:list.h#Cursor.next']);
});

test('classes below an abstract class count as implementations too', async () => {
  const g = await scan({
    'a.php': `<?php
interface Handler { public function handle(); }
abstract class Base implements Handler {}
class Mail extends Base { public function handle() {} }
class Wrapper implements Handler { public function handle() {} }
function run(Handler $h) { $h->handle(); }
`,
  });
  assert.deepEqual(edges(g, 'calls'), ['run -> Handler'], 'two implementations, so none is named');
});

test('c#: GET and POST overloads of one action keep their own routes', async () => {
  const g = await scan({ 'C.cs': 'public class PayController : Controller {\n  [HttpGet("/pay")]\n  public void Pay() {}\n  [HttpPost("/pay")]\n  public void Pay(int id) {}\n}\n' });
  assert.deepEqual(routes(g), ['GET /pay -> PayController.Pay', 'POST /pay -> PayController.Pay#2']);
});

test('sass partials are found without their underscore', async () => {
  const g = await scan({ 'css/app.scss': '@import "./variables";\n', 'css/_variables.scss': '$a: 1;\n' });
  assert.deepEqual(edges(g, 'imports'), ['css/app.scss -> css/_variables.scss']);
});

test('unknown receivers give no link, in any of the five languages', async () => {
  const g = await scan({
    'a.rs': 'struct A;\nimpl A { fn save(&self) {} }\nfn go() { let x = other(); x.save(); }\n',
    'a.cpp': 'class A { public: void save() {} };\nvoid go() { auto x = other(); x.save(); }\n',
    'A.cs': 'class A { void Save() {} }\nclass B { void Go() { var x = Other.Make(); x.Save(); } }\n',
    'a.php': '<?php\nclass A { function save() {} }\nfunction go($x) { $x->save(); }\n',
  });
  assert.deepEqual(edges(g, 'calls'), []);
});

test('broken, empty and deeply nested files never stop a scan', async () => {
  const deep = (open, close) => open.repeat(4000) + '1' + close.repeat(4000);
  const files = {};
  for (const [ext, body] of Object.entries({ rs: 'fn f() { let x = ', c: 'int f(void) { return ', cpp: 'int f() { return ', cs: 'class A { int F() { return ', php: '<?php function f() { return ' })) {
    files[`cut.${ext}`] = body;
    files[`empty.${ext}`] = '';
    files[`deep.${ext}`] = `${body}${deep('(', ')')}; }${ext === 'cs' ? ' }' : ''}\n`;
    files[`noise.${ext}`] = '\u0000}}}<<<>>> ((( "unterminated \n/* never closed';
  }
  const g = await scan(files);
  assert.equal(g.nodes.filter((n) => n.kind === 'file').length, Object.keys(files).length);
});
