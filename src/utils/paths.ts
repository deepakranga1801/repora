import fs from 'node:fs';
import path from 'node:path';

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

export function toPosix(p: string): string {
  return p.split(path.sep).join('/').replace(/\\/g, '/');
}

export function realpathSafe(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function norm(p: string): string {
  const r = path.resolve(p);
  return CASE_INSENSITIVE ? r.toLowerCase() : r;
}

/** True when `target` is `base` or lives inside it (after resolution). */
export function isWithin(base: string, target: string): boolean {
  const rel = path.relative(norm(base), norm(target));
  // ".." or "../x" escapes; a name that merely starts with dots ("..-evil.json") does not
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

/** Throws a SecurityError when `target` escapes `base` (path traversal guard). */
export function assertWithin(base: string, target: string, what = 'path'): string {
  const resolved = path.resolve(base, target);
  if (!isWithin(base, resolved)) {
    throw new SecurityError(`${what} "${target}" resolves outside the allowed root "${base}"`);
  }
  // Also guard against symlinks that point outside the root.
  if (fs.existsSync(resolved)) {
    const real = realpathSafe(resolved);
    if (!isWithin(realpathSafe(base), real)) {
      throw new SecurityError(`${what} "${target}" is a link that points outside the allowed root`);
    }
  }
  return resolved;
}

/** Checks a target against a list of approved roots; returns the matching root. */
export function assertWithinAny(roots: string[], target: string, what = 'path'): string {
  const resolved = path.resolve(target);
  for (const r of roots) {
    if (isWithin(r, resolved)) {
      assertWithin(r, resolved, what);
      return r;
    }
  }
  throw new SecurityError(
    `${what} "${target}" is outside the approved roots (${roots.join(', ') || 'none configured'})`,
  );
}

export function relPosix(root: string, abs: string): string {
  return toPosix(path.relative(root, abs));
}

export function safeFileName(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'project';
}
