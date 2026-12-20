/**
 * Minimal ignore-pattern matcher (gitignore-like subset).
 *  - "node_modules"       matches any path segment with that name
 *  - "*.min.js"           glob matched against the basename and the full path
 *  - "src/legacy/**"      anchored-ish path glob
 *  - "/build"             anchored to the root
 * Negation ("!pattern") is intentionally not supported (safer default: ignored stays ignored).
 */
export const DEFAULT_IGNORES = [
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit',
  '.turbo', '.cache', '.parcel-cache', 'coverage', '.nyc_output', 'vendor', '__pycache__', '.venv', 'venv',
  '.tox', '.mypy_cache', '.pytest_cache', 'target', 'bin', 'obj', '.idea', '.vscode', '.dart_tool', '.gradle',
  'Pods', '.terraform', 'repora-output', '.repora-history', 'universe-output', '.universe-history', 'bower_components', 'jspm_packages',
  '*.min.js', '*.min.css', '*.map', '*.bundle.js', '*.chunk.js', 'package-lock.json', 'yarn.lock',
  'pnpm-lock.yaml', 'composer.lock', 'Gemfile.lock', 'poetry.lock', 'Cargo.lock', 'go.sum', '*.pyc',
  'storage/framework', 'storage/logs', 'public/build', 'public/hot',
];

interface Compiled {
  segment?: string;
  regex?: RegExp;
  anchored: boolean;
}

function globToRegex(glob: string): string {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if ('.+^${}()|[]\\'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return re;
}

export class IgnoreMatcher {
  private rules: Compiled[] = [];

  constructor(patterns: string[] = []) {
    for (const p of patterns) this.add(p);
  }

  add(raw: string): void {
    let p = raw.trim();
    if (!p || p.startsWith('#') || p.startsWith('!')) return;
    p = p.replace(/\\/g, '/');
    const anchored = p.startsWith('/');
    if (anchored) p = p.slice(1);
    if (p.endsWith('/')) p = p.slice(0, -1);
    if (!p) return;
    const hasGlob = /[*?]/.test(p);
    if (!hasGlob && !p.includes('/')) {
      this.rules.push({ segment: p, anchored });
      return;
    }
    const body = globToRegex(p);
    const regex = anchored || p.includes('/')
      ? new RegExp(`^${body}(/.*)?$`)
      : new RegExp(`(^|/)${body}(/.*)?$`);
    this.rules.push({ regex, anchored });
  }

  /** relPath must be posix and relative to the scan root. */
  ignores(relPath: string): boolean {
    if (!relPath) return false;
    const segs = relPath.split('/');
    for (const r of this.rules) {
      if (r.segment) {
        if (r.anchored ? segs[0] === r.segment : segs.includes(r.segment)) return true;
      } else if (r.regex && r.regex.test(relPath)) return true;
    }
    return false;
  }
}

export function parseGitignore(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
}
