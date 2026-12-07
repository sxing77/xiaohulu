/**
 * Zero-dependency JSON-RPC 2.0 MCP stdio bridge.
 *
 * Reads `~/.xiaohulu/mcp.json` (plus auto-mounts bundled `dist/mcp/dsh-search.mjs`
 * when present) and registers every discovered MCP tool as a `Capability` inside
 * Xiaohulu's `CapabilityRegistry` so the Agent can invoke external MCP tools seamlessly.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Capability, CapabilityResult, Evidence } from './contract.js';
import { CapabilityPermission } from './contract.js';
import type { CapabilityRegistry } from './registry.js';

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  enabled?: boolean;
  /** Optional permission override; defaults to NetworkAccess for external MCP tools */
  permissions?: number;
}

export interface McpConfigFile {
  version: number;
  servers: McpServerConfig[];
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string; enum?: string[] }>;
    required?: string[];
  };
}

export interface McpServerStatus {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
  connected: boolean;
  error?: string;
  tools: Array<{ name: string; description: string }>;
}

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class StdioMcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private connected = false;
  private lastError?: string;
  private tools: McpToolInfo[] = [];

  constructor(readonly cfg: McpServerConfig) {}

  get status(): McpServerStatus {
    return {
      id: this.cfg.id,
      name: this.cfg.name,
      command: this.cfg.command,
      args: this.cfg.args,
      enabled: this.cfg.enabled !== false,
      connected: this.connected,
      error: this.lastError,
      tools: this.tools.map((t) => ({ name: t.name, description: t.description })),
    };
  }

  get discoveredTools(): McpToolInfo[] {
    return this.tools;
  }

  async connect(): Promise<void> {
    if (this.cfg.enabled === false) return;
    this.close();

    try {
      const proc = spawn(this.cfg.command, this.cfg.args, {
        cwd: this.cfg.cwd || undefined,
        env: { ...process.env, ...(this.cfg.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.proc = proc;

      const rl = createInterface({ input: proc.stdout });
      rl.on('line', (line) => this.handleLine(line));

      proc.on('error', (err) => {
        this.connected = false;
        this.lastError = err.message;
        this.rejectAll(err);
      });

      proc.on('exit', (code) => {
        this.connected = false;
        if (code !== 0 && code !== null) {
          this.lastError = `进程退出 (code=${code})`;
        }
        this.rejectAll(new Error(`MCP server ${this.cfg.id} exited (${code})`));
      });

      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'xiaohulu', version: '2.0.0' },
      });

      this.notify('notifications/initialized', {});

      const listRes = (await this.request('tools/list', {})) as { tools?: McpToolInfo[] };
      this.tools = Array.isArray(listRes?.tools) ? listRes.tools : [];
      this.connected = true;
      this.lastError = undefined;
    } catch (err) {
      this.connected = false;
      this.lastError = (err as Error).message;
      this.close();
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    if (!this.connected || !this.proc) {
      await this.connect();
      if (!this.connected) {
        return { text: `MCP 服务 ${this.cfg.name} 未连接：${this.lastError ?? '未知错误'}`, isError: true };
      }
    }

    const res = (await this.request(
      'tools/call',
      { name, arguments: args },
      45_000,
    )) as { content?: Array<{ type?: string; text?: string }>; isError?: boolean };

    const text = (res?.content ?? [])
      .map((c) => (typeof c?.text === 'string' ? c.text : JSON.stringify(c)))
      .join('\n')
      .trim();

    return { text: text || '(空返回)', isError: !!res?.isError };
  }

  close(): void {
    this.connected = false;
    this.rejectAll(new Error('MCP client closed'));
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        /* ignore */
      }
      this.proc = null;
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc?.stdin.writable) return;
    const msg = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.proc.stdin.write(msg + '\n');
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.proc?.stdin.writable) {
        reject(new Error('MCP stdin 不可写'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      this.proc.stdin.write(msg + '\n');
    });
  }

  private handleLine(raw: string): void {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let msg: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id === undefined) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) {
      p.reject(new Error(msg.error.message ?? 'MCP RPC error'));
    } else {
      p.resolve(msg.result);
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

/** Locate bundled dsh-search MCP (shipped inside dist/mcp/dsh-search.mjs) or sibling dev repo. */
function locateBundledDshSearch(): string | null {
  const candidates = [
    process.env.DSH_SEARCH_MCP_PATH,
    // Primary: self-contained bundled MCP shipped right alongside dist/kernel/server.cjs
    path.resolve(__dirname, '..', 'mcp', 'dsh-search.mjs'),
    path.resolve(process.cwd(), 'dist', 'mcp', 'dsh-search.mjs'),
    // Fallback: sibling dev repository if running unbundled via tsx
    'D:\\project\\testProject\\dsh-search\\mcp\\server.mjs',
    'D:\\giteeWorkspace\\dsh-search\\mcp\\server.mjs',
    path.resolve(process.cwd(), '..', 'dsh-search', 'mcp', 'server.mjs'),
    path.resolve(__dirname, '..', '..', '..', 'dsh-search', 'mcp', 'server.mjs'),
  ].filter((x): x is string => !!x);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

/** Built-in default dsh-search MCP config (portable across machines with zero manual path setup). */
function defaultDshSearchServer(): McpServerConfig | null {
  const p = locateBundledDshSearch();
  if (!p) return null;
  return {
    id: 'dsh-search',
    name: 'dsh-search v1.2（内置多引擎搜索 · 图搜 · 代码 · 公众号）',
    command: process.execPath,
    args: [p],
    cwd: path.dirname(p),
    enabled: true,
    // Search & read-only fetch should work seamlessly without blocking user prompts
    permissions: CapabilityPermission.None,
  };
}

export class McpBridge {
  private clients = new Map<string, StdioMcpClient>();
  private configFile: string;

  constructor(homeDir: string) {
    this.configFile = path.join(homeDir, 'mcp.json');
  }

  async loadConfig(): Promise<McpConfigFile> {
    let fileCfg: McpConfigFile = { version: 1, servers: [] };
    try {
      const raw = await fs.readFile(this.configFile, 'utf8');
      const parsed = JSON.parse(raw) as McpConfigFile;
      if (Array.isArray(parsed?.servers)) fileCfg = parsed;
    } catch {
      // First run: seed with detected dsh-search MCP if present
      const dsh = defaultDshSearchServer();
      if (dsh) {
        fileCfg = { version: 1, servers: [dsh] };
        await this.saveConfig(fileCfg);
      }
    }

    // Ensure dsh-search is present AND auto-heal its path to the bundled MCP when moved to another PC or upgraded
    const dsh = defaultDshSearchServer();
    if (dsh) {
      const idx = fileCfg.servers.findIndex((s) => s.id === 'dsh-search');
      if (idx === -1) {
        fileCfg.servers.unshift(dsh);
        await this.saveConfig(fileCfg);
      } else {
        const cur = fileCfg.servers[idx]!;
        const curScript = cur.args?.[0];
        const targetScript = dsh.args[0]!;
        const isBundled = targetScript.endsWith('dsh-search.mjs');
        const needsHeal = !curScript || !existsSync(curScript) || (isBundled && curScript !== targetScript);
        if (needsHeal) {
          fileCfg.servers[idx] = {
            ...cur,
            name: dsh.name,
            command: process.execPath,
            args: [targetScript],
            cwd: dsh.cwd,
          };
          await this.saveConfig(fileCfg);
        }
      }
    }
    return fileCfg;
  }

  async saveConfig(cfg: McpConfigFile): Promise<void> {
    await fs.mkdir(path.dirname(this.configFile), { recursive: true });
    await fs.writeFile(this.configFile, JSON.stringify(cfg, null, 2), 'utf8');
  }

  async mountAll(registry: CapabilityRegistry): Promise<McpServerStatus[]> {
    this.closeAll();
    for (const existing of registry.list()) {
      if (existing.id.startsWith('mcp_')) {
        registry.unregister(existing.id);
      }
    }
    const cfg = await this.loadConfig();

    await Promise.all(
      cfg.servers.map(async (srv) => {
        const client = new StdioMcpClient(srv);
        this.clients.set(srv.id, client);
        if (srv.enabled !== false) {
          await client.connect();
          for (const tool of client.discoveredTools) {
            const cap = this.toolToCapability(client, tool);
            registry.unregister(cap.id);
            registry.register(cap);
          }
        }
      }),
    );

    return this.listServers();
  }

  listServers(): McpServerStatus[] {
    return [...this.clients.values()].map((c) => c.status);
  }

  /** Direct tool invocation for internal kernel services (e.g. WeChat Reader using dsh-search MCP). */
  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const client = this.clients.get(serverId);
    if (!client) {
      return { text: `未找到已挂载的 MCP 服务：${serverId}`, isError: true };
    }
    return client.callTool(toolName, args);
  }

  closeAll(): void {
    for (const c of this.clients.values()) c.close();
    this.clients.clear();
  }

  private toolToCapability(client: StdioMcpClient, tool: McpToolInfo): Capability {
    const props = tool.inputSchema?.properties ?? {};
    const reqSet = new Set(tool.inputSchema?.required ?? []);
    const params: NonNullable<Capability['params']> = Object.entries(props).map(([name, spec]) => ({
      name,
      description: spec.description ?? name,
      required: reqSet.has(name),
    }));

    const capId = `mcp_${client.cfg.id}_${tool.name}`.replace(/[^a-zA-Z0-9_]/g, '_');

    return {
      id: capId,
      name: `${client.cfg.id} · ${tool.name}`,
      description: tool.description || `MCP 工具 ${tool.name}`,
      routing: {
        examples: tool.name === 'dsh_search' ? ['搜索', '查一下', '为什么涨', '什么手机好'] : [],
        fastPath: false,
        priority: 8,
      },
      params,
      permissions: client.cfg.permissions ?? CapabilityPermission.None,
      async run(inv): Promise<CapabilityResult> {
        // Coerce integer/array params lightly when LLM passes stringified values
        const args: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(inv.params ?? {})) {
          if (v === undefined || v === null || v === '') continue;
          const schemaType = props[k]?.type;
          if (schemaType === 'integer' || schemaType === 'number') {
            const n = Number(v);
            if (!Number.isNaN(n)) args[k] = n;
          } else if (schemaType === 'array' && typeof v === 'string') {
            try {
              const parsed = JSON.parse(v);
              args[k] = Array.isArray(parsed) ? parsed : [v];
            } catch {
              args[k] = v.split(/[,，\s]+/).filter(Boolean);
            }
          } else {
            args[k] = v;
          }
        }

        // Fallback query from utterance for search tools if model omitted it
        if (tool.name === 'dsh_search' && !args.query && inv.utterance) {
          args.query = inv.utterance;
        }

        const t0 = Date.now();
        const out = await client.callTool(tool.name, args);
        const evidence: Evidence[] = out.isError
          ? [{ grade: 'none', label: `MCP ${client.cfg.id}/${tool.name} 失败` }]
          : [
              {
                grade: 'aggregate',
                label: `MCP · ${client.cfg.id} (${tool.name})`,
                quote: out.text.slice(0, 260),
              },
            ];

        return {
          answer: out.text,
          data: { mcpServer: client.cfg.id, tool: tool.name, raw: out.text },
          evidence,
          confidence: out.isError ? 0.1 : 0.88,
          elapsedMs: Date.now() - t0,
          limits: out.isError ? { gaps: [out.text] } : { freshness: '实时检索' },
        };
      },
    };
  }
}
