/**
 * Questions in everyday words: "how does the login page reach the database", "what uses mailer.js". This module reads the
 * question and finds the way between two parts of the code. The viewer runs it too, so it imports only what the viewer has.
 */
import { graphIndex, insideOf, isTestCode, ownerOf, type GraphIndex } from './explain.js';
import type { ArchitectureGraph, GraphEdge, GraphNode } from './types.js';

export type QuestionKind = 'route' | 'used-by' | 'uses' | 'change' | 'tests' | 'about';
export interface Question {
  kind: QuestionKind;
  /** The names as they were written: `to` only for a route. */
  about: string;
  to?: string;
}

// ===================================================================== reading a question

const REACH = '(?:reach|get (?:in)?to|go to|lead to|end up (?:in|at)|talk to|call|use|touch|connect(?:ed)? (?:to|with)|link(?:ed)? (?:to|with)|depend on|rely on|read from|write to|save to)';
const USES = '(?:uses?|using|calls?|calling|imports?|importing|needs?|reads?|renders?|shows?|opens?|touches|depends? on|rel(?:y|ies) on)';
/** The first that fits wins, so the narrow ones come first. */
const FORMS: [QuestionKind, RegExp][] = [
  ['route', new RegExp(`^(?:how|where) (?:does|do|did|can|could|is|are) (.+?) ${REACH} (.+)$`, 'i')],
  ['route', new RegExp(`^(?:does|do|can|is|are) (.+?) ${REACH} (.+)$`, 'i')],
  ['route', /^(?:(?:show|find|what is|what's)(?: me)? )?(?:the |a )?(?:(?:path|route|way) |how to get )?from (.+?) to (.+)$/i],
  ['route', /^(.+?)\s*(?:->|→|=>)\s*(.+)$/],
  ['tests', /^(?:what|which) tests? (?:covers?|checks?|runs?|reach(?:es)?|uses?|is for|are for|for) (.+)$/i],
  ['tests', /^(?:how |where )?is (.+?) tested$/i],
  ['change', /^what (?:breaks|happens|changes|is affected|(?:could|can|might|may|will|would) (?:break|happen|change|be affected)) (?:if|when) (?:i |we |you )?(?:change|edit|remove|delete|rename|touch) (.+)$/i],
  ['change', /^what (?:breaks|happens|is affected|(?:could|can|might|may|will|would) (?:break|happen|be affected)) (?:if|when) (.+?) (?:changes|is changed|breaks|is removed|fails)$/i],
  ['uses', /^what (?:does|do) (.+?) (?:use|call|import|need|read|render|show|depend on|rely on)$/i],
  ['used-by', /^where (?:is|are) (.+?) (?:used|called|imported|shown|needed)$/i],
  ['used-by', new RegExp(`^(?:what|who|which \\w+) (?:is |are )?${USES} (.+)$`, 'i')],
  ['about', /^(?:what|where) (?:is|are) (.+)$/i],
  ['about', /^what (?:does|do) (.+?) do$/i],
  ['about', /^how (?:does|do) (.+?) work$/i],
  ['about', /^explain (.+)$/i],
];

/** The name itself, without the small words, quotes and brackets around it. */
const bareName = (s: string): string => s.trim().replace(/^["'`“‘]+|["'`”’]+$/g, '').replace(/^(?:(?:the|my|our|this)(?:\s+|$)|an?\s+)/i, '').replace(/\(\)$/, '').trim();

/** What is being asked, or null when the text is no question this tool can answer. */
export function readQuestion(text: string): Question | null {
  const asked = text.slice(0, 300).trim().replace(/[?!.\s]+$/, '').replace(/\s+/g, ' ');
  for (const [kind, form] of FORMS) {
    const found = form.exec(asked);
    if (!found) continue;
    const about = bareName(found[1]), to = found[2] === undefined ? undefined : bareName(found[2]);
    if (about && to !== '') return { kind, about, to };
  }
  return null;
}

// ===================================================================== finding the way

export interface RouteStep {
  id: string;
  /** The link that leads here from the step before. The first step has none. */
  link?: Pick<GraphEdge, 'type' | 'certainty' | 'evidence'>;
}
export interface FoundRoute {
  /**
   * `runs`: each step runs, opens or works with the next. `files`: the files use each other, but no such chain was found.
   * `same`: one is inside the other. `none`: nothing links them.
   */
  how: 'runs' | 'files' | 'same' | 'none';
  /** The way leads from the second to the first, since none was found in the direction asked for. */
  backwards: boolean;
  /** Which of the given candidates the way starts and ends at, in the order asked for. */
  from: string;
  to: string;
  steps: RouteStep[];
}

/** Links along which something happens, unlike an import, which only makes it possible. */
const HAPPENS = new Set<string>(['calls', 'injects', 'renders', 'renders-view', 'routes-to', 'uses-middleware', 'uses-model', 'http-call', 'event', 'queue', 'navigates']);
const happens = (ix: GraphIndex, e: GraphEdge): boolean => HAPPENS.has(e.type) || (e.type === 'references' && ix.byId.get(e.target)?.type === 'database');

/** What runs when a step is reached: a page or function with all that is in it, but of a class only what is called. */
function runsWith(ix: GraphIndex, n: GraphNode): Iterable<string> {
  return n.kind === 'file' || (n.kind === 'symbol' && n.type !== 'class') ? insideOf(ix, n.id) : [n.id];
}

/** Each id inside the candidates, with the candidate it belongs to. The first candidate wins. */
function partsOf(ix: GraphIndex, candidates: string[]): Map<string, string> {
  const parts = new Map<string, string>();
  for (const c of candidates) if (ix.byId.has(c)) for (const id of insideOf(ix, c)) if (!parts.has(id)) parts.set(id, c);
  return parts;
}

type Next = (id: string) => { to: string; edge: GraphEdge }[];
const sureFirst = (a: { edge: GraphEdge }, b: { edge: GraphEdge }): number => Number(a.edge.certainty === 'inferred') - Number(b.edge.certainty === 'inferred');

/** The shortest way from any start to any end; among equals, the one the evidence confirms. */
function shortestWay(starts: Iterable<string>, ends: Map<string, string>, next: Next): RouteStep[] | null {
  const cameBy = new Map<string, { from: string; edge: GraphEdge } | null>();
  for (const s of starts) cameBy.set(s, null);
  for (const id of cameBy.keys()) { // grows while it is walked
    for (const { to, edge } of next(id).sort(sureFirst)) {
      if (cameBy.has(to)) continue;
      cameBy.set(to, { from: id, edge });
      if (ends.has(to)) return stepsTo(to, cameBy);
    }
  }
  return null;
}
function stepsTo(end: string, cameBy: Map<string, { from: string; edge: GraphEdge } | null>): RouteStep[] {
  const steps: RouteStep[] = [];
  for (let id = end; ;) {
    const by = cameBy.get(id);
    if (!by) return [{ id }, ...steps];
    const { type, certainty, evidence } = by.edge;
    steps.unshift({ id, link: { type, certainty, evidence } });
    id = by.from;
  }
}

/** The way along what runs, or else along the files that use each other. Tests are not a way through the program. */
function wayBetween(ix: GraphIndex, from: Map<string, string>, to: Map<string, string>): { how: 'runs' | 'files'; steps: RouteStep[] } | null {
  const testsToo = [...from.keys(), ...to.keys()].some((id) => isTestCode(ownerOf(ix, id)));
  const open = (id: string): boolean => testsToo || !isTestCode(ownerOf(ix, id));
  const running: Next = (id) => [...runsWith(ix, ix.byId.get(id)!)].flatMap((x) => (ix.out.get(x) ?? []).filter((e) => happens(ix, e) && open(e.target)).map((edge) => ({ to: edge.target, edge })));
  const runs = shortestWay(from.keys(), to, running);
  if (runs) return { how: 'runs', steps: runs };
  const owners = (parts: Map<string, string>): Map<string, string> => {
    const files = new Map<string, string>();
    for (const [id, candidate] of parts) { const f = ownerOf(ix, id); if (f && !files.has(f.id)) files.set(f.id, candidate); }
    return files;
  };
  const using: Next = (id) => [...insideOf(ix, id)].flatMap((x) => (ix.out.get(x) ?? []).filter((e) => e.type !== 'tests').flatMap((edge) => {
    const file = ownerOf(ix, edge.target);
    return file && file.id !== id && open(file.id) ? [{ to: file.id, edge }] : [];
  }));
  const isFile = (id: string): boolean => !['domain', 'module', 'project'].includes(ix.byId.get(id)!.kind);
  const ends = owners(to), starts = [...owners(from).keys()].filter((id) => isFile(id) && !ends.has(id));
  const files = shortestWay(starts, ends, using);
  return files && { how: 'files', steps: files };
}

/**
 * How one part of the code reaches another. Each side is given as candidates, the likeliest first, since a name can mean
 * several things: the likeliest pair is tried alone, and the others only when nothing links those two.
 */
export function routeBetween(g: ArchitectureGraph, fromIds: string[], toIds: string[]): FoundRoute {
  const ix = graphIndex(g), result = (r: Partial<FoundRoute>): FoundRoute => ({ how: 'none', backwards: false, from: fromIds[0], to: toIds[0], steps: [], ...r });
  const several = fromIds.length > 1 || toIds.length > 1;
  const tries = [[fromIds.slice(0, 1), toIds.slice(0, 1)], ...(several ? [[fromIds, toIds]] : [])].map(([a, b]) => [partsOf(ix, a), partsOf(ix, b)]);
  if ([...tries[0][0].keys()].some((id) => tries[0][1].has(id))) return result({ how: 'same' });
  for (const backwards of [false, true]) {
    for (const [a, b] of tries) {
      const [start, end] = backwards ? [b, a] : [a, b], way = wayBetween(ix, start, end);
      if (!way) continue;
      const ownerIn = (parts: Map<string, string>, id: string): string => parts.get(id) ?? [...parts].find(([x]) => ownerOf(ix, x)?.id === id)![1];
      const first = ownerIn(start, way.steps[0].id), last = ownerIn(end, way.steps[way.steps.length - 1].id);
      return result({ ...way, backwards, from: backwards ? last : first, to: backwards ? first : last });
    }
  }
  return result({});
}
