/**
 * 统一能力契约 —— 整个「小葫芦」架构的地基。
 *
 * 设计要点：
 * 1. 任何能力（内置/插件/外部 agent）都必须实现 Capability 接口。
 * 2. 返回结构统一为 CapabilityResult：答案 + 来源 + 置信度 + 局限。
 * 3. 入口永远不需要知道门后面是什么 —— 它只认这个契约。
 *
 * 这就是「万物皆插件」能成立、且入口不会散乱的原因：
 * 契约统一，则入口只需一种渲染逻辑。
 */

/** 证据等级 —— 决定这条结论能不能被信任、以及怎么展示。 */
export type EvidenceGrade =
  /** A 直引：原文片段，原样照抄。数字/人名/时间/承诺必须用这个。 */
  | 'direct'
  /** B 聚合：多条同源归并。必须给条数。 */
  | 'aggregate'
  /** C 推断：模型基于 A/B 的判断。必须标注。 */
  | 'inferred'
  /** D 无据：检索为空。只能说「没找到」，禁止编造填充。 */
  | 'none';

/** 一条证据 —— 支撑结论的原始材料。 */
export interface Evidence {
  grade: EvidenceGrade;
  /** 人类可读的来源描述，如「飞书群 · 产品组」 */
  label: string;
  /** 可回溯的锚点：URL / 文件路径 / 消息 ID */
  ref?: string;
  /** 原文摘录（grade=direct 时必填） */
  quote?: string;
  /** grade=aggregate 时的条目数 */
  count?: number;
}

/** 能力局限 —— 能力自己声明「我做不到什么」。这是可信度的一部分。 */
export interface CapabilityLimits {
  /** 本次调用未覆盖到的内容 */
  gaps?: string[];
  /** 数据新鲜度描述 */
  freshness?: string;
  /** 已知的系统性偏差 */
  caveats?: string[];
}

export interface CapabilityResult<T = unknown> {
  /** 说给用户听的话。简洁、完整、可直接展示。 */
  answer: string;
  /** 结构化数据，供后续能力消费或富渲染 */
  data?: T;
  /** 支撑本次结论的证据，按重要性排序 */
  evidence: Evidence[];
  /** 0..1 置信度。低于阈值时入口会提示用户复核。 */
  confidence: number;
  /** 本次能力自己声明的局限 */
  limits?: CapabilityLimits;
  /** 本次调用的耗时（毫秒），由内核填充 */
  elapsedMs?: number;
}

/**
 * 宿主能力 —— 能力层可以请求宿主（桌面应用）做的事。
 *
 * 为什么要有这层：能力层是纯逻辑，不该依赖 Electron。
 * 但需要「打开浏览器看详报」这种宿主行为时，就通过这个接口注入 ——
 * 内核保持可独立测试（不传 host 也能跑，只是不打开浏览器，仍返回文字）。
 */
export interface CapabilityHost {
  /**
   * 生成 HTML 文件并用系统默认浏览器打开。
   * 用于小窗口装不下的详细数据（天气逐小时、新闻分类长列表）。
   */
  openHtml(title: string, html: string): Promise<{ path: string; ok: boolean; error?: string }>;

  /**
   * 用系统默认程序打开一个已存在的文件或目录。
   * 用于「打开那个文件」这类动作。
   */
  openPath(target: string): Promise<{ ok: boolean; error?: string }>;

  /**
   * 在系统文件管理器里定位到该路径（打开所在文件夹并选中该项）。
   * 用于「在文件夹里显示」这类动作。
   */
  revealInFolder(target: string): Promise<{ ok: boolean; error?: string }>;
}

/** 能力收到的一次调用请求。 */
export interface CapabilityInvocation {
  /** 用户原话 */
  utterance: string;
  /** 路由解析出的参数（如 city=杭州、query=AI 新闻） */
  params: Record<string, unknown>;
  /** 取消信号 —— 快路径需要能被随时打断 */
  signal?: AbortSignal;
  /** 会话上下文（用于「那明天呢」这类指代） */
  context?: SessionContext;
  /** 宿主能力（打开浏览器看详报等）。不存在时应降级为纯文字输出。 */
  host?: CapabilityHost;
}

export interface SessionContext {
  /** 同一会话内最近若干轮 */
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  /** 当前工作目录等环境信息 */
  cwd?: string;
}

/** 路由提示 —— 帮助内核判断什么时候该用这个能力。 */
export interface CapabilityRouting {
  /** 触发词/短语示例，用于本地快匹配 */
  examples: string[];
  /** 是否只在本地快路径处理（如天气/时间）。快路径不经过 LLM 循环。 */
  fastPath?: boolean;
  /** 是否涉及不可逆操作（发送邮件、删除文件）—— 需要人工确认卡点 */
  irreversible?: boolean;
  /** 建议优先级，数字大者优先，默认 0 */
  priority?: number;
}

/**
 * 一个能力。
 *
 * 实现这个接口 = 成为「小葫芦」的一部分。不需要改内核、不需要改界面。
 */
export interface Capability<Params = Record<string, unknown>, Data = unknown> {
  /** 全局唯一 id，kebab-case */
  id: string;
  /** 显示名 */
  name: string;
  /** 一句话说明它能做什么 */
  description: string;
  /** 路由提示 */
  routing: CapabilityRouting;
  /**
   * 参数模式 —— 内核用它把自然语言槽位填入 params。
   * 简单起见用声明式描述，不引入重依赖。
   */
  params?: ParamSpec[];
  /** 执行。必须返回统一的 CapabilityResult。 */
  run(inv: CapabilityInvocation): Promise<CapabilityResult<Data>>;
}

export interface ParamSpec {
  name: string;
  description: string;
  required?: boolean;
  /** 默认值，也用于路由兜底 */
  default?: unknown;
}

/** 内核统一出口：一次请求的最终结果。 */
export interface KernelResponse {
  /**
   * 走的是哪条路径，用于证据展示与调试。
   *   fast     本地关键词直接命中（无模型时的兜底）
   *   kernel   模型调用了工具，拿到实时数据
   *   model    模型没调工具，用自己的知识回答
   *   fallback 什么都没命中
   */
  route: 'fast' | 'kernel' | 'model' | 'fallback';
  /** 命中的能力 id */
  capabilityId: string | null;
  /** 能力的原始返回 */
  result: CapabilityResult;
  /** 如果路由过程中有任何降级/异常，记在这里 */
  notes?: string[];
}

/** 置信度低于此值时，入口必须提示用户复核。 */
export const CONFIDENCE_REVIEW_THRESHOLD = 0.6;

/**
 * 约束：能力返回的 evidence 不能为空，除非 confidence 很低或 grade=none。
 * 这是「证据层」的强制校验 —— 防止能力偷偷返回无据结论。
 */
export function validateResult(r: CapabilityResult): string[] {
  const problems: string[] = [];
  if (!r.answer || r.answer.trim() === '') {
    problems.push('answer 为空');
  }
  if (r.confidence < 0 || r.confidence > 1) {
    problems.push(`confidence 越界: ${r.confidence}`);
  }
  const hasEvidence = r.evidence && r.evidence.length > 0;
  if (!hasEvidence && r.confidence >= CONFIDENCE_REVIEW_THRESHOLD) {
    problems.push('无证据却给出高置信度结论 —— 这是被禁止的（必须标注 grade=none 并降低置信度）');
  }
  for (const e of r.evidence ?? []) {
    if (e.grade === 'direct' && !e.quote) {
      problems.push(`evidence[${e.label}] grade=direct 但缺少 quote 原文`);
    }
    if (e.grade === 'aggregate' && typeof e.count !== 'number') {
      problems.push(`evidence[${e.label}] grade=aggregate 但缺少 count`);
    }
  }
  return problems;
}
