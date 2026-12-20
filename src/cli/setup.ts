/* "repora setup": adds this project's MCP server to the settings of AI tools, and leaves everything else in them alone. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SecurityError } from '../utils/paths.js';
import { print, text, UsageError, type Command, type Parsed } from './common.js';

interface Entry { command: string; args: string[] }
interface Tool {
  name: string;
  /** Settings file inside the project. */
  project: string;
  /** Settings file inside the user's home folder, if the tool has one that may be edited. */
  global?: string;
  /** The object in the file that lists the servers; unset for TOML. */
  key?: string;
  /** Signs that the tool is in use, inside the project or the home folder. */
  signs: string[];
  after: string;
}

const SERVER = 'repora';
const TOOLS = new Map<string, Tool>([
  ['claude', { name: 'Claude Code', project: '.mcp.json', key: 'mcpServers', signs: ['.claude', '.mcp.json'], after: 'Start Claude Code in the project and approve the server when it asks.' }],
  ['cursor', { name: 'Cursor', project: '.cursor/mcp.json', global: '.cursor/mcp.json', key: 'mcpServers', signs: ['.cursor'], after: 'Turn the server on under Cursor Settings, MCP.' }],
  ['vscode', { name: 'VS Code', project: '.vscode/mcp.json', key: 'servers', signs: ['.vscode'], after: 'Open the file in VS Code and choose Start above the entry.' }],
  ['gemini', { name: 'Gemini CLI', project: '.gemini/settings.json', global: '.gemini/settings.json', key: 'mcpServers', signs: ['.gemini'], after: 'Restart Gemini CLI.' }],
  ['codex', { name: 'Codex', project: '.codex/config.toml', global: '.codex/config.toml', signs: ['.codex'], after: 'Restart Codex. It reads project settings only in folders you trust.' }],
]);

export function serverEntry(project: string): Entry {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');
  return { command: 'node', args: [cli, 'mcp', '--allow-root', project, '--output-dir', path.join(project, 'repora-output')] };
}

// ---------------------------------------------------------------- editing settings files

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The settings with the entry set, or without it if there is none. Returns undefined when nothing changes. */
export function editJson(before: string | undefined, key: string, entry: Entry | undefined): string | undefined {
  const bare = (before ?? '').replace(/^\uFEFF/, '');
  let settings: unknown;
  try { settings = bare.trim() ? JSON.parse(bare) : {}; } catch { throw new Error('it is not plain JSON (it may have comments), so it was left alone'); }
  if (!isObject(settings) || (settings[key] !== undefined && !isObject(settings[key]))) throw new Error(`"${key}" in it is not what was expected, so it was left alone`);
  const servers = (settings[key] ?? {}) as Record<string, unknown>;
  if (JSON.stringify(servers[SERVER]) === JSON.stringify(entry)) return undefined;
  if (entry) servers[SERVER] = entry; else delete servers[SERVER];
  settings[key] = servers;
  const indent = /^([ \t]+)\S/m.exec(bare)?.[1] ?? '  ';
  return JSON.stringify(settings, null, indent) + '\n';
}

const tomlText = (s: string): string => JSON.stringify(s); // a JSON string is also a TOML basic string
/** Same for TOML: the table is replaced, and every other line stays as it is. */
export function editToml(before: string | undefined, entry: Entry | undefined): string | undefined {
  const lines = (before ?? '').split('\n'), kept: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (/^\s*\[/.test(line)) inside = /^\s*\[\s*mcp_servers\s*\.\s*"?repora"?\s*[.\]]/.test(line);
    if (!inside) kept.push(line);
  }
  const rest = kept.join('\n').trimEnd();
  const table = entry && `[mcp_servers.${SERVER}]\ncommand = ${tomlText(entry.command)}\nargs = [${entry.args.map(tomlText).join(', ')}]`;
  const after = [rest, table].filter(Boolean).join('\n\n') + '\n';
  return after.trim() === (before ?? '').replace(/\r/g, '').trim() ? undefined : after;
}

/** Replaces the file in one step, so that a crash cannot leave half of it. */
function replaceFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(part, content, { encoding: 'utf8', mode: fs.existsSync(file) ? fs.statSync(file).mode : 0o600 });
  fs.renameSync(part, file);
}

/** Takes away a settings file that held nothing but the entry, and its folder if that is empty then. */
function dropFile(file: string, base: string): void {
  fs.rmSync(file);
  const dir = path.dirname(file);
  if (dir !== base && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

// ---------------------------------------------------------------- the command

interface Request { base: string; entry: Entry | undefined; global: boolean; dryRun: boolean }

function setUp(id: string, tool: Tool, { base, entry, global, dryRun }: Request): boolean {
  const rel = global ? tool.global : tool.project;
  if (!rel) {
    const { command, args } = entry ?? { command: '', args: [] };
    const hint = id === 'claude' ? `run this instead:\n    ${entry ? `claude mcp add --scope user ${SERVER} -- ${[command, ...args].map((a) => `"${a}"`).join(' ')}` : `claude mcp remove --scope user ${SERVER}`}` : 'it can only be set up per project';
    print(`${tool.name}: ${hint}`);
    return true;
  }
  const file = path.join(base, rel);
  try {
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new SecurityError('it is a symbolic link, so it was left alone');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    if (before === undefined && !entry) { print(`${tool.name}: nothing to remove`); return true; }
    const after = tool.key ? editJson(before, tool.key, entry) : editToml(before, entry);
    if (after === undefined) { print(`${tool.name}: ${entry ? 'already set up' : 'nothing to remove'} (${file})`); return true; }
    const empty = !entry && (!after.trim() || !!tool.key && JSON.stringify(JSON.parse(after)) === JSON.stringify({ [tool.key]: {} }));
    if (!dryRun) { if (empty) dropFile(file, base); else replaceFile(file, after); }
    const did = entry ? (before === undefined ? 'created' : 'added to') : empty ? 'removed, as nothing else was in it:' : 'removed from';
    print(`${tool.name}: ${dryRun ? 'would be ' : ''}${did} ${file}${entry && !dryRun ? `\n    ${tool.after}` : ''}`);
    return true;
  } catch (e) {
    console.error(`${tool.name}: ${file}: ${(e as Error).message}`);
    return false;
  }
}

function toolsWanted(p: Parsed, places: string[]): [string, Tool][] {
  const unknown = p.pos.filter((id) => !TOOLS.has(id));
  if (unknown.length) throw new UsageError(`Unknown tool ${unknown.join(', ')}. Use: ${[...TOOLS.keys()].join(', ')}, or --print for any other tool`);
  const found = [...TOOLS].filter(([id, t]) => (p.pos.length ? p.pos.includes(id) : t.signs.some((s) => places.some((dir) => fs.existsSync(path.join(dir, s))))));
  if (!found.length) throw new UsageError(`No AI tool was found here. Name one: ${[...TOOLS.keys()].join(', ')}, or use --print for any other tool`);
  return found;
}

export const setupCommand: Command = (p) => {
  const project = path.resolve(text(p.flags.project) ?? '.');
  if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`--project is not a folder: ${project}`);
  const entry = serverEntry(project), global = !!p.flags.global, dryRun = !!p.flags['dry-run'];
  if (p.flags.print) { print(JSON.stringify({ mcpServers: { [SERVER]: entry } }, null, 2)); return 0; }
  const home = os.homedir();
  const request = { base: global ? home : project, entry: p.flags.remove ? undefined : entry, global, dryRun };
  const done = toolsWanted(p, [project, home]).map(([id, tool]) => setUp(id, tool, request));
  if (request.entry && !dryRun) print(`\nThe tools may read ${project} and nothing else. Undo with "repora setup --remove".${global ? '' : '\nThese files hold paths of this computer: leave them out of the repository if others work on it.'}`);
  return done.every(Boolean) ? 0 : 1;
};
