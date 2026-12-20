/**
 * C and C++ source as its syntax tree can read it. Nothing is expanded: text the grammar cannot take is blanked out,
 * which keeps every line and offset in place.
 */
export function readable(text: string): string {
  return conditionals(text
    .replace(/#\s*if(?:def\s+|\s+defined\s*\(?\s*)__cplusplus\)?[^\n]*\n(?:\s*extern\s*"C"\s*\{\s*|\s*\}[^\n]*\n\s*)#\s*endif/g, spaces)
    .replace(/\b[A-Z][A-Z0-9_]*_(?:API|EXPORT|EXPORTS|DECL|INLINE|NOEXCEPT|NODISCARD|CONSTEXPR|PUBLIC)\b(?!\s*\()/g, (m, at: number) => (/#\s*\w+[^\n]*$/.test(text.slice(Math.max(0, at - 80), at)) ? m : spaces(m)))
    .replace(/\b(class|struct)(\s+)([A-Z][A-Z0-9_]+(?:\([^)\n]*\))?)(?=\s+\w+\s*(?:final\s*)?[:{])/g, (_, keyword: string, gap: string, macro: string) => keyword + gap + spaces(macro)));
}

const spaces = (s: string): string => s.replace(/[^\r\n]/g, ' ');

/** One alternative of an `#if … #else … #endif`. */
interface Branch {
  from: number;
  to: number;
  /** Braces it opens minus braces it closes. */
  depth: number;
  /** Whether it closes a brace that was opened before it. */
  closes: boolean;
  /** Its last character of code. */
  last: string;
  /** `#if 0` */
  off: boolean;
}

const branch = (from: number, off = false): Branch => ({ from, to: from, depth: 0, closes: false, last: '', off });

/**
 * Takes out `#if`, `#else` and `#endif`, between which braces need not match. Alternatives that are whole statements or
 * declarations all stay, so that the code of every platform is analysed; of any others, only the first does.
 */
function conditionals(text: string): string {
  if (!/^[ \t]*#[ \t]*if/m.test(text)) return text;
  const lines = text.split('\n'), code = codeOnly(text).split('\n');
  const open: Branch[][] = [];
  for (let i = 0; i < lines.length; i++) {
    const directive = code[i].match(/^\s*#\s*(if|ifdef|ifndef|elif|elifdef|elifndef|else|endif)\b\s*(.*)/);
    if (!directive) {
      const current = open[open.length - 1]?.at(-1);
      if (current && !/^\s*#/.test(code[i])) count(current, code[i]);
      continue;
    }
    const from = i;
    while (/\\\s*$/.test(lines[i]) && i < lines.length - 1) i++;
    for (let k = from; k <= i; k++) lines[k] = spaces(lines[k]);
    const branches = open[open.length - 1];
    if (directive[1].startsWith('if')) { open.push([branch(i + 1, directive[1] === 'if' && /^0\s*$/.test(directive[2]))]); continue; }
    if (!branches) continue;
    branches[branches.length - 1].to = from;
    if (directive[1] !== 'endif') { branches.push(branch(i + 1)); continue; }
    open.pop();
    const kept = keep(branches, lines), around = open[open.length - 1]?.at(-1);
    if (around && kept) { around.closes ||= kept.closes && around.depth <= 0; around.depth += kept.depth; around.last = kept.last || around.last; }
  }
  return lines.join('\n');
}

/** Blanks the branches that cannot stay beside the first; returns the one whose braces count for the code around it. */
function keep(branches: Branch[], lines: string[]): Branch | undefined {
  const live = branches.filter((b) => !b.off);
  const whole = live.length === 1 || live.every((b) => b.depth === 0 && !b.closes && /^[;}:,]?$/.test(b.last));
  for (const b of branches) if (b.off || !whole && b !== live[0]) for (let k = b.from; k < b.to; k++) lines[k] = spaces(lines[k]);
  return live[0];
}

function count(b: Branch, line: string): void {
  for (const c of line) {
    if (c === '{') b.depth++;
    else if (c === '}' && --b.depth < 0) b.closes = true;
  }
  b.last = line.trimEnd().at(-1) ?? b.last;
}

/** The text with comments, strings and characters blanked out. */
function codeOnly(text: string): string {
  return text.replace(/\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/g, spaces);
}
