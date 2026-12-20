import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchitectureGraph } from '../graph/types.js';
import type { ProjectCode } from '../scanner/source-code.js';

const SCRIPT_PARTS = ['viewer.core.js', 'viewer.theme.js', 'viewer.render.js', 'viewer.dial.js', 'viewer.inside.js', 'viewer.orbits.js', 'viewer.neural.js', 'viewer.columns.js', 'viewer.flows.js', 'viewer.links.js', 'viewer.learn.js', 'viewer.lists.js', 'viewer.health.js', 'viewer.changes.js', 'viewer.details.js', 'viewer.code.js', 'viewer.home.js', 'viewer.ask.js', 'viewer.search.js', 'viewer.keys.js', 'viewer.ui.js'];

function templateDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(here, '..', 'templates'), path.join(here, '..', '..', 'src', 'templates')];
  for (const c of candidates) if (fs.existsSync(path.join(c, 'viewer.html'))) return c;
  throw new Error(`Viewer templates not found (looked in ${candidates.join(', ')}). Run "npm run build".`);
}

/** Graph modules the viewer shares, each after the ones it imports, with the names it takes from them. */
const SHARED: [string, string][] = [
  ['impact.js', 'analyzeImpact'], ['query-language.js', 'queryGraph, isQuery'], ['rules.js', 'checkRules'],
  ['explain.js', 'explainNode, summarize, graphIndex, insideOf, ownerOf, isTestCode, isCovered, testsReaching, shownName, flowPath, authorDoc, pluralOf, counted, listed, nameWords'],
  ['guide.js', 'guideProject'], ['plan.js', 'planChange'], ['ask.js', 'readQuestion, routeBetween'],
];

/** A compiled graph module as an expression, so that the viewer runs the same code as the CLI and MCP server. */
function sharedScript([module, names]: [string, string], i: number): string {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'graph', module);
  const earlier = new Set(SHARED.slice(0, i).map(([m]) => `./${m}`));
  const js = fs.readFileSync(file, 'utf8').replace(/^export (?=function|const)/gm, '')
    .replace(/^import \{[^}]*\} from '([^']+)';$/gm, (statement, from) => (earlier.has(from) ? '' : statement));
  if (/^\s*(import|export)\b/m.test(js)) throw new Error(`graph/${module} may only import modules that the viewer already has`);
  return `const { ${names} } = (function () {\n${js}\nreturn { ${names} };\n})();`;
}

let cached: { html: string; css: string; js: string } | null = null;
function loadTemplate() {
  if (cached) return cached;
  const dir = templateDir();
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  const js = `(function () {\n'use strict';\n${[...SHARED.map(sharedScript), ...SCRIPT_PARTS.map(read)].join('\n')}\n})();`;
  const css = read('viewer.css');
  // Defence in depth: the inlined assets must never be able to close their own element.
  if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw new Error('Viewer template contains a closing script/style sequence');
  cached = { html: read('viewer.html'), css, js };
  return cached;
}

/** JSON safe to embed inside <script type="application/json">: cannot terminate the element or start HTML comments. */
export function serializeForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** The views by the names they have on the page, and the viewer's own names, which older commands and links use. The last four are shapes of the map. */
const VIEW_IDS: Record<string, string> = { map: 'neural', flows: 'flow', links: 'deps', health: 'health', changes: 'change', layers: 'neural', circle: 'universe', orbits: 'orbital', tree: 'hierarchy' };
export const VIEW_NAMES = Object.keys(VIEW_IDS);
/** The viewer's own name for a view, or undefined when there is no such view. */
export function viewNamed(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  return Object.hasOwn(VIEW_IDS, name) ? VIEW_IDS[name] : Object.values(VIEW_IDS).find((id) => id === name);
}

export interface HtmlOptions {
  title?: string;
  /** The view to open with instead of the summary: one of VIEW_NAMES. */
  view?: string;
  /** The file is written again after every change: the page reads it again when the reader comes back to it. */
  live?: boolean;
  /** The source code to show, from `collectCode`, in the order of the graphs. Left out by default: whoever gets the file can read it. */
  code?: ProjectCode | (ProjectCode | undefined)[];
}

/**
 * Produces a single self-contained HTML file: CSS, JS and data are inlined, a strict CSP forbids any network
 * access (default-src 'none'), and all data-derived text is rendered through textContent in the viewer.
 */
export function generateHtml(graphs: ArchitectureGraph | ArchitectureGraph[], opts: HtmlOptions = {}): string {
  const list = Array.isArray(graphs) ? graphs : [graphs];
  if (!list.length) throw new Error('generateHtml: no graph given');
  const t = loadTemplate();
  const title = escapeHtml(opts.title ?? `${list[0].project.name} — Repora`);
  const view = viewNamed(opts.view);
  const data = serializeForScript({ projects: list, settings: { view, live: opts.live }, code: opts.code && [opts.code].flat() });
  // Single pass with a replacer function: "$" sequences are never interpreted and inserted content is never re-scanned.
  const parts: Record<string, string> = { __REPORA_TITLE__: title, '/*__REPORA_CSS__*/': t.css, '/*__REPORA_JS__*/': t.js, __REPORA_DATA__: data };
  return t.html.replace(/__REPORA_TITLE__|\/\*__REPORA_CSS__\*\/|\/\*__REPORA_JS__\*\/|__REPORA_DATA__/g, (m) => parts[m]);
}
