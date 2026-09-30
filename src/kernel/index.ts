/**
 * 内核组装 —— 唯一的能力挂载点。
 *
 * 加一个新能力 = 在这里 import + registerAll 一行。
 * 不需要改界面、不需要改路由、不需要改其他能力。
 */

import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';

import type {
  CapabilityHost,
  CapabilityResult,
  KernelResponse,
  SessionContext,
} from './contract.js';
import { CapabilityRegistry } from './registry.js';
import { Agent, enforceEvidenceContract, type ModelPlanEntry } from './agent.js';
import { MemoryStore } from './memory.js';
import { LLMClient } from './llm.js';
import { expandFallbacks, loadConfig, saveConfig, type XiaohuluConfig } from './config.js';

import { weatherCapability } from '../capabilities/weather.js';
import { timeCapability } from '../capabilities/time.js';
import { newsCapability } from '../capabilities/news.js';
import { webSearchCapability } from '../capabilities/web-search.js';
import { localFileCapability } from '../capabilities/local-file.js';
import { tavilyUsageCapability } from '../capabilities/tavily-usage.js';
import { createMemoryCapability } from '../capabilities/memory.js';
import { createHelpCapability } from '../capabilities/help.js';

export interface KernelOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** 注入 LLM（测试用）；传 null 强制无模型 */
  llm?: LLMClient | null;
  /** 跳过自动发现（测试用） */
  skipDiscovery?: boolean;
  /** 宿主能力（打开浏览器等）。桌面应用传入；纯逻辑测试可不传。 */
  host?: CapabilityHost;
}

export interface KernelStatus {
  llmConfigured: boolean;
  llmModel: string | null;
  llmBaseURL: string | null;
  /** 人类可读的标识，如「DeepSeek 官方 · deepseek-chat」 */
  llmLabel?: string | null;
  /** 已配置的供应商（按尝试顺序） */
  llmProviders?: Array<{ name: string; baseURL: string; model: string }>;
  capabilities: Array<{ id: string; name: string; description: string; fast: boolean }>;
  memoryStats: Record<string, number>;
  homeDir: string;
}

export class Kernel {
  readonly registry: CapabilityRegistry;
  readonly memory: MemoryStore;
  readonly homeDir: string;
  private agent!: Agent;
  private llm: LLMClient | null = null;
  private config: XiaohuluConfig | null = null;
  private history: SessionContext['history'] = [];
  private ready = false;
  private opts: KernelOptions;
  /** 宿主能力（打开浏览器看详报）。桌面应用注入，纯逻辑测试时为 undefined。 */
  private host?: CapabilityHost;
  /** 模型降级计划（跨 provider 展开后的扁平列表） */
  private modelPlan: ModelPlanEntry[] = [];

  constructor(opts: KernelOptions = {}) {
    this.opts = opts;
    this.host = opts.host;
    this.homeDir = opts.homeDir ?? path.join(os.homedir(), '.xiaohulu');

    this.registry = new CapabilityRegistry();
    this.memory = new MemoryStore(this.homeDir);

    // ── 能力装配点 ──────────────────────────────────────
    this.registry.registerAll([
      timeCapability,
      weatherCapability,
      newsCapability,
      webSearchCapability,
      localFileCapability,
      tavilyUsageCapability,
      createMemoryCapability(this.memory),
      createHelpCapability(this.registry),
    ]);
    // ────────────────────────────────────────────────────

    // LLM 在 init() 里异步装配（需要自动发现）
    this.agent = new Agent({
      registry: this.registry,
      llm: null,
      memory: this.memory,
      host: this.host,
    });
  }

  async init(): Promise<void> {
    await fs.mkdir(this.homeDir, { recursive: true });
    await this.memory.load();

    if (this.opts.llm !== undefined) {
      this.llm = this.opts.llm;
    } else if (this.opts.skipDiscovery) {
      this.llm = null;
    } else {
      this.config = await loadConfig(this.homeDir);
      const first = this.config.providers[0];
      if (first) {
        this.llm = new LLMClient({
          baseURL: first.baseURL,
          apiKey: first.apiKey,
          model: first.model,
          name: first.name,
          requiresKey: first.requiresKey,
          timeoutMs: first.timeoutMs ?? 60_000,
        });
      }
    }

    // 降级链 = 跨 provider 展开（一个端点整体挂了要能切到另一个端点）
    this.modelPlan = expandFallbacks(this.config?.providers ?? []).map((p) => ({
      model: p.model,
      baseURL: p.baseURL,
      apiKey: p.apiKey,
      name: p.name,
      timeoutMs: p.timeoutMs,
    }));

    this.agent = new Agent({
      registry: this.registry,
      llm: this.llm,
      memory: this.memory,
      modelPlan: this.modelPlan,
      host: this.host,
    });
    this.ready = true;
  }

  /** 当前模型名（可能因自动降级而变化）。 */
  get currentModel(): string | null {
    return this.agent.model;
  }

  /**
   * 处理一条用户输入 —— 入口唯一需要调用的方法。
   *
   * 全部交给 Agent：模型自己决定调哪个工具、传什么参数。
   */
  async handle(utterance: string): Promise<KernelResponse> {
    if (!this.ready) await this.init();

    const trimmed = utterance.trim();
    if (!trimmed) {
      return {
        route: 'fallback',
        capabilityId: null,
        result: {
          answer: '说点什么吧。',
          evidence: [{ grade: 'none', label: '空输入' }],
          confidence: 0,
        },
      };
    }

    const response = await this.agent.run(trimmed, this.history);

    // 证据契约校验
    enforceEvidenceContract(response.capabilityId, response.result, (response.notes ??= []));

    // 记忆召回记录
    const recalled = this.memory.recall(trimmed, 4);
    if (recalled.length > 0) {
      response.notes!.push(
        `注入 ${recalled.length} 条记忆: ${recalled.map((r) => r.text.slice(0, 16)).join(' | ')}`,
      );
    }

    this.history.push({ role: 'user', text: trimmed });
    this.history.push({ role: 'assistant', text: response.result.answer });
    if (this.history.length > 20) this.history = this.history.slice(-20);

    return response;
  }

  async status(): Promise<KernelStatus> {
    return {
      llmConfigured: this.llm !== null,
      llmModel: this.llm ? this.llm.model : null,
      llmBaseURL: this.llm ? this.llm.baseURL : null,
      llmLabel: this.llm ? this.llm.label : null,
      llmProviders: (this.config?.providers ?? []).map((p) => ({
        name: p.name,
        baseURL: p.baseURL,
        model: p.model,
      })),
      capabilities: this.registry.list().map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        fast: !!c.routing.fastPath,
      })),
      memoryStats: this.memory.stats(),
      homeDir: this.homeDir,
    };
  }

  /** 重新加载配置并重建 LLM（改完 config.json 后可调用）。 */
  async reloadLLM(): Promise<KernelStatus> {
    this.config = await loadConfig(this.homeDir);
    const first = this.config.providers[0];
    this.llm = first
      ? new LLMClient({
          baseURL: first.baseURL,
          apiKey: first.apiKey,
          model: first.model,
          name: first.name,
          requiresKey: first.requiresKey,
          timeoutMs: first.timeoutMs ?? 60_000,
        })
      : null;

    this.modelPlan = expandFallbacks(this.config.providers).map((p) => ({
      model: p.model,
      baseURL: p.baseURL,
      apiKey: p.apiKey,
      name: p.name,
      timeoutMs: p.timeoutMs,
    }));

    this.agent = new Agent({
      registry: this.registry,
      llm: this.llm,
      memory: this.memory,
      modelPlan: this.modelPlan,
      host: this.host,
    });
    return this.status();
  }

  /** 自检：模型是否真的能应答。 */
  async checkLLM(): Promise<{ ok: boolean; detail: string; model: string | null }> {
    if (!this.llm) return { ok: false, detail: '未配置模型', model: null };
    const r = await this.llm.ping();
    return { ok: r.ok, detail: r.detail, model: r.model };
  }

  async invoke(capabilityId: string, utterance: string): Promise<CapabilityResult> {
    const cap = this.registry.get(capabilityId);
    if (!cap) throw new Error(`未知能力: ${capabilityId}`);
    return cap.run({ utterance, params: {}, host: this.host });
  }
}

export { saveConfig };
