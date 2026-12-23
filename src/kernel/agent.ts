/**
 * Agent 循环 —— 把模型接成真正的大脑。
 *
 * 这是对第一版的根本修正。
 *
 * 第一版错在：写死「天气关键词 → 调天气函数」，参数还靠正则从话里抠。
 * 结果「杭州未来一周天气」被抠成城市名「杭州未来一周」，
 * 然后一本正经地报「没找到这个地方」—— 不是能力不行，是架构错了。
 *
 * 现在：
 *   · 能力注册为模型的工具（tools），由模型决定调哪个、传什么参数
 *   · 模型可以连续调多个工具、可以基于结果再追问
 *   · 没有能力能处理时，模型用自己的知识直接回答，而不是回一句"我不会"
 *
 * 快路径降级为「没有模型时的兜底」，不再参与正常流程。
 */

import type {
  AskFn,
  Capability,
  CapabilityHost,
  CapabilityResult,
  ConsentFn,
  Evidence,
  KernelResponse,
} from './contract.js';
import {
  askConsent,
  BypassApproval,
  CONFIDENCE_REVIEW_THRESHOLD,
  deniedResult,
  describePermissions,
} from './contract.js';
import type { CapabilityRegistry } from './registry.js';
import { LLMClient, type ChatContentPart, type ChatMessage, type ToolSpec } from './llm.js';
import { inferVisionSupport } from './config.js';
import type { MemoryStore } from './memory.js';
import { TRACK_LABEL } from './memory.js';
import type { SkillStore } from './skills.js';
import type { ProfileStore } from './profile.js';
import { planRecall } from './harness/recall-policy.js';
import type { LbmSearchHit } from './lbm.js';
import { LbmNativeHarness } from './harness/pipeline.js';

/** 单次请求最多几轮工具调用 —— 防止模型绕圈。复杂调研（多源搜索+抓取）需要足够预算。 */
const MAX_TOOL_ROUNDS = 8;

/** 流式执行过程中的实时事件 —— 驱动灵动岛状态播报与活卡片/工作台逐字流式输出。 */
export type AgentStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'recall_hits'; hits: LbmSearchHit[] }
  | { type: 'tool_start'; toolId: string; toolName: string; message: string }
  | { type: 'tool_done'; toolId: string; toolName: string; data?: unknown }
  | { type: 'delta'; text: string }
  | { type: 'done'; response: KernelResponse };

function describeToolAction(capId: string, capName: string, params: Record<string, unknown>): string {
  if (capId === 'weather') {
    const city = params.city ? String(params.city) : '当前城市';
    return `正在查 ${city} 天气与空气质量…`;
  }
  if (capId === 'news') {
    return '正在聚合全网热榜与最新新闻…';
  }
  if (capId.includes('dsh_search') || capId === 'web-search') {
    const q = params.query ? String(params.query).slice(0, 18) : '';
    return q ? `正在搜索「${q}」…` : '正在全网搜索…';
  }
  if (capId.includes('dsh_fetch')) {
    return '正在抓取网页正文…';
  }
  if (capId === 'local-file') {
    return '正在检索本地文件…';
  }
  if (capId === 'amap-maps') {
    return params.mode === 'route' ? '正在用高德地图规划路线与耗时…' : '正在用高德地图检索地点…';
  }
  if (capId === 'lbm-search') {
    const q = params.query ? String(params.query).slice(0, 16) : '';
    return q ? `正在检索 LBM 记忆「${q}」…` : '正在检索 LBM 外挂记忆…';
  }
  if (capId === 'memory') {
    return '正在翻查记忆…';
  }
  return `正在执行 ${capName}…`;
}

/**
 * 降级计划的一项 —— 一个可用的「端点 + 模型」组合。
 *
 * 为什么要跨端点：小葫芦可以同时配多个供应商
 * （本机 Ollama + 云端 DeepSeek）。一个端点整体挂了，
 * 光换模型名没用 —— 得换到另一个端点。
 */
export interface ModelPlanEntry {
  model: string;
  baseURL: string;
  apiKey?: string;
  name?: string;
  timeoutMs?: number;
  vision?: boolean;
}

/**
 * 「它想干什么」—— 确认卡片标题下面那句人话。
 *
 * 卡片上必须能看出**这次具体要做什么**，而不是「网页搜索/想联网」。
 * 「联网」是权限（它凭什么），「搜索「杭州天气」」才是动作（它要做什么）。
 * 用户答的是后者，所以后者必须在前。
 */
function buildActionLabel(cap: Capability<any, any>, params: Record<string, unknown>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');

  if (entries.length === 0) return `执行「${cap.name}」`;

  // 参数值可能很长（一段命令、一个路径），截断是必要的 ——
  // 卡片只有那么宽，塞不下就变成一团糊
  const brief = entries
    .map(([k, v]) => {
      const s = String(v);
      return `${k}=${s.length > 60 ? s.slice(0, 57) + '…' : s}`;
    })
    .join(', ');

  return `用「${cap.name}」处理：${brief}`;
}

/**
 * 卡片上那块等宽小字 —— 真正要被处理的内容原文。
 *
 * 为什么值得单独显示、而不是只写在 action 里：
 * 这一块是用户唯一能"亲眼看见"要发生什么的地方。
 * 将来加了终端命令、文件删除，用户就是靠这一块发现「它要删的是哪个路径」。
 * 所以它必须是**原文**，不加任何概括。
 */
function buildActionDetail(cap: Capability<any, any>, params: Record<string, unknown>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '';

  // 只有一个参数时直接显示它的原文（最常见：一句话、一个路径）
  if (entries.length === 1) {
    const s = String(entries[0]?.[1] ?? '');
    return s.length > 300 ? s.slice(0, 297) + '…' : s;
  }

  return entries.map(([k, v]) => `${k}: ${v}`).join('\n');
}

export interface AgentDeps {
  registry: CapabilityRegistry;
  llm: LLMClient | null;
  memory: MemoryStore;
  skills?: SkillStore;
  profile?: ProfileStore;
  /**
   * 模型降级计划 —— 按顺序尝试的「端点+模型」列表。
   * 不传则退化为「同端点换模型名」的旧行为。
   */
  modelPlan?: ModelPlanEntry[];
  /** 宿主能力（打开浏览器看详报），透传给能力 */
  host?: CapabilityHost;
  /**
   * 确认闸口 —— 权限超过 BypassApproval 的能力执行前要过这一道。
   *
   * 为什么放在 AgentDeps 而不是塞进 CapabilityHost：
   * host 是「能力能请求宿主做什么」（打开浏览器、读剪贴板），
   * consent 是「用户准不准这件事发生」。前者是能力主动索取，
   * 后者是内核施加的约束 —— 混在一起，将来会有人以为不传 host
   * 就等于不用确认。两者缺省行为也刻意相反：没 host 就降级为纯文字，
   * 没 consent 就直接不放行。
   */
  consent?: ConsentFn;
  /**
   * 反问通道 —— 透传给能力，让它们能在信息不足时问用户。
   *
   * 与 consent 并列但**不是同一件事**，别合并：
   * consent 是内核在能力执行**前**施加的关卡（准不准做），
   * ask 是能力在自身执行**中**发起的一次往返（我需要知道一件事）。
   * 缺省行为也不同：没 consent 一律拒绝；没 ask 则如实返回「问不到」，
   * 由能力自己决定是降级还是放弃 —— 内核不替它猜。
   */
  /**
   * LBM-Native 内置无损执行管线（发问前指针自动召回 + 大输出自动卸载 + 零压缩微热窗）。
   */
  harness?: LbmNativeHarness;
  ask?: AskFn;
}

/** 把能力描述成模型能看懂的工具。 */
function capabilityToTool(cap: Capability<any, any>): ToolSpec {
  const props: Record<string, unknown> = {};
  const required: string[] = [];

  for (const p of cap.params ?? []) {
    props[p.name] = {
      type: 'string',
      description: p.description + (p.default !== undefined ? `（默认 ${p.default}）` : ''),
    };
    if (p.required) required.push(p.name);
  }

  /**
   * 把权限要求写进工具描述 —— 这不是给用户看的，是给模型看的。
   *
   * 为什么值得占这几行提示词：模型在决定「要不要调这个工具」时，
   * 如果不知道「调了会弹一个确认框」，它就会在用户只是随口一问时
   * 顺手调一个需要授权的工具，然后用户看到一个莫名其妙的询问。
   * 提前告知，模型会倾向先用不需要授权的手段把话说清楚。
   */
  const need = cap.permissions ?? 0;
  const permNote =
    need > BypassApproval ? `【需要用户确认：${describePermissions(need).join('、')}】` : '';

  return {
    type: 'function',
    function: {
      name: cap.id.replace(/[^a-zA-Z0-9_]/g, '_'),
      description:
        `${cap.description}。` +
        (permNote ? permNote : '') +
        `适用场景示例：${cap.routing.examples.slice(0, 4).join('、')}`,
      parameters: {
        type: 'object',
        properties: props,
        required,
        additionalProperties: false,
      },
    },
  };
}

function buildSystemPrompt(
  registry: CapabilityRegistry,
  memoryBlock: string,
  skillsBlock: string,
  profileBlock: string,
  harnessBlock: string,
): string {
  const tools = registry
    .list()
    .map((c) => `  · ${c.name}（${c.id}）：${c.description}`)
    .join('\n');

  return `你是「小葫芦」，用户桌面上的个人助手。说话简洁、直接、有主见，像一个靠得住的搭档。

## 你的工具
${tools || '  （暂无）'}

需要实时数据（天气、新闻、搜索、抓取网页）时**必须**调用相应工具，不要凭记忆回答。
工具返回的数据里带有真实数值，请忠实转述，不要改动数字。

## 关于「需要确认的工具」
标了【需要用户确认】的工具，调用时会先弹一个询问给用户，得到允许才会执行。
所以：
- 用户没说要做的事，不要主动调这类工具。
- 被拒绝时不要反复重试 —— 那是用户的选择，不是失败。换个不需要授权的方式回答，
  或者直接告诉用户「这件事需要你允许我做 XX」。
- 从工具返回里读到「用户未授权」时，如实转述，不要包装成「做不到」。

## 关于「反问工具」
信息不足时可以用反问工具向用户提问，而不是替他假设一个答案。
但**只在真的影响到结果时问** —— 用户随口一句「帮我搜一下」，
别先问三个问题；能自己判断的就自己判断，判断不了再问。
拿到「未取得回答」时，不要把它当成用户的回答继续往下推，照实说明即可。

## 诚实纪律
- 工具返回失败或为空时，如实说明取不到，**绝不编造数据**。
- 数字、时间、人名必须以工具返回为准。
- 不确定的事就说「不确定」。

## LBM 无损记忆总线（重要）
- 你接入了本地 **LBM（Lossless Block Memory）** 外挂无损记忆库，与用户的 Antigravity / Codex / 微信沉淀共享记忆。
- 下方如出现 \`[LBM Auto-Recall]\` 指针，或工具返回里出现 \`lbmAutoStashed: true\` 与 \`refId\`，说明完整原文已无损存盘；**需要核对原话、代码、数字或细节时，直接调用 \`lbm_search\` 并传入 \`refId\` 展开原文**，不要凭截断摘要猜。
- 每次 \`lbm_search({ refId })\` 只返回一段（约 8000 字符）。**如果返回末尾提示"还有后续"，说明这条原文更长**——涉及后半部分的内容时，请用 \`offset\` 参数继续往后读，直到看到"已读到全文末尾"为止。不要在只读了前段的情况下断言全文没有某个信息。
- 展开 \`refId\` 时**只传目标 refId**，不要同时传其他 refId 或加大范围，否则会读进无关记录。

## 回答风格与易读排版
- 界面支持完整 Markdown 渲染，请用**高扫读性排版**，拒绝一整坨文字墙：
  1. **结论先行**：第一句直接给核心结论，关键数字、涨跌幅、日期、时间点用 **加粗**。
  2. **分点清晰**：有多个原因、时间节点或建议时，用简洁的无序列表（\`-\`），每条控制在 1~2 句，不套“首先/其次/最后”八股文。
  3. **表格对比**：对比多款产品、方案或日程时，优先给一张简短的 Markdown 表格。
  4. **要点提醒**：最重要的风险提醒、操作建议或一句话总结，可用引用块（\`>\`）突出。
- 说人话、克制篇幅，别写无意义的客套话或长篇小作文。
- 用中文，除非用户用别的语言。
${profileBlock ? '\n## 主人画像（长期了解，请顺势贴合但不要刻意背诵）\n' + profileBlock + '\n' : ''}${skillsBlock ? '\n' + skillsBlock + '\n' : ''}${harnessBlock ? '\n## 实时上下文与 LBM 记忆指针\n' + harnessBlock + '\n' : ''}${memoryBlock ? '\n## 关于用户（本地短记）\n' + memoryBlock + '\n' : ''}`;
}

/**
 * 连续失败多少次后触发切换到下一个（端点+模型）。
 *
 * 为什么要降级：任何模型都可能瞬时不可用（限额、过载、网络抖动）。
 * HTTP 层的重试解决抖动；连续两次都失败就该换一个目标 ——
 * 而且可以换到**另一个端点**（本机 Ollama 挂了切云端），
 * 不只是同端点换个模型名。
 */
const FAIL_THRESHOLD = 2;

/**
 * 把模型调用错误翻译成「人话 + 可操作建议」。
 *
 * 为什么需要：用户不关心技术细节，只想知道「为什么不回答、我该怎么办」。
 * 原始错误（ECONNREFUSED / 401 / timeout）对普通人毫无意义。
 */
function explainModelError(msg: string): string {
  const m = msg.toLowerCase();

  // 连不上 —— 最常见，也最需要指路
  if (m.includes('econnrefused') || m.includes('fetch failed') || m.includes('connect')) {
    return (
      '连不上模型服务。\n\n' +
      '如果你配的是本机模型（Ollama / llama.cpp 等），先确认那个服务在跑。\n' +
      '如果是云端模型，检查网络能不能通。\n\n' +
      '想换一个模型：跑 `node scripts/setup-model.mjs` 重新配。'
    );
  }

  if (m.includes('no_healthy_account')) {
    return (
      '模型服务在，但后端账号暂时不可用。\n\n' +
      '这通常是额度或并发受限 —— 等几分钟再试。\n' +
      '想换个模型：`node scripts/setup-model.mjs`。'
    );
  }

  if (m.includes('401') || m.includes('403') || m.includes('unauthorized')) {
    return (
      '鉴权失败 —— API key 不对或已过期。\n\n' +
      '检查 `~/.xiaohulu/config.json` 里的 apiKey，' +
      '或者跑 `node scripts/setup-model.mjs` 重新填。'
    );
  }

  if (m.includes('timeout') || m.includes('aborted') || m.includes('超时')) {
    return (
      '模型响应超时。\n\n' +
      '网关可能是慢，也可能是这一刻卡住了。稍等再试一次；' +
      '如果经常这样，可以在 config.json 里换成更快的模型，' +
      '或跑 `node scripts/setup-model.mjs` 重新配。'
    );
  }

  if (m.includes('429') || m.includes('rate')) {
    return '请求太频繁被限流了。等十几秒再问。';
  }

  return `模型调用失败：${msg}\n\n如果不清楚原因，跑 \`node scripts/status.mjs\` 看看状态。`;
}

export class Agent {
  private failStreak = 0;
  private triedModels = new Set<string>();
  /** 因白名单被拦下的模型（供日志告警，避免静默） */
  private blockedModels: string[] = [];
  private harness: LbmNativeHarness;

  constructor(private deps: AgentDeps) {
    this.harness = deps.harness ?? new LbmNativeHarness();
  }

  /** 是否接了模型 —— 决定走 agent 还是兜底。 */
  get hasLLM(): boolean {
    return this.deps.llm !== null;
  }

  /** 当前用的模型名。 */
  get model(): string | null {
    return this.deps.llm?.model ?? null;
  }

  /** 因不在免费白名单而拒绝切换的模型。 */
  get blocked(): string[] {
    return [...this.blockedModels];
  }

  /**
   * 记录一次失败；连续失败达到阈值时切换到下一个候选（端点+模型）。
   * 返回是否发生了切换（供日志展示）。
   */
  private noteFailure(): boolean {
    this.failStreak++;
    if (this.failStreak < FAIL_THRESHOLD) return false;
    this.failStreak = 0;

    const llm = this.deps.llm;
    if (!llm) return false;

    // 标记当前组合已试过
    this.triedModels.add(this.key(llm.baseURL, llm.model));

    const plan = this.deps.modelPlan ?? [];
    if (plan.length === 0) {
      // 没配降级计划 → 无从切换
      return false;
    }

    // 找一个没试过的组合（跳过当前正在用的那个）
    const next = plan.find((p) => {
      const k = this.key(p.baseURL, p.model);
      if (this.triedModels.has(k)) return false;
      if (p.baseURL === llm.baseURL && p.model === llm.model) return false;
      return true;
    });

    if (!next) {
      // 全试过了 → 重置，允许从头再试（服务可能已恢复）
      this.triedModels.clear();
      return false;
    }

    this.triedModels.add(this.key(next.baseURL, next.model));
    // 跨端点切换：连 baseURL 和 key 一起换
    llm.switchModel(next.model, {
      baseURL: next.baseURL,
      apiKey: next.apiKey,
      name: next.name,
      timeoutMs: next.timeoutMs,
    });
    return true;
  }

  /** 组合的唯一键（端点 + 模型） */
  private key(baseURL: string, model: string): string {
    return `${baseURL.replace(/\/+$/, '')}#${model}`;
  }

  /** 记录一次成功 —— 失败计数清零，并记住当前组合可用。 */
  private noteSuccess(): void {
    this.failStreak = 0;
    if (this.deps.llm) this.triedModels.add(this.key(this.deps.llm.baseURL, this.deps.llm.model));
  }

  /** 当本轮包含图片时，按需挑选第一个支持多模态识图的模型客户端（不改变日常纯文本主模型）。 */
  private resolveVisionClient(): { client: LLMClient; label: string } | null {
    const primary = this.deps.llm;
    const plan = this.deps.modelPlan ?? [];

    if (primary) {
      const primaryEntry = plan.find(
        (p) =>
          p.baseURL.replace(/\/+$/, '') === primary.baseURL.replace(/\/+$/, '') &&
          p.model === primary.model,
      );
      if (inferVisionSupport(primary.model, primaryEntry?.vision)) {
        return { client: primary, label: primary.label };
      }
    }

    const visionEntry = plan.find((p) => inferVisionSupport(p.model, p.vision));
    if (!visionEntry) return null;

    const client = new LLMClient({
      baseURL: visionEntry.baseURL,
      apiKey: visionEntry.apiKey,
      model: visionEntry.model,
      name: visionEntry.name ?? visionEntry.model,
      timeoutMs: visionEntry.timeoutMs ?? 60_000,
    });
    return { client, label: client.label };
  }

  async run(
    utterance: string,
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    onEvent?: (ev: AgentStreamEvent) => void,
    images?: string[],
    signal?: AbortSignal,
  ): Promise<KernelResponse> {
    const notes: string[] = [];
    const abortResponse = (partialAnswer = ''): KernelResponse => {
      const resp: KernelResponse = {
        route: 'fallback',
        capabilityId: null,
        notes: [...notes, '请求已取消，已停止后续执行'],
        aborted: true,
        result: {
          answer: partialAnswer || '已取消本次请求。',
          evidence: [{ grade: 'none', label: '请求已取消' }],
          confidence: 0,
          limits: { gaps: ['请求已被取消'] },
        },
      };
      return resp;
    };
    if (signal?.aborted) return abortResponse();

    if (!this.deps.llm) {
      const fb = await this.fallbackNoLLM(utterance);
      onEvent?.({ type: 'delta', text: fb.result.answer });
      onEvent?.({ type: 'done', response: fb });
      return fb;
    }

    const validImages = (images ?? []).filter((u) => typeof u === 'string' && u.startsWith('data:image/')).slice(0, 4);
    const hasImages = validImages.length > 0;
    let activeLLM: LLMClient = this.deps.llm;

    if (hasImages) {
      const picked = this.resolveVisionClient();
      if (!picked) {
        const curModel = this.deps.llm.label;
        const tip =
          `当前已配置的模型（\`${curModel}\`）仅支持纯文本，不支持直接识图。\n\n` +
          `请前往 **「AI 模型与 MCP」** 添加任意一个支持多模态识图的模型（如通义 \`qwen-vl-max\` / \`qwen-vl-plus\`、\`gpt-4o\`、\`gemini-2.5-flash\`、Kimi 视觉版或本机 Ollama \`qwen2.5vl\`），并勾选 **「支持识图」**：\n` +
          `- 平时纯文字提问仍优先走你的主力模型；\n` +
          `- 只要粘贴或上传了图片，小葫芦就会自动切换到支持识图的模型为你解读。`;
        const noVisionResp: KernelResponse = {
          route: 'fallback',
          capabilityId: null,
          notes: [`未配置支持识图的模型（当前主力：${curModel}）`],
          result: {
            answer: tip,
            evidence: [{ grade: 'none', label: '未配置多模态识图模型' }],
            confidence: 0,
            limits: { gaps: ['当前供应商列表中没有支持图片输入的模型'] },
          },
        };
        onEvent?.({ type: 'delta', text: tip });
        onEvent?.({ type: 'done', response: noVisionResp });
        return noVisionResp;
      }
      activeLLM = picked.client;
      onEvent?.({ type: 'status', message: `正在使用 ${picked.label} 识别图片…` });
    } else {
      onEvent?.({ type: 'status', message: '正在理解你的问题…' });
    }

    if (hasImages) {
      notes.push(`多模态识图模式（${validImages.length} 张图片 · ${activeLLM.label}）`);
    }
    const t0 = Date.now();

    // 阶段 1：PreInvocation LBM Auto-Recall（内置原生调用，0 LLM Token，企业终端零注入风险）
    const preInvoke = await this.harness.preInvoke(utterance);
    if (preInvoke.recallHits.length > 0) {
      onEvent?.({ type: 'recall_hits', hits: preInvoke.recallHits });
      onEvent?.({
        type: 'status',
        message: `LBM 自动召回 ${preInvoke.recallHits.length} 条无损记忆指针（${preInvoke.elapsedMs}ms）…`,
      });
      notes.push(
        `LBM Auto-Recall 命中 ${preInvoke.recallHits.length} 条指针（${preInvoke.elapsedMs}ms）：${preInvoke.recallHits
          .slice(0, 3)
          .map((h) => h.refId)
          .join(', ')}`,
      );
    }

    // 召回相关记忆与匹配的 SKILL.md 技能，注入系统提示
    const mode = planRecall(utterance).mode;
    const live = mode === 'live';
    const recalled = live ? [] : this.deps.memory.recall(utterance, 4);
    const memoryBlock = recalled.length
      ? recalled.map((m) => `- [${TRACK_LABEL[m.track]}] ${m.text}`).join('\n')
      : '';
    const skillMatch = this.deps.skills
      ? this.deps.skills.buildPromptBlock(utterance)
      : { block: '', matched: [] };
    if (skillMatch.matched.length > 0) {
      notes.push(`命中技能：${skillMatch.matched.map((s) => s.name).join('、')}`);
    }

    const available = this.deps.registry.list().filter(c => !live || !['memory','lbm-search'].includes(c.id));
    const tools = available.map(capabilityToTool);
    const toolNameToCap = new Map<string, Capability<any, any>>();
    for (const c of available) {
      toolNameToCap.set(c.id.replace(/[^a-zA-Z0-9_]/g, '_'), c);
    }

    const profileBlock = this.deps.profile ? this.deps.profile.buildPromptSnippet() : '';
    const userContent: string | ChatContentPart[] = hasImages
      ? [
          { type: 'text', text: utterance || '请识别并详细解读这张图片的内容' },
          ...validImages.map((url) => ({
            type: 'image_url' as const,
            image_url: { url },
          })),
        ]
      : utterance;

    // 零压缩微热窗（0 或 2 轮原文，绝不做有损摘要压缩；完整历史全部无损归档在 LBM）
    const hotWindowMsgs = this.harness.sliceHotWindow(live
      ? history.filter(message => message.role === 'user')
      : history);
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: buildSystemPrompt(
          this.deps.registry,
          memoryBlock,
          skillMatch.block,
          profileBlock,
          preInvoke.promptBlock,
        ),
      },
      ...hotWindowMsgs,
      { role: 'user', content: userContent },
    ];

    // 累积的证据与结构化数据
    const allEvidence: Evidence[] = [];
    const collectedData: Array<{ capability: string; data: unknown }> = [];
    const usedCaps: string[] = [];
    let finalText = '';
    let lowestConfidence = 1;
    const limits: { gaps: string[]; caveats: string[]; freshness: string[] } = {
      gaps: [],
      caveats: [],
      freshness: [],
    };

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (signal?.aborted) return abortResponse();
      let res;
      let streamedInRound = false;
      // 最后一轮：仍然挂工具（否则模型会改用原生 DSML 文本格式吐调用意图，
      // 而那串标记会被当成"最终回答"展示给用户），但注入强制收敛指令。
      const isLastRound = round === MAX_TOOL_ROUNDS - 1;
      if (isLastRound) {
        messages.push({
          role: 'user',
          content:
            '【轮次已用尽】本轮不要再调用任何工具。请立刻基于上面已经取得的所有信息，' +
            '用中文直接、完整地回答用户最初的问题。' +
            '如果某项信息确实没能拿到，如实说明缺什么，不要编造，也不要用任何工具调用格式。',
        });
      }
      const roundTools = hasImages && round === 0 && tools.length === 0
        ? undefined
        : tools.length
          ? tools
          : undefined;

      try {
        if (onEvent) {
          if (round > 0) onEvent({ type: 'status', message: '正在整理完整回答…' });
          res = await activeLLM.chatStream(
            messages,
            {
              tools: roundTools,
              temperature: 0.35,
              maxTokens: 4096,
              signal,
            },
            (chunk) => {
              if (!streamedInRound) {
                streamedInRound = true;
                onEvent({ type: 'status', message: '正在流式输出…' });
              }
              onEvent({ type: 'delta', text: chunk });
            },
          );
        } else {
          res = await activeLLM.chat(messages, {
            tools: roundTools,
            temperature: 0.35,
            maxTokens: 4096,
            signal,
          });
        }
        this.noteSuccess();
      } catch (err) {
        if (signal?.aborted || (err as Error)?.name === 'AbortError') {
          return abortResponse();
        }
        // 如果视觉端点不支持 tool_calls + image_url 组合，自动去掉 tools 再直连识图重试一次
        const rawErrMsg = (err as Error).message;
        if (hasImages && round === 0 && roundTools && /400|tool|function|vision|image|multimodal/i.test(rawErrMsg)) {
          try {
            notes.push(`识图模型不支持同时传工具定义，已自动切换纯视觉直答重试`);
            if (onEvent) {
              res = await activeLLM.chatStream(
                messages,
                { temperature: 0.35, maxTokens: 4096, signal },
                (chunk) => {
                  if (!streamedInRound) {
                    streamedInRound = true;
                    onEvent({ type: 'status', message: '正在流式输出识图结果…' });
                  }
                  onEvent({ type: 'delta', text: chunk });
                },
              );
            } else {
              res = await activeLLM.chat(messages, { temperature: 0.35, maxTokens: 4096, signal });
            }
          } catch (visionRetryErr) {
            if (signal?.aborted || (visionRetryErr as Error)?.name === 'AbortError') {
              return abortResponse();
            }
            const vm = (visionRetryErr as Error).message.slice(0, 160);
            const visionFailAnswer =
              `识图请求被模型端点拒绝（\`${activeLLM.label}\`）：${vm}\n\n` +
              `请确认该模型名确实支持多模态图片输入，或在 **「AI 模型与 MCP」** 中更换支持识图的模型。`;
            const failResp: KernelResponse = {
              route: 'fallback',
              capabilityId: null,
              notes: [...notes, `识图调用失败：${vm}`],
              result: {
                answer: visionFailAnswer,
                evidence: [{ grade: 'none', label: '识图模型调用失败' }],
                confidence: 0,
                limits: { gaps: [vm] },
              },
            };
            onEvent?.({ type: 'delta', text: visionFailAnswer });
            onEvent?.({ type: 'done', response: failResp });
            return failResp;
          }
        } else {
          // 模型调用失败 → 记录并可能触发降级换模型
          const switched = !hasImages && this.noteFailure();
          if (switched && this.deps.llm) activeLLM = this.deps.llm;
          const msg = rawErrMsg.slice(0, 120);
          notes.push(`第 ${round + 1} 轮模型调用失败：${msg}${switched ? ` → 已切换到 ${this.model}` : ''}`);

          // 没有可换的模型了 → 直接给用户一个诚实的失败
          if (!switched && this.triedModels.size > 0 && this.failStreak === 0) {
            const tried = [...this.triedModels].join('、');
            const errResp: KernelResponse = {
              route: 'fallback',
              capabilityId: null,
              notes,
              result: {
                answer:
                  explainModelError(msg) +
                  `\n\n（试过的模型：${tried}）`,
                evidence: [{ grade: 'none', label: '模型请求失败' }],
                confidence: 0,
                limits: { gaps: [msg] },
              },
            };
            onEvent?.({ type: 'delta', text: errResp.result.answer });
            onEvent?.({ type: 'done', response: errResp });
            return errResp;
          }
          // 切换了模型 → 重试本轮
          if (switched) continue;
          // 首次失败且未达到阈值 → 直接失败返回
          const errResp: KernelResponse = {
            route: 'fallback',
            capabilityId: null,
            notes,
            result: {
              answer: explainModelError(msg),
              evidence: [{ grade: 'none', label: '模型请求失败' }],
              confidence: 0,
              limits: { gaps: [msg] },
            },
          };
          onEvent?.({ type: 'delta', text: errResp.result.answer });
          onEvent?.({ type: 'done', response: errResp });
          return errResp;
        }
      }

      // 没有工具调用 → 这就是最终回答；若因超长触发 length 截断，自动无缝续写 1 次
      if (res.toolCalls.length === 0) {
        finalText = res.content.trim();
        // 兜底：少数情况下模型会吐纯 DSML 标记且解析后什么都不剩，此时不能把它当答案
        if (!finalText && round < MAX_TOOL_ROUNDS - 1) {
          notes.push(`第 ${round + 1} 轮：模型返回空内容，重试一次`);
          continue;
        }
        if (res.finishReason === 'length' && finalText.length > 0) {
          notes.push('输出触发单轮上限，自动无缝续写剩余内容');
          try {
            onEvent?.({ type: 'status', message: '内容较长，正在无缝续写完整…' });
            const contMessages: ChatMessage[] = [
              ...messages,
              { role: 'assistant', content: finalText },
              {
                role: 'user',
                content: '请紧接上文最后一个字继续把剩余内容完整写完，不要重复前面已经写过的部分，也不要加开场白。',
              },
            ];
            const contRes = onEvent
              ? await activeLLM.chatStream(
                  contMessages,
                  { temperature: 0.35, maxTokens: 4096, signal },
                  (chunk) => onEvent({ type: 'delta', text: chunk }),
                )
              : await activeLLM.chat(contMessages, { temperature: 0.35, maxTokens: 4096, signal });
            if (contRes.content.trim()) {
              finalText = `${finalText}${contRes.content}`;
            }
          } catch (err) {
            if (signal?.aborted || (err as Error)?.name === 'AbortError') {
              return abortResponse(finalText);
            }
            /* keep already-generated text cleanly */
          }
        }
        notes.push(`第 ${round + 1} 轮：模型直接作答（${activeLLM.model}）`);
        break;
      }

      // 记录模型的思考（如果有）
      messages.push({
        role: 'assistant',
        content: res.content || null,
        tool_calls: res.toolCalls,
      });

      // 逐个执行工具
      for (const call of res.toolCalls) {
        if (signal?.aborted) return abortResponse();
        const cap = toolNameToCap.get(call.function.name);
        const capId = call.function.name;

        if (!cap) {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: capId,
            content: JSON.stringify({ error: `未知工具 ${capId}` }),
          });
          continue;
        }

        const { params, parseError } = this.harness.parseToolArgs(call.function.arguments);
        if (parseError) {
          notes.push(`工具 ${capId} 参数解析异常，按兼容模式执行`);
        }

        notes.push(`调用 ${capId}(${JSON.stringify(params)})`);
        usedCaps.push(capId);
        onEvent?.({
          type: 'tool_start',
          toolId: cap.id,
          toolName: cap.name,
          message: describeToolAction(cap.id, cap.name, params),
        });

        let result: CapabilityResult;
        try {
          /**
           * ⚠ 闸门就在这一行，而且必须在 `cap.run` **之前**。
           *
           * 为什么不让能力自己负责：能力完全可以（也应该）在自己的
           * 具体动作上再细问一次（比如「搜索」免确认、「删除」要问），
           * 但**「这个能力整体要不要授权」不该由它自己说了算** ——
           * 那等于让被授权方自己判断需不需要授权。
           *
           * 这里是唯一一道由内核施加、能力绕不过去的关卡：
           * 权限超过免确认线，先问用户，不同意就根本不进能力体。
           * 能力体连一行都不会跑到 —— 这正是 test-consent-gate.mjs 盯的东西。
           */
          const decision = await askConsent(
            { utterance, params, host: this.deps.host, consent: this.deps.consent },
            cap,
            buildActionLabel(cap, params),
            buildActionDetail(cap, params),
          );

          if (!decision.granted) {
            notes.push(`${capId} 未获授权，未执行`);
            result = deniedResult(cap.name, buildActionLabel(cap, params), decision.reason);
          } else {
            const execRes = await this.harness.executeToolSafely(cap, {
              isRecallHidden: id => this.harness.isRecallHidden(id),
              utterance,
              params,
              host: this.deps.host,
              consent: this.deps.consent,
              ask: this.deps.ask,
            });
            result = execRes.result;
            if (execRes.retried) {
              notes.push(`${capId} 瞬时波动，管线已自动重试并成功`);
            }
          }
        } catch (err) {
          const msg = (err as Error).message;
          notes.push(`${capId} 抛异常：${msg}`);
          result = {
            answer: `执行失败：${msg}`,
            evidence: [{ grade: 'none', label: `${capId} 失败` }],
            confidence: 0,
            limits: { gaps: [msg] },
          };
        }

        if (signal?.aborted) return abortResponse();

        allEvidence.push(...(result.evidence ?? []));
        if (result.data !== undefined) collectedData.push({ capability: capId, data: result.data });
        onEvent?.({
          type: 'tool_done',
          toolId: cap.id,
          toolName: cap.name,
          data: result.data,
        });
        lowestConfidence = Math.min(lowestConfidence, result.confidence);
        if (result.limits?.gaps) limits.gaps.push(...result.limits.gaps);
        if (result.limits?.caveats) limits.caveats.push(...result.limits.caveats);
        if (result.limits?.freshness) limits.freshness.push(result.limits.freshness);

        // 阶段 2：PostTool LBM Auto-Stash（>3KB 工具输出自动无损卸载进 LBM stash，只把精简预览+refId 喂给模型）
        const spill = await this.harness.postToolSpill(cap.id, cap.name, result);
        if (spill.stashed && spill.refId) {
          notes.push(`LBM Auto-Stash 卸载 ${capId} 大输出 → ${spill.refId}（省 ${spill.savedChars} 字符）`);
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: capId,
          content: spill.content,
        });
      }
    }

    if (signal?.aborted) return abortResponse(finalText);

    if (!finalText) {
      // 用尽轮次还没收敛：不要再把原始 JSON 吐给用户，给一句人话说明 + 已取得的关键信息
      const last = collectedData[collectedData.length - 1];
      const lastData = last ? JSON.stringify(last.data).slice(0, 400) : '';
      finalText =
        '这个问题需要的资料比较多，我查了多轮仍然没能整理成完整结论。\n\n' +
        (lastData ? `已经取到的部分原始数据：\n\`\`\`\n${lastData}\n\`\`\`\n\n` : '') +
        '建议换一个更具体的问法，或者把范围缩小一点（比如只问某一款产品或某一个方面），我可以给出更准的答案。';
      notes.push('工具轮次用尽，回退到人话说明');
    }

    // 没有任何工具被调用 → 纯模型回答，置信度按"无实时依据"处理
    const noToolUsed = allEvidence.length === 0;
    const confidence = noToolUsed
      ? 0.5
      : Math.min(0.95, Math.max(0.4, lowestConfidence + 0.05));

    if (noToolUsed) {
      limits.caveats.push('本条未调用实时数据工具，基于模型自身知识');
    }

    const elapsedMs = Date.now() - t0;
    notes.push(`总耗时 ${elapsedMs}ms，${usedCaps.length} 次工具调用`);

    const finalResp: KernelResponse = {
      route: usedCaps.length > 0 ? 'kernel' : 'model',
      capabilityId: usedCaps.length ? usedCaps[usedCaps.length - 1]! : null,
      notes,
      result: {
        answer: finalText,
        data: collectedData.length === 1 ? collectedData[0]!.data : collectedData,
        evidence: allEvidence.length
          ? allEvidence
          : [{ grade: 'none', label: '模型自身知识，无实时来源' }],
        confidence,
        limits: {
          gaps: limits.gaps.length ? [...new Set(limits.gaps)] : undefined,
          caveats: limits.caveats.length ? [...new Set(limits.caveats)] : undefined,
          freshness: limits.freshness.length ? [...new Set(limits.freshness)].join('；') : undefined,
        },
        elapsedMs,
      },
    };
    onEvent?.({ type: 'done', response: finalResp });
    return finalResp;
  }

  /** 没有模型时的兜底：关键词匹配 + 直接执行。 */
  private async fallbackNoLLM(utterance: string): Promise<KernelResponse> {
    const notes: string[] = ['未配置模型，使用本地关键词兜底'];
    const t0 = Date.now();

    const caps = this.deps.registry.list();
    let best: { cap: Capability<any, any>; score: number } | null = null;
    const text = utterance.toLowerCase();

    for (const cap of caps) {
      let score = 0;
      for (const ex of cap.routing.examples) {
        const e = ex.toLowerCase();
        if (text.includes(e)) score += 10 + e.length;
      }
      if (score > 0 && (!best || score > best.score)) best = { cap, score };
    }

    if (!best) {
      return {
        route: 'fallback',
        capabilityId: null,
        notes,
        result: {
          answer:
            '我还没接上模型，只能认几个固定说法。\n\n' +
            `现在能做：${caps.map((c) => c.name).join('、')}\n\n` +
            '想让我真正听懂你说话，配个模型就行（见 README 的配置章节）。',
          evidence: [{ grade: 'none', label: '未配置模型，且无关键词命中' }],
          confidence: 0.2,
        },
      };
    }

    let result: CapabilityResult;
    try {
      // 闸门同样要过 —— 无模型走的是关键词兜底路由，不是免检通道
      const decision = await askConsent(
        { utterance, params: {}, host: this.deps.host, consent: this.deps.consent },
        best.cap,
        buildActionLabel(best.cap, {}),
      );

      if (!decision.granted) {
        notes.push(`${best.cap.id} 未获授权，未执行`);
        result = deniedResult(best.cap.name, buildActionLabel(best.cap, {}), decision.reason);
      } else {
        result = await best.cap.run({
          isRecallHidden: id => this.harness.isRecallHidden(id),
          utterance,
          params: {},
          host: this.deps.host,
          consent: this.deps.consent,
          ask: this.deps.ask,
        });
      }
    } catch (err) {
      result = {
        answer: `执行失败：${(err as Error).message}`,
        evidence: [{ grade: 'none', label: `${best.cap.id} 失败` }],
        confidence: 0,
      };
    }

    notes.push(`关键词命中 ${best.cap.id}`);
    result.elapsedMs = Date.now() - t0;
    return { route: 'fast', capabilityId: best.cap.id, result, notes };
  }
}

/** 证据契约校验：无证据却高置信度 → 降级。 */
export function enforceEvidenceContract(
  capId: string | null,
  result: CapabilityResult,
  notes: string[],
): void {
  const hasEvidence = result.evidence && result.evidence.length > 0;
  if (!hasEvidence && result.confidence >= CONFIDENCE_REVIEW_THRESHOLD) {
    notes.push(`⚠ ${capId ?? '回答'} 无证据却高置信度，已降级`);
    result.confidence = CONFIDENCE_REVIEW_THRESHOLD - 0.01;
    result.limits = {
      ...result.limits,
      caveats: [...(result.limits?.caveats ?? []), '本结论缺少来源支撑，请自行核实'],
    };
  }
}
