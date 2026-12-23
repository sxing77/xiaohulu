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

  /**
   * 读取系统剪贴板的文本内容。没有内容或只有图片/文件时返回空串。
   *
   * 为什么放在宿主而不是能力里：剪贴板是操作系统的，不是 Node 的 ——
   * 纯 Node 环境读不到（Electron 的 clipboard 模块才行）。
   * 放这里，内核依然可独立测试，宿主缺席时能力降级为「读本地历史」。
   */
  readClipboard(): Promise<string>;

  /**
   * 写入系统剪贴板（覆盖原有内容）。
   * 用于「把这句复制到剪贴板」这类显式请求。
   */
  writeClipboard(text: string): Promise<{ ok: boolean; error?: string }>;
}

/** 能力收到的一次调用请求。 */
export interface CapabilityInvocation {
  /** Local, reversible automatic recall preferences; manual library search stays unfiltered. */
  isRecallHidden?: (id: string) => boolean;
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
  /**
   * 请求用户确认 —— 只在该能力权限**超过** BypassApproval 时才需要调用。
   *
   * 缺席时按「拒绝」处理（见 askConsent）。这不是苛刻，是安全默认值：
   * 判不准的时候不放行，代价是少做一件事；判不准的时候放行，
   * 代价是用户不知道自己的文件被改了。
   */
  consent?: ConsentFn;
  /**
   * 向用户反问 —— 能力信息不足时，把问题递回给用户而不是猜。
   *
   * 为什么是第三种通道，而不是并进 host 或 consent：
   *   - host    = 「能力请求宿主做一件事」（打开浏览器）—— 缺省降级为纯文字；
   *   - consent = 「内核施加的约束」（准不准做）—— 缺省直接拒绝；
   *   - ask     = 「能力发起、但必须由真人回答的一次往返」—— 缺省是**如实说没问到**。
   * 三者缺省行为各不相同，混在一起会让某个场景悄悄用错默认值。
   *
   * 缺席时返回 null（不是抛错、不是空答案）：没有真人可问，与「用户说不知道」
   * 是两件事 —— 后者是信息，前者是信息缺失，混同会让模型把「问不到」
   * 当成用户的回答继续往下推。
   */
  ask?: AskFn;
}

/**
 * 一个问题。
 *
 * 形状对齐 Everywhere 的 ChatPluginQuestion（那套形状已被验证过，
 * 没有必要自己发明）：id 用于把答案映射回问题、options 缺省表示自由作答。
 */
export interface AskQuestion {
  /** 简短标识，用于把答案映射回问题（模型侧按它取值） */
  id: string;
  /** 展示给用户的问题文本，一句话为宜 */
  question: string;
  /** 有选项时是否允许多选 */
  multiSelect?: boolean;
  /** 可选的可选项；不提供则该题是自由输入 */
  options?: AskOption[];
}

export interface AskOption {
  /** 选项主体内容 */
  content: string;
  /** 补充说明，例如选它的后果 */
  description?: string;
  /** 是否为推荐项 */
  recommended?: boolean;
}

export interface AskAnswer {
  /** 被选中的选项内容（自由作答时为空数组） */
  selected: string[];
  /** 自由输入文本（未填写时为 undefined） */
  freeText?: string;
}

/**
 * 反问通道。返回的数组与 questions 严格等长且同序 ——
 * 用位置对应而不是用 id 建映射，是因为「答案数对不上问题数」这件事
 * 必须在契约上就不可能发生，而不是靠调用方记得去校验。
 */
export type AskFn = (questions: AskQuestion[]) => Promise<AskAnswer[] | null>;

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
  /**
   * 是否涉及不可逆操作（发送邮件、删除文件）—— 需要人工确认卡点。
   *
   * @deprecated 已被 `Capability.permissions` 取代。
   *
   * 为什么留着一个没人读的字段还标 deprecated 而不是直接删：
   * `irreversible` 只回答「危险吗」这一个布尔，而确认闸口需要知道的是
   * **危险在哪一类** —— 读文件（可免确认）和删文件（绝不能免）都是
   * 「操作本机」，但权限等级差着两级。见 permissions 与 BypassApproval。
   */
  irreversible?: boolean;
  /** 建议优先级，数字大者优先，默认 0 */
  priority?: number;
}

/* ============================================================
   权限 —— 能力在动用户的东西之前，必须先说清自己要动什么
   ------------------------------------------------------------
   这是从 Everywhere（Sylinko/Everywhere，C#）的
   ChatFunctionPermissions 借过来的模型，理由很实在：

   小葫芦原来只有「不可逆」一个布尔，而且**全仓没有任何地方读它**。
   于是「打开一个文件」和「删掉一个文件」在架构上是一回事 ——
   没有地方能表达「这个可以免确认，那个绝对不行」。

   位标志而不是布尔，是因为权限会叠加：
   读剪贴板 + 写剪贴板 = ClipboardAccess；再叠上网络就是更宽的一档。
   有了可比较的数值，才能用一条线（BypassApproval）划出免确认区。
   ============================================================ */

/**
 * 能力需要触碰的东西 —— 位标志，可叠加。
 *
 * ⚠ 这里有一个**必须靠纪律维持**的不变量，改这个枚举前先读这段：
 *
 * 「权限 A 比权限 B 更宽」这件事，是靠**数值大小**表达的（见 BypassApproval）。
 * 而组合值（ScreenAccess = ScreenRead | 一位）天然就比它的组成项大 ——
 * 这让「叠得越多 = 数值越大 = 越危险」这个直觉成立。
 *
 * 反过来说：**任何单个权限的位，都必须落在它所属组合值的低位上**，
 * 而且低位的权限必须真的是「更无害的那些」。这条纪律一旦破了，
 * 免确认线就会划错地方 —— 而且是**静默地**划错：
 * 闸门照样编译、照样运行，只是不再问用户了。
 *
 * 真踩过的坑：最初按「ScreenRead, ScreenAccess, NetworkAccess, Clipboard…」
 * 的顺序直接排位，于是 FileRead 落在第 5 位（32），而 NetworkAccess 落在
 * 第 2 位（4）、ScreenAccess 落在 1|2 位（3）——**联网和看屏幕都比读文件
 * 小**，两者一起掉进了免确认区。写测试时才发现：能力会在用户毫不知情的
 * 情况下联网、抓屏。所以现在的排位是刻意的：
 *
 *   低位（无害） FileRead < ClipboardRead < ScreenRead < NetworkAccess < ProcessAccess
 *   高位（有害） 各 Access 组合
 *
 * 也就是说 —— **低位必须是真正的「只读」权限，而不是随便什么轻权限**。
 */
export enum CapabilityPermission {
  None = 0,

  /** 只读文件系统 —— 免确认区的**唯一**成员，见 BypassApproval */
  FileRead = 1 << 0,

  /** 读剪贴板（会看到用户刚复制的东西，比读文件更私密） */
  ClipboardRead = 1 << 1,
  /** 读 + 写剪贴板 */
  ClipboardAccess = ClipboardRead | (1 << 2),

  /** 读屏幕（截图 / 无障碍树 / OCR）—— 屏幕上可能有任何东西 */
  ScreenRead = 1 << 3,
  /** 读屏幕 + 操控屏幕（点击、输入） */
  ScreenAccess = ScreenRead | (1 << 4),

  /** 发起网络请求 —— 内容离开这台机器，且目的地由对方决定 */
  NetworkAccess = 1 << 5,

  /** 读 + 写 / 删文件 */
  FileAccess = FileRead | (1 << 6),

  /** 启动或结束进程（含执行终端命令） */
  ProcessAccess = 1 << 7,

  /** 执行 shell —— 把所有单项权限叠在一起，因为它什么都够得着 */
  ShellExecute =
    ScreenAccess | NetworkAccess | ClipboardAccess | FileAccess | ProcessAccess | (1 << 8),
  /** 调用外部 MCP 服务 */
  MCP = ShellExecute | (1 << 9),
  AllAccess = 0xffffffff,
}

/**
 * 免确认门槛 —— 权限**不超过**这一档的能力，默认不问用户直接执行。
 *
 * 线划在「只读文件」上：读一眼文件不会让任何东西变样，为它弹一个
 * 「允许吗」只会训练用户闭眼点允许 —— 那比不弹更糟。
 *
 * ⚠ 这条线成立的前提是「比 FileRead 小的位只有 FileRead 自己」。
 * 上面那个枚举的排位就是为它服务的：FileRead = 1，是全场唯一的低位权限，
 * 所以 `need <= FileRead` 只对 None 和 FileRead 成立。
 * 一旦有人往低位再塞一个位，这条线就会悄悄变宽 —— contract.ts 里
 * test-consent.mjs 有专门的断言盯着这件事。
 */
export const BypassApproval = CapabilityPermission.FileRead;

/** 一次确认决定能管多久。 */
export enum ConsentScope {
  /** 只这一次 */
  Once = 0,
  /** 这次运行期间一直有效（进程内） */
  Session = 1,
  /** 永久（落盘到 ~/.xiaohulu/consent.json） */
  Always = 2,
}

/**
 * 用户对一次权限请求的答复。
 *
 * 为什么不是 `boolean`：确认卡片上的按钮不止「允许 / 拒绝」两个 ——
 * 还有「以后都允许」和「拒绝，并说明理由」。
 * 用一个只有 true/false 的类型，这些选择就无处安放，
 * 上层只能靠猜或再加一条平行通道。
 */
export interface ConsentDecision {
  granted: boolean;
  scope: ConsentScope;
  /** 用户拒绝时可能带上的理由（原样回给模型，让它换个办法） */
  reason?: string;
}

/** 拒绝。 */
export const DENY: ConsentDecision = { granted: false, scope: ConsentScope.Once };

/**
 * 一次权限请求 —— 交给宿主去弹确认卡片。
 *
 * 注意这里**没有**任何「危险程度」的展示文案：
 * 卡片该显示什么，由 permissions 位标志翻译出来（见 describePermissions），
 * 而不是让每个能力自己临时编一句话 —— 编出来的话没法比较，也没法审计。
 */
export interface ConsentRequest {
  capabilityId: string;
  capabilityName: string;
  /** 这个能力声明需要的权限（已展开的位标志） */
  permissions: CapabilityPermission;
  /** 这次具体要做什么，例如「运行 ls -la」 */
  action: string;
  /** 补充细节，例如完整命令或文件路径 —— 给用户判断用 */
  detail?: string;
}

/**
 * 请求用户确认。
 *
 * 返回 true 才准继续。宿主缺席（纯 Node 测试 / 未接界面）时**必须返回 false**
 * —— 默认放行等于权限模型不存在，那还不如不做。
 */
export type ConsentFn = (req: ConsentRequest) => Promise<ConsentDecision>;

/**
 * 权限位标志 → 人话。确认卡片与状态面板都用它，保证口径一致。
 *
 * ⚠ 组合权限的判断必须用**子集**（`(p & X) === X`），不能用 `p & X` 的真值。
 * 因为 FileAccess 里含着 FileRead 那一份位，`p & FileAccess` 对「只有
 * FileRead 的能力」同样非 0 —— 一句 `if (p & FileAccess)` 会把
 * 「只读文件」说成「读写文件」。虚报权限看着无害，但它会让用户
 * 在一个实际只读的操作上看到「要写你的文件」，下次真写的时候就不当回事了。
 */
export function describePermissions(p: CapabilityPermission): string[] {
  const out: string[] = [];
  if (p === CapabilityPermission.None) return ['不碰任何东西'];

  if (p & CapabilityPermission.ScreenRead) out.push('看屏幕');
  if (p & CapabilityPermission.ProcessAccess) out.push('执行本机命令');
  if (p & CapabilityPermission.NetworkAccess) out.push('联网');

  if ((p & CapabilityPermission.FileAccess) === CapabilityPermission.FileAccess) out.push('读写文件');
  else if (p & CapabilityPermission.FileRead) out.push('读取文件');

  if ((p & CapabilityPermission.ClipboardAccess) === CapabilityPermission.ClipboardAccess) {
    out.push('读写剪贴板');
  } else if (p & CapabilityPermission.ClipboardRead) {
    out.push('读剪贴板');
  }

  return out;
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
   * 这个能力会触碰什么 —— 位标志，可叠加。没写就是 None（不碰任何东西）。
   *
   * 为什么必填是错的、默认 None 才对：绝大多数能力（时间、天气、新闻）
   * 真的不碰本机任何东西。要求它们都写一遍 `permissions: None` 是纯噪音，
   * 而噪音会让真正需要声明的能力也被顺手写成 None。
   *
   * ⚠ 但「默认 None」有个前提：**声明是能力自己的责任，不是内核的推断**。
   * 内核不会看代码猜你要干什么；能力说自己不碰东西，内核就信，
   * 出了事是能力的 bug。所以每个会写盘的实现都必须显式写出它的权限。
   */
  permissions?: CapabilityPermission;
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
  /** 本次请求是否被用户/客户端主动取消 */
  aborted?: boolean;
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

/**
 * 问用户一句「这个我能做吗」—— 权限闸口唯一该走的入口。
 *
 * 为什么要有这个函数而不是让能力直接调 `inv.consent`：
 * 三个判断（要不要问、谁来问、问不到怎么办）散在每个能力里，
 * 迟早会出现「有的能力忘了问」。收在这里，能力只需一行。
 *
 * 返回值是 ConsentDecision 而不是 boolean，因为「拒绝并说明理由」
 * 需要把理由带回给模型 —— 只说「不行」，模型只会换句话再试一次。
 */
export async function askConsent(
  inv: CapabilityInvocation,
  cap: Pick<Capability, 'id' | 'name' | 'permissions'>,
  action: string,
  detail?: string,
): Promise<ConsentDecision> {
  const need = (cap.permissions ?? CapabilityPermission.None) & CapabilityPermission.AllAccess;

  // 免确认区：权限不超过「只读文件」的能力不该打扰用户
  if (need <= BypassApproval) return { granted: true, scope: ConsentScope.Session };

  if (!inv.consent) return DENY;

  try {
    return await inv.consent({
      capabilityId: cap.id,
      capabilityName: cap.name,
      permissions: need,
      action,
      detail,
    });
  } catch {
    // 确认通道自己坏了 → 按拒绝处理。宁可少做一件事，不能默默放行
    return DENY;
  }
}

/** 被拒绝时的标准措辞 —— 让「没做」和「做失败了」在界面上长得不一样。 */
export function deniedResult(capName: string, action: string, reason?: string): CapabilityResult {
  return {
    answer:
      `你拒绝了我${action ? `「${action}」` : '这个操作'}，所以我没有执行。` +
      (reason ? `\n\n你说：${reason}` : ''),
    evidence: [{ grade: 'none', label: `${capName} · 用户未授权` }],
    confidence: 1,
    limits: { caveats: ['这是用户选择的「不做」，不是失败'] },
  };
}

/**
 * 走一遍反问通道，并把「答案对不上问题」这件事在入口就掐掉。
 *
 * 返回值区分三种情况，调用方必须区别对待：
 *   - `null`      —— 问不到（没有通道、用户没答、超时）。**这是信息缺失**；
 *   - 空数组项    —— 用户答了但什么也没填。**这是信息**（「他不想说」）。
 * 把两者混成一个空答案，模型就会把「问不到」当成用户的回答往下推。
 *
 * 答案数对不上问题数时按问不到处理，理由同 askConsent 的 try/catch：
 * 契约层能自己判定的坏输入，不该指望每个调用方都记得校验。
 */
export async function askUser(
  inv: Pick<CapabilityInvocation, 'ask'>,
  questions: AskQuestion[],
): Promise<AskAnswer[] | null> {
  if (!inv.ask) return null;
  if (questions.length === 0) return [];
  try {
    const answers = await inv.ask(questions);
    if (!answers || answers.length !== questions.length) return null;
    return answers;
  } catch {
    return null;
  }
}

/** 把答案整理成给模型看的一段文字 —— 只在拿到真人回答时才有内容。 */
export function formatAnswers(
  questions: AskQuestion[],
  answers: AskAnswer[] | null,
): string {
  if (!answers) return '';
  const lines: string[] = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const a = answers[i];
    if (!q || !a) continue;
    const picked = (a.selected ?? []).filter((s) => String(s).trim() !== '');
    const free = (a.freeText ?? '').trim();
    const value = [...picked, free].filter((s) => s !== '').join('；');
    // 空答案也要列出来 —— 「这道题他没回答」本身是模型需要知道的事实
    lines.push(`${q.question} → ${value === '' ? '（未作答）' : value}`);
  }
  return lines.join('\n');
}
