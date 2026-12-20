import crypto from 'node:crypto';

export function sha1(text: string | Buffer): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

export function shortHash(text: string, len = 10): string {
  return sha1(text).slice(0, len);
}

/** FNV-1a 32-bit, used for cheap duplicate-code fingerprints. */
export function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
