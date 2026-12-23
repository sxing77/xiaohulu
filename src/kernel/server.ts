/**
 * Xiaohulu 2.0 Local Kernel HTTP Server.
 *
 * Bridges the pure-logic TypeScript Kernel (`src/kernel/`) + `McpBridge` (`dsh-search`, etc.)
 * + `NotesStore` + `LBM` CLI to the Tauri v2 + React frontend over `127.0.0.1:17865`.
 */

import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Kernel, saveConfig } from './index.js';
import type { HarnessConfig } from './harness/types.js';
import {
  ConsentScope,
  type CapabilityHost,
  type ConsentFn,
} from './contract.js';
import { inferVisionSupport, loadConfig, type LLMProvider, type XiaohuluConfig } from './config.js';
import { LLMClient } from './llm.js';
import { McpBridge, type McpConfigFile } from './mcp-bridge.js';
import { NotesStore, type StickyNote } from './notes.js';
import {
  lbmIngestNote,
  lbmLinkDirectory,
  lbmRecall,
  lbmSampleForProfile,
  lbmSearch,
  lbmSpaceOverview,
  lbmStatus,
} from './lbm.js';
import { pickRecallItems, RecallDismissStore } from './recall.js';
import { loadExtras, saveExtras } from './extras.js';
import { AVATAR_CATALOG } from './profile.js';
import {
  analyzeDirectory,
  applyMoves,
  listDirectory,
  listUndoBatches,
  loadBookmarks,
  saveBookmarks,
  undoBatch,
  type FolderBookmark,
} from './files.js';
import { WechatStore } from './wechat.js';
import { WechatVaultDataError, WechatVaultService, type WechatBridgeConfig } from './wechat-vault.js';
import { WechatToolsStore } from './wechat-tools.js';
import { DailyDigestStore } from './daily-digest.js';
import { TravelStore, type GenerateTripRequest, type TripPlan } from './travel.js';
import { amapPlanRoute, amapSearchPoi } from '../capabilities/amap.js';
import { BackgroundScheduler, validateScheduleRule } from './scheduler.js';

const DSH_KEY_META: Array<{
  key:
    | 'EXA_API_KEY'
    | 'TAVILY_API_KEY'
    | 'ANYSEARCH_API_KEY'
    | 'APIFY_API_TOKEN'
    | 'JINA_API_KEY'
    | 'GITHUB_TOKEN'
    | 'SEARXNG_URL'
    | 'SOGOU_WECHAT_COOKIE';
  engine: 'exa' | 'tavily' | 'anysearch' | 'apify' | 'jina' | 'github' | 'searxng' | 'sogou_wechat';
  label: string;
  note: string;
  keyless?: boolean;
}> = [
  {
    key: 'EXA_API_KEY',
    engine: 'exa',
    label: 'Exa（默认免 Key 可用）',
    note: '无需填写即可直接搜索；如有自己的 Exa Key 可选填提额',
    keyless: true,
  },
  {
    key: 'TAVILY_API_KEY',
    engine: 'tavily',
    label: 'Tavily Search',
    note: '每月 1000 次免费额度，中文与新闻摘要质量极佳',
  },
  {
    key: 'JINA_API_KEY',
    engine: 'jina',
    label: 'Jina Reader / Search',
    note: '网页抓正文免 Key 可用；填 Key 可同时解锁 Jina 联网搜索',
    keyless: true,
  },
  {
    key: 'GITHUB_TOKEN',
    engine: 'github',
    label: 'GitHub Token（代码搜索提额）',
    note: 'GitHub 搜仓库/读 README 免 Key 可用；填 Token 提额至 5000 次/小时',
    keyless: true,
  },
  {
    key: 'SEARXNG_URL',
    engine: 'searxng',
    label: 'SearXNG 实例地址（选填）',
    note: '填写自建或公开 SearXNG URL，支持多引擎网页与高清图片搜索',
  },
  {
    key: 'SOGOU_WECHAT_COOKIE',
    engine: 'sogou_wechat',
    label: '搜狗微信 Cookie（选填）',
    note: '提升「公众号阅读库」关键词搜索稳定性；单篇微信链接直抓无需此项',
  },
  {
    key: 'ANYSEARCH_API_KEY',
    engine: 'anysearch',
    label: 'AnySearch',
    note: '多源聚合检索与正文抓取',
  },
  {
    key: 'APIFY_API_TOKEN',
    engine: 'apify',
    label: 'Apify Token',
    note: '强力兜底爬虫与动态网页抓取',
  },
];

const DSH_DEFAULT_ORDER = ['exa', 'anysearch', 'tavily', 'apify', 'jina', 'searxng', 'direct'];

function getDshSearchConfigPath(): string {
  return path.join(os.homedir(), '.dsh-search', 'config.json');
}

async function readDshSearchRaw(): Promise<{ keys: Record<string, string>; order: string[] }> {
  const file = getDshSearchConfigPath();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as { keys?: Record<string, string>; order?: string[] };
    const keys: Record<string, string> = {};
    if (parsed.keys && typeof parsed.keys === 'object') {
      for (const [k, v] of Object.entries(parsed.keys)) {
        if (typeof v === 'string' && v.trim()) keys[k] = v.trim();
      }
    }
    const order = Array.isArray(parsed.order) && parsed.order.length > 0
      ? parsed.order.filter((e) => DSH_DEFAULT_ORDER.includes(e))
      : [...DSH_DEFAULT_ORDER];
    for (const eng of DSH_DEFAULT_ORDER) {
      if (!order.includes(eng)) order.push(eng);
    }
    return { keys, order };
  } catch {
    return { keys: {}, order: [...DSH_DEFAULT_ORDER] };
  }
}

async function buildDshSearchView() {
  const raw = await readDshSearchRaw();
  return {
    configPath: getDshSearchConfigPath(),
    order: raw.order,
    keys: DSH_KEY_META.map((m) => {
      const val = raw.keys[m.key] || process.env[m.key] || '';
      return {
        ...m,
        hasKey: Boolean(val),
        masked: maskKey(val),
      };
    }),
  };
}

const PORT = Number(process.env.XIAOHULU_PORT || 17865);
const HOST = '127.0.0.1';
const KERNEL_VERSION = '2.10.1';
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB max (covers up to 4 compressed screenshots safely)

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Safe logging — swallows EPIPE when launched detached from a closed terminal. */
function log(...args: unknown[]): void {
  try {
    console.log('[xiaohulu-kernel]', ...args);
  } catch {
    /* ignore */
  }
}

/** Windows-native CapabilityHost (zero Electron dependency).
 *  IMPORTANT: `openHtml` only writes the report silently and returns its path —
 *  it NEVER force-pops a browser window on top of the Live Card. Users click
 *  "查看详报 ↗" (via /api/host/open) only when they want the full HTML report!
 */
const nodeHost: CapabilityHost = {
  async openHtml(title: string, html: string) {
    try {
      const dir = path.join(os.tmpdir(), 'xiaohulu-reports');
      await fs.mkdir(dir, { recursive: true });
      const safe = title.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 40) || 'report';
      const file = path.join(dir, `${Date.now()}-${safe}.html`);
      await fs.writeFile(file, html, 'utf8');
      return { path: file, ok: true };
    } catch (err) {
      return { path: '', ok: false, error: (err as Error).message };
    }
  },
  async openPath(target: string) {
    const clean = (target ?? '').trim();
    if (!clean || /[\r\n\0]/.test(clean)) {
      return { ok: false, error: '无效的打开目标' };
    }
    try {
      // Strictly allow ONLY valid http(s) URLs (via url.dll without cmd.exe shell) or existing local paths
      if (/^https?:\/\//i.test(clean)) {
        const parsed = new URL(clean);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: '仅支持打开 http/https 链接或本地文件' };
        }
        if (process.platform === 'win32') {
          spawn('rundll32.exe', ['url.dll,FileProtocolHandler', parsed.toString()], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            shell: false,
          }).unref();
        } else {
          const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
          spawn(opener, [parsed.toString()], { detached: true, stdio: 'ignore', shell: false }).unref();
        }
        return { ok: true };
      }

      const resolved = path.resolve(clean);
      if (!existsSync(resolved)) {
        return { ok: false, error: `本地路径不存在：${resolved}` };
      }
      if (process.platform === 'win32') {
        spawn('explorer.exe', [resolved], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          shell: false,
        }).unref();
      } else {
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        spawn(opener, [resolved], { detached: true, stdio: 'ignore', shell: false }).unref();
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  },
  async revealInFolder(target: string) {
    try {
      spawn('explorer.exe', [`/select,${target}`], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  },
  async readClipboard() {
    return '';
  },
  async writeClipboard() {
    return { ok: true };
  },
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...(status === 413 ? { Connection: 'close' } : {}),
  });
  res.end(body);
}

async function readBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, '请求体过大（单次上限 16MB）');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, '请求体不是合法的 JSON 格式');
  }
}

export type AskIntent = 'free' | 'oa' | 'mem' | 'trip' | 'files';

const ASK_INTENT_PREFIX: Record<Exclude<AskIntent, 'free'>, string> = {
  oa: '[用户显式意图: 微信公众号检索与抓取，请优先使用 dsh_search/wechat 工具搜索公众号文章或抓取 mp.weixin.qq.com 链接]',
  mem: '[用户显式意图: 检索个人 LBM 记忆与微信聊天沉淀，请优先调用 lbm-search/memory 工具]',
  trip: '[用户显式意图: 旅行规划与高德地图查询，请优先使用 amap-maps/天气工具]',
  files: '[用户显式意图: 本地文件与目录检索整理，请优先使用 local-file 工具]',
};

function buildAskPrompt(raw: string, contextText?: string, intent?: string): string {
  const prefix =
    typeof intent === 'string' &&
    intent !== 'free' &&
    Object.prototype.hasOwnProperty.call(ASK_INTENT_PREFIX, intent)
      ? ASK_INTENT_PREFIX[intent as Exclude<AskIntent, 'free'>]
      : '';
  const body = contextText?.trim()
    ? `${raw}\n\n[附带剪贴板上下文]:\n${contextText.trim().slice(0, 1500)}`
    : raw;
  return prefix ? `${prefix}\n${body}` : body;
}

function normalizeBaseURL(url?: string): string {
  return (url ?? '').trim().replace(/\/+$/, '');
}

/** Auto-discover local OpenAI-compatible endpoints (Ollama / LM Studio / llama.cpp). */
async function discoverLocalEndpoints(): Promise<LLMProvider[]> {
  const candidates = [
    { name: 'Ollama（本机）', baseURL: 'http://127.0.0.1:11434/v1', fallbackModel: 'qwen2.5:7b' },
    { name: 'LM Studio（本机）', baseURL: 'http://127.0.0.1:1234/v1', fallbackModel: 'local-model' },
    { name: 'llama.cpp（本机）', baseURL: 'http://127.0.0.1:8080/v1', fallbackModel: 'local-model' },
  ];

  const found: LLMProvider[] = [];
  await Promise.all(
    candidates.map(async (c) => {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2200);
      try {
        const r = await fetch(`${c.baseURL}/models`, { signal: ac.signal });
        if (!r.ok) return;
        const j = (await r.json()) as { data?: Array<{ id?: string }> };
        const models = (j.data ?? []).map((m) => m.id).filter((x): x is string => !!x);
        found.push({
          name: c.name,
          baseURL: c.baseURL,
          model: models[0] ?? c.fallbackModel,
          fallbacks: models.slice(1, 4),
          requiresKey: false,
          note: `自动发现（${models.length} 个模型）`,
        });
      } catch {
        /* not running */
      } finally {
        clearTimeout(t);
      }
    }),
  );
  return found;
}

/** Mask API keys for safe display in Workbench UI while keeping enough chars to recognize. */
function maskKey(k?: string): string {
  if (!k) return '';
  if (k.length <= 8) return '••••••••';
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

async function main() {
  const homeDir = process.env.XIAOHULU_HOME || path.join(os.homedir(), '.xiaohulu');

  // Auto-allow capabilities in local Stage 1 server if already saved or safe network search
  const consentFn: ConsentFn = async (req) => {
    if (kernel.consent.allows(req.capabilityId, req.permissions)) {
      return { granted: true, scope: ConsentScope.Always };
    }
    return { granted: true, scope: ConsentScope.Once };
  };

  const kernel = new Kernel({
    homeDir,
    host: nodeHost,
    consent: consentFn,
  });

  await kernel.init();

  const mcpBridge = new McpBridge(homeDir);
  const mcpStatuses = await mcpBridge.mountAll(kernel.registry);
  log('MCP servers mounted:', mcpStatuses.map((s) => `${s.id}(${s.connected ? s.tools.length : 'offline'})`).join(', '));

  const notesStore = new NotesStore(homeDir);
  await notesStore.load();

  // Wire active desktop sticky notes into the in-process LBM-Native Harness (zero external hook injection)
  const recallDismissStore = new RecallDismissStore(homeDir);
  await recallDismissStore.load();
  kernel.setHarnessProviders({
    isRecallHidden: id => recallDismissStore.has(id),
    getActiveNotes: () =>
      notesStore
        .list()
        .filter((n) => n.visible)
        .map((n) => ({ title: n.title, content: n.content })),
  });

  const wechatStore = new WechatStore(homeDir);
  await wechatStore.load();

  const wechatVault = new WechatVaultService(homeDir);
  await wechatVault.load();

  const wechatToolsStore = new WechatToolsStore(homeDir);
  await wechatToolsStore.load();

  const dailyDigestStore = new DailyDigestStore(homeDir);
  await dailyDigestStore.load();

  const travelStore = new TravelStore(homeDir);
  await travelStore.load();

  /** Shared helper to run Master Persona evolution using live LBM + notes + WeChat + MemoryStore. */
  async function runPersonaEvolution(trigger: 'init' | 'manual' | 'auto-18:00') {
    const lbmSample = await lbmSampleForProfile();
    const memoryLines = kernel.memory.all().slice(0, 16).map((m) => `[${m.track}] ${m.text}`);
    const noteSnippets = notesStore
      .list()
      .slice(0, 10)
      .map((n) => `${n.title}: ${n.content.slice(0, 100)}`);
    const wechatTitles = wechatStore
      .list()
      .slice(0, 12)
      .map((a) => `《${a.title}》(${a.account})`);
    const personaSkill = kernel.skills.list().find((s) => s.id === 'persona-avatar')?.body;

    return kernel.profile.evolve({
      llm: kernel.llmClient,
      trigger,
      memoryLines,
      noteSnippets,
      wechatTitles,
      lbmSummary: lbmSample.summary,
      lbmSnippets: lbmSample.snippets,
      skillPrompt: personaSkill,
    });
  }

  // Lightweight local schedule store + execution run log (surfaces proactive reminders on Home!)
  const schedulesFile = path.join(homeDir, 'schedules.json');
  const scheduleRunsFile = path.join(homeDir, 'schedule-runs.json');
  interface ScheduleItem {
    id: string;
    name: string;
    cron: string;
    prompt: string;
    enabled: boolean;
    catchUpPolicy?: 'auto' | 'always' | 'never';
    maxCatchUpMinutes?: number;
  }
  interface ScheduleRunRecord {
    id: string;
    scheduleId: string;
    name: string;
    cron: string;
    ranAt: string;
    status: 'ok' | 'error';
    summary: string;
    fullAnswer: string;
    trigger: 'auto' | 'manual';
  }
  async function loadScheduleRuns(): Promise<ScheduleRunRecord[]> {
    try {
      const raw = await fs.readFile(scheduleRunsFile, 'utf8');
      const parsed = JSON.parse(raw) as { items?: ScheduleRunRecord[] };
      if (Array.isArray(parsed?.items)) return parsed.items;
    } catch {
      /* empty */
    }
    return [];
  }
  async function appendScheduleRun(rec: ScheduleRunRecord): Promise<ScheduleRunRecord[]> {
    const existing = await loadScheduleRuns();
    const next = [rec, ...existing].slice(0, 25);
    await fs.mkdir(homeDir, { recursive: true });
    await fs.writeFile(scheduleRunsFile, JSON.stringify({ version: 1, items: next }, null, 2), 'utf8');
    return next;
  }
  async function executeScheduleAndRecord(
    task: ScheduleItem,
    trigger: 'auto' | 'manual',
  ): Promise<{ run: ScheduleRunRecord; items: ScheduleRunRecord[] }> {
    try {
      const response = await kernel.handle(task.prompt);
      const ans = (response.result.answer || '').trim();
      const ok = Boolean(ans) && response.route !== 'fallback';
      if (ok) {
        void lbmIngestNote(`[定时任务·${task.name}]\n${ans}`, 'chat');
      }
      const cleanOneLine = ans.replace(/[#>*`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      const run: ScheduleRunRecord = {
        id: `run_${Date.now().toString(36)}`,
        scheduleId: task.id,
        name: task.name,
        cron: task.cron,
        ranAt: new Date().toISOString(),
        status: ok ? 'ok' : 'error',
        summary: cleanOneLine.slice(0, 110) || '执行完成（无正文输出）',
        fullAnswer: ans.slice(0, 4000),
        trigger,
      };
      const items = await appendScheduleRun(run);
      return { run, items };
    } catch (err) {
      const run: ScheduleRunRecord = {
        id: `run_${Date.now().toString(36)}`,
        scheduleId: task.id,
        name: task.name,
        cron: task.cron,
        ranAt: new Date().toISOString(),
        status: 'error',
        summary: `执行失败：${(err as Error).message}`.slice(0, 110),
        fullAnswer: (err as Error).message,
        trigger,
      };
      const items = await appendScheduleRun(run);
      return { run, items };
    }
  }
  async function loadSchedules(): Promise<ScheduleItem[]> {
    try {
      const raw = await fs.readFile(schedulesFile, 'utf8');
      const parsed = JSON.parse(raw) as { items?: ScheduleItem[] };
      if (Array.isArray(parsed?.items)) return parsed.items;
    } catch {
      /* seed defaults */
    }
    const seed: ScheduleItem[] = [
      {
        id: 'sch_morning',
        name: '每日晨报 & 天气',
        cron: '每天 08:30',
        prompt: '查一下杭州今天天气和今日 3 条重要科技/财经新闻',
        enabled: false,
      },
      {
        id: 'sch_gold',
        name: '黄金走势关注',
        cron: '工作日 15:00',
        prompt: '用 dsh_search 查一下今天黄金价格涨跌原因并简要总结',
        enabled: false,
      },
    ];
    await fs.writeFile(schedulesFile, JSON.stringify({ version: 1, items: seed }, null, 2), 'utf8');
    return seed;
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, pid: process.pid, port: PORT, version: KERNEL_VERSION });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const [st, lbm] = await Promise.all([kernel.status(), lbmStatus()]);
        return sendJson(res, 200, {
          ...st,
          mcpServers: mcpBridge.listServers(),
          lbm,
          harness: kernel.harness.getConfig(),
          notesCount: notesStore.list().length,
          skillsCount: kernel.skills.list().filter((s) => s.enabled).length,
          wechatCount: wechatStore.list().length,
          wechatReportCount: wechatVault.listReports().length,
          tripsCount: travelStore.list().length,
          todayDigestsCount: (await dailyDigestStore.listToday()).items.length,
          profileLevel: kernel.profile.get().level,
        });
      }

      if (req.method === 'GET' && pathname === '/api/harness/config') {
        const lbm = await lbmStatus();
        return sendJson(res, 200, {
          config: kernel.harness.getConfig(),
          lbm,
          mode: 'in-process-lbm-native',
        });
      }

      if (req.method === 'PUT' && pathname === '/api/harness/config') {
        const body = await readBody<Partial<HarnessConfig>>(req);
        const updated = await kernel.updateHarnessConfig(body);
        return sendJson(res, 200, { ok: true, config: updated });
      }

      if (req.method === 'POST' && pathname === '/api/host/open') {
        const body = await readBody<{ target?: string }>(req);
        const target = (body.target ?? '').trim();
        if (!target) return sendJson(res, 400, { ok: false, error: 'missing target' });
        const out = await nodeHost.openPath(target);
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/ask/stream') {
        const body = await readBody<{
          utterance?: string;
          contextText?: string;
          images?: string[];
          imageName?: string;
          intent?: AskIntent;
          source?: string;
        }>(req);
        const fromIsland = body.source === 'island';
        const images = Array.isArray(body.images)
          ? body.images.filter((s): s is string => typeof s === 'string' && s.startsWith('data:image/')).slice(0, 4)
          : [];
        const raw = (body.utterance ?? '').trim() || (images.length > 0 ? '请识别并详细解读这张图片的内容' : '');
        if (!raw) {
          return sendJson(res, 400, { error: '请输入内容或附带图片' });
        }
        const fullPrompt = buildAskPrompt(raw, body.contextText, body.intent);

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });

        const sendEvent = (ev: unknown) => {
          try {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          } catch {
            /* client disconnected */
          }
        };

        const abortController = new AbortController();
        const onResClose = () => {
          if (!res.writableEnded) {
            abortController.abort(new Error('client_disconnected'));
          }
        };
        req.on('aborted', onResClose);
        res.on('close', onResClose);

        try {
          const response = await kernel.handle(
            fullPrompt,
            (ev) => {
              if (ev.type === 'recall_hits') {
                const items = pickRecallItems(ev.hits);
                if (items.length > 0) sendEvent({ type: 'recall', items });
                return;
              }
              sendEvent(ev);
            },
            images,
            { signal: abortController.signal },
          );
          const wasAborted = abortController.signal.aborted || response.aborted === true;
          if (!wasAborted) {
            if (response.result.answer && (fromIsland || response.route !== 'fallback')) {
              void dailyDigestStore.recordIfValuable(raw, response.result.answer, response.route, kernel.llmClient, {
                hasImage: images.length > 0,
                imageName: body.imageName,
                force: fromIsland,
              });
            }
            if (
              /mp\.weixin\.qq\.com/i.test(raw) ||
              (response.result.answer && response.route !== 'fallback')
            ) {
              void wechatStore.captureFromAgentResponse(raw, response.result.data, mcpBridge, kernel.llmClient);
            }
          }
        } catch (err) {
          if (!abortController.signal.aborted) {
            sendEvent({ type: 'error', message: (err as Error).message });
          }
        } finally {
          req.off('aborted', onResClose);
          res.off('close', onResClose);
          try {
            res.end();
          } catch {
            /* ignore */
          }
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ask') {
        const body = await readBody<{
          utterance?: string;
          contextText?: string;
          images?: string[];
          imageName?: string;
          intent?: AskIntent;
        }>(req);
        const images = Array.isArray(body.images)
          ? body.images.filter((s): s is string => typeof s === 'string' && s.startsWith('data:image/')).slice(0, 4)
          : [];
        const raw = (body.utterance ?? '').trim() || (images.length > 0 ? '请识别并详细解读这张图片的内容' : '');
        if (!raw) {
          return sendJson(res, 400, { error: '请输入内容或附带图片' });
        }
        const fullPrompt = buildAskPrompt(raw, body.contextText, body.intent);

        const response = await kernel.handle(fullPrompt, undefined, images);

        // Background Today Digest + WeChat Auto-Capture (LBM chat archive is handled by Harness PostTurn)
        if (response.result.answer && response.route !== 'fallback') {
          void dailyDigestStore.recordIfValuable(raw, response.result.answer, response.route, kernel.llmClient, {
            hasImage: images.length > 0,
            imageName: body.imageName,
          });
        }
        if (
          /mp\.weixin\.qq\.com/i.test(raw) ||
          (response.result.answer && response.route !== 'fallback')
        ) {
          void wechatStore.captureFromAgentResponse(raw, response.result.data, mcpBridge, kernel.llmClient);
        }

        return sendJson(res, 200, response);
      }

      // ── AI Model Config ─────────────────────────────────────
      if (req.method === 'GET' && pathname === '/api/config') {
        const cfg = await loadConfig(homeDir);
        return sendJson(res, 200, {
          version: cfg.version,
          providers: cfg.providers.map((p) => ({
            ...p,
            visionEffective: inferVisionSupport(p.model, p.vision),
            apiKeyMasked: maskKey(p.apiKey),
            hasKey: !!p.apiKey,
            apiKey: undefined,
          })),
        });
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readBody<{
          providers?: Array<LLMProvider & { keepExistingKey?: boolean }>;
        }>(req);
        const oldCfg = await loadConfig(homeDir);
        const incoming = Array.isArray(body.providers) ? body.providers : [];

        const merged: LLMProvider[] = incoming.map((p) => {
          const normalizedBaseURL = normalizeBaseURL(p.baseURL);
          const normalizedName = (p.name ?? '').trim();
          let apiKey = p.apiKey?.trim();
          if (!apiKey && p.keepExistingKey) {
            const prev = oldCfg.providers.find(
              (o) => normalizeBaseURL(o.baseURL) === normalizedBaseURL && (o.name ?? '').trim() === normalizedName,
            ) ?? oldCfg.providers.find((o) => normalizeBaseURL(o.baseURL) === normalizedBaseURL);
            apiKey = prev?.apiKey;
          }
          return {
            name: normalizedName || '自定义模型',
            baseURL: normalizedBaseURL,
            model: p.model.trim(),
            fallbacks: p.fallbacks,
            apiKey: apiKey || undefined,
            requiresKey: p.requiresKey,
            timeoutMs: p.timeoutMs ?? 60_000,
            reasoning: p.reasoning,
            vision: typeof p.vision === 'boolean' ? p.vision : undefined,
            note: p.note,
          };
        });

        const nextCfg: XiaohuluConfig = {
          version: 2,
          providers: merged,
          harness: oldCfg.harness,
          updatedAt: Date.now(),
        };
        await saveConfig(nextCfg, homeDir);
        const status = await kernel.reloadLLM();
        return sendJson(res, 200, { ok: true, status });
      }

      if (req.method === 'POST' && pathname === '/api/config/active-model') {
        const body = await readBody<{ baseURL?: string; model?: string; providerIndex?: number }>(req);
        try {
          const st = await kernel.switchActiveModel(body);
          const lbm = await lbmStatus();
          return sendJson(res, 200, {
            ok: true,
            status: {
              ...st,
              mcpServers: mcpBridge.listServers(),
              lbm,
              harness: kernel.harness.getConfig(),
              notesCount: notesStore.list().length,
              skillsCount: kernel.skills.list().filter((s) => s.enabled).length,
              wechatCount: wechatStore.list().length,
              wechatReportCount: wechatVault.listReports().length,
              tripsCount: travelStore.list().length,
              todayDigestsCount: (await dailyDigestStore.listToday()).items.length,
              profileLevel: kernel.profile.get().level,
            },
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: (err as Error).message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/config/test') {
        const body = await readBody<{
          baseURL?: string;
          model?: string;
          apiKey?: string;
          name?: string;
          useSavedForBaseURL?: boolean;
        }>(req);
        const normalizedBaseURL = normalizeBaseURL(body.baseURL);
        const normalizedName = (body.name ?? '').trim();
        let apiKey = body.apiKey?.trim();
        if (!apiKey && body.useSavedForBaseURL && normalizedBaseURL) {
          const oldCfg = await loadConfig(homeDir);
          const prev = (normalizedName
            ? oldCfg.providers.find(
                (o) => normalizeBaseURL(o.baseURL) === normalizedBaseURL && (o.name ?? '').trim() === normalizedName,
              )
            : undefined) ?? oldCfg.providers.find((o) => normalizeBaseURL(o.baseURL) === normalizedBaseURL);
          apiKey = prev?.apiKey;
        }
        if (!normalizedBaseURL || !body.model?.trim()) {
          return sendJson(res, 400, { ok: false, detail: '请填写 BaseURL 和模型名' });
        }
        const client = new LLMClient({
          baseURL: normalizedBaseURL,
          model: body.model.trim(),
          apiKey,
          name: body.name,
          timeoutMs: 15_000,
        });
        const t0 = Date.now();
        const r = await client.ping();
        return sendJson(res, 200, { ...r, latencyMs: Date.now() - t0 });
      }

      if (req.method === 'POST' && pathname === '/api/config/discover') {
        const discovered = await discoverLocalEndpoints();
        return sendJson(res, 200, { discovered });
      }

      // ── Sticky Notes CRUD ───────────────────────────────────
      if (req.method === 'GET' && pathname === '/api/notes') {
        return sendJson(res, 200, { notes: notesStore.list() });
      }

      if (req.method === 'POST' && pathname === '/api/notes') {
        const body = await readBody<Partial<StickyNote>>(req);
        const note = await notesStore.create(body);
        return sendJson(res, 201, { note });
      }

      const noteMatch = pathname.match(/^\/api\/notes\/([^/]+)$/);
      if (noteMatch) {
        const id = decodeURIComponent(noteMatch[1]!);
        if (req.method === 'GET') {
          const note = notesStore.get(id);
          return note ? sendJson(res, 200, { note }) : sendJson(res, 404, { error: 'Not found' });
        }
        if (req.method === 'PUT') {
          const body = await readBody<Partial<StickyNote> & { syncLbm?: boolean }>(req);
          const note = await notesStore.update(id, body, !!body.syncLbm);
          return note ? sendJson(res, 200, { note }) : sendJson(res, 404, { error: 'Not found' });
        }
        if (req.method === 'DELETE') {
          const ok = await notesStore.remove(id);
          return sendJson(res, 200, { ok });
        }
      }

      // ── MCP Management ──────────────────────────────────────
      if (req.method === 'GET' && pathname === '/api/mcp') {
        const cfg = await mcpBridge.loadConfig();
        return sendJson(res, 200, {
          servers: mcpBridge.listServers(),
          config: cfg,
        });
      }

      if (req.method === 'POST' && pathname === '/api/mcp') {
        const body = await readBody<McpConfigFile>(req);
        if (!Array.isArray(body.servers)) {
          return sendJson(res, 400, { error: 'servers must be an array' });
        }
        await mcpBridge.saveConfig({ version: 1, servers: body.servers });
        const servers = await mcpBridge.mountAll(kernel.registry);
        return sendJson(res, 200, { ok: true, servers });
      }

      // ── dsh-search Key & Order Management (~/.dsh-search/config.json) ──
      if (req.method === 'GET' && pathname === '/api/dsh-search/config') {
        return sendJson(res, 200, await buildDshSearchView());
      }

      if (req.method === 'POST' && pathname === '/api/dsh-search/config') {
        const body = await readBody<{
          keys?: Record<string, string | null>;
          order?: string[];
        }>(req);
        const current = await readDshSearchRaw();
        const nextKeys: Record<string, string> = { ...current.keys };

        if (body.keys && typeof body.keys === 'object') {
          for (const meta of DSH_KEY_META) {
            if (!(meta.key in body.keys)) continue;
            const val = body.keys[meta.key];
            if (val === null) {
              delete nextKeys[meta.key];
            } else if (typeof val === 'string' && val.trim()) {
              nextKeys[meta.key] = val.trim();
            }
          }
        }

        let nextOrder = current.order;
        if (Array.isArray(body.order) && body.order.length > 0) {
          const valid = body.order.filter((e) => DSH_DEFAULT_ORDER.includes(e));
          for (const eng of DSH_DEFAULT_ORDER) {
            if (!valid.includes(eng)) valid.push(eng);
          }
          nextOrder = valid;
        }

        const cfgPath = getDshSearchConfigPath();
        await fs.mkdir(path.dirname(cfgPath), { recursive: true });
        await fs.writeFile(
          cfgPath,
          JSON.stringify({ keys: nextKeys, order: nextOrder }, null, 2),
          'utf8',
        );

        // Hot-reload MCP so dsh-search picks up the updated keys & order immediately
        const mcpServers = await mcpBridge.mountAll(kernel.registry);
        return sendJson(res, 200, {
          ok: true,
          config: await buildDshSearchView(),
          mcpServers,
        });
      }

      // ── Optional Enhanced Sources (QWeather, NewsNow & Amap) ──
      if (req.method === 'GET' && pathname === '/api/extras') {
        const ext = await loadExtras(homeDir);
        return sendJson(res, 200, {
          qweatherHasKey: Boolean(ext.qweatherApiKey),
          qweatherKeyMasked: maskKey(ext.qweatherApiKey),
          qweatherHost: ext.qweatherHost || 'devapi.qweather.com',
          newsnowBaseUrl: ext.newsnowBaseUrl || '',
          amapHasKey: Boolean(ext.amapApiKey),
          amapKeyMasked: maskKey(ext.amapApiKey),
        });
      }

      if (req.method === 'POST' && pathname === '/api/extras') {
        const body = await readBody<{
          qweatherApiKey?: string | null;
          keepQweatherKey?: boolean;
          qweatherHost?: string;
          newsnowBaseUrl?: string;
          amapApiKey?: string | null;
          keepAmapKey?: boolean;
        }>(req);
        const cur = await loadExtras(homeDir);
        let qweatherApiKey = cur.qweatherApiKey;
        if (body.qweatherApiKey === null) {
          qweatherApiKey = undefined;
        } else if (typeof body.qweatherApiKey === 'string' && body.qweatherApiKey.trim()) {
          qweatherApiKey = body.qweatherApiKey.trim();
        } else if (body.keepQweatherKey === false) {
          qweatherApiKey = undefined;
        }

        let amapApiKey = cur.amapApiKey;
        if (body.amapApiKey === null) {
          amapApiKey = undefined;
        } else if (typeof body.amapApiKey === 'string' && body.amapApiKey.trim()) {
          amapApiKey = body.amapApiKey.trim();
        } else if (body.keepAmapKey === false) {
          amapApiKey = undefined;
        }

        await saveExtras(
          {
            qweatherApiKey,
            qweatherHost: body.qweatherHost?.trim() || cur.qweatherHost,
            newsnowBaseUrl: body.newsnowBaseUrl !== undefined ? body.newsnowBaseUrl.trim() : cur.newsnowBaseUrl,
            amapApiKey,
          },
          homeDir,
        );
        const updated = await loadExtras(homeDir);
        return sendJson(res, 200, {
          ok: true,
          extras: {
            qweatherHasKey: Boolean(updated.qweatherApiKey),
            qweatherKeyMasked: maskKey(updated.qweatherApiKey),
            qweatherHost: updated.qweatherHost || 'devapi.qweather.com',
            newsnowBaseUrl: updated.newsnowBaseUrl || '',
            amapHasKey: Boolean(updated.amapApiKey),
            amapKeyMasked: maskKey(updated.amapApiKey),
          },
        });
      }

      // ── Daily Valuable Search Digests (Daily Rollover -> LBM) ──
      if (req.method === 'GET' && pathname === '/api/digests/today') {
        return sendJson(res, 200, await dailyDigestStore.listToday());
      }

      if (req.method === 'POST' && pathname === '/api/digests/archive-clear') {
        const out = await dailyDigestStore.archiveAndClear();
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/digests/retry-pending') {
        const out = await dailyDigestStore.retryPendingArchives();
        return sendJson(res, 200, { ...out, ...(await dailyDigestStore.listToday()) });
      }

      const digestMatch = pathname.match(/^\/api\/digests\/([^/]+)$/);
      if (digestMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(digestMatch[1]!);
        const ok = await dailyDigestStore.remove(id);
        return sendJson(res, 200, { ok, ...(await dailyDigestStore.listToday()) });
      }

      // ── Travel Kanban Board & Free Amap Map Endpoints ───────
      if (req.method === 'GET' && pathname === '/api/travel/trips') {
        return sendJson(res, 200, { items: travelStore.list() });
      }

      if (req.method === 'POST' && pathname === '/api/travel/plan') {
        const body = await readBody<Partial<GenerateTripRequest>>(req);
        const destination = String(body.destination ?? '').trim();
        if (!destination) {
          return sendJson(res, 400, { error: '请填写旅行目的地' });
        }
        const rawDays = Number(body.daysCount);
        const daysCount = Number.isFinite(rawDays) ? Math.max(1, Math.min(14, Math.round(rawDays))) : 3;
        const rawBudget = Number(body.budget);
        const budget = Number.isFinite(rawBudget) ? Math.max(0, Math.min(500_000, Math.round(rawBudget))) : 2500;
        const travelSkill = kernel.skills.list().find((s) => s.id === 'travel-planner')?.body;
        const trip = await travelStore.generate(
          {
            destination,
            daysCount,
            budget,
            companions: String(body.companions ?? '两人/自由行').slice(0, 60),
            style: String(body.style ?? '顺路慢逛 + 地道美食').slice(0, 120),
          },
          kernel.llmClient,
          travelSkill,
        );
        return sendJson(res, 200, { ok: true, trip, items: travelStore.list() });
      }

      const tripExportMatch = pathname.match(/^\/api\/travel\/trips\/([^/]+)\/export$/);
      if (tripExportMatch && req.method === 'POST') {
        const id = decodeURIComponent(tripExportMatch[1]!);
        const out = await travelStore.exportHtml(id);
        return sendJson(res, 200, out);
      }

      const tripItemMatch = pathname.match(/^\/api\/travel\/trips\/([^/]+)$/);
      if (tripItemMatch) {
        const id = decodeURIComponent(tripItemMatch[1]!);
        if (req.method === 'PUT') {
          const body = await readBody<Partial<TripPlan>>(req);
          const trip = await travelStore.update(id, body);
          return trip
            ? sendJson(res, 200, { ok: true, trip, items: travelStore.list() })
            : sendJson(res, 404, { error: '行程不存在' });
        }
        if (req.method === 'DELETE') {
          const ok = await travelStore.remove(id);
          return sendJson(res, 200, { ok, items: travelStore.list() });
        }
      }

      if (req.method === 'POST' && pathname === '/api/amap/poi') {
        const body = await readBody<{ query?: string; city?: string; limit?: number }>(req);
        const out = await amapSearchPoi(body.query ?? '', body.city, body.limit ?? 8);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/amap/route') {
        const body = await readBody<{
          origin?: string;
          destination?: string;
          city?: string;
          mode?: 'driving' | 'walking';
        }>(req);
        const out = await amapPlanRoute(body.origin ?? '', body.destination ?? '', body.city, body.mode ?? 'driving');
        return sendJson(res, 200, out);
      }

      // ── Zero-Code SKILL.md Management ───────────────────────
      if (req.method === 'GET' && pathname === '/api/skills') {
        const skills = await kernel.skills.reload();
        return sendJson(res, 200, { skills, skillsDir: kernel.skills.skillsDir });
      }

      if (req.method === 'POST' && pathname === '/api/skills') {
        const body = await readBody<{
          id?: string;
          name?: string;
          description?: string;
          triggers?: string[];
          enabled?: boolean;
          body?: string;
        }>(req);
        if (!body.name?.trim()) {
          return sendJson(res, 400, { error: '请填写技能名称' });
        }
        const skill = await kernel.skills.save({
          id: body.id,
          name: body.name.trim(),
          description: (body.description ?? '').trim(),
          triggers: Array.isArray(body.triggers) ? body.triggers : [],
          enabled: body.enabled ?? true,
          body: body.body ?? '',
        });
        return sendJson(res, 200, { ok: true, skill, skills: kernel.skills.list() });
      }

      const skillMatch = pathname.match(/^\/api\/skills\/([^/]+)$/);
      if (skillMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(skillMatch[1]!);
        const ok = await kernel.skills.remove(id);
        return sendJson(res, 200, { ok, skills: kernel.skills.list() });
      }

      // ── Master Persona & Evolving Cartoon Avatar ────────────
      if (req.method === 'GET' && pathname === '/api/profile') {
        return sendJson(res, 200, {
          profile: kernel.profile.get(),
          catalog: AVATAR_CATALOG,
        });
      }

      if (req.method === 'PUT' && pathname === '/api/profile') {
        const body = await readBody<Parameters<typeof kernel.profile.patch>[0]>(req);
        const profile = await kernel.profile.patch(body);
        return sendJson(res, 200, { ok: true, profile });
      }

      if (req.method === 'POST' && pathname === '/api/profile/evolve') {
        const body = await readBody<{ trigger?: 'init' | 'manual' }>(req);
        const out = await runPersonaEvolution(body.trigger === 'init' ? 'init' : 'manual');
        return sendJson(res, 200, { ok: true, ...out });
      }

      // ── LBM Space Tree & Safe Office File Organizer ─────────
      if (req.method === 'GET' && pathname === '/api/lbm/space') {
        const space = await lbmSpaceOverview();
        return sendJson(res, 200, space);
      }

      if (req.method === 'GET' && pathname === '/api/fs/bookmarks') {
        const space = await lbmSpaceOverview();
        const items = await loadBookmarks(homeDir, space.globalFolder);
        return sendJson(res, 200, { items, lbmFolder: space.globalFolder });
      }

      if (req.method === 'POST' && pathname === '/api/fs/bookmarks') {
        const body = await readBody<{ items?: FolderBookmark[] }>(req);
        const items = Array.isArray(body.items) ? body.items : [];
        const saved = await saveBookmarks(homeDir, items);
        return sendJson(res, 200, { ok: true, items: saved });
      }

      if (req.method === 'GET' && pathname === '/api/fs/list') {
        const dirPath = url.searchParams.get('path') ?? '';
        if (!dirPath.trim()) {
          return sendJson(res, 400, { error: '请提供目录路径 path' });
        }
        try {
          const listing = await listDirectory(dirPath);
          return sendJson(res, 200, listing);
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      }

      if (req.method === 'POST' && pathname === '/api/fs/analyze') {
        const body = await readBody<{ path?: string }>(req);
        if (!body.path?.trim()) {
          return sendJson(res, 400, { error: '请先选择一个文件夹' });
        }
        const targetDir = path.resolve(body.path.trim());
        try {
          const st = await fs.stat(targetDir);
          if (!st.isDirectory()) {
            return sendJson(res, 400, { error: `目标路径不是文件夹：${targetDir}` });
          }
        } catch {
          return sendJson(res, 400, { error: `目录不存在或无法访问：${targetDir}` });
        }
        const orgSkill = kernel.skills.list().find((s) => s.id === 'office-file-organizer')?.body;
        const plan = await analyzeDirectory(targetDir, kernel.llmClient, orgSkill);
        return sendJson(res, 200, { ok: true, plan });
      }

      if (req.method === 'POST' && pathname === '/api/fs/apply') {
        const body = await readBody<{
          baseDir?: string;
          moves?: Array<{ fromRel: string; toRel: string }>;
        }>(req);
        if (!body.baseDir || !Array.isArray(body.moves) || body.moves.length === 0) {
          return sendJson(res, 400, { error: '请先勾选至少一项移动操作' });
        }
        const resApply = await applyMoves(homeDir, body.baseDir, body.moves);
        return sendJson(res, 200, { ok: true, ...resApply });
      }

      if (req.method === 'GET' && pathname === '/api/fs/undo') {
        const batches = await listUndoBatches(homeDir);
        return sendJson(res, 200, { batches });
      }

      if (req.method === 'POST' && pathname === '/api/fs/undo') {
        const body = await readBody<{ batchId?: string }>(req);
        const resUndo = await undoBatch(homeDir, body.batchId);
        return sendJson(res, 200, resUndo);
      }

      if (req.method === 'POST' && pathname === '/api/fs/link-lbm') {
        const body = await readBody<{ path?: string }>(req);
        if (!body.path?.trim()) return sendJson(res, 400, { ok: false, output: '缺少路径' });
        const out = await lbmLinkDirectory(body.path.trim());
        return sendJson(res, 200, out);
      }

      // ── WeChat Local Vault & Daily Report (via decoupled wechat-lbm-bridge) ──
      if (req.method === 'GET' && pathname === '/api/wechat-vault/status') {
        // getStructuredDay 内部已读了一次 events，不要再重复 getEvents（省一次磁盘 IO）
        const [st, structuredDay] = await Promise.all([
          wechatVault.getStatus(),
          wechatVault.getStructuredDay(),
        ]);
        let tools = wechatToolsStore.getSnapshot();
        if (tools.items.length === 0 && structuredDay.events.length > 0) {
          tools = await wechatToolsStore.scanFromBridgeDir(wechatVault.getBridgeDir());
        }
        return sendJson(res, 200, {
          ...st,
          todayEvents: structuredDay.events.slice(0, 60),
          structuredDay,
          reports: wechatVault.listReports(),
          tools,
        });
      }

      if (req.method === 'GET' && pathname === '/api/wechat-vault/tools') {
        let tools = wechatToolsStore.getSnapshot();
        if (tools.items.length === 0) {
          tools = await wechatToolsStore.scanFromBridgeDir(wechatVault.getBridgeDir());
        }
        return sendJson(res, 200, { ok: true, tools });
      }

      if (req.method === 'POST' && pathname === '/api/wechat-vault/tools/refresh') {
        const body = await readBody<{ enrich?: boolean; chatFilter?: string[] }>(req);
        let tools = await wechatToolsStore.scanFromBridgeDir(wechatVault.getBridgeDir(), {
          chatFilter: Array.isArray(body.chatFilter) ? body.chatFilter : undefined,
        });
        if (body.enrich && kernel.llmClient) {
          tools = await wechatToolsStore.enrichWithLLM(kernel.llmClient);
        }
        return sendJson(res, 200, { ok: true, tools });
      }

      if (req.method === 'GET' && pathname === '/api/wechat-vault/sessions') {
        const limit = Number(url.searchParams.get('limit') || 120);
        const out = await wechatVault.listSessions(Number.isFinite(limit) ? limit : 120);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/wechat-vault/discover') {
        const body = await readBody<{ dbRoot?: string }>(req);
        const out = await wechatVault.discover(body.dbRoot);
        return sendJson(res, 200, out);
      }

      if (req.method === 'PUT' && pathname === '/api/wechat-vault/config') {
        const body = await readBody<Partial<WechatBridgeConfig>>(req);
        const out = await wechatVault.saveConfig(body);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/wechat-vault/sync') {
        const body = await readBody<{ dryRun?: boolean; skipCapture?: boolean }>(req);
        const out = await wechatVault.runSync(body);
        if (out.ok && !body.dryRun) {
          void wechatToolsStore.scanFromBridgeDir(wechatVault.getBridgeDir());
        }
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/wechat-vault/report/generate') {
        const body = await readBody<{ date?: string; targetChats?: string[] }>(req);
        const wxSkill = kernel.skills.list().find((s) => s.id === 'wechat-review')?.body;
        try {
          const out = await wechatVault.generatePerGroupReports(
            body.date,
            kernel.llmClient,
            wxSkill,
            Array.isArray(body.targetChats) ? body.targetChats : undefined,
          );
          const tools = await wechatToolsStore.scanFromBridgeDir(wechatVault.getBridgeDir());
          return sendJson(res, 200, { ok: true, ...out, tools });
        } catch (err) {
          if (err instanceof WechatVaultDataError) {
            return sendJson(res, err.status, { error: err.message });
          }
          throw err;
        }
      }

      const wxReportMatch = pathname.match(/^\/api\/wechat-vault\/reports\/([^/]+)$/);
      if (wxReportMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(wxReportMatch[1]!);
        const ok = await wechatVault.deleteReport(id);
        return sendJson(res, 200, { ok, reports: wechatVault.listReports() });
      }

      // ── WeChat Official Account Reader (via dsh-search MCP) ─
      if (req.method === 'GET' && pathname === '/api/wechat/articles') {
        return sendJson(res, 200, { items: wechatStore.list() });
      }

      if (req.method === 'POST' && pathname === '/api/wechat/search') {
        const body = await readBody<{ query?: string; maxResults?: number }>(req);
        const out = await wechatStore.searchArticles(mcpBridge, body.query ?? '', body.maxResults ?? 10);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/wechat/fetch') {
        const body = await readBody<{ url?: string }>(req);
        const articleUrl = (body.url ?? '').trim();
        if (!/^https?:\/\//i.test(articleUrl)) {
          return sendJson(res, 400, { error: '请输入完整的 http(s):// 文章链接' });
        }
        const article = await wechatStore.fetchAndSave(mcpBridge, articleUrl, kernel.llmClient);
        return sendJson(res, 200, { ok: true, article, items: wechatStore.list() });
      }

      // 批量重排历史文章（修复早期存下的裸文本）
      if (req.method === 'POST' && pathname === '/api/wechat/articles/reformat-all') {
        const results: Array<{ id: string; title: string; changed: boolean; error?: string }> = [];
        for (const item of wechatStore.list()) {
          const r = await wechatStore.reformat(item.id, kernel.llmClient);
          results.push({ id: item.id, title: item.title, changed: r.changed, error: r.error });
        }
        return sendJson(res, 200, {
          ok: true,
          changed: results.filter((r) => r.changed).length,
          total: results.length,
          results,
          items: wechatStore.list(),
        });
      }

      const wxReformatMatch = pathname.match(/^\/api\/wechat\/articles\/([^/]+)\/reformat$/);
      if (wxReformatMatch && req.method === 'POST') {
        const id = decodeURIComponent(wxReformatMatch[1]!);
        const r = await wechatStore.reformat(id, kernel.llmClient);
        const article = r.ok ? await wechatStore.get(id) : null;
        return sendJson(res, 200, { ...r, article: article ?? undefined, items: wechatStore.list() });
      }

      const wxSyncMatch = pathname.match(/^\/api\/wechat\/articles\/([^/]+)\/sync-lbm$/);
      if (wxSyncMatch && req.method === 'POST') {
        const id = decodeURIComponent(wxSyncMatch[1]!);
        const out = await wechatStore.syncToLbm(id);
        return sendJson(res, 200, { ...out, items: wechatStore.list() });
      }

      const wxItemMatch = pathname.match(/^\/api\/wechat\/articles\/([^/]+)$/);
      if (wxItemMatch) {
        const id = decodeURIComponent(wxItemMatch[1]!);
        if (req.method === 'GET') {
          const article = await wechatStore.get(id);
          return article
            ? sendJson(res, 200, { article })
            : sendJson(res, 404, { error: '文章不存在' });
        }
        if (req.method === 'DELETE') {
          const ok = await wechatStore.remove(id);
          return sendJson(res, 200, { ok, items: wechatStore.list() });
        }
      }

      // ── LBM Federated Read / Auto-Routed Write ──────────────
      if (req.method === 'GET' && pathname === '/api/lbm/search') {
        const q = url.searchParams.get('q') ?? '';
        const limit = Number(url.searchParams.get('limit') || 12);
        const hits = await lbmSearch(q, limit);
        return sendJson(res, 200, { hits });
      }

      if (req.method === 'POST' && pathname === '/api/lbm/ingest') {
        const body = await readBody<{ text?: string; ns?: 'notes' | 'chat' | 'stash' | 'kb' }>(req);
        const out = await lbmIngestNote(body.text ?? '', body.ns);
        return sendJson(res, 200, out);
      }

      // ── 记忆复现：展开旧问答原文 / 永久屏蔽某条 ──────────────
      if (req.method === 'GET' && pathname === '/api/recall/detail') {
        const refId = url.searchParams.get('refId') ?? '';
        const out = await lbmRecall(refId);
        return sendJson(res, 200, out);
      }

      if (req.method === 'GET' && pathname === '/api/recall/filters') {
        return sendJson(res, 200, { items: recallDismissStore.list() });
      }
      if (req.method === 'POST' && (pathname === '/api/recall/dismiss' || pathname === '/api/recall/restore')) {
        const body = await readBody<{ refId?: string; reason?: string }>(req);
        const id = typeof body.refId === 'string' ? body.refId.trim() : '';
        if (!/^[a-z0-9_][\w.:-]{0,179}$/i.test(id)) throw new HttpError(400, '无效的记忆编号');
        await recallDismissStore.update(id, pathname.endsWith('/restore') ? null :
          body.reason === 'stale' ? 'stale' : 'irrelevant');
        return sendJson(res, 200, { ok: true, items: recallDismissStore.list() });
      }

      // ── Schedules & Proactive Execution History ─────────────
      if (req.method === 'GET' && pathname === '/api/schedules') {
        return sendJson(res, 200, { items: await loadSchedules() });
      }

      if (req.method === 'GET' && pathname === '/api/schedules/runs') {
        return sendJson(res, 200, { items: await loadScheduleRuns() });
      }

      const schRunMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/run$/);
      if (schRunMatch && req.method === 'POST') {
        const id = decodeURIComponent(schRunMatch[1]!);
        const all = await loadSchedules();
        const found = all.find((x) => x.id === id);
        if (!found) return sendJson(res, 404, { error: '未找到该定时任务' });
        const out = await executeScheduleAndRecord(found, 'manual');
        return sendJson(res, 200, { ok: true, ...out });
      }

      if (req.method === 'POST' && pathname === '/api/schedules') {
        const body = await readBody<{ items?: ScheduleItem[] }>(req);
        const items = Array.isArray(body.items) ? body.items : [];
        for (const item of items) {
          const check = validateScheduleRule(item.cron ?? '');
          if (!check.ok) {
            return sendJson(res, 400, { error: check.error || '定时规则格式不正确' });
          }
        }
        await fs.writeFile(schedulesFile, JSON.stringify({ version: 1, items }, null, 2), 'utf8');
        return sendJson(res, 200, { ok: true, items });
      }

      sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      log('API error:', pathname, (err as Error).message);
      sendJson(res, 500, { error: (err as Error).message });
    }
  });

  process.on('uncaughtException', (err) => log('uncaughtException:', err.message));
  process.on('unhandledRejection', (err) => log('unhandledRejection:', String(err)));

  const scheduler = new BackgroundScheduler({
    // 画像功能当前已暂缓移出主导航，暂停每日 18:00 后台静默进化，避免空耗 token 或静默报错
    getProfileAutoConfig: () => ({
      enabled: false,
      hour: 18,
    }),
    runProfileAutoEvolve: async () => {
      const out = await runPersonaEvolution('auto-18:00');
      log(
        `每日自动画像更新完成 -> v${out.profile.version} (Lv.${out.profile.level}), 新解锁: ${out.newlyUnlocked.join('、') || '无'}`,
      );
    },
    loadSchedules,
    runScheduleTask: async (task) => {
      await executeScheduleAndRecord(task, 'auto');
    },
    log,
    stateFile: path.join(homeDir, 'scheduler-state.json'),
  });
  scheduler.start();

  const shutdown = () => {
    scheduler.stop();
    mcpBridge.closeAll();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(PORT, HOST, () => {
    log(`Kernel API server ready on http://${HOST}:${PORT}`);
  });
}

main().catch((err) => {
  log('Fatal startup error:', err);
  process.exit(1);
});
