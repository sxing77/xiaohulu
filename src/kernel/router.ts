/**
 * 意图路由 —— 「一个入口」能成立的关键。
 *
 * 三条路径，优先级从高到低：
 *
 *   1. fast    本地快匹配，零 LLM、零网络往返。天气/时间这类必须走这条。
 *              理由：证据是有成本的（延迟/token/复杂度），一刀切加证据
 *              会把「查天气」也变成 20 秒。
 *
 *   2. kernel  需要理解意图或抽取参数时，交给 LLM 选择合适的 capability。
 *              用户不选模式、不挑 agent —— 路由是隐形的。
 *
 *   3. fallback 没有能力能处理。诚实地说「没找到」，而不是编一个。
 *
 * 路由越隐形，证据越必须 —— 所以每次路由都在 notes 里留下它去过哪里。
 */

import type { Capability, CapabilityResult, KernelResponse, SessionContext } from './contract.js';
import { CONFIDENCE_REVIEW_THRESHOLD } from './contract.js';
import type { CapabilityRegistry } from './registry.js';
import type { LLMClient } from './llm.js';

/**
 * 匹配打分。刻意分成两档，因为混在一起会误判：
 *
 *   strong —— 完整示例被包含（「新闻」出现在「今天有什么新闻」里）。
 *             这是可信信号，快路径只认它。
 *   weak   —— 只是二字滑窗碰巧命中（「今天几号」的「今天」碰上了
 *             「今天有什么新闻」）。这几乎必然产生假阳性，只能当辅助。
 *
 * priority 只用于同分时的排序，绝不参与把弱匹配抬过阈值 ——
 * 之前就是这个 bug 让「今天有什么新闻」被判给了「时间」能力。
 */
interface MatchScore {
  strong: number;
  weak: number;
}

function scoreMatch(cap: Capability<any, any>, utterance: string): MatchScore {
  const text = utterance.toLowerCase();
  let strong = 0;
  let weak = 0;

  for (const ex of cap.routing.examples) {
    const e = ex.toLowerCase();
    if (!e) continue;

    if (text.includes(e)) {
      // 示例越长、越具体，权重越高
      strong += 10 + e.length;
      continue; // 已整体命中，不再拆滑窗
    }

    for (let i = 0; i < e.length - 1; i++) {
      const gram = e.slice(i, i + 2);
      if (gram.trim().length === 2 && text.includes(gram)) weak += 1;
    }
  }

  return { strong, weak };
}

/** 综合分：强匹配主导，弱匹配只能小幅加分。 */
function totalScore(m: MatchScore, cap: Capability<any, any>): number {
  if (m.strong === 0) return 0;
  return m.strong + m.weak * 0.5 + (cap.routing.priority ?? 0) * 0.1;
}

export interface RouterDeps {
  registry: CapabilityRegistry;
  llm: LLMClient | null;
}

export class Router {
  constructor(private deps: RouterDeps) {}

  async dispatch(utterance: string, context?: SessionContext): Promise<KernelResponse> {
    const notes: string[] = [];
    const t0 = Date.now();

    // ── 路径 1：fast ─────────────────────────────────────────
    // 只认强匹配：完全没命中示例词就不该走快路径。
    // 这样「今天有什么新闻」不会被「今天几点」的弱匹配抢走。
    const fastCaps = this.deps.registry.list().filter((c) => c.routing.fastPath);
    let bestFast: { cap: Capability<any, any>; score: number } | null = null;
    for (const cap of fastCaps) {
      const m = scoreMatch(cap, utterance);
      if (m.strong === 0) continue;
      const s = totalScore(m, cap);
      if (!bestFast || s > bestFast.score) bestFast = { cap, score: s };
    }

    if (bestFast && bestFast.score >= 12) {
      notes.push(`fast 路径命中 ${bestFast.cap.id}（本地匹配，未经过 LLM）`);
      const result = await this.safeRun(bestFast.cap, utterance, context, notes);
      notes.push(`总耗时 ${Date.now() - t0}ms`);
      result.elapsedMs = Date.now() - t0;
      return { route: 'fast', capabilityId: bestFast.cap.id, result, notes };
    }

    // ── 路径 2：kernel（LLM 路由） ─────────────────────────
    if (this.deps.llm) {
      const picked = await this.pickWithLLM(utterance, notes);
      if (picked) {
        const cap = this.deps.registry.get(picked.id);
        if (cap) {
          notes.push(`kernel 路径选中 ${cap.id}（LLM 路由）`);
          const result = await this.safeRun(cap, utterance, context, notes, picked.params);
          notes.push(`总耗时 ${Date.now() - t0}ms`);
          result.elapsedMs = Date.now() - t0;
          return { route: 'kernel', capabilityId: cap.id, result, notes };
        }
      }
    } else {
      notes.push('未配置 LLM，kernel 路径不可用');
    }

    // ── 路径 2b：无 LLM 时的兜底关键词匹配 ─────────────────
    // 兜底可以宽松些（允许弱匹配参与），但阈值依然要求强信号。
    const allCaps = this.deps.registry.list();
    let bestAny: { cap: Capability<any, any>; score: number } | null = null;
    for (const cap of allCaps) {
      const m = scoreMatch(cap, utterance);
      const s = totalScore(m, cap);
      if (s > 0 && (!bestAny || s > bestAny.score)) bestAny = { cap, score: s };
    }
    if (bestAny && bestAny.score >= 12) {
      notes.push(`关键词兜底命中 ${bestAny.cap.id}`);
      const result = await this.safeRun(bestAny.cap, utterance, context, notes);
      result.elapsedMs = Date.now() - t0;
      return { route: 'kernel', capabilityId: bestAny.cap.id, result, notes };
    }

    // ── 路径 3：fallback ────────────────────────────────────
    notes.push('没有能力匹配这条请求');
    const available = this.deps.registry.list().map((c) => c.name).join('、');
    return {
      route: 'fallback',
      capabilityId: null,
      notes,
      result: {
        answer:
          `我暂时不知道怎么处理这个。\n\n` +
          `我现在会做的事：${available || '（还没有加载任何能力）'}\n\n` +
          `你可以点右下角的「我会做什么」看看具体例子。`,
        evidence: [{ grade: 'none', label: '未命中任何能力' }],
        confidence: 0.2,
        limits: { gaps: ['这条请求没有任何已注册能力能处理'] },
        elapsedMs: Date.now() - t0,
      },
    };
  }

  /** 让 LLM 从能力清单里挑一个，并抽取参数。 */
  private async pickWithLLM(
    utterance: string,
    notes: string[],
  ): Promise<{ id: string; params: Record<string, unknown> } | null> {
    const caps = this.deps.registry.list();
    if (caps.length === 0) return null;

    const catalog = caps
      .map((c) => {
        const ps = (c.params ?? [])
          .map((p) => `${p.name}${p.required ? '(必填)' : ''}: ${p.description}`)
          .join('; ');
        return `- id: ${c.id}\n  能做什么: ${c.description}\n  例子: ${c.routing.examples.join(' / ')}\n  参数: ${ps || '无'}`;
      })
      .join('\n');

    const system =
      `你是一个意图路由器。从下面的能力清单里选出最适合用户这句话的一个，并抽取参数。\n\n` +
      `能力清单：\n${catalog}\n\n` +
      `只输出 JSON，不要任何解释、不要 markdown 代码块。格式：\n` +
      `{"id":"能力id 或 null","params":{}}\n` +
      `如果没有任何能力适合，id 用 null。`;

    try {
      const raw = await this.deps.llm!.complete(
        [
          { role: 'system', content: system },
          { role: 'user', content: utterance },
        ],
        { temperature: 0, maxTokens: 200 },
      );
      const json = extractJson(raw);
      if (!json || typeof json.id !== 'string') {
        notes.push('LLM 路由返回无法解析，降级到关键词匹配');
        return null;
      }
      return { id: json.id, params: (json.params as Record<string, unknown>) ?? {} };
    } catch (err) {
      notes.push(`LLM 路由失败：${(err as Error).message}`);
      return null;
    }
  }

  /** 执行能力，并强制校验证据契约。 */
  private async safeRun(
    cap: Capability<any, any>,
    utterance: string,
    context: SessionContext | undefined,
    notes: string[],
    params: Record<string, unknown> = {},
  ): Promise<CapabilityResult> {
    try {
      const result = await cap.run({ utterance, params, context });
      // 证据契约校验：无证据却高置信度 —— 必须暴露出来，不能静默放行
      const hasEvidence = result.evidence && result.evidence.length > 0;
      if (!hasEvidence && result.confidence >= CONFIDENCE_REVIEW_THRESHOLD) {
        notes.push(`⚠ ${cap.id} 返回了无证据的高置信度结论，已强制降级`);
        result.confidence = CONFIDENCE_REVIEW_THRESHOLD - 0.01;
        result.limits = {
          ...result.limits,
          caveats: [...(result.limits?.caveats ?? []), '本结论缺少来源支撑，请自行核实'],
        };
      }
      return result;
    } catch (err) {
      const msg = (err as Error).message;
      notes.push(`${cap.id} 执行失败：${msg}`);
      return {
        answer: `「${cap.name}」执行时出错了：${msg}`,
        evidence: [{ grade: 'none', label: `${cap.id} 抛异常` }],
        confidence: 0,
        limits: { gaps: [msg] },
      };
    }
  }
}

/** 从可能带 markdown 包裹的文本里抠出 JSON。 */
function extractJson(raw: string): any | null {
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}
