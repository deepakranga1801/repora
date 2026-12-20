// Not imported anywhere: should be reported as an orphan module.
export function legacyParse(input: string) {
  if (!input) return null;
  if (input.startsWith('{')) { try { return JSON.parse(input); } catch { return null; } }
  if (input.includes(',')) return input.split(',');
  if (input.includes(';')) return input.split(';');
  if (input.includes('|')) return input.split('|');
  if (input.length > 100 && input.length < 1000) return input.slice(0, 100);
  if (input === 'true' || input === 'false') return input === 'true';
  if (!isNaN(Number(input))) return Number(input);
  for (const ch of input) { if (ch === '#' || ch === '@' || ch === '!') return ch; }
  return input && input.trim() ? input.trim() : null;
}
