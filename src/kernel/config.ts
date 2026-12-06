/**
 * 模型配置 —— 小葫芦自己决定用哪个大模型。
 *
 * 设计原则：**不把命脉押在别人的应用上。**
 *
 * 早期版本写死了某个本机应用的内置网关，结果是：
 * 那个应用不开，小葫芦就哑了 —— 用户不可能天天记得开另一个软件。
 * 而且路径写死在开发者机器上，别人 clone 下来根本跑不了。
 * 现在这里只是一份**候选清单**：挨个探测，谁通用谁。
 * 而且那个路径写死在开发者机器上，代码传到 git 后别人完全用不了。
 *
 * 现在改成通用 provider 体系：
 *   · 任意 OpenAI 兼容端点都能接（本地 llama.cpp/Ollama/vLLM、云端各家）
 *   · 多个 provider 可同时配置，按顺序自动故障转移
 *   · 密钥只存用户 home 目录，绝不进项目
 *
 * 配置位置（优先级从高到低）：
 *   1. 环境变量 XIAOHULU_LLM_*
 *   2. ~/.xiaohulu/config.json
 *   3. 自动发现（本机常见端点 + 已知位置的 key）
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { HarnessConfig } from './harness/types.js';

/** 一个模型供应商。 */
export interface LLMProvider {
  /** 展示名，如「DeepSeek 官方」「本机 llama.cpp」 */
  name: string;
  /** OpenAI 兼容端点，如 https://api.deepseek.com/v1 */
  baseURL: string;
  /** 模型名，如 deepseek-chat */
  model: string;
  /** 备用模型名（同一个端点上的其它模型），主模型挂了依次试 */
  fallbacks?: string[];
  /** 该端点是否需要密钥（本机端点常不需要） */
  apiKey?: string;
  /** 是否需要 key（false = 本机无鉴权端点） */
  requiresKey?: boolean;
  /** 单次请求超时 */
  timeoutMs?: number;
  /** 是否是推理模型（内容在 reasoning_content） */
  reasoning?: boolean;
  /** 是否支持多模态图片识图（未显式设置时按模型名自动推断） */
  vision?: boolean;
  /** 该 provider 的备注，给用户看的 */
  note?: string;
}

/** 根据模型名或显式开关判断该 provider 是否支持 OpenAI image_url 多模态识图。 */
export function inferVisionSupport(model: string, explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit;
  const m = (model || '').trim().toLowerCase();
  if (!m) return false;
  if (m.includes('deepseek-chat') || m.includes('deepseek-reasoner')) return false;
  return /(-vl\b|vl-|vision|gpt-4o|gpt-4\.1|gpt-4-turbo|chatgpt-4o|\bo1\b|\bo3\b|o4-mini|claude-3|claude-sonnet-4|claude-opus-4|gemini|pixtral|llava|minicpm-v|internvl|yi-vision|step-1v|kimi-latest|kimi-k2\.5|qwen2\.5vl|qwen3-vl|gemma3)/i.test(
    m,
  );
}

export interface XiaohuluConfig {
  version: number;
  /** 按顺序尝试的供应商列表 —— 第一个挂了自动切下一个 */
  providers: LLMProvider[];
  /** LBM-Native 内置无损管线配置（零注入、零压缩） */
  harness?: Partial<HarnessConfig>;
  /** 上次自动发现时间 */
  discoveredAt?: number;
  updatedAt?: number;
}

const DEFAULT_CONFIG: XiaohuluConfig = { version: 2, providers: [] };

/**
 * 已知的公开端点 —— 只作为**自动发现的候选**，不是写死的依赖。
 * 用户随时可以在 config.json 里改成自己的。
 */
const KNOWN_ENDPOINTS: Array<{
  name: string;
  baseURL: string;
  model: string;
  keyNames: string[];
  reasoning?: boolean;
  note?: string;
}> = [
  {
    name: '本机（OpenAI 兼容）',
    baseURL: 'http://127.0.0.1:7863/v1',
    // 留空 = 探测时从端点 /models 列表里挑一个对话模型
    model: '',
    keyNames: ['XIAOHULU_LLM_API_KEY'],
    note: '本机 7863 端口的 OpenAI 兼容服务',
  },
  {
    name: 'Ollama（本机）',
    baseURL: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    keyNames: [],
    note: '本机 Ollama，默认无需密钥',
  },
  {
    name: 'llama.cpp（本机）',
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'local-model',
    keyNames: [],
    note: '本机 llama.cpp server，默认无需密钥',
  },
  {
    name: 'LM Studio（本机）',
    baseURL: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    keyNames: [],
    note: '本机 LM Studio，默认无需密钥',
  },
  {
    name: 'DeepSeek 官方',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyNames: ['DEEPSEEK_API_KEY', 'XIAOHULU_LLM_API_KEY'],
  },
  {
    name: '阿里云百炼（通义）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyNames: ['DASHSCOPE_API_KEY'],
  },
  {
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    keyNames: ['ZHIPU_API_KEY', 'GLM_API_KEY'],
  },
  {
    name: '月之暗面 Kimi',
    baseURL: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    keyNames: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  },
  {
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyNames: ['OPENAI_API_KEY'],
  },
  {
    name: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    keyNames: ['SILICONFLOW_API_KEY'],
  },
];

/**
 * 可能存着密钥的文件。
 *
 * ⚠ 绝不包含开发者机器上的绝对路径 —— 那种写法传到 git 后
 * 对别人毫无意义，还会泄露你的目录结构。
 */
function candidateKeyFiles(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.xiaohulu', '.env'), // 小葫芦自己的
    path.join(home, '.env'),              // 通用的
  ];
}

/** 从 .env 风格文件里抠出所有 KEY=VALUE。 */
async function readEnvFile(file: string): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const out: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2]!.trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (v) out[m[1]!] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** 收集本机所有可用的密钥，按名字索引。 */
export async function collectKeys(): Promise<Record<string, string>> {
  const merged: Record<string, string> = {};

  // 环境变量
  for (const [k, v] of Object.entries(process.env)) {
    if (v && /(_API_KEY|_KEY)$/.test(k)) merged[k] = v;
  }

  // 已知文件（不覆盖已有的）
  for (const f of candidateKeyFiles()) {
    const vals = await readEnvFile(f);
    for (const [k, v] of Object.entries(vals)) {
      if (!merged[k]) merged[k] = v;
    }
  }

  return merged;
}

/** 端点是否为本机（本机端点通常无需密钥）。 */
export function isLocalEndpoint(baseURL: string): boolean {
  try {
    const h = new URL(baseURL).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0';
  } catch {
    return false;
  }
}

/** 从 keys 里按候选顺序挑一个。 */
function pickKey(names: string[], keys: Record<string, string>): string | undefined {
  for (const n of names) if (keys[n]) return keys[n];
  return undefined;
}

/** 探测端点是否活着（快速失败，不阻塞启动）。 */
async function probe(baseURL: string, apiKey: string | undefined, timeoutMs = 3000): Promise<boolean> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, { headers, signal: c.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** 列出某个端点上的可用模型名（用于本地端点自动挑一个）。 */
async function listModels(baseURL: string, apiKey?: string, timeoutMs = 4000): Promise<string[]> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, { headers, signal: c.signal });
    if (!res.ok) return [];
    const j = (await res.json()) as { data?: Array<{ id?: string }> };
    return (j.data ?? []).map((m) => m.id).filter((x): x is string => !!x);
  } catch {
    return [];
  } finally {
    clearTimeout(t);
  }
}

export function configPath(homeDir?: string): string {
  return path.join(homeDir ?? path.join(os.homedir(), '.xiaohulu'), 'config.json');
}

/**
 * 加载配置。
 * 顺序：环境变量 → config.json → 自动发现。
 */
export async function loadConfig(homeDir?: string): Promise<XiaohuluConfig> {
  const file = configPath(homeDir);

  // ── 1. 环境变量完全指定时优先 ──
  const envBase = process.env.XIAOHULU_LLM_BASE_URL;
  const envModel = process.env.XIAOHULU_LLM_MODEL;
  if (envBase && envModel) {
    return {
      version: 2,
      providers: [
        {
          name: '环境变量指定',
          baseURL: envBase,
          model: envModel,
          apiKey: process.env.XIAOHULU_LLM_API_KEY,
          requiresKey: !isLocalEndpoint(envBase),
          timeoutMs: Number(process.env.XIAOHULU_LLM_TIMEOUT ?? 60000),
        },
      ],
    };
  }

  // ── 2. 已有配置文件 ──
  try {
    const raw = await fs.readFile(file, 'utf8');
    const cfg = JSON.parse(raw);

    // 兼容 v1 的单 llm 结构（老用户平滑升级）
    if (cfg?.llm && !cfg.providers) {
      const migrated: XiaohuluConfig = {
        version: 2,
        providers: [
          {
            name: '默认',
            baseURL: cfg.llm.baseURL,
            model: cfg.llm.model,
            apiKey: cfg.llm.apiKey,
            fallbacks: cfg.llm.modelFallbacks,
            timeoutMs: cfg.llm.timeoutMs ?? 60000,
            reasoning: cfg.llm.reasoning,
          },
        ],
        discoveredAt: cfg.discoveredAt,
        updatedAt: Date.now(),
      };
      await saveConfig(migrated, homeDir);
      return migrated;
    }

    if (Array.isArray(cfg?.providers) && cfg.providers.length > 0) {
      return cfg as XiaohuluConfig;
    }
  } catch {
    // 没有配置文件 → 走自动发现
  }

  // ── 3. 自动发现 ──
  const discovered = await discover();
  if (discovered.providers.length > 0) {
    await saveConfig(discovered, homeDir);
  }
  return discovered;
}

/** 探测本机可用的端点，返回能用的 provider 列表。 */
export async function discover(): Promise<XiaohuluConfig> {
  const keys = await collectKeys();
  const providers: LLMProvider[] = [];

  for (const ep of KNOWN_ENDPOINTS) {
    const local = isLocalEndpoint(ep.baseURL);
    const key = pickKey(ep.keyNames, keys);

    // 云端端点没密钥 → 直接跳过（探也探不通）
    if (!local && !key) continue;

    let alive = await probe(ep.baseURL, key);
    if (!alive) continue;

    // 没指定模型名 → 从端点列表里挑第一个
    let model = ep.model;
    if (!model) {
      const models = await listModels(ep.baseURL, key);
      if (models.length === 0) continue;
      // 优先挑看起来像对话模型的
      model = models.find((m) => /chat|instruct|flash|pro|plus|mini|qwen|glm|deepseek/i.test(m)) ?? models[0]!;
    }

    providers.push({
      name: ep.name,
      baseURL: ep.baseURL,
      model,
      apiKey: key,
      requiresKey: !local,
      timeoutMs: 60000,
      reasoning: ep.reasoning,
      note: ep.note,
    });
  }

  return {
    version: 2,
    providers,
    discoveredAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export async function saveConfig(cfg: XiaohuluConfig, homeDir?: string): Promise<void> {
  const file = configPath(homeDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  cfg.updatedAt = Date.now();
  await fs.writeFile(file, JSON.stringify(cfg, null, 2), 'utf8');
}

/**
 * 组装出 provider 的降级顺序（跨 provider 展开）。
 *
 * 例：provider A(model=x, fallbacks=[y]) + provider B(model=z)
 *   → [A/x, A/y, B/z]
 * 这样一个端点整体挂了能切到下一个端点，而不是只换模型名。
 */
export function expandFallbacks(providers: LLMProvider[]): LLMProvider[] {
  const out: LLMProvider[] = [];
  for (const p of providers) {
    out.push({ ...p, model: p.model, fallbacks: undefined });
    for (const m of p.fallbacks ?? []) {
      if (m && m !== p.model) out.push({ ...p, model: m, fallbacks: undefined });
    }
  }
  return out;
}
