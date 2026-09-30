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
  Capability,
  CapabilityHost,
  CapabilityResult,
  Evidence,
  KernelResponse,
} from './contract.js';
import { CONFIDENCE_REVIEW_THRESHOLD } from './contract.js';
import type { CapabilityRegistry } from './registry.js';
import type { ChatMessage, LLMClient, ToolSpec } from './llm.js';
import type { MemoryStore } from './memory.js';
import { TRACK_LABEL } from './memory.js';

/** 单次请求最多几轮工具调用 —— 防止模型绕圈。 */
const MAX_TOOL_ROUNDS = 6;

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
}

export interface AgentDeps {
  registry: CapabilityRegistry;
  llm: LLMClient | null;
  memory: MemoryStore;
  /**
   * 模型降级计划 —— 按顺序尝试的「端点+模型」列表。
   * 不传则退化为「同端点换模型名」的旧行为。
   */
  modelPlan?: ModelPlanEntry[];
  /** 宿主能力（打开浏览器看详报），透传给能力 */
  host?: CapabilityHost;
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

  return {
    type: 'function',
    function: {
      name: cap.id.replace(/[^a-zA-Z0-9_]/g, '_'),
      description:
        `${cap.description}。` +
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

function buildSystemPrompt(registry: CapabilityRegistry, memoryBlock: string): string {
  const tools = registry
    .list()
    .map((c) => `  · ${c.name}（${c.id}）：${c.description}`)
    .join('\n');

  return `你是「小葫芦」，用户桌面上的个人助手。说话简洁、直接、有主见，像一个靠得住的搭档。

## 你的工具
${tools || '  （暂无）'}

需要实时数据（天气、新闻、搜索）时**必须**调用相应工具，不要凭记忆回答。
工具返回的数据里带有真实数值，请忠实转述，不要改动数字。

## 诚实纪律
- 工具返回失败或为空时，如实说明取不到，**绝不编造数据**。
- 数字、时间、人名必须以工具返回为准。
- 不确定的事就说「不确定」。

## 回答风格
- 说人话，不要 markdown 标题、不要罗列式排版、不要"首先其次最后"。
- 数据类回答要生动：带上体感、趋势、值得注意的点。
- 长度控制在几句到一小段，别写小作文。
- 用中文，除非用户用别的语言。
${memoryBlock ? '\n## 关于用户\n' + memoryBlock + '\n' : ''}`;
}

/**
 * 连续失败多少次后触发切换下一个（端点+模型）。
 *
 * 为什么要降级：任何模型都可能瞬时不可用（限额、过载、网络抖动）。
 * HTTP 层的重试解决瞬抖；连续两次都失败就该换一个目标 ——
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

  constructor(private deps: AgentDeps) {}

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

  async run(
    utterance: string,
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
  ): Promise<KernelResponse> {
    if (!this.deps.llm) return this.fallbackNoLLM(utterance);

    const notes: string[] = [];
    const t0 = Date.now();

    // 召回相关记忆，注入系统提示
    const recalled = this.deps.memory.recall(utterance, 4);
    const memoryBlock = recalled.length
      ? recalled.map((m) => `- [${TRACK_LABEL[m.track]}] ${m.text}`).join('\n')
      : '';

    const tools = this.deps.registry.list().map(capabilityToTool);
    const toolNameToCap = new Map<string, Capability<any, any>>();
    for (const c of this.deps.registry.list()) {
      toolNameToCap.set(c.id.replace(/[^a-zA-Z0-9_]/g, '_'), c);
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(this.deps.registry, memoryBlock) },
      ...history.slice(-6).map((h) => ({ role: h.role, content: h.text }) as ChatMessage),
      { role: 'user', content: utterance },
    ];

    // 累计的证据与结构化数据
    const allEvidence: Evidence[] = [];
    const collectedData: Array<{ capability: string; data: unknown }> = [];
    const usedCaps: string[] = [];
    let finalText = '';
    let lowestConfidence = 1;
    let anyToolFailed = false;
    const limits: { gaps: string[]; caveats: string[]; freshness: string[] } = {
      gaps: [],
      caveats: [],
      freshness: [],
    };

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let res;
      try {
        res = await this.deps.llm.chat(messages, {
          tools: tools.length ? tools : undefined,
          temperature: 0.35,
          maxTokens: 1600,
        });
        this.noteSuccess();
      } catch (err) {
        // 模型调用失败 → 记录并可能触发降级换模型
        const switched = this.noteFailure();
        const msg = (err as Error).message.slice(0, 120);
        notes.push(`第 ${round + 1} 轮模型调用失败：${msg}${switched ? ` → 已切换到 ${this.model}` : ''}`);

        // 没有可换的模型了 → 直接给用户一个诚实的失败
        if (!switched && this.triedModels.size > 0 && this.failStreak === 0) {
          const tried = [...this.triedModels].join('、');
          return {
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
        }
        // 切换了模型 → 重试本轮
        if (switched) continue;
        // 首次失败且未达到阈值 → 直接失败返回
        return {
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
      }

      // 没有工具调用 → 这就是最终回答
      if (res.toolCalls.length === 0) {
        finalText = res.content.trim();
        notes.push(`第 ${round + 1} 轮：模型直接作答（${this.model}）`);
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

        let params: Record<string, unknown> = {};
        try {
          params = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          notes.push(`工具 ${capId} 参数解析失败，按空参数执行`);
        }

        notes.push(`调用 ${capId}(${JSON.stringify(params)})`);
        usedCaps.push(capId);

        let result: CapabilityResult;
        try {
          result = await cap.run({ utterance, params, host: this.deps.host });
        } catch (err) {
          anyToolFailed = true;
          const msg = (err as Error).message;
          notes.push(`${capId} 抛异常：${msg}`);
          result = {
            answer: `执行失败：${msg}`,
            evidence: [{ grade: 'none', label: `${capId} 失败` }],
            confidence: 0,
            limits: { gaps: [msg] },
          };
        }

        allEvidence.push(...(result.evidence ?? []));
        if (result.data !== undefined) collectedData.push({ capability: capId, data: result.data });
        lowestConfidence = Math.min(lowestConfidence, result.confidence);
        if (result.limits?.gaps) limits.gaps.push(...result.limits.gaps);
        if (result.limits?.caveats) limits.caveats.push(...result.limits.caveats);
        if (result.limits?.freshness) limits.freshness.push(result.limits.freshness);
        if ((result.evidence ?? []).some((e) => e.grade === 'none')) anyToolFailed = true;

        // 把结构化结果 + 简短结论回喂给模型，让它组织语言
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: capId,
          content: JSON.stringify({
            summary: result.answer,
            confidence: result.confidence,
            data: result.data ?? null,
            gaps: result.limits?.gaps ?? [],
          }),
        });
      }
    }

    if (!finalText) {
      // 用尽轮次还没收敛：把最后一条工具结论作为回答
      const last = collectedData[collectedData.length - 1];
      finalText = last
        ? '我查到了数据，但组织回答时出了点问题，原始结果如下：\n' +
          JSON.stringify(last.data).slice(0, 600)
        : '这次没能得出结果，请再说一次或者换个说法。';
      notes.push('工具轮次用尽，回退到原始数据');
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

    return {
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
      result = await best.cap.run({ utterance, params: {}, host: this.deps.host });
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
