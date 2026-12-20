/** Route path normalisation and URL→route matching used for cross-system (frontend→backend) edges. */

export function routeSegments(p: string): string[] {
  return p.split('?')[0].split('/').filter(Boolean).map((s) => {
    if (/^(:\w+\*?|\{[^}]+\}|<[^>]+>|\*|\[\.{0,3}\w+\]|\$\w+)$/.test(s)) return s.endsWith('*') || s === '*' || s.startsWith('[...') ? '**' : ':';
    return s.toLowerCase();
  });
}

export interface RouteLike {
  method: string;
  path: string;
}

/** Score how well a called URL matches a declared route (0 = no match). */
export function matchScore(callUrl: string, callMethod: string, route: RouteLike): number {
  const rm = route.method.toUpperCase();
  const cm = callMethod.toUpperCase();
  if (rm !== 'ANY' && rm !== 'ALL' && cm !== 'ANY' && rm !== cm) return 0;
  const a = routeSegments(callUrl);
  const b = routeSegments(route.path);
  let score = 1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (y === '**') return score + 1;
    if (x === undefined || y === undefined) return 0;
    if (y === ':') { score += x === ':' ? 2 : 1; continue; }
    if (x === ':') { score += 0.5; continue; }
    if (x !== y) return 0;
    score += 3;
  }
  if (rm === cm) score += 1;
  return score;
}

export function joinRoute(...parts: string[]): string {
  const s = '/' + parts.filter(Boolean).join('/');
  const n = s.replace(/\/+/g, '/');
  return n.length > 1 ? n.replace(/\/$/, '') : n;
}
