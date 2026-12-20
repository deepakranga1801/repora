/**
 * Secret protection. RepoTopology never stores secret values: env files only contribute
 * key names, hardcoded-secret findings only carry a location, and every string that ends up in a
 * generated artifact passes through `deepRedact` as a final safety net.
 */
const VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:sk|pk|rk|whsec)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
];

// user:password@ inside URLs
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

export const SECRET_NAME = /(pass(?:word|wd|phrase)?|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key|credential|signing[_-]?key|encryption[_-]?key|dsn)/i;

export function redactString(s: string): string {
  if (!s || s.length < 8) return s;
  let out = s;
  for (const re of VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[REDACTED]');
  }
  out = out.replace(URL_CREDENTIALS, '$1[REDACTED]@');
  return out;
}

export function containsSecretPattern(s: string): boolean {
  for (const re of VALUE_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(s)) return true;
  }
  URL_CREDENTIALS.lastIndex = 0;
  return URL_CREDENTIALS.test(s);
}

export function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let e = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    e -= p * Math.log2(p);
  }
  return e;
}

/** Heuristic: does a literal assigned to a secret-looking name look like a real credential? */
export function looksLikeSecretValue(v: string): boolean {
  if (v.length < 8 || /\s/.test(v)) return false;
  if (/^(?:\$\{|process\.env|os\.environ|env\(|getenv|<|%|\{\{)/i.test(v)) return false;
  if (/^(?:changeme|password|secret|example|your[-_]|xxx+|\*+|test|dummy|placeholder|todo)/i.test(v)) return false;
  if (containsSecretPattern(v)) return true;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(v)).length;
  return v.length >= 12 && classes >= 2 && shannonEntropy(v) >= 3.2;
}

const SKIP_KEYS = new Set(['hash', 'id', 'source', 'target', 'parentId', 'fp']);

/** Recursively redacts every string in a JSON-like value (returns a new value). */
export function deepRedact<T>(value: T, depth = 0): T {
  if (depth > 64) return value;
  if (typeof value === 'string') return redactString(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => deepRedact(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SKIP_KEYS.has(k) && typeof v === 'string' ? v : deepRedact(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Removes query strings, fragments and credentials from URLs before they are stored. */
export function sanitizeUrl(u: string): string {
  let s = u.replace(URL_CREDENTIALS, '$1');
  s = s.split('#')[0].split('?')[0];
  return redactString(s);
}
