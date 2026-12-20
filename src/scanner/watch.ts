import fs from 'node:fs';
import path from 'node:path';
import { shortHash } from '../utils/hash.js';
import { realpathSafe } from '../utils/paths.js';
import { walkProject } from './discovery/walk.js';
import { scanProject, type ScanOptions } from './index.js';
import type { ArchitectureGraph } from '../graph/types.js';

/** Scan settings that the walk does not see in the files themselves. */
const SETTINGS = ['.gitignore', 'coverage/coverage-summary.json', 'coverage/lcov.info'];

/**
 * Stands for the state of everything a scan reads: names, sizes and times of the files. Two equal fingerprints mean that
 * a new scan would find nothing new. No file content is read, so this takes a fraction of the time of a scan.
 */
export function projectFingerprint(opts: ScanOptions): string {
  const root = realpathSafe(path.resolve(opts.projectPath));
  const settings = SETTINGS.map((rel) => { try { const st = fs.statSync(path.join(root, rel)); return `${st.size}:${st.mtimeMs}`; } catch { return ''; } });
  return shortHash([...settings, ...walkProject(root, opts).files.map((f) => `${f.rel}:${f.size}:${f.mtime}`)].join('\n'), 24);
}

export interface WatchOptions extends ScanOptions {
  /** Milliseconds between two looks at the files. Large projects are looked at less often. Default 1000. */
  interval?: number;
  onScan: (graph: ArchitectureGraph, earlier: ArchitectureGraph | undefined) => void | Promise<void>;
  onError?: (error: Error) => void;
}

/** At most this share of the time is spent on looking for changes. */
const LOOK_SHARE = 0.05;

/**
 * Scans the project now and after every change, once the files have been left alone for one interval. It compares the
 * files instead of listening for events, because events are missing on network drives, in containers and on some systems.
 */
export function watchProject({ interval = 1000, onScan, onError, ...scan }: WatchOptions): { close: () => void; ready: Promise<void> } {
  let timer: NodeJS.Timeout | undefined, closed = false, scanned = '', seen = '', earlier: ArchitectureGraph | undefined;
  const rescan = async (state: string): Promise<void> => {
    scanned = state; // a scan that fails is tried again after the next change, not over and over
    const graph = await scanProject({ ...scan, recordHistory: scan.recordHistory !== false && !earlier });
    if (closed) return;
    await onScan(graph, earlier);
    earlier = graph;
  };
  const look = async (): Promise<void> => {
    const started = performance.now();
    let took = 0;
    try {
      const state = projectFingerprint(scan), settled = state === seen;
      took = performance.now() - started;
      seen = state;
      if (state !== scanned && (settled || !scanned)) await rescan(state);
    } catch (e) { onError?.(e as Error); }
    if (!closed) timer = setTimeout(() => { void look(); }, Math.max(interval, took / LOOK_SHARE));
  };
  return { ready: look(), close: () => { closed = true; clearTimeout(timer); } };
}
