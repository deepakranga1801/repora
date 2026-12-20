import fs from 'node:fs';
import path from 'node:path';
import { parseRules, RULES_FILE, type ArchitectureRule } from '../graph/rules.js';
import { assertWithin } from '../utils/paths.js';

const MAX_BYTES = 1024 * 1024;

/** Reads a JSON file. Errors never quote its content, which may not be what the caller thinks it is. */
export function readJsonFile(file: string): unknown {
  const name = path.basename(file);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const { size } = fs.statSync(file);
  if (size > MAX_BYTES) throw new Error(`${name} is larger than ${MAX_BYTES} bytes`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
}

export function readRules(file: string): ArchitectureRule[] {
  const content = readJsonFile(file);
  try {
    return parseRules(content);
  } catch (e) {
    throw new Error(`${path.basename(file)}: ${(e as Error).message}`);
  }
}

/** The rules in the project's root folder, or undefined when it has none. */
export function readProjectRules(root: string): ArchitectureRule[] | undefined {
  const file = path.join(root, RULES_FILE);
  if (!fs.existsSync(file)) return undefined;
  return readRules(assertWithin(root, file, 'rules file'));
}
