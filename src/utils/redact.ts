/**
 * Secret protection. Repora never stores secret values: env files only contribute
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
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]{0,30}:\/\/)([^/\s:@]{1,256}):([^/\s@]{1,512})@/gi;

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

// ---------------------------------------------------------------- whole source files

const REDACTED = '[REDACTED]';
/** A replacement that keeps the line breaks, so that line numbers stay true. */
const blank = (s: string): string => REDACTED + '\n'.repeat(s.split('\n').length - 1);

const STRONG_NAME = String.raw`pass(?:word|wd|phrase|code)|pwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|auth[_-]?key|signing[_-]?key|encryption[_-]?key|credential|connection[_-]?string|salt`;
const WEAK_NAME = String.raw`token|dsn|bearer|jwt|cookie|license[_-]?key`;
/** A text in quotes: three double or single ones, or one of either kind or a backtick. */
const LITERAL = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|${'`'}(?:\\[\s\S]|[^${'`'}\\])*${'`'}`;
/** What may stand between a name and its value: a closing quote or bracket, a type, and a sign or an opening bracket. */
const BETWEEN = String.raw`["'${'`'}]?\]?[ \t]{0,8}(?:\[\w{0,8}\][ \t]{0,8})?(?::[ \t]{0,8}[\w&<>\[\]|?.*' ]{1,40}(?==))?(?:=>|={1,3}|!={1,2}|:=|\?\?=?|:|,|\()\s{0,40}(?:[a-zA-Z@$&]{1,3}(?=["']))?`;
const named = (names: string): RegExp => new RegExp(String.raw`((?:${names})[\w$-]{0,60}${BETWEEN})(${LITERAL})`, 'gi');
const STRONG_VALUE = named(STRONG_NAME), WEAK_VALUE = named(WEAK_NAME);
const ANY_LITERAL = new RegExp(LITERAL, 'g');
/** Without quotes: in a comment, "# password: hunter2", or in a longer text. */
const UNQUOTED = new RegExp(String.raw`((?:${STRONG_NAME}|(?:api|private|access) key)[\w-]{0,20}[ \t]{0,4}[:=][ \t]{0,4})([^\s"'${'`'},;]{4,})`, 'gi');
const COMMENT_MARK = /\/\/|#|^\s*\*|\/\*|--/;
/** Laravel's rules for a form field, such as 'required|string|min:6'. */
const VALIDATION = /^(?:required|nullable|sometimes|string|confirmed)(?:\||$)/;
const TYPE_WORD = /^(?:string|str|text|varchar|bytes|boolean|bool|true|false|null|none|undefined|optional|any)\b/i;
const AUTH_HEADER = /\b(Bearer|Basic)([ \t]+)([A-Za-z0-9+/_.=-]{12,})/g;

const insideOfLiteral = (literal: string): [string, string] => { const q = /^("""|'''|["'`])/.exec(literal)![0]; return [q, literal.slice(q.length, -q.length)]; };
/** Words such as 'identifier' or 'access-token' after a name like "token" are kinds of things, not secrets. */
const isPlainWords = (v: string): boolean => /\s/.test(v) || /^[A-Za-z]{1,16}(?:[._:/-][A-Za-z]{1,16}){0,4}$/.test(v);
/** A long run of mixed letters and digits, as keys and hashes are. */
function looksRandom(v: string): boolean {
  if (!/^[A-Za-z0-9+/=_-]{24,}$/.test(v)) return false;
  if (/^[0-9a-f]+$/i.test(v)) return shannonEntropy(v) >= 3;
  // paths and names change between small, capital and digit only where a word starts; keys do so all the time
  const turns = v.match(/[a-z](?=[A-Z0-9])|[A-Z](?=[0-9])|[0-9](?=[A-Za-z])/g)?.length ?? 0;
  return /[A-Za-z]/.test(v) && /[0-9]/.test(v) && turns / v.length >= 0.2 && shannonEntropy(v) >= 3.5;
}

/**
 * Removes secrets from the text of a source file. In doubt it removes: a text beside a name like "password" goes even if it
 * may be a label. Every line keeps its number.
 */
export function redactCode(source: string): { text: string; removed: number } {
  let removed = 0, text = source;
  const gone = (s: string): string => { removed++; return blank(s); };
  for (const re of VALUE_PATTERNS) text = text.replace(re, gone);
  text = text.replace(URL_CREDENTIALS, (_, scheme) => `${scheme}${gone('')}@`);
  const literal = (whole: string, secret: (value: string) => boolean): string => {
    const [q, value] = insideOfLiteral(whole);
    return value.includes(REDACTED) || !secret(value) ? whole : q + gone(value) + q;
  };
  text = text.replace(STRONG_VALUE, (_, before, value) => before + literal(value, (v) => v.length >= 4 && !VALIDATION.test(v)));
  text = text.replace(WEAK_VALUE, (_, before, value) => before + literal(value, (v) => v.length >= 8 && !isPlainWords(v)));
  text = text.replace(ANY_LITERAL, (value) => literal(value, (v) => looksRandom(v)));
  text = text.replace(UNQUOTED, (whole, before: string, value: string, at: number, all: string) => {
    if (value.includes(REDACTED) || TYPE_WORD.test(value)) return whole;
    const line = all.slice(Math.max(all.lastIndexOf('\n', at) + 1, at - 400), at);
    return COMMENT_MARK.test(line) || (/^[^().]{8,}$/.test(value) && /[0-9]/.test(value) && /[a-z]/i.test(value)) ? before + gone(value) : whole;
  });
  text = text.replace(AUTH_HEADER, (_, kind, space, value) => kind + space + gone(value));
  return { text, removed };
}
