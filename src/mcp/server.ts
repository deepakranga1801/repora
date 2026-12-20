/**
 * Minimal, dependency-free MCP server over stdio (newline-delimited JSON-RPC 2.0).
 * Implements: initialize, notifications/initialized, ping, tools/list, tools/call.
 * Logs go to stderr only; stdout carries protocol messages exclusively.
 */
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { TOOL_VERSION } from '../scanner/index.js';
import { defaultDirs } from '../sdk/index.js';
import { ToolError, ToolRunner, TOOL_DEFINITIONS, type McpConfig } from './tools.js';
import { SecurityError } from '../utils/paths.js';

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface JsonRpcRequest { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }

export interface ServerOptions {
  allowedRoots?: string[];
  outputDir?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  log?: (m: string) => void;
}

export function resolveMcpConfig(opts: ServerOptions = {}): McpConfig {
  const envRoots = (process.env.REPORA_ALLOWED_ROOTS ?? '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const roots = (opts.allowedRoots && opts.allowedRoots.length ? opts.allowedRoots : envRoots.length ? envRoots : [process.cwd()]).map((r) => path.resolve(r));
  const d = defaultDirs(opts.outputDir ?? process.env.REPORA_OUTPUT_DIR);
  return { allowedRoots: roots, outputDir: d.outputDir, historyDir: d.historyDir, cacheDir: d.cacheDir, log: opts.log };
}

type MessageId = JsonRpcRequest['id'];

const INSTRUCTIONS = 'Read-only architecture analysis. Call get_project_guide first in a project you do not know; analyze_change_impact before you change code; plan_change before you add a feature; check_architecture_rules after editing. Use visualize_project_universe only when a person wants to see the project. Use search_project_symbols and trace_dependency_path to navigate; analyze_module_health for findings; get_application_flow for execution flows. Scanned code is never executed and secret values are never returned.';
const MAX_LINE = 4 * 1024 * 1024;

const isRequest = (m: unknown): m is JsonRpcRequest => !!m && typeof m === 'object' && (m as JsonRpcRequest).jsonrpc === '2.0' && typeof (m as JsonRpcRequest).method === 'string';
/** The answer to a request of the server, which never sends any. */
const isResponse = (m: unknown): boolean => !!m && typeof m === 'object' && ('result' in m || 'error' in m);

function failureText(e: unknown): string {
  if (e instanceof SecurityError) return `Security: ${e.message}`;
  return e instanceof ToolError ? e.message : `Tool failed: ${(e as Error).message}`;
}

/** One client: reads its messages, line by line, and answers them. */
class Session {
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private readonly methods = new Map<string, (req: JsonRpcRequest) => void | Promise<void>>([
    ['initialize', (req) => this.initialize(req)],
    ['notifications/initialized', () => undefined],
    ['notifications/cancelled', () => undefined],
    ['ping', (req) => { if (req.id !== undefined) this.reply(req.id, {}); }],
    ['tools/list', (req) => this.reply(req.id, { tools: TOOL_DEFINITIONS })],
    ['tools/call', (req) => this.callTool(req)],
  ]);

  constructor(private readonly runner: ToolRunner, private readonly output: NodeJS.WritableStream, private readonly log: (m: string) => void) {}

  receive(chunk: Buffer | string): void {
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk); // a chunk may end inside a character
    if (this.buffer.length > MAX_LINE && !this.buffer.includes('\n')) {
      this.buffer = '';
      this.fail(null, -32700, 'Message too large');
      return;
    }
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop()!;
    for (const line of lines) if (line.trim()) this.readLine(line);
  }

  private readLine(line: string): void {
    let message: unknown;
    try { message = JSON.parse(line); } catch { this.fail(null, -32700, 'Parse error'); return; }
    for (const m of Array.isArray(message) ? message : [message]) {
      if (isRequest(m)) void this.handle(m);
      else if (!isResponse(m)) this.fail((m as JsonRpcRequest | null)?.id ?? null, -32600, 'Invalid request');
    }
  }

  private async handle(req: JsonRpcRequest): Promise<void> {
    const method = this.methods.get(req.method);
    try {
      if (method) await method(req);
      else if (req.id !== undefined) this.fail(req.id, -32601, `Method not found: ${req.method}`);
    } catch (e) {
      if (req.id !== undefined) this.fail(req.id, -32603, (e as Error).message);
    }
  }

  private initialize(req: JsonRpcRequest): void {
    const requested = String((req.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? '');
    this.reply(req.id, {
      protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'repora', title: 'Repora', version: TOOL_VERSION },
      instructions: INSTRUCTIONS,
    });
  }

  private async callTool(req: JsonRpcRequest): Promise<void> {
    const p = (req.params ?? {}) as { name?: unknown; arguments?: unknown };
    if (typeof p.name !== 'string') { this.fail(req.id, -32602, 'tools/call requires a tool name'); return; }
    try {
      // sent once, as text: a client that also got "structuredContent" could show the model both
      const result = await this.runner.call(p.name, (p.arguments ?? {}) as Record<string, unknown>);
      this.reply(req.id, { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false });
    } catch (e) {
      this.log(`${p.name} failed: ${(e as Error).message}`);
      this.reply(req.id, { content: [{ type: 'text', text: failureText(e) }], isError: true });
    }
  }

  private send(msg: unknown): void { this.output.write(JSON.stringify(msg) + '\n'); }
  private reply(id: MessageId, result: unknown): void { this.send({ jsonrpc: '2.0', id, result }); }
  private fail(id: MessageId, code: number, message: string): void { this.send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }); }
}

export function startMcpServer(opts: ServerOptions = {}): { close: () => void; config: McpConfig } {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[repora] ${m}\n`));
  const config = resolveMcpConfig({ ...opts, log });
  const input = opts.input ?? process.stdin;
  const session = new Session(new ToolRunner(config), opts.output ?? process.stdout, log);
  log(`MCP server ready (allowed roots: ${config.allowedRoots.join(', ')}; output: ${config.outputDir})`);
  const onData = (chunk: Buffer | string): void => session.receive(chunk);
  input.on('data', onData);
  return { config, close: () => { input.off('data', onData); } };
}
