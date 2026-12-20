/**
 * A first tour of a project: what it is, which areas it has, and what to read in which order.
 * Every stop says why it was chosen. A project too big for one tour has another for each of its areas. Inlined into the offline viewer together with `explain.ts`.
 */
import { authorDoc, counted, flowPath, graphIndex, insideOf, isTestCode, listed, ownerOf, summarize, type GraphIndex } from './explain.js';
import type { ArchitectureGraph, GraphNode } from './types.js';

export interface GuideStop {
  id: string;
  name: string;
  path?: string;
  /** Why to read this now. */
  why: string;
  summary: string;
  basis: 'comment' | 'code';
}
export interface GuideChapter {
  title: string;
  intro: string;
  stops: GuideStop[];
  /** Id of the request that the chapter follows. */
  flow?: string;
}
export interface GuideArea { id: string; name: string; files: number; summary: string; relies: string[] }
export interface ProjectGuide {
  name: string;
  /** Id of the area that the guide is about; without it, the guide is about the whole project. */
  area?: string;
  about: string;
  builtWith: string[];
  areas: GuideArea[];
  chapters: GuideChapter[];
  note: string;
}

const GUIDE_NOTE = 'The order comes from links in the code: where the program starts, one request followed to its end, then the code that most other files use.';
const AREA_NOTE = 'The order comes from links in the code: what the rest of the project uses here, one request that passes through, then the code that this area itself leans on.';
const NOT_A_START = new Set(['config', 'infra', 'style', 'types', 'migration']);

interface Pick { id: string; why: string }

class Tour {
  readonly ix: GraphIndex;
  private readonly seen = new Set<string>();
  readonly chapters: GuideChapter[] = [];

  constructor(readonly g: ArchitectureGraph) { this.ix = graphIndex(g); }

  /** Adds a chapter with the files that no earlier chapter showed. A chain keeps its beginning, or it could not be followed. */
  chapter(title: string, intro: string, picks: Pick[], most: number, flow?: string): void {
    const stops: GuideStop[] = [];
    for (const { id, why } of picks) {
      const n = this.ix.byId.get(id), file = ownerOf(this.ix, id);
      if (!n || !file || (this.seen.has(file.id) && !(flow && id === picks[0].id)) || stops.length >= most) continue;
      this.seen.add(file.id);
      const { text, basis } = summarize(this.g, n.id);
      stops.push({ id, name: n.kind === 'file' ? n.path ?? n.name : `${n.name} in ${file.path ?? file.name}`, path: n.path, why, summary: text, basis });
    }
    if (stops.length) this.chapters.push({ title, intro, stops, ...(flow ? { flow } : {}) });
  }

  files(): GraphNode[] { return this.g.nodes.filter((n) => n.kind === 'file' && !isTestCode(n)); }

  /** The other files that use a file or something in it. */
  usersOf(id: string): Set<string> {
    const users = new Set<string>();
    for (const x of insideOf(this.ix, id)) for (const e of this.ix.inc.get(x) ?? []) {
      const f = ownerOf(this.ix, e.source);
      if (f?.kind === 'file' && f.id !== id && !isTestCode(f)) users.add(f.id);
    }
    return users;
  }
}

function startPicks(t: Tour): Pick[] {
  const declared = t.g.project.entryPoints.map((e) => ({ id: `file:${e.path}`, why: `The program starts here (${e.evidence}).` }));
  const found = t.files().filter((f) => f.type === 'entry').map((f) => ({ id: f.id, why: 'The program, or a part of it, starts here.' }));
  return [...declared, ...found].filter(({ id }) => { const n = t.ix.byId.get(id); return !!n && !NOT_A_START.has(n.type) && !isTestCode(n); });
}

/** A chain of this many files shows how parts work together, and can still be read in one go. */
const GOOD_LENGTH = [3, 6];
/**
 * The request through the most layers, such as controller, service and model: it shows best how the parts work together.
 * Inside an area, the request through the most of its files. Among equals, the one through the code that is used most.
 */
function exampleChapter(t: Tour, inArea?: Set<string>): void {
  const rated = [...t.g.flows.crossSystem, ...t.g.flows.backend].map((flow) => {
    const path = flowPath(t.ix, flow), files = [...new Set(path.map((s) => ownerOf(t.ix, s.n.id)!))];
    return {
      flow, path, files: files.length, layers: new Set(path.map((s) => s.layer)).size, own: inArea ? files.filter((f) => inArea.has(f.id)).length : 0,
      long: Number(files.length >= GOOD_LENGTH[0] && files.length <= GOOD_LENGTH[1]), used: files.reduce((sum, f) => sum + (f.metrics.fanIn || 0), 0),
    };
  }).filter((x) => x.files > 1 && (!inArea || x.own));
  const best = rated.sort((a, b) => b.own - a.own || b.layers - a.layers || b.long - a.long || a.files - b.files || b.used - a.used || a.flow.title.localeCompare(b.flow.title))[0];
  if (!best) return;
  const intro = inArea ? `${best.flow.title} passes through this area. Read the steps in this order, also those outside it, to see what the area is for.`
    : `${best.flow.title} passes through as many layers of the program as any request. Read them in this order to see how the parts work together.`;
  t.chapter('Follow one request', intro, best.path.map((s, i) => ({ id: s.n.id, why: `${i ? 'Next step' : 'It begins here'}: ${s.n.name}.` })), 8, best.flow.id);
}

function dataChapter(t: Tour, inArea?: Set<string>): void {
  const links = (id: string): number => t.ix.inc.get(id)?.length ?? 0;
  const models = t.g.nodes.filter((n) => n.type === 'model' && n.kind === 'symbol' && links(n.id) > 0 && (!inArea || inArea.has(n.id))).sort((a, b) => links(b.id) - links(a.id));
  t.chapter('The data', `What the ${inArea ? 'area' : 'project'} stores.`, models.map((m) => ({ id: m.id, why: `${counted(links(m.id), 'link')} from other code.` })), 3);
}

function testChapter(t: Tour, inArea?: Set<string>): void {
  const uses = (f: GraphNode): number => new Set([...insideOf(t.ix, f.id)].flatMap((id) => (t.ix.out.get(id) ?? []).map((e) => ownerOf(t.ix, e.target))).filter((x) => x?.kind === 'file' && x !== f && (!inArea || inArea.has(x.id)))).size;
  const tests = t.g.nodes.filter((n) => n.kind === 'file' && isTestCode(n)).map((f) => ({ f, n: uses(f) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  t.chapter('How it is meant to be used', 'Tests show the code at work, with real input and the expected result.', tests.map(({ f, n }) => ({ id: f.id, why: `Tries out ${counted(n, 'file')}${inArea ? ' of this area' : ''}.` })), 2);
}

/** Code before settings and data files: a folder of a thousand JSON files says little about how the program works. */
const isCode = (f: GraphNode): boolean => f.type !== 'config';

function areasOf(t: Tour): GuideArea[] {
  const code = new Map<string, number>();
  for (const f of t.g.nodes) if (f.kind === 'file' && isCode(f) && f.domain) code.set(f.domain, (code.get(f.domain) ?? 0) + 1);
  return t.g.nodes.filter((n) => n.kind === 'domain').map((d) => {
    const uses = new Map<string, number>();
    for (const id of insideOf(t.ix, d.id)) for (const e of t.ix.out.get(id) ?? []) {
      const to = t.ix.byId.get(e.target)?.domain;
      if (to && to !== d.name && e.type !== 'tests') uses.set(to, (uses.get(to) ?? 0) + 1);
    }
    return { id: d.id, name: d.name, files: d.metrics.files, summary: summarize(t.g, d.id).text, relies: [...uses.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name) };
  }).sort((a, b) => (code.get(b.name) ?? 0) - (code.get(a.name) ?? 0) || b.files - a.files);
}

function aboutProject(g: ArchitectureGraph, ix: GraphIndex): string {
  const T = g.project.totals, root = ix.byId.get('project');
  const routes = T.routes ? `, answering ${counted(T.routes, 'request address', 'request addresses')}` : '';
  const stores = g.project.databases.length ? `, storing data in ${listed(g.project.databases.map((d) => d.name))}` : '';
  const settings = g.nodes.filter((n) => n.kind === 'file' && !isCode(n)).length, most = settings * 2 > T.files && settings < T.files;
  const files = most ? `${counted(T.files - settings, 'code file')} and ${counted(settings, 'settings or data file')}` : counted(T.files, 'file');
  const size = `${files} in ${counted(T.domains, 'area')}${routes}${stores}.`;
  const doc = root && authorDoc(root);
  return doc ? `${/[.!?]$/.test(doc) ? doc : `${doc}.`} ${size}` : size;
}

// ===================================================================== one area

function findArea(g: ArchitectureGraph, wanted: string): GraphNode {
  const areas = g.nodes.filter((n) => n.kind === 'domain'), name = wanted.trim().toLowerCase();
  const found = areas.find((d) => d.id === wanted) ?? areas.find((d) => d.name.toLowerCase() === name);
  if (!found) throw new Error(`The project has no area called "${wanted}". Its areas are ${listed(areas.map((d) => d.name), areas.length)}.`);
  return found;
}

function aboutArea(t: Tour, d: GraphNode, inside: Set<string>, area?: GuideArea): string {
  const users = new Map<string, number>();
  for (const id of inside) for (const e of t.ix.inc.get(id) ?? []) {
    const from = t.ix.byId.get(e.source)?.domain;
    if (from && from !== d.name && e.type !== 'tests') users.set(from, (users.get(from) ?? 0) + 1);
  }
  const by = [...users.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const parts = [summarize(t.g, d.id).text, area?.relies.length ? `It relies on ${listed(area.relies)}.` : '', by.length ? `It is used by ${listed(by)}.` : ''];
  return parts.filter(Boolean).join(' ');
}

/** A reading order for one area: what others use of it, a request through it, what it leans on itself, and where its logic is. */
function guideArea(g: ArchitectureGraph, d: GraphNode): ProjectGuide {
  const t = new Tour(g), inside = insideOf(t.ix, d.id), files = t.files().filter((f) => inside.has(f.id));
  const rated = files.map((f) => { const users = [...t.usersOf(f.id)], own = users.filter((id) => inside.has(id)).length; return { f, own, others: users.length - own }; });
  const most = (key: 'own' | 'others', least: number): typeof rated => rated.filter((x) => x[key] >= least).sort((a, b) => b[key] - a[key] || a.f.id.localeCompare(b.f.id));
  t.chapter('Where it starts', 'The program starts in this area.', startPicks(t).filter((p) => inside.has(p.id)), 2);
  t.chapter('What others use of it', 'The way into this area: code that the rest of the project relies on.', most('others', 1).map(({ f, others }) => ({ id: f.id, why: `${counted(others, 'file')} outside this area ${others === 1 ? 'uses' : 'use'} it.` })), 4);
  exampleChapter(t, inside);
  t.chapter('What the area itself leans on', 'You will meet these files again and again in here.', most('own', 2).map(({ f, own }) => ({ id: f.id, why: `${own} other files of this area use it.` })), 4);
  dataChapter(t, inside);
  const tangled = files.filter((f) => f.metrics.complexity > 10).sort((a, b) => b.metrics.complexity - a.metrics.complexity || a.id.localeCompare(b.id));
  t.chapter('Where most of the logic is', 'The hardest files of the area. Read them last, when you know what they are for.', tangled.map((f) => ({ id: f.id, why: `${counted(f.metrics.loc, 'line')}, with up to ${f.metrics.complexity} separate paths through one function.` })), 3);
  testChapter(t, inside);
  const areas = areasOf(t), own = areas.find((a) => a.id === d.id);
  return { name: d.name, area: d.id, about: aboutArea(t, d, inside, own), builtWith: [], areas: areas.filter((a) => a !== own), chapters: t.chapters, note: AREA_NOTE };
}

/** A reading order for someone who has never seen the project, or one of its areas (given by name or id). */
export function guideProject(g: ArchitectureGraph, area?: string): ProjectGuide {
  if (area) return guideArea(g, findArea(g, area));
  const t = new Tour(g);
  t.chapter('Where it starts', 'Open these first. They show how the program is put together.', startPicks(t), 3);
  exampleChapter(t);
  const used = t.files().map((f) => ({ f, users: t.usersOf(f.id).size })).filter((x) => x.users > 1).sort((a, b) => b.users - a.users || a.f.id.localeCompare(b.f.id));
  t.chapter('What everything else uses', 'You will meet these files again and again.', used.map(({ f, users }) => ({ id: f.id, why: `${users} other files use it.` })), 4);
  dataChapter(t);
  testChapter(t);
  return { name: g.project.name, about: aboutProject(g, t.ix), builtWith: g.project.stack, areas: areasOf(t), chapters: t.chapters, note: GUIDE_NOTE };
}
