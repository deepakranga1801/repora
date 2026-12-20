/** Escapes text for Markdown table cells / inline prose. */
export function mdEsc(s: unknown): string {
  return String(s ?? '').replace(/[|\\`*_<>[\]]/g, (c) => '\\' + c).replace(/\r?\n/g, ' ');
}
