/**
 * Predicts the outcome of a change before it is written: what to edit or create, what may break, which tests to run,
 * and which existing code to copy from.
 *
 * Everything comes from links and names in the scanned code. Words of a request are compared with names, paths and
 * comments; words that match nothing are reported, not guessed at. Inlined into the offline viewer.
 */
import { analyzeImpact, type ImpactResult } from './impact.js';
import { checkRules } from './rules.js';
import { authorDoc, counted, flowPath, graphIndex, insideOf, isCovered, isTestCode, listed, nameWords, ownerOf, pluralOf, testsReaching, type GraphIndex } from './explain.js';
import type { ArchitectureGraph, GraphEdge, GraphNode, RuleViolation } from './types.js';

/** add: something new; edit: other behaviour, called as before; signature: renamed or called differently; connect: a new dependency. */
export type ChangeKind = 'add' | 'edit' | 'signature' | 'remove' | 'connect';
export const CHANGE_KINDS: readonly ChangeKind[] = ['add', 'edit', 'signature', 'remove', 'connect'];
export interface PlanRequest {
  /** The change in plain words, such as "add an endpoint to list invoices". */
  text?: string;
  /** Ids of the code to change. Without them, the words decide. */
  targets?: string[];
  change?: ChangeKind;
  /** Id of code that the targets are going to use. */
  uses?: string;
}

export interface PlanRef { id: string; name: string; path?: string; why: string }
export interface PlanStep {
  action: 'create' | 'change' | 'remove' | 'check' | 'reuse';
  path: string;
  id?: string;
  why: string;
  /** "suggested" marks names that follow the pattern of existing files but do not exist yet. */
  certainty: 'confirmed' | 'inferred' | 'suggested';
}
export interface PlanResult {
  change: ChangeKind;
  /** The expected outcome in one or two sentences. */
  outcome: string;
  /** Words of the request, and those that occur nowhere in the project. */
  understood: { words: string[]; unknown: string[]; kind?: string };
  targets: PlanRef[];
  /** Other code that the request could have meant. */
  related: PlanRef[];
  /** Existing code of the same kind to copy from. */
  example?: { title: string; why: string; steps: PlanRef[] };
  steps: PlanStep[];
  /** What the changed code can reach. For an addition: only if you also alter what is there. */
  reach: { files: { id: string; path: string; certainty: string; distance: number }[]; routes: string[]; pages: string[] };
  tests: { id: string; path: string; reason: string }[];
  /** Changed files that no test was found for. */
  untested: string[];
  warnings: string[];
  risk: { level: 'low' | 'medium' | 'high' | 'unknown'; reasons: string[] };
  note: string;
}

const PLAN_NOTE = 'A prediction from links and names in the scanned code. It cannot judge whether the new logic is right, and it does not see reflection, configuration at run time or other repositories.';

// ===================================================================== understanding the words

const STOP = new Set('a an and any are as at be by can could do does each every for from has have how i if in into is it its let like make me my need new of on or our please should so some than that the their them then there this to us want we when which will with would you your able feature functionality code file function method class way allow'.split(' '));
const LEADING_VERB = /^\s*(?:please\s+)?(?:add|create|build|introduce|write|remove|delete|drop|rename|move|change|fix|update|improve|refactor|optimi[sz]e|modify|rewrite|simplify|edit|adjust|correct|retire|support|implement)\b/i;
const ACTIONS: [ChangeKind, RegExp][] = [
  ['remove', /^\s*(?:please\s+)?(?:remove|delete|drop|retire)\b/i],
  ['signature', /^\s*(?:please\s+)?(?:rename|move)\b|\b(?:signature|parameter|argument|return type)s?\b/i],
  ['edit', /^\s*(?:please\s+)?(?:change|fix|update|improve|refactor|optimi[sz]e|modify|rewrite|simplify|edit|adjust|correct)\b/i],
];
/** Words for a kind of code, and the node types they stand for. */
const KIND_WORDS: { kind: string; types: string[]; words: RegExp }[] = [
  { kind: 'route', types: ['route'], words: /^(?:endpoint|route|api|webhook)$/ },
  { kind: 'page', types: ['page', 'view'], words: /^(?:page|screen)$/ },
  { kind: 'component', types: ['component'], words: /^(?:component|button|form|widget|dialog|modal)$/ },
  { kind: 'job', types: ['job', 'listener'], words: /^(?:job|cron|worker|scheduled?|queue)$/ },
  { kind: 'model', types: ['model', 'schema'], words: /^(?:model|entity|column|table)$/ },
  { kind: 'middleware', types: ['middleware'], words: /^(?:middleware|guard)$/ },
  { kind: 'service', types: ['service'], words: /^service$/ },
  { kind: 'hook', types: ['hook'], words: /^hook$/ },
];
/** Verbs and describing words say what is done, so they are not taken for the subject of a request. */
const NOT_A_SUBJECT = new Set('list get show fetch find search create update delete remove archive restore send export import cancel approve reject download upload print edit view sort filter mark share invite assign count track log validate check store save load notify email return daily nightly weekly hourly monthly all single one'.split(' '));

/** Words for a role in the program. They are in many file names, and never the subject. */
const STRUCTURE = new Set('service controller repository model route router api index main handler view page component store helper util hook middleware client server base common type schema config app module test spec job worker manager provider'.split(' '));

/** One form for "projects", "project" and "Projects". */
function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
  return w.length > 3 && /[^su]s$/.test(w) ? w.slice(0, -1) : w;
}
const stemsOf = (text: string): string[] => nameWords(text).map(stem);

interface Wish {
  change: ChangeKind;
  words: string[];
  /** The word for the new thing itself: "parser" in "a Rust parser for macros". */
  head?: string; 
  kind?: string;
  types: string[];
}

function understand(text: string): Wish {
  const change = ACTIONS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'add';
  const subject = text.replace(LEADING_VERB, ' ').replace(/\b(?:in|of|to|for|from) (?:the|this|our|my) (?:project|app|application|code|codebase|repo|repository)\b/gi, ' ');
  const words = [...new Set(stemsOf(subject))].filter((w) => w.length > 1 && !STOP.has(w));
  const named = KIND_WORDS.find((k) => words.some((w) => k.words.test(w)));
  const head = stemsOf(subject.split(/\b(?:to|for|that|which|with|in|of|on|from|when|so|by|into)\b/i)[0]).pop();
  return { change, head, words: words.filter((w) => !named?.words.test(w)), kind: named?.kind, types: named?.types ?? [] };
}

interface Match { n: GraphNode; score: number; words: string[] }

/** How well the words describe each piece of code. Rare words count for more than common ones. */
class Matcher {
  private readonly words = new Map<string, Map<string, number>>();
  private readonly seenIn = new Map<string, number>();

  constructor(private readonly ix: GraphIndex) {
    for (const n of ix.byId.values()) {
      if ((n.kind !== 'file' && n.kind !== 'symbol') || isTestCode(ownerOf(ix, n.id))) continue;
      const weights = new Map<string, number>();
      for (const [text, weight] of [[authorDoc(n), 1], [n.path, 1.2], [n.name, 3]] as [string | undefined, number][]) {
        for (const w of stemsOf(text ?? '')) weights.set(w, Math.max(weights.get(w) ?? 0, weight));
      }
      this.words.set(n.id, weights);
      for (const w of weights.keys()) this.seenIn.set(w, (this.seenIn.get(w) ?? 0) + 1);
    }
  }

  knows(word: string): boolean { return this.seenIn.has(word); }

  score(id: string, words: string[]): { score: number; words: string[] } {
    const weights = this.words.get(id), hits = words.filter((w) => weights?.has(w));
    const rarity = (w: string): number => Math.log(1 + this.words.size / (this.seenIn.get(w) ?? 1));
    return { score: (hits.reduce((sum, w) => sum + weights!.get(w)! * rarity(w), 0) * hits.length) / (words.length || 1), words: hits };
  }

  best(words: string[], types: string[], most: number): Match[] {
    const found: Match[] = [];
    for (const id of this.words.keys()) {
      const n = this.ix.byId.get(id)!, m = this.score(id, words);
      if (m.score > 0) found.push({ n, score: m.score * (types.includes(n.type) ? 1.5 : 1), words: m.words });
    }
    return found.sort((a, b) => b.score - a.score || (b.n.metrics.fanIn || 0) - (a.n.metrics.fanIn || 0) || a.n.id.localeCompare(b.n.id)).slice(0, most);
  }
}

const whyMatch = (m: Match): string => `mentions ${listed(m.words.map((w) => `"${w}"`))}`;
const toRef = (n: GraphNode, why: string): PlanRef => ({ id: n.id, name: n.name, path: n.path, why });

// ===================================================================== finding code to copy from

interface Example { title: string; why: string; steps: PlanRef[] }

/** Words of a request that name its subject, rather than what is done with it. */
const subjects = (words: string[]): string[] => words.filter((w) => !NOT_A_SUBJECT.has(w));
/** The words of a file name that say what it is about: "order" for routes-orders.js. */
const topicsOf = (path: string): string[] => stemsOf(baseOf(path).replace(/\..*$/, '')).filter((w) => !STRUCTURE.has(w));

/** Files of one folder with the same role in their names, such as routes-orders.js and routes-users.js. Two could be chance. */
function seriesAround(ix: GraphIndex, file: GraphNode | undefined): GraphNode[] {
  if (!file?.path || !topicsOf(file.path).length) return [];
  const roles = (n: GraphNode): string[] => stemsOf(baseOf(n.path!).replace(/\..*$/, '')).filter((w) => STRUCTURE.has(w)), folder = folderOf(file.path), own = roles(file);
  const alike = own.length ? [...ix.byId.values()].filter((n) => n.kind === 'file' && n.path && folderOf(n.path) === folder && !isTestCode(n) && topicsOf(n.path).length > 0 && own.every((w) => roles(n).includes(w))) : [];
  return alike.length >= 3 ? alike : [];
}

function exampleFlow(g: ArchitectureGraph, ix: GraphIndex, matcher: Matcher, words: string[]): Example | undefined {
  const rated = g.flows.backend.map((flow) => {
    const steps = flowPath(ix, flow).map((s) => toRef(s.n, s.layer)), scores = steps.map((s) => matcher.score(s.id, words).score);
    return { flow, steps, hit: Math.max(0, ...scores) + (scores[0] ?? 0), files: new Set(steps.map((s) => s.path)).size, topic: Math.max(0, ...steps.map((s) => matcher.score(s.id, subjects(words)).score)) };
  }).filter((x) => x.steps.length);
  // about something new, the request best copied is one with a file of its own that has siblings
  const known = rated.some((x) => x.topic > 0), series = new Map<string, boolean>();
  const inSeries = (x: { steps: PlanRef[] }): number => {
    const file = ownerOf(ix, x.steps[0].id)!;
    if (!series.has(file.id)) series.set(file.id, seriesAround(ix, file).length > 0);
    return known ? 0 : Number(series.get(file.id));
  };
  const best = rated.sort((a, b) => inSeries(b) - inSeries(a) || b.topic - a.topic || b.hit - a.hit || b.files - a.files || a.flow.title.localeCompare(b.flow.title))[0];
  return best && { title: best.flow.title, why: best.hit ? 'the closest existing request, judging by its names' : 'the existing request that passes through the most files', steps: best.steps };
}

/** Code of the wanted kind with what it uses inside the project. */
function exampleNode(ix: GraphIndex, matcher: Matcher, wish: Wish): Example | undefined {
  const called = (n: GraphNode): boolean => n.kind === 'file' && !!n.path && n.type !== 'style' && stemsOf(baseOf(n.path).replace(/\..*$/, '')).pop() === wish.kind;
  const rated = [...ix.byId.values()].filter((n) => (wish.types.includes(n.type) || called(n)) && (n.kind === 'file' || n.kind === 'symbol') && !isTestCode(ownerOf(ix, n.id)))
    .map((n) => ({ n, hit: matcher.score(n.id, wish.words).score, links: (ix.out.get(n.id) ?? []).length, series: called(n) && seriesAround(ix, n).length > 0 ? 1 : 0 }));
  const best = rated.sort((a, b) => b.series - a.series || b.hit - a.hit || b.links - a.links || a.n.id.localeCompare(b.n.id))[0];
  if (!best) return undefined;
  const used = [...insideOf(ix, best.n.id)].flatMap((id) => ix.out.get(id) ?? []).map((e) => ix.byId.get(e.target)!).filter((n) => n.kind !== 'external' && n.path !== best.n.path);
  const steps = [best.n, ...new Set(used)].slice(0, 7).map((n, i) => toRef(n, i ? `used by ${best.n.name}` : wish.kind!));
  return { title: best.n.name, why: best.hit ? `the closest existing ${wish.kind}, judging by its names` : `an existing ${wish.kind}`, steps };
}

/** Code that comes in a series: the files of a folder named "parsers", or functions called scanCommand, checkCommand… */
interface Family { word: string; home: string; members: GraphNode[]; folder: boolean }

function familyOf(ix: GraphIndex, head: string): Family | undefined {
  const groups = new Map<string, Family>();
  const add = (word: string, home: string, folder: boolean, n: GraphNode): void => {
    const key = `${home}\n${word}`, known = groups.get(key);
    if (known) known.members.push(n); else groups.set(key, { word, home, folder, members: [n] });
  };
  for (const n of ix.byId.values()) {
    const path = n.path ?? '', parent = ix.byId.get(n.parent ?? '');
    if (isTestCode(ownerOf(ix, n.id))) continue;
    if (n.kind === 'file' && ix.kids.has(n.id)) {
      const folder = path.slice(0, Math.max(0, path.lastIndexOf('/'))), word = stem(baseOf(folder));
      if (word === head) add(word, folder, true, n);
    } else if (n.kind === 'symbol' && parent?.kind === 'file' && n.type !== 'route') {
      const parts = stemsOf(n.name);
      if (parts.length > 1 && (parts[0] === head || parts[parts.length - 1] === head)) add(head, path, false, n);
    }
  }
  const found = [...groups.values()].filter((f) => f.members.length >= 3);
  return found.sort((a, b) => Number(b.folder) - Number(a.folder) || b.members.length - a.members.length || a.home.localeCompare(b.home))[0];
}

/** Files that have links with at least half of the family, in one direction, and with how many. */
function familyLinks(ix: GraphIndex, f: Family, side: 'out' | 'inc'): { file: GraphNode; count: number }[] {
  const own = new Set(f.members.map((m) => ownerOf(ix, m.id))), counts = new Map<GraphNode, Set<string>>();
  for (const m of f.members) for (const id of insideOf(ix, m.id)) for (const e of ix[side].get(id) ?? []) {
    const other = ownerOf(ix, side === 'out' ? e.target : e.source);
    if (other?.kind !== 'file' || isTestCode(other) || (own.has(other) && !f.folder)) continue;
    counts.set(other, (counts.get(other) ?? new Set()).add(m.id));
  }
  return [...counts.entries()].map(([file, members]) => ({ file, count: members.size })).filter((x) => x.count * 2 >= f.members.length).sort((a, b) => b.count - a.count);
}

/** A new member of a family: where it goes, who has to know about it, and what the others build on. */
function stepsInFamily(ix: GraphIndex, f: Family, words: string[]): PlanStep[] {
  const size = f.members.length, fresh = words.find((w) => w !== f.word && !NOT_A_SUBJECT.has(w));
  const same = fresh ? f.members.find((m) => stemsOf(m.name).includes(fresh)) : undefined;
  const steps: PlanStep[] = [];
  if (same) steps.push({ action: 'change', path: same.path!, id: same.id, why: `${same.name} is already about "${fresh}"`, certainty: 'inferred' });
  else if (f.folder) {
    const base = baseOf(f.members[0].path!), name = fresh ?? 'new', cased = f.members.filter((m) => /^[A-Z]/.test(m.name)).length > size / 2 ? name[0].toUpperCase() + name.slice(1) : name;
    steps.push({ action: 'create', path: `${f.home}/${cased}${base.slice(base.lastIndexOf('.'))}`, why: `Beside ${listed(f.members.map((m) => m.name))}`, certainty: 'suggested' });
  } else steps.push({ action: 'change', path: f.home, id: ownerOf(ix, f.members[0].id)!.id, why: `Add it here, like ${listed(f.members.map((m) => m.name))}`, certainty: 'inferred' });
  if (same) return steps;
  const taken = new Set(steps.map((s) => s.path));
  for (const { file, count } of familyLinks(ix, f, 'inc').slice(0, 2)) if (!taken.has(file.path!)) { taken.add(file.path!); steps.push({ action: 'change', path: file.path!, id: file.id, why: `Uses ${count} of the ${size} others, so it probably has to know the new one`, certainty: 'inferred' }); }
  for (const { file, count } of familyLinks(ix, f, 'out').slice(0, 3)) if (!taken.has(file.path!)) steps.push({ action: 'reuse', path: file.path!, id: file.id, why: `${count} of the ${size} others build on it`, certainty: 'inferred' });
  return steps;
}

function draftInFamily(ix: GraphIndex, f: Family, words: string[]): Draft {
  const steps = stepsInFamily(ix, f, words);
  const example = { title: `the ${f.members.length} ${pluralOf(f.word)} in ${f.home}`, why: 'code that comes in a series with the same name', steps: f.members.slice(0, 6).map((m) => toRef(m, f.word)) };
  return { steps, targets: steps.filter((s) => s.action === 'change').map((s) => toRef(ix.byId.get(s.id!)!, s.why)), example, warnings: [] };
}

// ===================================================================== steps for something new

const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The word that several files of the example have in their name, such as "project" in projectController.js. */
function subjectOf(paths: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const p of paths) for (const w of new Set(stemsOf(baseOf(p).replace(/\..*$/, '')))) if (!STRUCTURE.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const [word, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return count > 1 ? word : undefined;
}

/** The path with one subject in place of another, keeping case and plural: projects.js, projectService.js. */
function renamed(path: string, from: string, to: string): string | undefined {
  const base = baseOf(path), lower = base.toLowerCase();
  // "userS" in userService is no plural
  const old = [pluralOf(from), from].find((w) => lower.includes(w) && !/[a-z][A-Z]$/.test(base.slice(0, lower.indexOf(w) + w.length)));
  if (!old) return undefined;
  const at = lower.indexOf(old), word = old === from ? to : pluralOf(to);
  const cased = base[at] === lower[at] ? word : word[0].toUpperCase() + word.slice(1);
  return path.slice(0, path.length - base.length) + base.slice(0, at) + cased + base.slice(at + old.length);
}

interface Draft { steps: PlanStep[]; targets: PlanRef[]; example?: Example; warnings: string[] }

/** The files of the example in order, each once, with the functions that take part. */
function filesOfExample(ix: GraphIndex, example: Example): { file: GraphNode; names: string[]; handles: boolean }[] {
  const files = new Map<string, { file: GraphNode; names: string[]; handles: boolean }>();
  for (const s of example.steps) {
    const file = ownerOf(ix, s.id);
    if (!file?.path) continue;
    const entry = files.get(file.id) ?? { file, names: [], handles: false };
    files.set(file.id, entry);
    entry.handles ||= s.why === 'controller';
    if (s.id !== file.id && !entry.names.includes(s.name)) entry.names.push(s.name);
  }
  return [...files.values()];
}

function stepsLikeExample(ix: GraphIndex, example: Example, wish: Wish, unknown: string[]): PlanStep[] {
  const files = filesOfExample(ix, example), series = seriesAround(ix, files[0]?.file);
  const subject = subjectOf(files.map((f) => f.file.path!)) ?? (series.length ? topicsOf(files[0].file.path!)[0] : undefined);
  // a subject the project does not know yet gets files of its own, and so does one that a series of pages has no file for; a known one is extended
  const named = subjects(wish.words), own = wish.kind !== 'route' && series.length && !series.some((n) => topicsOf(n.path!).some((w) => named.includes(w))) ? named[0] : undefined;
  const fresh = subject && !wish.words.includes(subject) ? subjects(unknown)[0] ?? own : undefined;
  return files.map(({ file, names, handles }, i): PlanStep => {
    const path = file.path!, own = stemsOf(baseOf(path)), about = handles || (subject ? own.includes(subject) : wish.words.some((w) => !NOT_A_SUBJECT.has(w) && own.includes(w)));
    if (!about && i) return { action: 'reuse', path, id: file.id, why: names.length ? `Already there: ${listed(names)}` : 'Already there', certainty: 'inferred' };
    const path2 = fresh && renamed(path, subject!, fresh);
    if (path2) return { action: 'create', path: path2, why: `Follows ${path}`, certainty: 'suggested' };
    if (file.type === 'model' && i) return { action: 'check', path, id: file.id, why: 'Change it only if something new has to be stored', certainty: 'inferred' };
    const beside = wish.kind && wish.kind !== 'route' ? ', or in a new file beside it' : '';
    return { action: 'change', path, id: file.id, why: `Add the new part here${names.length ? `, like ${listed(names)}` : ''}${beside}`, certainty: 'inferred' };
  });
}

/** Whoever loads the first file of the example has to load its new sibling as well. */
function loaderSteps(ix: GraphIndex, example: Example, steps: PlanStep[]): PlanStep[] {
  const first = ownerOf(ix, example.steps[0].id);
  if (!first || steps[0]?.action !== 'create') return [];
  const loaders = (ix.inc.get(first.id) ?? []).map((e) => ownerOf(ix, e.source)).filter((f): f is GraphNode => !!f?.path && !isTestCode(f));
  return [...new Set(loaders)].map((f) => ({ action: 'change', path: f.path!, id: f.id, why: `Loads ${first.path}, so it has to load the new file too`, certainty: 'inferred' }));
}

function findExample(g: ArchitectureGraph, ix: GraphIndex, matcher: Matcher, wish: Wish): Example | undefined {
  if (wish.kind && wish.kind !== 'route') return exampleNode(ix, matcher, wish);
  // without a word for the kind of code, only an existing request about the same thing is a fair example
  const flow = exampleFlow(g, ix, matcher, wish.words);
  return wish.kind || (flow && stemsOf(flow.title).some((w) => wish.words.includes(w) && !NOT_A_SUBJECT.has(w))) ? flow : undefined;
}

function draftAddition(g: ArchitectureGraph, ix: GraphIndex, matcher: Matcher, wish: Wish, unknown: string[], given: GraphNode[]): Draft {
  // "a health panel" names a thing, "archive projects" something to do: only the second is like an existing request
  const family = given.length || wish.kind || !wish.head ? undefined : familyOf(ix, wish.head);
  if (family && !NOT_A_SUBJECT.has(wish.words[0])) return draftInFamily(ix, family, wish.words);
  const example = given.length && !wish.kind ? undefined : findExample(g, ix, matcher, { ...wish, words: [...wish.words, ...given.flatMap((n) => stemsOf(n.name))] });
  if (example) {
    const steps = stepsLikeExample(ix, example, wish, unknown);
    steps.push(...loaderSteps(ix, example, steps));
    return { steps, targets: steps.filter((s) => s.action === 'change').map((s) => toRef(ix.byId.get(s.id!)!, s.why)), example, warnings: [] };
  }
  if (family) return draftInFamily(ix, family, wish.words);
  const near = given.length ? given.map((n) => toRef(n, 'chosen by you')) : matcher.best(wish.words, [], 1).map((m) => toRef(m.n, whyMatch(m)));
  const warnings = wish.kind ? [`The project has no ${wish.kind} yet, so there is no example to follow.`] : [];
  if (!near.length) warnings.push('No word of the request matches a name, path or comment in the project.');
  return { steps: near.map((t) => ({ action: given.length ? 'change' : 'check', path: t.path ?? t.name, id: t.id, why: `${given.length ? 'Add the new part to' : 'Look here first. The closest existing code is'} ${t.name}, ${t.why}`, certainty: 'inferred' })), targets: near, warnings };
}

// ===================================================================== steps for a change to existing code

const USERS_SAY: Partial<Record<ChangeKind, string>> = { signature: 'Uses it the old way', remove: 'Uses what is going away' };

function draftChange(ix: GraphIndex, change: ChangeKind, targets: GraphNode[], impact: ImpactResult): Draft {
  const verb = change === 'remove' ? 'remove' : 'change';
  const steps = targets.map((n): PlanStep => ({ action: verb, path: n.path ?? n.name, id: n.id, why: n.kind === 'symbol' ? `${n.name} is here` : 'The code to change', certainty: 'confirmed' }));
  const own = new Set(steps.map((s) => s.path)), breaks = USERS_SAY[change], users = new Map<string, ImpactResult['affected']>();
  for (const a of impact.affected.filter((x) => x.distance === 1 && !own.has(x.path ?? x.name))) users.set(a.path ?? a.name, [...(users.get(a.path ?? a.name) ?? []), a]);
  for (const [path, uses] of users) {
    const first = uses.find((a) => a.certainty === 'confirmed') ?? uses[0], names = uses.filter((a) => a.kind === 'symbol').map((a) => a.name);
    steps.push({ action: breaks && first.certainty === 'confirmed' ? 'change' : 'check', path, id: first.id, why: `${breaks ?? 'Relies on it'}: ${names.length ? listed([...new Set(names)], 4) : first.via.evidence}`, certainty: first.certainty });
  }
  for (const f of impact.unresolvedImporters) steps.push({ action: 'check', path: f.path, id: f.id, why: 'Imports the file; how it uses it is unclear', certainty: 'inferred' });
  return { steps, targets: targets.map((n) => toRef(n, 'the code to change')), warnings: change === 'remove' ? leftovers(ix, targets) : [] };
}

/** Code that only the removed code uses. */
function leftovers(ix: GraphIndex, targets: GraphNode[]): string[] {
  const gone = new Set(targets.flatMap((t) => [...insideOf(ix, t.id)]));
  const used = new Set([...gone].flatMap((id) => ix.out.get(id) ?? []).map((e) => e.target).filter((id) => !gone.has(id)));
  const onlyHere = (id: string): boolean => (ix.inc.get(id) ?? []).every((e) => gone.has(e.source) || isTestCode(ownerOf(ix, e.source)));
  const lonely = [...used].map((id) => ix.byId.get(id)!).filter((n) => n.kind === 'symbol' && n.type !== 'method' && onlyHere(n.id));
  return lonely.length ? [`Nothing else was found that uses ${listed(lonely.map((n) => n.name), 5)}. Check whether to remove ${lonely.length === 1 ? 'it' : 'them'} too.`] : [];
}

// ===================================================================== a new dependency

/** The way from one file to another along links, if there is one. */
function wayBetween(ix: GraphIndex, from: string, to: string): string[] | undefined {
  const cameBy = new Map<string, string | null>([[from, null]]);
  for (const at of cameBy.keys()) { // grows while it is walked: breadth first
    if (at === to) {
      const way: string[] = [];
      for (let id: string | null | undefined = at; id; id = cameBy.get(id)) way.unshift(id);
      return way;
    }
    for (const id of insideOf(ix, at)) for (const e of ix.out.get(id) ?? []) {
      const next = e.type === 'tests' ? undefined : ownerOf(ix, e.target);
      if (next?.kind === 'file' && !cameBy.has(next.id)) cameBy.set(next.id, at);
    }
  }
  return undefined;
}

/** Rule violations that the new links would add. */
function newViolations(g: ArchitectureGraph, links: [string, string][]): RuleViolation[] {
  const rules = g.rules?.definitions;
  if (!rules?.length) return [];
  const edges = links.map(([source, target], i): GraphEdge => ({ id: `planned:${i}`, source, target, type: 'imports', certainty: 'confirmed', confidence: 1, evidence: 'planned dependency', count: 1 }));
  const before = new Set(checkRules(g, rules, { limit: Infinity }).violations.map((v) => v.id));
  return checkRules({ ...g, edges: [...g.edges, ...edges] }, rules, { limit: Infinity }).violations.filter((v) => !before.has(v.id));
}

interface LinkCheck { cycle?: string[]; violations: RuleViolation[]; known: boolean }

function checkNewLinks(g: ArchitectureGraph, ix: GraphIndex, targets: GraphNode[], uses: GraphNode | undefined): LinkCheck {
  const to = uses && ownerOf(ix, uses.id);
  const from = [...new Set(targets.map((t) => ownerOf(ix, t.id)))].filter((f): f is GraphNode => f?.kind === 'file' && f !== to);
  if (!to || !from.length) return { violations: [], known: false };
  const known = from.every((f) => [...insideOf(ix, f.id)].some((id) => (ix.out.get(id) ?? []).some((e) => ownerOf(ix, e.target) === to)));
  const back = known || to.kind !== 'file' ? undefined : from.map((f) => wayBetween(ix, to.id, f.id)).find(Boolean);
  return { known, cycle: back && [back[back.length - 1], ...back].map((id) => ix.byId.get(id)?.path ?? id), violations: known ? [] : newViolations(g, from.map((f) => [f.id, to.id])) };
}

function linkWarnings(check: LinkCheck): string[] {
  const list = check.known ? ['It already depends on that code, so the dependency itself is nothing new.'] : [];
  if (check.cycle) list.push(`This would make files depend on each other in a circle: ${check.cycle.join(' → ')}.`);
  const byRule = new Map<string, RuleViolation[]>();
  for (const v of check.violations) byRule.set(v.rule, [...(byRule.get(v.rule) ?? []), v]);
  for (const [rule, found] of byRule) {
    const more = found.length > 1 ? `, and ${counted(found.length - 1, 'more place')}` : '';
    list.push(`This would break the rule "${rule}": ${found[0].message}${more}.${found[0].reason ? ` The rule is there because: ${found[0].reason}` : ''}`);
  }
  return list;
}

// ===================================================================== risk and outcome

interface Facts { change: ChangeKind; impact: ImpactResult; targets: GraphNode[]; untested: string[]; links: LinkCheck; draft: Draft }

const reachable = (S: ImpactResult['summary']): string[] => [S.files ? counted(S.files, 'other file') : '', S.routes ? counted(S.routes, 'route') : '', S.pages ? counted(S.pages, 'page') : ''].filter(Boolean);

/** Adds up facts that make a change harder. Every fact that counts is named. */
function riskOf(ix: GraphIndex, f: Facts): PlanResult['risk'] {
  if (!f.draft.steps.length) return { level: 'unknown', reasons: ['No code was found that the change would touch.'] };
  const S = f.impact.summary, adding = f.change === 'add' || f.change === 'connect', ends = S.routes + S.pages;
  const tangled = f.targets.filter((n) => n.metrics.complexity > 15).sort((a, b) => b.metrics.complexity - a.metrics.complexity)[0];
  const facts: [boolean, number, string][] = [
    [f.links.violations.some((v) => v.severity === 'error'), 5, 'It breaks an architecture rule of the project.'],
    [!!f.links.cycle, 3, 'It creates a circle of files that depend on each other.'],
    [adding && !f.links.cycle && !f.links.violations.length, 0, 'Existing code keeps working as long as you only add to it.'],
    [!adding && !S.files, 0, 'No other file was found that depends on it.'],
    [!adding && S.files > 0, S.directFiles > 5 ? 3 : 1, `${counted(S.files, 'other file')} can notice the change, ${S.directFiles} directly.`],
    [!adding && f.change !== 'edit' && S.directFiles > 0, 2, 'Code that uses it has to change at the same time.'],
    [!adding && ends > 0, ends > 5 ? 2 : 1, `It can reach ${listed(reachable({ ...S, files: 0 }))}.`],
    [f.untested.length > 0, adding ? 1 : 2, `No test was found for ${listed(f.untested)}.`],
    [!!tangled, 1, tangled ? `${tangled.name} ${tangled.kind === 'file' ? 'holds a function with' : 'has'} ${tangled.metrics.complexity} separate paths through its code.` : ''],
    [f.targets.some((n) => !!ownerOf(ix, n.id)?.tags?.includes('auth')), 2, 'It touches signing in or access checks.'],
  ];
  const held = facts.filter(([holds]) => holds), points = held.reduce((sum, [, weight]) => sum + weight, 0);
  return { level: points >= 5 ? 'high' : points >= 2 ? 'medium' : 'low', reasons: held.map(([, , reason]) => reason) };
}

function additionOutcome(f: Facts): string {
  const { steps, example } = f.draft;
  if (!steps.length) return 'Nothing in the project resembles this yet, so its effect cannot be predicted.';
  const created = steps.filter((s) => s.action === 'create').length, changed = steps.filter((s) => s.action === 'change').length;
  const work = [created ? counted(created, 'new file') : '', changed ? `changes to ${counted(changed, 'existing file')}` : ''].filter(Boolean);
  if (!work.length) return `There is no example to follow. Start from ${listed(f.targets.map((t) => t.name))}, the closest existing code.`;
  return `Expect ${work.join(' and ')}${example ? `, following the example of ${example.title}` : ''}.`;
}

function outcomeOf(f: Facts): string {
  if (f.change === 'add') return additionOutcome(f);
  if (!f.targets.length) return 'Nothing in the project matches the request, so its effect cannot be predicted.';
  if (f.change === 'connect') return f.links.cycle || f.links.violations.length ? 'The new dependency works against the structure of the project.' : 'The new dependency fits: it creates no circle and breaks no rule of the project.';
  const names = listed(f.targets.map((t) => t.name)), reached = reachable(f.impact.summary);
  if (!reached.length) return `Nothing else was found that depends on ${names}, so the effect should stay inside it.`;
  if (f.change === 'edit') return `Code that calls ${names} keeps working as written, but the new behaviour can reach ${listed(reached)}.`;
  const must = f.draft.steps.filter((s) => s.action === 'change' && !f.targets.some((t) => t.id === s.id)).length;
  return `${must ? `${counted(must, 'other file')} must change together with ${names}` : `No other file is certain to break, but some need a check`}. In all, it can reach ${listed(reached)}.`;
}

// ===================================================================== the plan

/** Predicts what a change leads to. */
export function planChange(g: ArchitectureGraph, request: PlanRequest): PlanResult {
  const ix = graphIndex(g), matcher = new Matcher(ix), wish = understand(request.text ?? '');
  const given = (request.targets ?? []).map((id) => ix.byId.get(id)).filter((n): n is GraphNode => !!n);
  const uses = request.uses ? ix.byId.get(request.uses) : undefined;
  const change = request.change ?? (uses ? 'connect' : given.length && !request.text ? 'edit' : wish.change);
  const unknown = wish.words.filter((w) => !matcher.knows(w)), matches = matcher.best(wish.words, wish.types, 6);
  const meant = given.length ? given : matches.slice(0, 1).map((m) => m.n);

  const impactOf = (nodes: GraphNode[]): ImpactResult => analyzeImpact(g, nodes.map((n) => n.id));
  const draft = change === 'add' ? draftAddition(g, ix, matcher, wish, unknown, given) : draftChange(ix, change, meant, impactOf(change === 'connect' ? [] : meant));
  const targets = draft.targets.map((t) => ix.byId.get(t.id)!), impact = impactOf(targets), links = checkNewLinks(g, ix, targets, uses);
  const files = [...new Set(targets.map((n) => ownerOf(ix, n.id)!))];
  const untested = files.filter((f) => f.kind === 'file' && f.metrics.functions > 0 && !isTestCode(f) && !isCovered(ix, f.id) && !testsReaching(ix, f.id).tests.length).map((f) => f.path ?? f.name);
  if (uses) draft.steps.push({ action: 'reuse', path: uses.path ?? uses.name, id: uses.id, why: `What ${listed(targets.map((t) => t.name))} is going to use`, certainty: 'confirmed' });
  // what is only added to needs its own tests; what is altered needs those of everything it reaches
  const tests = change === 'add' || change === 'connect' ? impact.tests.filter((t) => files.some((f) => t.reason === `covers ${f.path}`)) : impact.tests;
  const facts: Facts = { change, impact, targets, untested, links, draft }, shown = new Set(targets.map((n) => n.id));
  return {
    change, outcome: outcomeOf(facts), understood: { words: wish.words, unknown, kind: wish.kind }, targets: draft.targets,
    related: matches.filter((m) => !shown.has(m.n.id)).map((m) => toRef(m.n, whyMatch(m))), example: draft.example, steps: draft.steps,
    reach: { files: impact.files.map(({ id, path, certainty, distance }) => ({ id, path, certainty, distance })), routes: impact.routes.map((r) => r.name), pages: impact.pages.map((p) => p.route ?? p.path) },
    tests: tests.map(({ id, path, reason }) => ({ id, path, reason })), untested,
    warnings: [...draft.warnings, ...linkWarnings(links)], risk: riskOf(ix, facts), note: PLAN_NOTE,
  };
}
