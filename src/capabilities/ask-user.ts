/**
 * 交互式反问能力 —— 信息不足时把问题递回给用户，而不是替他猜。
 *
 * ────────────────────────────────────────────────────────────
 * 为什么这个能力值得存在
 * ────────────────────────────────────────────────────────────
 * 小葫芦原有的九个能力都是「拿到请求 → 去取数据 → 给你答案」的单向结构。
 * 这个能力打通了反向路径：当模型的判断依赖一个它无法从本机取到的事实
 * （「你想让我搜哪个目录」「这封邮件是发给谁的」），它可以停下来问，
 * 而不是挑一个看起来合理的默认值继续往下做。
 *
 * 它与内核第三条纪律「取不到就说取不到」是同一件事的两种形态：
 *   取不到数据 → 如实说取不到；
 *   取不到意图 → 如实问，而不是猜一个意图当作事实。
 *
 * ────────────────────────────────────────────────────────────
 * 为什么免确认（permissions 不声明）
 * ────────────────────────────────────────────────────────────
 * 它不读文件、不联网、不碰剪贴板 —— 它唯一做的事是把一句话画到屏幕上。
 * 真正改动了用户机器上东西的是**回答之后的那个动作**，那个动作
 * 由它自己的能力权限单独把关。给「提问」本身加一道确认，
 * 只会让用户看到「是否允许我向你提问」这种荒谬的弹窗。
 *
 * ────────────────────────────────────────────────────────────
 * 没问到 ≠ 用户说不知道
 * ────────────────────────────────────────────────────────────
 * 这是本能力最容易写错的一处。宿主缺席、用户关掉面板、超时 ——
 * 都返回 `null`（问不到）；用户答了但留空 —— 返回空答案（他不想说）。
 * 两者在 result 里必须长得不一样，否则模型会把「问不到」当成
 * 用户的回答继续往下推。contract.ts 的 askUser() 负责守住这条线。
 */

import {
  askUser,
  formatAnswers,
  type AskOption,
  type AskQuestion,
  type Capability,
  type CapabilityResult,
} from '../kernel/contract.js';

/** 与 Everywhere 一致：一次别问太多，否则用户直接关掉面板。 */
export const MAX_QUESTIONS = 4;

/** 单题文本上限 —— 超了写不下，模型该自己精简而不是靠截断。 */
export const MAX_QUESTION_CHARS = 300;

/** 选项数上限。 */
export const MAX_OPTIONS = 6;

/**
 * 把模型给的原始参数收敛成合法问题数组。
 *
 * 为什么在这里做而不是信任模型：模型很可能给出 `options` 是字符串数组
 * （而不是 `{content}` 对象）、或是 6 个问题、或是空 question 文本。
 * 这些都不该让整个调用炸掉 —— 能修的修（字符串选项 → 补成对象），
 * 不能修的丢掉，并在返回里带上丢弃原因，让模型知道自己的输入被改过。
 */
export function normalizeQuestions(
  raw: unknown,
): { questions: AskQuestion[]; notes: string[] } {
  const notes: string[] = [];
  if (!Array.isArray(raw)) return { questions: [], notes: ['questions 不是数组'] };

  const out: AskQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      notes.push('丢弃了一个不是对象的问题');
      continue;
    }
    const obj = item as Record<string, unknown>;
    const text = String(obj.question ?? '').trim();
    if (!text) {
      notes.push('丢弃了一个没有问题文本的项');
      continue;
    }

    const id =
      String(obj.id ?? '').trim() || `q${out.length + 1}`;
    const q: AskQuestion = {
      id,
      question: text.slice(0, MAX_QUESTION_CHARS),
    };
    if (text.length > MAX_QUESTION_CHARS) notes.push(`问题「${id}」过长，已截断`);
    if (obj.multiSelect === true) q.multiSelect = true;

    const options = normalizeOptions(obj.options);
    if (options.length > 0) q.options = options;

    out.push(q);
    if (out.length >= MAX_QUESTIONS) {
      if (raw.length > MAX_QUESTIONS) {
        notes.push(`最多一次问 ${MAX_QUESTIONS} 个问题，其余已丢弃`);
      }
      break;
    }
  }
  return { questions: out, notes };
}

function normalizeOptions(raw: unknown): AskOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AskOption[] = [];
  for (const item of raw) {
    // 模型给字符串数组是很常见的写法，补成对象而不是丢掉整题
    if (typeof item === 'string') {
      const content = item.trim();
      if (content) out.push({ content });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const content = String(obj.content ?? obj.label ?? '').trim();
    if (!content) continue;
    const opt: AskOption = { content };
    const desc = String(obj.description ?? '').trim();
    if (desc) opt.description = desc;
    if (obj.recommended === true) opt.recommended = true;
    out.push(opt);
    if (out.length >= MAX_OPTIONS) break;
  }
  return out;
}

/** 一次反问的结果 —— 同时供 result 组装与测试断言使用。 */
export interface AskOutcome {
  answers: import('../kernel/contract.js').AskAnswer[] | null;
  questions: AskQuestion[];
}

export function createAskUserCapability(): Capability {
  return {
    id: 'ask-user',
    name: '反问',
    description:
      '信息不足时向用户提问，拿到回答后再继续。用于「你要我搜哪个目录」' +
      '这类只有用户知道答案的情况。询问本身不需要确认。',
    routing: {
      examples: [],
      /**
       * 刻意不给 fastPath，也刻意给 examples: []：
       * 它是模型在推理过程中主动调用的工具，不是「用户说某句话就触发」的能力。
       * 给它编触发词只会让本地兜底路由误命中 —— 一个反问能力被用户的
       * 随便一句话触发，然后弹出一堆问题，是最糟的失败方式。
       */
      priority: 1,
    },
    params: [
      {
        name: 'questions',
        description:
          '要问的问题数组（最多 4 个）。每项含 id、question、可选 multiSelect、可选 options。',
        required: true,
      },
    ],
    async run(inv): Promise<CapabilityResult> {
      const { questions, notes } = normalizeQuestions(inv.params.questions);

      if (questions.length === 0) {
        return {
          answer: '我没有能问出口的问题 —— 调用时没给出有效的问题文本。',
          evidence: [{ grade: 'none', label: '反问 · 无有效问题' }],
          confidence: 0.9,
          limits: {
            gaps: notes.length > 0 ? notes : ['questions 为空'],
            caveats: ['这是调用方的问题，不是用户的回答'],
          },
        };
      }

      const answers = await askUser(inv, questions);

      // 问不到 —— 这是**信息缺失**，必须与「用户答了但留空」区分开
      if (answers === null) {
        return {
          answer:
            '我没能问到用户的回答（面板没打开、用户没有作答，或当前环境没有反问通道）。' +
            '请不要把这件事当成用户的选择 —— 需要的话，直接向用户说明你需要什么信息。',
          evidence: [{ grade: 'none', label: '反问 · 未取得回答' }],
          confidence: 0.9,
          limits: {
            gaps: ['用户未作答，这些问题的答案仍然未知'],
            caveats: ['未作答不等于用户拒绝或不知道'],
          },
        };
      }

      const rendered = formatAnswers(questions, answers);
      const anyUnanswered = answers.every(
        (a) => (a.selected ?? []).filter((s) => String(s).trim()).length === 0
          && (a.freeText ?? '').trim() === '',
      );

      return {
        answer: `用户的回答：\n${rendered}`,
        data: {
          questions,
          answers,
          /** 显式标出来，免得下游再把「留空」读成「没问到」 */
          unanswered: anyUnanswered,
        },
        /**
         * 用户口述是这个能力**唯一**的证据来源，且是直接引述 ——
         * grade 用 direct 而不是 none：答案确实有一个出处，
         * 那个出处就是坐在屏幕前的这个人。
         */
        evidence: [
          {
            grade: 'direct',
            label: '用户回答',
            quote: rendered.slice(0, 200),
            count: questions.length,
          },
        ],
        confidence: anyUnanswered ? 0.7 : 0.95,
        limits: anyUnanswered
          ? { gaps: ['部分问题用户未填写'], caveats: ['用户可能只是没想好，不代表没有偏好'] }
          : undefined,
      };
    },
  };
}
