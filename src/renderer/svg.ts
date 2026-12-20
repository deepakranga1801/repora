import type { ArchitectureGraph, GraphNode } from '../graph/types.js';

/** XML-escapes text and attribute values. Control characters invalid in XML 1.0 are dropped. */
export function xmlEscape(s: unknown): string {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}
const color = (c: unknown, d = '#94a3b8') => (typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : d);
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export interface SvgOptions {
  /** 'domains' draws domains + modules; 'files' also draws files (capped). */
  detail?: 'domains' | 'files';
  maxModulesPerDomain?: number;
  maxFilesPerModule?: number;
}

const SUN_RADIUS = 46;
const px = (v: number): string => v.toFixed(1);
const colorOf = (d: GraphNode): string => color(d.meta?.color);
const domainRadius = (d: GraphNode): number => 18 + Math.min(16, Math.sqrt(d.metrics.files || 1) * 2.3);

interface Placed { x: number; y: number; r: number }
interface Box { x0: number; y0: number; x1: number; y1: number }

function childrenOf(g: ArchitectureGraph): Map<string, GraphNode[]> {
  const kids = new Map<string, GraphNode[]>();
  for (const n of g.nodes) if (n.parent) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  return kids;
}

/** Places the nodes and collects their SVG, in the order in which it is drawn. */
class Drawing {
  readonly orbits: string[] = [];
  readonly nodes: string[] = [];
  readonly edges: string[] = [];
  private readonly pos = new Map<string, Placed>();
  private readonly kids: Map<string, GraphNode[]>;
  private readonly withFiles: boolean;
  private readonly maxModules: number;
  private readonly maxFiles: number;

  constructor(private readonly g: ArchitectureGraph, opts: SvgOptions) {
    this.kids = childrenOf(g);
    this.withFiles = opts.detail === 'files';
    this.maxModules = opts.maxModulesPerDomain ?? 14;
    this.maxFiles = opts.maxFilesPerModule ?? 10;
  }

  draw(): void {
    const project = this.g.nodes.find((n) => n.kind === 'project')!;
    this.pos.set(project.id, { x: 0, y: 0, r: SUN_RADIUS });
    const layer = (d: GraphNode): number => (d.meta?.layer as number) ?? 3;
    this.drawDomains(this.childrenOf(project).filter((d) => d.kind === 'domain').sort((a, b) => layer(a) - layer(b) || b.metrics.files - a.metrics.files));
    this.drawEdges();
  }

  private childrenOf(n: GraphNode): GraphNode[] { return this.kids.get(n.id) ?? []; }

  /** Half the room that a domain and its modules need on the ring. */
  private extent(d: GraphNode): number {
    return domainRadius(d) + 34 + Math.min(this.childrenOf(d).length, this.maxModules) * 4 + (this.withFiles ? 40 : 0);
  }

  private drawDomains(domains: GraphNode[]): void {
    const extents = domains.map((d) => this.extent(d));
    const around = extents.reduce((a, e) => a + 2 * e + 30, 0);
    const ring = Math.max(SUN_RADIUS + 120 + Math.max(0, ...extents), around / (2 * Math.PI));
    this.orbits.push(`<circle cx="0" cy="0" r="${px(ring)}" class="orbit"/>`);
    let passed = 0;
    domains.forEach((d, i) => {
      this.drawDomain(d, -Math.PI / 2 + (2 * Math.PI * (passed + extents[i] + 15)) / around, ring);
      passed += 2 * extents[i] + 30;
    });
  }

  private drawDomain(d: GraphNode, angle: number, ring: number): void {
    const at = { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring, r: domainRadius(d) };
    this.pos.set(d.id, at);
    const modules = this.childrenOf(d).sort((x, y) => y.metrics.files - x.metrics.files).slice(0, this.maxModules);
    const orbit = at.r + 26 + modules.length * 2.2;
    const [x, y] = [px(at.x), px(at.y)];
    if (modules.length) this.orbits.push(`<circle cx="${x}" cy="${y}" r="${px(orbit)}" class="orbit minor"/>`);
    modules.forEach((m, j) => this.drawModule(m, at, orbit, angle + (2 * Math.PI * j) / modules.length, colorOf(d)));
    this.nodes.push(`<g class="planet"><circle cx="${x}" cy="${y}" r="${px(at.r * 2)}" fill="url(#halo)" opacity="0.5"/><circle cx="${x}" cy="${y}" r="${px(at.r)}" fill="${colorOf(d)}" stroke="#ffffff" stroke-opacity="0.35"/><title>${xmlEscape(`${d.name}: ${d.metrics.files} files, ${d.metrics.loc} LOC`)}</title><text x="${x}" y="${px(at.y + at.r + 16)}" class="label">${xmlEscape(d.name)}</text><text x="${x}" y="${px(at.y + at.r + 29)}" class="small">${d.metrics.files} files · ${d.metrics.loc} LOC</text></g>`);
  }

  private drawModule(m: GraphNode, center: Placed, orbit: number, angle: number, fill: string): void {
    const at = { x: center.x + Math.cos(angle) * orbit, y: center.y + Math.sin(angle) * orbit, r: 6 + Math.min(8, Math.sqrt(m.metrics.files || 1) * 1.8) };
    this.pos.set(m.id, at);
    if (this.withFiles) this.drawFiles(this.childrenOf(m).slice(0, this.maxFiles), at, angle, fill);
    this.nodes.push(`<g class="moon"><circle cx="${px(at.x)}" cy="${px(at.y)}" r="${px(at.r)}" fill="${fill}" fill-opacity="0.55" stroke="${fill}"/><title>${xmlEscape(`${m.name} — ${m.metrics.files} files`)}</title><text x="${px(at.x)}" y="${px(at.y + at.r + 10)}" class="small">${xmlEscape(trunc(m.name, 22))}</text></g>`);
  }

  private drawFiles(files: GraphNode[], module: Placed, angle: number, fill: string): void {
    files.forEach((f, k) => {
      const a = angle + (2 * Math.PI * k) / files.length;
      const at = { x: module.x + Math.cos(a) * (module.r + 12), y: module.y + Math.sin(a) * (module.r + 12), r: 3 };
      this.pos.set(f.id, at);
      this.nodes.push(`<circle cx="${px(at.x)}" cy="${px(at.y)}" r="3" fill="${fill}" opacity="0.8"><title>${xmlEscape(f.path)}</title></circle>`);
    });
  }

  private drawEdges(): void {
    const links = domainLinks(this.g);
    const max = Math.max(1, ...links.map((l) => l.count));
    for (const { from, to, count } of links.slice(0, 120)) {
      const a = this.pos.get(from), b = this.pos.get(to);
      if (!a || !b) continue;
      const mx = (a.x + b.x) / 2 * 0.55, my = (a.y + b.y) / 2 * 0.55;
      this.edges.push(`<path d="M${px(a.x)},${px(a.y)} Q${px(mx)},${px(my)} ${px(b.x)},${px(b.y)}" class="edge" stroke-width="${(0.8 + 3 * Math.sqrt(count / max)).toFixed(2)}"><title>${xmlEscape(`${from.slice(7)} → ${to.slice(7)}: ${count} relationships`)}</title></path>`);
    }
  }

  /** The area that holds all nodes and their labels, with room for the title above. */
  bounds(): Box {
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const p of this.pos.values()) {
      box.x0 = Math.min(box.x0, p.x - p.r - 60);
      box.y0 = Math.min(box.y0, p.y - p.r - 40);
      box.x1 = Math.max(box.x1, p.x + p.r + 60);
      box.y1 = Math.max(box.y1, p.y + p.r + 50);
    }
    const { x0, y0, x1, y1 } = Number.isFinite(box.x0) ? box : { x0: -200, y0: -200, x1: 200, y1: 200 };
    return { x0, y0: y0 - 60, x1, y1 };
  }
}

/** How often the domains use each other, strongest link first. */
function domainLinks(g: ArchitectureGraph): { from: string; to: string; count: number }[] {
  const domainOf = domainLookup(g);
  const links = new Map<string, { from: string; to: string; count: number }>();
  for (const e of g.edges) {
    const from = domainOf(e.source), to = domainOf(e.target);
    if (e.type === 'type-import' || e.type === 'tests' || !from || !to || from === to) continue;
    const link = links.get(`${from}|${to}`) ?? { from, to, count: 0 };
    link.count += e.count || 1;
    links.set(`${from}|${to}`, link);
  }
  return [...links.values()].sort((a, b) => b.count - a.count);
}

function domainLookup(g: ArchitectureGraph): (id: string) => string | undefined {
  const parent = new Map(g.nodes.map((n) => [n.id, n.parent]));
  const known = new Map<string, string | undefined>();
  return (id) => {
    if (known.has(id)) return known.get(id);
    let at: string | undefined = id;
    for (let i = 0; at && !at.startsWith('domain:') && i < 20; i++) at = parent.get(at);
    const domain = at?.startsWith('domain:') ? at : undefined;
    known.set(id, domain);
    return domain;
  };
}

/**
 * Static "universe" diagram (no scripts, no external references): project sun, domain planets on a ring,
 * modules (and optionally files) as moons, plus aggregated domain-to-domain relationships.
 */
export function generateSvg(g: ArchitectureGraph, opts: SvgOptions = {}): string {
  const d = new Drawing(g, opts);
  d.draw();
  const { x0, y0, x1, y1 } = d.bounds();
  const w = x1 - x0, hgt = y1 - y0;
  const title = `${g.project.name} — architecture universe`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0.toFixed(0)} ${y0.toFixed(0)} ${w.toFixed(0)} ${hgt.toFixed(0)}" width="${Math.round(w)}" height="${Math.round(hgt)}" font-family="Segoe UI, system-ui, sans-serif" role="img" aria-label="${xmlEscape(title)}">
<title>${xmlEscape(title)}</title>
<defs>
<radialGradient id="sun" cx="40%" cy="38%" r="70%"><stop offset="0%" stop-color="#fffbeb"/><stop offset="35%" stop-color="#fde68a"/><stop offset="75%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#b45309"/></radialGradient>
<radialGradient id="halo"><stop offset="0%" stop-color="#a78bfa" stop-opacity="0.5"/><stop offset="100%" stop-color="#a78bfa" stop-opacity="0"/></radialGradient>
<radialGradient id="corona"><stop offset="40%" stop-color="#fbbf24" stop-opacity="0.45"/><stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/></radialGradient>
<style>.label{fill:#e6ebff;font-size:13px;font-weight:600;text-anchor:middle}.small{fill:#8f9bc7;font-size:9.5px;text-anchor:middle}.orbit{fill:none;stroke:#94a3ff;stroke-opacity:.18;stroke-dasharray:3 7}.orbit.minor{stroke-opacity:.1}.edge{fill:none;stroke:#6d7dff;stroke-opacity:.35}.title{fill:#e6ebff;font-size:20px;font-weight:600}.sub{fill:#8f9bc7;font-size:12px}</style>
</defs>
<rect x="${x0.toFixed(0)}" y="${y0.toFixed(0)}" width="${w.toFixed(0)}" height="${hgt.toFixed(0)}" fill="#030612"/>
<text x="${(x0 + 24).toFixed(0)}" y="${(y0 + 34).toFixed(0)}" class="title">${xmlEscape(g.project.name)}</text>
<text x="${(x0 + 24).toFixed(0)}" y="${(y0 + 54).toFixed(0)}" class="sub">${xmlEscape(`${g.project.stack.join(' · ')} — ${g.project.totals.files} files · ${g.project.totals.loc} LOC · health ${g.health.score}/100 (${g.health.grade}) · scanned ${g.generatedAt}`)}</text>
${d.orbits.join('\n')}
${d.edges.join('\n')}
<circle cx="0" cy="0" r="${SUN_RADIUS * 2.4}" fill="url(#corona)"/>
<circle cx="0" cy="0" r="${SUN_RADIUS}" fill="url(#sun)"><title>${xmlEscape(g.project.name)}</title></circle>
<text x="0" y="${SUN_RADIUS + 20}" class="label">${xmlEscape(g.project.name)}</text>
${d.nodes.join('\n')}
</svg>
`;
}
