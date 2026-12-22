![Repora: see how a codebase fits together, and what a change will touch. A star chart of Repora's own files and the links between them.](docs/banner.png)

# Repora

Repora scans a repository, works out its architecture and renders it as an interactive, fully offline **star chart**. The project sits at the centre, each domain owns a sector, and modules, files, functions and endpoints sit further out. It also builds the dependency graph and the execution flows (page → component → API → controller → service → repository → database), scores architecture health with evidence, and records scan history so you can compare any two scans.

It works five ways:

| Interface | Entry point |
|---|---|
| **CLI** | `repora guide / explain / plan / scan / visualize / report / compare / snapshots / search / query / trace / impact / check / watch / review / setup / mcp` |
| **MCP server** | `repora mcp`: stdio JSON-RPC with 14 tools |
| **GitHub Action** | A comment on every pull request: what it affects, which tests to run, which rules it breaks |
| **SDK** | `import { Repora } from 'repora'` |
| **Standalone viewer** | One `.repora.html` file: no server, no CDN, no network access |

Scanning is **read-only static analysis**. Repository code, scripts and build tools are never executed, and source is never uploaded anywhere.

---

## Quick start

```bash
npm install
npm run build
node dist/cli/index.js visualize ./path/to/project --open
```

Or install the CLI globally from this folder with `npm install -g .`, then run:

```bash
repora scan ./my-project
repora visualize ./my-project
repora visualize ./my-project --depth 4 --metrics
repora visualize ./my-project --ignore node_modules,.git,dist,build
repora scan ./my-project --format json > graph.json
repora mcp
```

`visualize` writes `<name>.repora.html` and `<name>.repora.json` into `./repora-output`. You can change that with `--out`. Open the HTML file in any modern browser.

You can browse the pre-generated examples in [`examples/output/`](examples/output/). Start with `all-examples.repora.html`, which contains six projects behind the project selector.

## CLI reference

```
repora scan <path>        [--format summary|json|md] [--out file]
repora visualize <path>   [--out dir] [--depth 1-4] [--metrics] [--view MODE] [--formats …] [--include-code] [--open]
repora report <path>      [--formats architecture-md,dependencies-md,health-md,flows-md,svg,json,html|all]
repora compare <path>     [--base <snapshotId>] [--target <snapshotId>] [--format md|json]
repora snapshots <path>
repora guide <path>        [--area NAME] [--format json]
repora explain <path> <target>... [--format json]
repora plan <path> "<request>" [--limit N] [--format json]
repora plan <path> --target <ref>… [--change add|edit|signature|remove|connect] [--uses <ref>] [--limit N] [--format json]
repora search <path> <query>
repora trace <path> <from> <to>
repora impact <path> <target>... [--max-distance N] [--limit N] [--format json]
repora impact <path> --diff <file|-> [--max-distance N] [--limit N] [--format json]
repora query <path> "<query>"  [--limit N] [--format json]
repora check <path>       [--rules file] [--baseline file] [--save-baseline file] [--format text|json|md|sarif] [--out file]
repora watch <path>       [--interval MS] [--include-code] [--open]
repora review <path> --diff <file|-> [--compare-to dir] [--limit N] [--format text|json|md]
repora setup [tool…]      [--project dir] [--global] [--dry-run] [--remove] [--print]
repora mcp                [--allow-root dir]… [--output-dir dir]
```

Common scan options:

| Option | Default | Meaning |
|---|---|---|
| `--ignore a,b` | | Extra ignore patterns: folder names, globs like `**/*.gen.ts`, or anchored paths like `/legacy` |
| `--max-files N` | 20000 | Hard cap on scanned files (reported as *truncated*) |
| `--max-file-size B` | 1 MiB | Larger files are listed but not parsed |
| `--depth N` | 4 | 1 domains · 2 modules · 3 files · 4 functions/endpoints |
| `--no-gitignore` / `--no-default-ignores` | | Turn off `.gitignore` rules or the built-in ignore list (`node_modules`, `.git`, `dist`, `build`, `vendor`, lock files…) |
| `--follow-symlinks` | off | Follows only links that resolve **inside** the project root |
| `--absolute-paths` | off | Embeds the absolute root, which turns on the viewer's "Open source" (`vscode://`) links |
| `--no-cache` / `--no-history` / `--no-workers` | | Turn off the incremental parse cache, snapshot recording, or worker threads |
| `--output-dir DIR` | `./repora-output` | Root for outputs, `.repora-history/` and `.repora-cache/` |

Exit codes are `0` for success, `1` for an error (including security refusals, a broken architecture rule in `check`, and an `explain` or `plan` that matches nothing) and `2` for a usage error.

`repora watch . --open` keeps the HTML file up to date while you work: it looks at the files once a second and scans again when one has changed. Reload the page to see the result.

## Connecting an AI tool

```bash
repora setup                 # every known tool that is installed on this computer
repora setup claude cursor   # only these: claude, cursor, vscode, gemini, codex
```

This adds one entry to the configuration of the tool and leaves everything else in it as it is. `--dry-run` shows the change without making it, `--remove` takes the entry out again, and `--print` prints the entry for a tool that is not listed.

## Pull request reviews

```yaml
# .github/workflows/review.yml
name: Review
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  repora:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: deepakranga1801/repora@v1
```

`@v1` always gives the latest 1.x release; name a full version such as `@v1.0.1` to stay on exactly one. The Action is also listed on the [GitHub Marketplace](https://github.com/marketplace?type=actions&query=repora).

The comment names the routes, pages and files that the change can affect, the tests to run, and the architecture rules that it *newly* breaks. It is updated with every push rather than written again. The code of the pull request is only read, never run. The settings are described in [`action.yml`](action.yml), and `repora review . --diff -` gives the same report on your own machine.

## MCP server

```bash
repora mcp --allow-root /home/me/code --output-dir /home/me/repora-output
```

* **Allowed roots** come from `--allow-root` (repeatable), or `REPORA_ALLOWED_ROOTS` (path-delimiter separated), or the current directory. Any `projectPath` outside these roots is refused.
* **The approved output directory** comes from `--output-dir` or `REPORA_OUTPUT_DIR`. Every file a tool writes must resolve inside it.
* Protocol: newline-delimited JSON-RPC 2.0 over stdio, protocol versions `2025-06-18`, `2025-03-26` and `2024-11-05`. Logs go to stderr only.

[`repora setup`](#connecting-an-ai-tool) writes this entry for you. By hand:

```json
{
  "mcpServers": {
    "repora": {
      "command": "node",
      "args": ["C:/path/to/repora/dist/cli/index.js", "mcp", "--allow-root", "D:/code", "--output-dir", "D:/repora-output"]
    }
  }
}
```

### Tools

The JSON Schemas are in [`src/mcp/tools.ts`](src/mcp/tools.ts) (`TOOL_DEFINITIONS`).

Answers are kept short, so that they leave an assistant room to work: the most important entries come first, each list says how many more there are, and `limit` or a narrower question brings the rest.

| Tool | Purpose | Key inputs |
|---|---|---|
| `visualize_project_universe` | Scans and writes the standalone HTML. Returns project metadata, graph JSON, node and edge counts, scan summary, warnings and the HTML path | `projectPath`, `maxDepth`, `includeMetrics`, `outputPath`, `ignorePatterns`, `viewMode`, `maxFiles` |
| `get_project_architecture` | Stack, frameworks, entry points, databases, boundaries, and the hierarchy with metrics | `projectPath`, `maxDepth` |
| `search_project_symbols` | Files, functions, classes, components, routes and models, each with its full architectural path | `projectPath`, `query`, `kinds`, `types` |
| `trace_dependency_path` | Paths between two nodes. Every hop carries its type, certainty and code evidence | `projectPath`, `from`, `to` |
| `analyze_change_impact` | "What breaks if I change this?" Affected files and symbols by distance, routes, pages and the tests to run, each with certainty and evidence | `projectPath`, `targets` or `diff`, `maxDistance?`, `limit?` |
| `get_project_guide` | A first tour: what the project is, its areas, what to read in which order and why; or the same for one area | `projectPath`, `area?` |
| `explain_code` | What files, functions, routes or modules do, in plain sentences | `projectPath`, `targets` |
| `plan_change` | Predicts the outcome of a change before it is written (see [Planning a change](#planning-a-change)) | `projectPath`, `request` or `targets`, `change?`, `uses?` |
| `query_code_graph` | Finds code by its properties and links (see [Queries](#queries)) | `projectPath`, `query`, `limit?` |
| `check_architecture_rules` | Violations of the project's own rules, or of rules passed in (see [Architecture rules](#architecture-rules)) | `projectPath`, `rules?`, `fresh?`, `limit?` |
| `analyze_module_health` | Scores, methodology, findings (evidence, severity, confidence, remediation), most complex functions | `projectPath`, `module?` |
| `get_application_flow` | Routes, backend chains, cross-system flows, website map, user journeys, jobs, events, integrations | `projectPath`, `kind`, `filter` |
| `compare_project_scans` | Diff between two recorded scans (default: previous vs. latest) | `projectPath`, `baseId?`, `targetId?`, `rescan?` |
| `export_architecture_report` | Writes HTML, JSON, SVG and Markdown reports into the approved directory | `projectPath`, `formats`, `outputPath` |

## Understanding a project

* **Guide** (`guide`, or **Start here** in the viewer) is a reading order for someone new: where the program starts, one request followed to its end, the code most files use, the data, and the tests that show it in use. Every stop says why it is on the list. The viewer marks what you have read. In a big project, each area has a tour of its own (click the area, or `guide . --area Utilities`): what the rest of the project uses of it, a request that passes through, the files it leans on itself, its hardest files and its tests.
* **Explain** (`explain`, or the Overview tab in the viewer) says what a file, function or route does, what it relies on, who uses it, which data and outside services it touches, and what to watch before changing it.

A summary is either *the author's own words*, taken from the comment above the code, or *worked out from links in the code*, and always says which. Nothing is written by a language model. Where there is no comment, an explanation can say what code is connected to, but not why it was written.

## Planning a change

`plan` (or **Plan a change** in the viewer) predicts what a change would lead to, before any code is written:

```bash
repora plan ./my-project "add an endpoint to list invoices"
repora plan ./my-project --target src/auth.ts --change signature
repora plan ./my-project --target src/views/Home.tsx --uses src/db/client.ts
```

* **Something new:** it finds the closest existing example and lists the files to create, the files that must load them, and existing code to use as it is. New file names follow the names of their siblings and are marked as suggestions.
* **A change or removal:** it lists the code that has to change with it, everything it can reach, and the tests to run.
* **A new dependency:** it tells whether the link would close a circle of files or break one of your [architecture rules](#architecture-rules).
* **Long lists** are grouped by area in the viewer, and every entry can be opened. If your words were taken for the wrong code, choose the right one below the outcome, or find it by name in the first place.
* **Risk** is low, medium, high or unknown, always with the facts behind it.

Requests are matched by their words, not understood by a language model: name the thing as the code does, in English. A request that matches nothing says so. A prediction covers structure only. It cannot tell whether the new logic is right, and has the same [limits](#change-impact) as change impact.

## Change impact

`repora impact ./my-project src/models/User.ts` lists what may break when that file changes. A target can be a file, a module, `path#symbol`, `Class.method`, a route such as `"GET /api/users"`, or a package. Several targets count as one change.

* **How it works:** it walks the graph backwards, from used to user. Events and queued jobs also carry impact forwards, to whoever receives them.
* **Certainty:** an entry is *confirmed* only when every link back to the change is confirmed. A caller that is only known to use the class of a changed method is *inferred*.
* **Check by hand:** files that import the changed symbol's file as a whole are listed on their own, because their use of it cannot be told.
* **Limits:** reflection, dynamic dispatch and other repositories are not visible. An empty result does not prove that a change is safe. Links between pages are ignored.

### Impact of a diff

```bash
git diff main | repora impact . --diff -
repora impact . --diff changes.diff --format json
```

The diff is matched to the functions, methods and constants whose lines changed, and those are followed as one change. The scanned files must already contain the edits. Repora only reads the diff and never runs `git` itself.

* A change outside every function counts as a change to the whole file. Changes to comments, imports or blank lines outside functions are listed, but not followed.
* Files of the diff that the scan does not know, such as deleted ones, are listed separately, because their effect is unknown.

## Queries

`query` answers questions that a text search cannot. The same queries work in the viewer (`Ctrl+K`), in the MCP server and in architecture rules.

```bash
repora query . "type:function complexity>15 tests=0 sort:complexity"
repora query . "kind:file uses:axios -domain:Integrations"
repora query . "type:route reaches:User"
```

| Part | Meaning |
|---|---|
| `checkout` or `"two words"` | Part of a name or path |
| `kind:` `type:` `domain:` `language:` `tag:` `issue:` `severity:` `imports:` | The whole value, ignoring case. `*` stands for any text, and `a,b` means either |
| `name:` `path:` `signature:` | Part of the value, or the whole value when it contains `*` |
| `is:` | `exported`, `async`, `entry`, `test`, `tested` or `cyclic` |
| `complexity` `cognitive` `loc` `files` `functions` `fanin` `fanout` `health` `params` `issues` `tests` | Numbers, compared with `>`, `>=`, `<`, `<=`, `=` or `!=` |
| `uses:x` `usedby:x` | Directly linked to the nodes named `x`, or with that path |
| `reaches:x` | Uses `x` directly or through other code |
| `a b`, `a OR b`, `-a`, `( )` | And, or, not, grouping |
| `sort:loc`, `sort:-loc`, `limit:20` | High to low, low to high, and how many |

`tests` counts the test files linked to a file. It is not executed coverage.

## Architecture rules

Put a `repora.rules.json` in the root of a project to write down how its parts may depend on each other. Every scan checks it, the Health view shows the result, and `check` makes a build fail.

```json
{
  "rules": [
    { "name": "ui-without-db", "reason": "Pages load data through services.",
      "from": "domain:Frontend,Components", "mustNotUse": "domain:Database", "indirect": false },
    { "name": "models-only-through-repositories", "target": "path:src/models/", "onlyUsedBy": "path:src/repositories/" },
    { "name": "no-monster-functions", "severity": "warning", "forbid": "kind:symbol complexity>30" },
    { "name": "no-cycles", "noCycles": true },
    { "name": "stay-healthy", "minHealth": 70 }
  ]
}
```

* **Selecting code:** `from`, `mustNotUse`, `target`, `onlyUsedBy` and `forbid` are [queries](#queries). Use `imports:node:http` for built-in modules, which are not part of the graph.
* **Indirect use:** with `"indirect": true`, the rule also finds ways through other files, and shows the shortest one.
* **Tests** are left out unless a rule says `"tests": true`.
* **Certainty:** a violation that rests on an inferred link is a warning and cannot fail the check.
* **Dead rules:** when a query of a dependency rule matches no code, the report says so, since a misspelt name would otherwise look like a rule that holds.

```bash
repora check .                                           # exit code 1 when a rule is broken
repora check . --format sarif --out architecture.sarif   # for GitHub code scanning and editors
repora check . --save-baseline accepted.json             # accept today's violations…
repora check . --baseline accepted.json                  # …and fail only on new ones
```

This repository checks itself with its own [`repora.rules.json`](repora.rules.json).

## SDK

```js
import { Repora, searchGraph, traceDependencyPath, changeImpact, diffImpact, queryGraph, checkRules, readRules, generateHtml, collectCode,
  explainNode, guideProject, planFor } from 'repora';

const repora = new Repora({ outputDir: './repora-output' });
const graph = await repora.scan('./my-project', { maxDepth: 4, ignorePatterns: ['legacy/'] });

console.log(graph.project.frameworks, graph.health.score, graph.flows.backend.length);
searchGraph(graph, 'checkout');                                   // full architectural paths
traceDependencyPath(graph, 'src/pages/Checkout.tsx', 'prisma');   // evidence-backed paths
changeImpact(graph, ['src/models/User.ts']).routes;               // what a change may break
diffImpact(graph, diffText).tests;                                // tests to run for a diff
queryGraph(graph, 'type:function complexity>15').nodes;           // see "Queries"
explainNode(graph, 'file:src/app.ts')?.summary;                    // what it does, in plain words
guideProject(graph).chapters;                                     // what to read first
planFor(graph, { text: 'add an endpoint to list invoices' });     // see "Planning a change"
checkRules(graph, readRules('./repora.rules.json')).violations; // see "Architecture rules"
repora.export(graph, ['html', 'json', 'svg', 'health-md']);           // writes files
generateHtml(graph, { code: collectCode('./my-project', graph) });   // a page that also holds the source code
const { diff, markdown } = repora.compare('./my-project');            // previous vs. latest scan
```

Other exports: `scanProject`, `planChange`, `explainText`, `guideText`, `planText`, `parseDiff`, `parseRules`, `rulesText`, `rulesMarkdown`, `rulesSarif`, `isQuery`, `generateHtml`, `generateSvg`, `architectureReport`, `dependencyReport`, `healthReport`, `flowReport`, `diffReport`, `hierarchy`, `moduleHealth`, `compareGraphs`, `makeSnapshot`, `writeExports`, and every graph type (`ArchitectureGraph`, `GraphNode`, `GraphEdge`, …). The MCP server can be embedded with `import { startMcpServer } from 'repora/mcp'`.

## The viewer

| | |
|---|---|
| ![The summary of Repora's own code: what it is, the parts it is made of, the files to read first and how it is doing.](docs/summary.png) | ![The map as Layers: Repora's files in columns from what nothing uses to what everything rests on, with a signal going through them.](docs/map-layers.png) |
| The page opens on a summary in plain words. | The **Map** as Layers, with a signal going through it. |
| ![The map as Circle in the light theme: one sector per part of the project around the health score.](docs/map-circle-light.png) | ![Flows: one route of an example API, from the route through middleware, controller and service to the model and the database.](docs/flows.png) |
| The same map as a Circle, in the light theme. | **Flows**: one request from the route to the database. |
| ![The code of one function, with the test that uses it on the left and what it calls on the right, each tied to its line.](docs/code.png) | ![Health in the light theme: parts coloured from healthy green to red, and the files to fix first.](docs/health-light.png) |
| The code of a function, between what uses it and what it uses. | **Health**: what to fix first, on the chart and in a list. |

The page opens on the summary. Five views follow:

| View | What it shows |
|---|---|
| **Map** (1) | The whole project in one picture, in the shape you like best: Layers, Circle, Orbits or Tree. Choose one at the bottom, or press `M` for the next; the map keeps it |
| **Map as Layers** | The first shape: the project as a neural network. Neurons are modules, files, or functions and types (by density), synapses are their real links, thicker for more references, and layers run from what nothing uses to what everything rests on. Every neuron has a readable name: each layer shows its most connected ones, and the others stay in the network as one “+N more” neuron that pages through them. Select a neuron to fire a signal to what it uses, or to what uses it, and keep only what it reaches: see [Signals](#signals) |
| **Map as Circle** | A planisphere: one sector per domain, depth growing outward, links bundled through the centre. Names run along the rim, with one mark per file (longer means more lines). Double-click a part to go inside it: it moves to the middle, with its own parts around it and a sector for what it is linked with outside. The path at the top, Escape or a double-click on the middle leads back out. Only as many names are drawn as can be read, the most important first; a “+” opens the rest, and *Everything* draws it all. Health and Changes work the same way, with the weakest or the changed files first |
| **Map as Orbits** | Parts on orbits around the project, one orbit per layer (UI → API → services → data → external), with small moons for what is inside each. Names never cover each other, however the orbits turn. Double-click a part to go inside, as in the circle; the outer orbit then holds what it is linked with outside. Play/pause and speed controls |
| **Map as Tree** | One branch at a time, in columns: domain → module → file → functions, or the folders on disk. The text stays readable at any project size, long lists scroll with the wheel, arrow keys walk through it, and a path names where you are. The whole tree, sideways or downwards and optionally with dependencies, is one choice away |
| **Flows** (2) | One flow at a time in lanes, left to right in the order things happen: UI → API → DB, backend routes, jobs, events, user journeys. A flow of any size fits the window: steps that lead nowhere further share a row per file (“indicators.js, 21 steps”), which a click opens and the wheel scrolls; “Every step” shows them all. Long lists of flows are sorted by area, and the search also finds the flows that go through a function. The map of a big website opens one page at a time |
| **Links** (3) | Domains, modules or files. *One at a time* puts one part between what uses it and what it uses: click a neighbour to move on, or a name at the top to go back. Long lists scroll. *Whole map* draws all linked parts and names those that fit. Opens one at a time when more than 30 parts are linked. The list beside it finds any part; *Cycles only* leaves just the circles |
| **Health** (4) | Colours nodes by health, complexity or coupling. The panel begins with *Fix first*: weak files that a lot of other code uses. Choose a topic, such as security or complexity, to see on the chart where its findings are. Findings are grouped by problem or by file, with severity and a search, and every one can be reached. Go inside a part and the panel is about that part only. Architecture rules and where they are broken |
| **Changes** (5) | Compares any two scans, and starts with the latest two that differ. The chart shows only what changed (green added, amber modified, red removed), down to the files when their names fit; *What fits* and *Everything* bring back the unchanged code around it. The panel begins with *Check first*: changed files that the most other code uses, and the unchanged files they can affect. Then every changed file by part, with lines, complexity and functions, and what each scan changed. Go inside a part and the panel is about that part only |

Interactions:

* **Turn the chart:** drag the rim, or use `Shift` with `←` and `→` to step through domains. Choosing a search result turns the chart until that node is at three o'clock, where its name reads level.
* **Navigate:** drag to pan, wheel or pinch to zoom, zoom buttons, fit, reset, and a minimap with a draggable viewport (it appears once part of the chart is off screen).
* **Select:** click to inspect, Shift/Ctrl-click to multi-select, double-click to go inside a part (Circle, Orbits, Health, Changes).
* **Search:** Ctrl+K or `/` opens the palette. Type several words in any order, such as `orders route`: each has to be in the name, the route or the path, and what is used most comes first. Narrow the results by kind or by area; every match can be reached. When nothing has the words, the closest names are offered. Before you type, it lists what you looked at last. Choosing a result flies to the node, highlights its parent chain and edges, and opens the inspector. The palette also takes [queries](#queries) and can show up to 40 matches together on the chart.
* **Questions:** the search box also answers questions in everyday words: `how does the checkout page reach the database`, `what uses mailer.js`, `what does mailer.js use`, `what breaks if I change User`, `which tests cover userService`, `what is requireAuth`. “How does A reach B” lists the way step by step, and Enter draws it in Flows, where your last questions stay in the list and can be shared as a link. It follows calls, requests and data first; when only the files are linked, when it is the other way round or when nothing links the two, it says so. If a name can mean several things, you can choose which. This works offline with fixed rules, without a language model.
* **Summary** (`0`) is what the page opens on: what the project is, the parts it is made of, the files to read first, how one request travels, and what needs care, in plain words. Every item leads to its place. A link to a place, or `--view` (`map`, `flows`, `links`, `health`, `changes`, or a shape of the map: `layers`, `circle`, `orbits`, `tree`), opens that place directly. Names and links from before there were five views still work.
* **Start here** (`G`) opens the tour of the project and **Plan a change** (`P`) the prediction panel, for the selected code if there is any. Both are described under [Understanding a project](#understanding-a-project).
* **Inspector:** Overview begins with what the code does, in plain words. Tabs for Overview, Metrics, Links, Impact, Code and Health. Links are listed by the file at the other end, and open one by one. Long lists are grouped by area, nothing is cut off, and a tab with many rows has a field to find one. `B` goes back to what was open before. While Impact is open, the chart rings direct users of the node in coral and everything behind them in amber. Actions: copy path, copy symbol, open source, isolate branch, expand dependency graph, trace execution (animated packets along the path), compare with the last scan.
* **The code itself** (`C`, or **See the code**): the code of a function in the middle, what uses it on the left, and what it uses on the right, each tied to the line where it is named. Click a name to go on to its code, `B` to go back. A file or class shows what is declared in it. The page holds code only when it was made with `--include-code`; see [Source code in the page](#source-code-in-the-page).
* **Density:** Overview, Standard, Detailed and Deep. The full function graph is never rendered by default. Large graphs render progressively under a node budget, overflow is clustered, and edges are aggregated and capped.
* **Controls:** project selector, scan status and timestamp, shortcuts to the most used, weakest and most complex code, filters (domains, edge types, confirmed vs. inferred, minimum confidence, externals, tests), activity simulation, settings (colours, stars, motion, labels, curvature), and export (graph JSON, SVG of the current view, Markdown reports; standalone HTML comes from the CLI, SDK and MCP).
* **Links to a place:** the address always holds the view and what is selected in it. **Copy link** (under More in the details panel, or in the export menu) copies it; it opens the same place for anyone who can open the same file.
* **Import:** load another `.repora.json` to add a project, or to add snapshots of the same project to the Changes view.
* **Without a mouse:** every dot can be reached with the keyboard. The arrow keys go from dot to dot, a ring shows where you are, and a screen reader hears what the dot is. `Enter` opens it like a click, a second `Enter` goes on to its details, and `Esc` comes back to the chart. `Shift Enter` goes inside, `Ctrl Enter` adds to the selection, and `Shift` with the arrows turns or pans the chart. What lies behind the summary or the code cannot be reached by `Tab`.
* **Light and dark:** the page follows the computer's setting. The button at the bottom of the left bar, or `T`, switches; Settings can go back to following the computer. The choice is kept for the next page in the same browser. Colours from the scan are darkened on paper until they stand out, and an exported SVG has the colours of the screen.
* **Keyboard:** `0` opens the summary, `1`–`5` switch views, `M` gives the map its next shape, `T` light or dark, `F` fits, `R` resets, `+`/`-` zoom, `A` toggles activity, `Space` fires a signal in the Layers map and plays or pauses the orbits, `Esc` clears the selection. Settings lists all keys.

### Source code in the page

By default the page holds **no source code**. To read code in it, ask for it:

```bash
repora visualize ./my-project --include-code
```

Anyone who gets that file can read the code in it, so share it only with people who may. Before the code goes in:

* Settings, data and shell files, such as `.env`, JSON and YAML, are left out altogether. So are files above the size limit.
* Likely secrets are replaced by `[REDACTED]`: texts beside names like `password` or `apiKey`, known token formats, private keys, credentials in URLs, and long random keys. The check would rather remove too much, but **it cannot recognise every secret**.
* Only the HTML page holds the code, never the JSON, the history, the cache or the reports. The MCP server never puts code into a page.

The graph knows which code is linked; the line is then found by name in the text. Where the name does not occur, the link is listed under "Also used" without a line.

### Signals

The map as Layers is a picture of the code's structure, not a trained model: nothing is learned, and every synapse is a link found in the code.

* **What it uses** follows links forward. A neuron is as bright as the share of its incoming references that lead back to the selection, directly or through others.
* **What uses it** follows links backward, as a change would spread. A neuron is as bright as the share of its outgoing references that lead to the selection.
* **Fire** (or `Space`) repeats the signal. With nothing selected it runs through the whole network, from the entry layer inward.

* **Show only these** redraws the network with just what the signal reaches; `Esc` or *Show everything* brings the rest back.

The signal is worked out over all linked code, also over what is behind a “+N more” neuron, which is as bright as its brightest member. Standard density draws up to ten files per column and Detailed as many as fit the window; *Everything* draws up to 1,500 per layer with names only on the largest. Files in a cycle share a layer, and projects more than 8 layers deep have neighbouring layers merged.

## What gets discovered

* **Project:** name, description, version, languages (files/LOC), frameworks, package managers, entry points, build config, env files (**key names only**), databases and ORMs, API frameworks, test frameworks, infrastructure (Docker, Compose, Kubernetes, Terraform, CI), workspaces and monorepos, and front-end/back-end boundaries.
* **Ecosystems:**
  * JavaScript and TypeScript, parsed with the TypeScript compiler AST: React, Next.js (app and pages router), Vue/Nuxt, Angular, Svelte, Express, NestJS, Fastify, Koa.
  * Python, parsed with a tree-sitter syntax tree: Django, Flask, FastAPI, Celery, SQLAlchemy.
  * PHP, parsed with a tree-sitter syntax tree: Laravel routes, controllers, DI, Eloquent, Blade, jobs and scheduler.
  * Java, parsed with a tree-sitter syntax tree: Spring Boot, JAX-RS, JPA.
  * Kotlin: Spring Boot.
  * Go, parsed with a tree-sitter syntax tree: net/http, Gin, Echo, Fiber, Chi, GORM.
  * C#, parsed with a tree-sitter syntax tree: ASP.NET Core controllers and minimal APIs, EF Core, MediatR and MassTransit messages.
  * Rust, parsed with a tree-sitter syntax tree: axum, Actix Web, Rocket, Cargo workspaces.
  * C and C++, parsed with a tree-sitter syntax tree: includes, and functions defined in another file than the header that declares them.
  * Ruby on Rails.
  * Flutter/Dart.
  * Anything else gets a generic fallback (files, imports, sizes).
* **Domains** come from path, role and framework signals (API, Authentication, Frontend, Services, Database, Background Jobs, Integrations, Infrastructure, Testing…), so they are not hard-coded per project.
* **Relationships:** imports, type-imports, requires, calls, renders, injects, extends and implements, route handlers, middleware, HTTP calls matched to routes, navigation, model references, queue dispatch, event emit and listen, tests. Each edge carries `certainty` (`confirmed` from code, or `inferred` from convention or heuristic, drawn dashed), a `confidence` value and `evidence`.

## Health methodology

The overall score (0–100) is a weighted average of rule-based categories: complexity, size, circular dependencies, coupling, dead code, layering, duplication, security patterns and tests. The health panel and `health.md` document the weights and formulas. Every finding carries evidence (file:line and the rule that matched), severity, confidence and a remediation.

**Limits:** this is static analysis. It cannot prove runtime security, performance or real test coverage. "Tests" means test files that reference the code, not executed coverage. Security findings are pattern matches (raw SQL interpolation, unescaped templates, hard-coded credentials, weak hashes, permissive CORS…), not a security audit. In JavaScript and TypeScript, SQL that only inserts text fixed in the same file (`${isPg ? 'NOW()' : 'CURRENT_TIMESTAMP'}`, numbered placeholders) is not reported; a value imported from another file still is, because it is not followed there. Scripts named `test-*.js` count as tests.

## Security & reliability

* **Read-only:** files are only read. No repository script, build tool, package manager or test runner is executed. The test suite checks that `postinstall`, `setup.py`, `conftest.py` and config files never run.
* **Secrets:**
  * `.env` files contribute key names only, never values.
  * Hard-coded credentials are reported by location only.
  * Source code is put into the page only with `--include-code`, with likely secrets removed.
  * URLs with credentials or token query parameters are sanitised.
  * Every string that reaches the graph is passed through a redactor (AWS, GitHub, Slack and Stripe token formats, private keys, high-entropy values assigned to secret-like names).
* **Generated HTML:**
  * A strict CSP blocks all network access: `default-src 'none'; connect-src 'none'`.
  * Embedded data is JSON with `<`, `>`, `&`, U+2028 and U+2029 escaped, so it cannot close its `<script>` element.
  * All data-derived text is rendered through `textContent`.
  * There are no remote fonts, scripts or CDNs. SVG output is XML-escaped.
* **Paths:**
  * Scanning is confined to the resolved project root.
  * Symlinks are skipped by default. With `--follow-symlinks`, only links that resolve inside the root are followed.
  * Outputs must resolve inside the approved output directory, generated file names are sanitised, and writing through a symlink is refused.
* **Limits:** maximum file count, maximum file size, binary detection, and per-file parse error isolation. Malformed and adversarial files (deep nesting, broken syntax, huge strings, odd file names) are tested.
* **No LLM analysis:** nothing in Repora calls an AI model or external service. Any future LLM-assisted analysis would have to be opt-in and explicitly configured.

## Performance

* File parsing runs in worker threads, and an incremental cache keyed by size and mtime skips unchanged files.
* Graph algorithms (Tarjan SCC, BFS traces, fan-in/fan-out) are linear.
* A synthetic 3,000-file TypeScript repository yields a graph of about 12,000 nodes. Analysis after parsing takes about 2 seconds.
* The 13.5 MB viewer for that graph opens on the 56-node overview, and Deep clusters larger groups to stay under a 1,600-node budget.
* File-read time depends on the disk and on antivirus scanning.

## Project layout

```
src/
  cli/          command-line interface
  mcp/          stdio MCP server + tool definitions/schemas
  sdk/          programmatic API
  scanner/
    discovery/  file walk (ignores, limits, symlinks) + project/stack detection
    parsers/    syntax-tree parsers for JS/TS (TypeScript), Python, Java, Go, Rust, C, C++, C# and PHP (tree-sitter); lexical parsers for Kotlin, Ruby, Dart; data files
    analyzers/  role classification, domain discovery, route extraction
    dependencies/ import resolution (tsconfig paths, workspaces, PSR-4, Python packages, Go modules, C# namespaces, Cargo crates, C includes)
    metrics/    health engine
    flows/      execution-flow, journey and integration discovery
  grammars/     prebuilt tree-sitter grammars for eight languages, with licences and checksums
  graph/        graph builder, type-based call resolution, algorithms, metrics, queries (search/trace/hierarchy), query language, change and diff impact, architecture rules, explanations, project guide, change planning
  history/      snapshots and diffs
  renderer/     HTML, SVG, Markdown, SARIF, exporter (safe writes)
  templates/    viewer (HTML/CSS/JS; inlined into one file at build)
  utils/        paths (traversal guards), ignore rules, redaction, hashing
action/         the GitHub Action (with action.yml)
tests/          node:test suites (ecosystems, calls per language, security, renderer/exports/history, queries + rules + diffs, explanations + guide + plans, imports of built files, the viewer used by clicks and keys on a stand-in page, MCP + CLI)
examples/       react-ts-app, nextjs-app, laravel-app, fastapi-app, node-backend, monorepo + output/
scripts/        copy-templates (build), generate-examples
```

## Dependencies

There are two runtime dependencies: `typescript` (the JS/TS parser) and `web-tree-sitter` (the WebAssembly runtime for the other syntax trees). The eight grammars in `src/grammars` (13 MB) are unchanged copies of the prebuilt files in the official npm packages, so nothing is compiled, downloaded or run at install time.

## Development

```bash
npm run build        # tsc + copy viewer templates and grammars
npm test             # build + 205 tests (1–2 min)
npm run examples     # regenerate examples/output
```

## Known limitations

* JS/TS, Python, Java, Go, Rust, C, C++, C# and PHP are parsed into a full syntax tree. Kotlin, Ruby and Dart use careful lexical parsers (comments and strings are masked first). In any language, dynamic imports built from variables, reflection, or Rails/Laravel magic beyond common conventions may be missed or marked as inferred.
* Call resolution is static. When there is no evidence, no connection is drawn. Links found by convention are marked inferred.
* Build output is not scanned. An import from it, such as `../dist/cli.js`, leads to the source: as confirmed when a tsconfig gives `outDir` and `rootDir`, otherwise as inferred, by trying `src` in place of `dist`, `build`, `lib` or `out`. Bundles whose files are named differently from their source stay unresolved.
* A test counts for the files it imports, also through an index file, and, as inferred, for scripts it names with `path.join` or `new URL`. A script may also be named apart from its folder, as in `read('cli.js')`, when the test names the folder too and the file is in it. Paths put together in other ways are not seen.
* In all languages with a syntax tree except JS/TS, a call is linked through the type of the object it is made on: annotations, declared types, constructor calls, return types, inheritance and injected fields.
  * A call through an interface links to its implementation, as inferred, when the project has exactly one. Otherwise it links to the interface.
  * Overloaded Java, C# and C++ methods are told apart by the number of arguments only. When several take the same number, the link goes to the first of them, as inferred.
  * Methods that a tool such as Lombok generates, and the accessors of Java records, have no declaration to link to.
  * When a Go function returns several values, only the type of the first is followed.
  * A variable that holds different types in different places, or an untyped Python parameter, gives no link.
  * Go files left out of a plain Linux build (build tags, file names such as `_windows.go`) are used only when nothing else declares a name.
  * Go route prefixes are followed through functions that receive or return a router. Go route paths may use constants from any file or package of the project; a path held in a variable or struct field is not read. Java prefixes held in a constant of another file show as a parameter.
* C and C++: the preprocessor is not run. Code that macros produce is not seen. The branches of an `#if` are all read when each is complete in itself, otherwise only the first. Templates are read, but not worked out for each type.
* Rust: code that macros produce is not seen, and the types of values that come out of other crates are unknown.
* C#: Razor files (`.razor`, `.cshtml`) are not read, only the code beside them. An extension method is linked, as inferred, when the project has only one of that name. A route whose handler is a lambda has no link to what the lambda calls.
* PHP: what Eloquent's own methods return, such as `Order::find()`, is known by name and so marked as inferred.
* Health and security findings are heuristics with stated confidence, not proofs.

## Licence

MIT, see [LICENSE](LICENSE). The bundled grammars in `src/grammars` keep their own MIT licences, next to each file.
