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
  AskFn,
  CapabilityHost,
  CapabilityResult,
  ConsentFn,
  KernelResponse,
  SessionContext,
} from './contract.js';
import { BypassApproval, describePermissions } from './contract.js';
import { CapabilityRegistry } from './registry.js';
import { Agent, enforceEvidenceContract, type AgentStreamEvent, type ModelPlanEntry } from './agent.js';
import { MemoryStore } from './memory.js';
import { SkillStore } from './skills.js';
import { ProfileStore } from './profile.js';
import { ConsentStore } from './consent.js';
import { LLMClient } from './llm.js';
import { expandFallbacks, inferVisionSupport, loadConfig, saveConfig, type XiaohuluConfig } from './config.js';
import {
  LbmNativeHarness,
  type HarnessConfig,
  type HarnessRuntimeProviders,
} from './harness/pipeline.js';
import { isWechatOaTurn } from './harness/oa-guard.js';

import { weatherCapability } from '../capabilities/weather.js';
import { timeCapability } from '../capabilities/time.js';
import { newsCapability } from '../capabilities/news.js';
import { localFileCapability } from '../capabilities/local-file.js';
import { amapCapability } from '../capabilities/amap.js';
import { createMemoryCapability } from '../capabilities/memory.js';
import { lbmSearchCapability } from '../capabilities/lbm-memory.js';
import { createClipboardCapability, ClipStore } from '../capabilities/clipboard.js';
import { createAskUserCapability } from '../capabilities/ask-user.js';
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
  /**
   * 确认闸口。桌面应用传入（弹确认卡片）；纯逻辑测试不传。
   *
   * 不传时**一律拒绝**需要授权的调用 —— 见 contract.ts 的 askConsent。
   * 这个方向的默认值是刻意的：一个跑在纯 Node 里的内核没有能力去问任何人，
   * 那它就不该替用户做需要授权的决定。
   */
  consent?: ConsentFn;
  /**
   * 反问通道。桌面应用传入（弹问题卡片）；纯逻辑测试不传。
   *
   * 不传时能力的「反问」一律返回「问不到」（见 contract.ts 的 askUser），
   * 而不是空答案 —— 一个跑在纯 Node 里的内核没有真人可问，
   * 它就不该把「没人可问」当成「用户说了 XX」继续往下推。
   */
  ask?: AskFn;
}

export interface KernelStatus {
  llmConfigured: boolean;
  llmModel: string | null;
  llmBaseURL: string | null;
  /** 人类可读的标识，如「DeepSeek 官方 · deepseek-chat」 */
  llmLabel?: string | null;
  /** 已配置的供应商（按尝试顺序） */
  llmProviders?: Array<{ name: string; baseURL: string; model: string; fallbacks?: string[]; vision?: boolean }>;
  /** 当前供应商列表中是否有支持多模态识图的模型 */
  visionSupported?: boolean;
  /** 将用于识图的模型名称 */
  visionModel?: string | null;
  capabilities: Array<{
    id: string;
    name: string;
    description: string;
    fast: boolean;
    /** 该能力需要哪些权限（位标志，0 = 不碰本机任何东西） */
    permissions: number;
    /** 需要确认的能力 id 列表（供状态面板显示） */
    needsConsent: boolean;
  }>;
  memoryStats: Record<string, number>;
  homeDir: string;
  /**
   * 唤入方式（双击 Ctrl / Alt+Space）的可用性。
   *
   * 为什么放进内核状态：这两个热键**在部分机器上真的起不来**
   * （实测某台机器上 Alt+Space 注册失败、双击 Ctrl 自检读不到按键）。
   * 界面上却写着「双击 Ctrl 唤入」—— 用户按半天没反应，只能自己猜是不是坏了。
   *
   * 内核本身不碰热键，这里只是一块**由宿主填写**的位置：
   * 桌面应用在托盘状态更新时把真实结果塞进来，纯 Node 测试不填（为 undefined）。
   */
  hotkeys?: HotkeyStatus;
  /**
   * 永久授权记录（用户点过「以后都允许」的那些）。
   *
   * 放进状态的理由和 permissions 一样：**用户有权知道自己给过什么永久许可**。
   * 一个只会在弹窗里出现的授权，事后就再也找不到了。
   */
  consents?: Array<{ capabilityId: string; permissions: number; label: string }>;
}

/** 唤入方式的真实可用性（由宿主填写，见 KernelStatus.hotkeys）。 */
export interface HotkeyStatus {
  /** 双击 Ctrl 是否真的能读到按键 */
  doubleCtrl: boolean;
  /** Alt+Space 是否注册成功 */
  altSpace: boolean;
  /** 双击 Ctrl 的自检命中次数（0 = 环境读不到按键） */
  selfcheckHits?: number;
}

export class Kernel {
  readonly registry: CapabilityRegistry;
  readonly memory: MemoryStore;
  readonly skills: SkillStore;
  readonly profile: ProfileStore;
  readonly clipboard: ClipStore;
  /** LBM-Native 内置无损执行管线（零外部 Hook 注入、零有损压缩） */
  readonly harness: LbmNativeHarness;
  /** 授权记录 —— 用户点了「以后都允许」之后，这里和磁盘上都会留下 */
  readonly consent: ConsentStore;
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
  /** 唤入方式状态 —— 由宿主填写，见 setHotkeyStatus() */
  private hotkeys?: HotkeyStatus;

  constructor(opts: KernelOptions = {}) {
    this.opts = opts;
    this.host = opts.host;
    this.homeDir = opts.homeDir ?? path.join(os.homedir(), '.xiaohulu');

    this.registry = new CapabilityRegistry();
    this.memory = new MemoryStore(this.homeDir);
    this.skills = new SkillStore(this.homeDir);
    this.profile = new ProfileStore(this.homeDir);
    this.consent = new ConsentStore(this.homeDir);
    this.clipboard = new ClipStore(this.homeDir);
    this.harness = new LbmNativeHarness();

    // ── 能力装配点（搜索与抓网页由 dsh-search MCP 自动挂载） ──
    this.registry.registerAll([
      timeCapability,
      weatherCapability,
      newsCapability,
      amapCapability,
      localFileCapability,
      createClipboardCapability(this.clipboard),
      createMemoryCapability(this.memory),
      lbmSearchCapability,
      createAskUserCapability(),
      createHelpCapability(this.registry),
    ]);
    // ────────────────────────────────────────────────────────

    // LLM 在 init() 里异步装配（需要自动发现）
    this.agent = new Agent({
      registry: this.registry,
      llm: null,
      memory: this.memory,
      skills: this.skills,
      profile: this.profile,
      harness: this.harness,
      host: this.host,
      consent: this.opts.consent,
      ask: this.opts.ask,
    });
  }

  async init(): Promise<void> {
    await fs.mkdir(this.homeDir, { recursive: true });
    await this.memory.load();
    await this.skills.load();
    await this.profile.load();
    await this.consent.load();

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
      vision: p.vision,
    }));

    if (this.config?.harness) {
      this.harness.updateConfig(this.config.harness);
    }

    this.agent = new Agent({
      registry: this.registry,
      llm: this.llm,
      memory: this.memory,
      skills: this.skills,
      profile: this.profile,
      harness: this.harness,
      modelPlan: this.modelPlan,
      host: this.host,
      consent: this.opts.consent,
      ask: this.opts.ask,
    });
    this.ready = true;
  }

  setHarnessProviders(providers: HarnessRuntimeProviders): void {
    this.harness.setProviders(providers);
  }

  async updateHarnessConfig(patch: Partial<HarnessConfig>): Promise<HarnessConfig> {
    const next = this.harness.updateConfig(patch);
    const currentCfg = this.config ?? (await loadConfig(this.homeDir));
    currentCfg.harness = next;
    this.config = currentCfg;
    await saveConfig(currentCfg, this.homeDir);
    return next;
  }

  /** 当前模型名（可能因自动降级而变化）。 */
  get currentModel(): string | null {
    return this.agent.model;
  }

  /** 当前活跃 LLM 客户端（供画像提炼、文件目录诊断、公众号摘要复用）。 */
  get llmClient(): LLMClient | null {
    return this.llm;
  }

  /**
   * 处理一条用户输入 —— 入口唯一需要调用的方法。
   *
   * 全部交给 Agent：模型自己决定调哪个工具、传什么参数。
   */
  async handle(
    utterance: string,
    onEvent?: (ev: AgentStreamEvent) => void,
    images?: string[],
    opts?: { signal?: AbortSignal },
  ): Promise<KernelResponse> {
    if (!this.ready) await this.init();

    const hasImages = Array.isArray(images) && images.length > 0;
    const trimmed = utterance.trim() || (hasImages ? '请识别并详细解读这张图片的内容' : '');
    if (!trimmed) {
      const emptyResp: KernelResponse = {
        route: 'fallback',
        capabilityId: null,
        result: {
          answer: '说点什么吧。',
          evidence: [{ grade: 'none', label: '空输入' }],
          confidence: 0,
        },
      };
      onEvent?.({ type: 'done', response: emptyResp });
      return emptyResp;
    }

    const response = await this.agent.run(trimmed, this.history, onEvent, images, opts?.signal);

    if (response.aborted || opts?.signal?.aborted) {
      if (opts?.signal?.aborted) response.aborted = true;
      return response;
    }

    // 证据契约校验
    enforceEvidenceContract(response.capabilityId, response.result, (response.notes ??= []));

    // 记忆召回记录
    const recalled = this.memory.recall(trimmed, 4);
    if (recalled.length > 0) {
      response.notes!.push(
        `注入 ${recalled.length} 条记忆: ${recalled.map((r) => r.text.slice(0, 16)).join(' | ')}`,
      );
    }

    // 阶段 3：PostTurn 异步无损归档进 LBM chat 抽屉（替代传统有损压缩）
    this.harness.postTurnArchive(trimmed, response.result.answer, {
      hasImages,
      route: response.route,
      usedWechatOa: isWechatOaTurn(trimmed, response.result.answer, response.result.data),
      resultData: response.result.data,
    });

    // 仅在内存保留极薄的微热窗上限（最多 2 轮 = 4 条），防止上下文膨胀
    this.history.push({ role: 'user', text: trimmed });
    this.history.push({ role: 'assistant', text: response.result.answer });
    if (this.history.length > 4) this.history = this.history.slice(-4);

    return response;
  }

  async status(): Promise<KernelStatus> {
    const visionEntry = this.modelPlan.find((p) => inferVisionSupport(p.model, p.vision));
    return {
      llmConfigured: this.llm !== null,
      llmModel: this.llm ? this.llm.model : null,
      llmBaseURL: this.llm ? this.llm.baseURL : null,
      llmLabel: this.llm ? this.llm.label : null,
      llmProviders: (this.config?.providers ?? []).map((p) => ({
        name: p.name,
        baseURL: p.baseURL,
        model: p.model,
        fallbacks: p.fallbacks,
        vision: inferVisionSupport(p.model, p.vision),
      })),
      visionSupported: Boolean(visionEntry),
      visionModel: visionEntry ? `${visionEntry.name ?? ''} · ${visionEntry.model}`.replace(/^\s*·\s*/, '') : null,
      capabilities: this.registry.list().map((c) => {
        const perms = c.permissions ?? 0;
        return {
          id: c.id,
          name: c.name,
          description: c.description,
          fast: !!c.routing.fastPath,
          permissions: perms,
          needsConsent: perms > BypassApproval,
        };
      }),
      memoryStats: this.memory.stats(),
      homeDir: this.homeDir,
      hotkeys: this.hotkeys,
      consents: this.consent.list().map((g) => ({
        capabilityId: g.capabilityId,
        permissions: g.permissions,
        label: describePermissions(g.permissions).join('、'),
      })),
    };
  }

  /** 撤销某个能力的永久授权（用户在状态面板里点「收回」）。 */
  async revokeConsent(capabilityId: string): Promise<boolean> {
    return this.consent.revoke(capabilityId);
  }

  /**
   * 由宿主（桌面应用）填入唤入方式的真实状态。
   *
   * 热键归主进程管，内核不碰 —— 但界面要显示「真的能用吗」，
   * 所以让它搭一次 status() 的车，避免为一个布尔值再加一条 IPC 通道。
   */
  setHotkeyStatus(h: HotkeyStatus): void {
    this.hotkeys = h;
  }

  /** 快捷切换当前主力模型（无需打开设置或手动拖拽排序，保留所有 API Key 与备用列表）。 */
  async switchActiveModel(target: { baseURL?: string; model?: string; providerIndex?: number }): Promise<KernelStatus> {
    const cfg = await loadConfig(this.homeDir);
    if (!cfg.providers.length) {
      throw new Error('尚未配置任何 AI 模型供应商');
    }
    const norm = (u?: string) => (u ?? '').trim().replace(/\/+$/, '');
    const wantBase = norm(target.baseURL);
    const wantModel = (target.model ?? '').trim();

    let idx = typeof target.providerIndex === 'number' ? target.providerIndex : -1;
    if (idx < 0 || idx >= cfg.providers.length) {
      // Exact match on baseURL + primary model first
      idx = cfg.providers.findIndex((p) => norm(p.baseURL) === wantBase && (!wantModel || p.model === wantModel));
    }
    if (idx < 0 && wantBase) {
      // Match provider where wantModel is in fallbacks (or same baseURL)
      idx = cfg.providers.findIndex(
        (p) => norm(p.baseURL) === wantBase && (p.fallbacks ?? []).includes(wantModel),
      );
      if (idx < 0) {
        idx = cfg.providers.findIndex((p) => norm(p.baseURL) === wantBase);
      }
    }
    if (idx < 0 && wantModel) {
      idx = cfg.providers.findIndex((p) => p.model === wantModel || (p.fallbacks ?? []).includes(wantModel));
    }
    if (idx < 0) {
      throw new Error(`未找到目标模型：${wantModel || wantBase}`);
    }

    const picked = { ...cfg.providers[idx]! };
    if (wantModel && picked.model !== wantModel) {
      const prevPrimary = picked.model;
      const prevFallbacks = (picked.fallbacks ?? []).filter((m) => m && m !== wantModel && m !== prevPrimary);
      picked.model = wantModel;
      picked.fallbacks = prevPrimary ? [prevPrimary, ...prevFallbacks] : prevFallbacks;
    }

    const nextProviders = [picked, ...cfg.providers.filter((_, i) => i !== idx)];
    cfg.providers = nextProviders;
    await saveConfig(cfg, this.homeDir);
    return this.reloadLLM();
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
      vision: p.vision,
    }));

    this.agent = new Agent({
      registry: this.registry,
      llm: this.llm,
      memory: this.memory,
      skills: this.skills,
      profile: this.profile,
      harness: this.harness,
      modelPlan: this.modelPlan,
      host: this.host,
      consent: this.opts.consent,
      ask: this.opts.ask,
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
    return cap.run({
      utterance,
      params: {},
      host: this.host,
      consent: this.opts.consent,
      ask: this.opts.ask,
    });
  }
}

export { saveConfig };
export type { AgentStreamEvent };
