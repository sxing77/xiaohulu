/**
 * 剪贴板能力 —— 「我刚才复制的那个」。
 *
 * 为什么单独做一个能力：
 *   复制是最频繁却最没有记忆的动作。复制完切个窗口，内容就找不回来了；
 *   系统剪贴板只保留最后一次，历史要靠 cmd 里翻半天。
 *
 * 架构要点（和别的能力一样的纪律）：
 *   · 历史存在本机 ~/.xiaohulu/clipboard.json，不上传
 *   · 读当前剪贴板必须走宿主（Electron 的 clipboard），
 *     内核保持纯 Node 可测 —— 所以这里只依赖 CapabilityHost
 *   · 取不到就说取不到，绝不编一条「你刚才复制的内容」
 *
 * ⚠ 隐私：剪贴板里可能有密码、token、身份证号。
 *   所以默认**不记**看起来像密钥的内容，且历史随时可清。
 *   这是刻意的产品决定，不是漏做。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  Capability,
  CapabilityInvocation,
  CapabilityResult,
  Evidence,
} from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';

/** 一条剪贴板记录。 */
export interface ClipEntry {
  id: string;
  /** 文本内容（已截断到 MAX_STORE_CHARS） */
  text: string;
  /** 内容形态，用于筛选与展示 */
  kind: 'url' | 'code' | 'path' | 'text';
  /** 原文字符数（截断前） */
  length: number;
  createdAt: number;
}

/** 单条最多存这么多字符 —— 剪贴板常出现整篇文档，存全文没意义。 */
const MAX_STORE_CHARS = 4000;
/** 历史条数上限。 */
const MAX_ENTRIES = 50;

/**
 * 看起来像密钥的内容 —— 不记。
 *
 * 宁可漏记一次正常内容，也不要把用户的 token 落盘。
 * 这是「隐私优先」的取舍：剪贴板是密钥最常经过的地方。
 */
const SECRET_PATTERNS: RegExp[] = [
  /(?:api[_-]?key|secret|token|passwd|password|pwd)\s*[:=]\s*\S{8,}/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** 是否看起来像密钥（若是则不落盘）。 */
export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

/** 判断内容形态。 */
export function classifyClip(text: string): ClipEntry['kind'] {
  const t = text.trim();
  if (/^https?:\/\/\S+$/i.test(t)) return 'url';
  // Windows 盘符路径或 UNC
  if (/^(?:[A-Za-z]:\\|\\\\)[^\n]*$/.test(t)) return 'path';
  // 代码特征：常见关键字 + 分号/花括号/箭头
  if (
    /\b(function|const|let|var|class|import|export|def|return|public|private)\b/.test(t) ||
    /=>|;;|\{\s*$|^\s*<\/?[a-z]+>/im.test(t)
  ) {
    return 'code';
  }
  return 'text';
}

/** 摘要一行，用于列表展示。 */
function preview(text: string, max = 60): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max) + '…' : one;
}

function kindLabel(kind: ClipEntry['kind']): string {
  return { url: '链接', code: '代码', path: '路径', text: '文本' }[kind];
}

/** 剪贴板历史仓库（本机 JSON 持久化）。 */
export class ClipStore {
  private entries: ClipEntry[] = [];
  private loaded = false;
  private readonly file: string;
  private seq = 0;

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'clipboard.json');
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const json = JSON.parse(raw);
      if (Array.isArray(json?.entries)) {
        this.entries = json.entries.filter(
          (e: unknown): e is ClipEntry =>
            !!e && typeof (e as ClipEntry).text === 'string',
        );
      }
    } catch {
      // 没有文件（或坏了）都从空开始 —— 不是错误
      this.entries = [];
    }
  }

  private async save(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(
        this.file,
        JSON.stringify({ version: 1, entries: this.entries }, null, 2),
        'utf8',
      );
    } catch {
      // 落盘失败不影响本次回答
    }
  }

  /**
   * 记录一条。返回 null 表示被跳过（空内容 / 密钥 / 与最新一条重复）。
   *
   * 「与最新一条重复」很重要：轮询会反复看到同一段内容，
   * 不去重的话历史会被同一段文本刷满。
   */
  async add(text: string): Promise<ClipEntry | null> {
    await this.load();
    const trimmed = text.trim();
    if (!trimmed) return null;
    if (looksLikeSecret(trimmed)) return null;
    if (this.entries[0]?.text === trimmed.slice(0, MAX_STORE_CHARS)) return null;

    const stored = trimmed.slice(0, MAX_STORE_CHARS);
    const entry: ClipEntry = {
      id: `clip_${Date.now().toString(36)}_${(this.seq++).toString(36)}`,
      text: stored,
      kind: classifyClip(stored),
      length: trimmed.length,
      createdAt: Date.now(),
    };
    this.entries.unshift(entry);
    if (this.entries.length > MAX_ENTRIES) {
      this.entries = this.entries.slice(0, MAX_ENTRIES);
    }
    await this.save();
    return entry;
  }

  all(): ClipEntry[] {
    return this.entries;
  }

  find(id: string): ClipEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  /** 按关键词找最近一条匹配的历史记录。 */
  search(keyword: string): ClipEntry | undefined {
    const k = keyword.trim().toLowerCase();
    if (!k) return undefined;
    return this.entries.find(
      (e) => e.text.toLowerCase().includes(k) || kindLabel(e.kind).includes(k),
    );
  }

  async clear(): Promise<number> {
    const n = this.entries.length;
    this.entries = [];
    await this.save();
    return n;
  }
}

/* ============================================================
   意图识别
   ============================================================ */

const isReadCurrent = (s: string) =>
  /(剪贴板|粘贴板|复制的|复制了|刚复制|刚才复制|copy 的|clipboard)/.test(s) &&
  !/(记一下|记录|历史|清空|清除|删除)/.test(s);

const isShowHistory = (s: string) =>
  /(剪贴板|复制)(历史|记录|列表)|复制过什么|复制了哪些|最近复制/.test(s);

const isClear = (s: string) => /(清空|清除|删除|忘掉).*(剪贴板|复制)/.test(s);

/** 从「把 XXX 加到剪贴板」这类话里抽出要写的内容。 */
function extractWriteContent(u: string): string {
  let s = u
    .replace(/^(请|帮我|麻烦)?\s*/, '')
    .replace(/^(把|将)\s*/, '')
    .replace(/\s*(复制|拷贝|copy)\s*(到|进)?\s*(剪贴板|粘贴板)?\s*(里|中)?\s*[。.!！]?$/i, '')
    .trim();
  // 用户常把要写的内容用引号/书名号包起来 —— 那是引号，不是内容本身。
  // 成对才去：'「你好」' → '你好'，但 '「未闭合' 保持原样（可能内容本来就带引号）。
  const PAIRS: Array<[string, string]> = [
    ['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’'],
    ['《', '》'], ['"', '"'], ["'", "'"], ['`', '`'],
  ];
  for (const [open, close] of PAIRS) {
    if (s.length > 1 && s.startsWith(open) && s.endsWith(close)) {
      s = s.slice(open.length, s.length - close.length).trim();
      break;
    }
  }
  return s;
}

const isWrite = (s: string) =>
  /(把|将).{1,200}(复制|拷贝|copy).{0,10}(到|进)?\s*(剪贴板|粘贴板)|(复制|拷贝)\s*(这|下)?\s*(句|段|个)?话?\s*(到|进)\s*(剪贴板|粘贴板)/i.test(
    s,
  );

/* ============================================================
   能力
   ============================================================ */

/** 宿主读剪贴板 —— 由 Electron 主进程注入（见 main.ts）。 */
export type ClipboardReader = () => Promise<string>;

export function createClipboardCapability(store: ClipStore): Capability {
  return {
    id: 'clipboard',
    name: '剪贴板',
    description:
      '读回你刚复制的内容（文本/链接/代码/路径），也能看你复制过什么、把一句话写进剪贴板。' +
      '历史只存在本机，看起来像密钥的内容不会被记录。',
    /**
     * 剪贴板是**读写两件事**，所以是 ClipboardAccess 而不是 ClipboardRead ——
     * 「把这句话复制到剪贴板」会把用户当前剪贴板里的东西顶掉，
     * 那是一次真实的破坏（虽然轻微），不该跟「看一眼」同档。
     */
    permissions: CapabilityPermission.ClipboardAccess,
    routing: {
      examples: [
        '刚才复制的是什么', '看看剪贴板', '我复制了什么', '剪贴板历史',
        '最近复制过什么', '把「你好」复制到剪贴板', '清空剪贴板历史',
      ],
      fastPath: true,
      priority: 7,
    },
    params: [
      { name: 'keyword', description: '要从历史里找的关键词，可选', required: false },
      { name: 'action', description: 'read=读当前，history=看历史，clear=清空', required: false },
    ],

    async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
      await store.load();
      const u = inv.utterance;
      const p = inv.params ?? {};

      // ── 清空 ──
      if (isClear(u) || p.action === 'clear') {
        const n = await store.clear();
        return {
          answer: n > 0 ? `清掉了 ${n} 条剪贴板历史。` : '剪贴板历史本来就是空的，没删任何东西。',
          data: { cleared: n },
          evidence: [{ grade: 'aggregate', label: '本机剪贴板历史', count: n }],
          confidence: 0.95,
        };
      }

      // ── 写入剪贴板 ──
      if (isWrite(u) || p.action === 'write') {
        const content = extractWriteContent(u);
        if (!content) {
          return {
            answer: '要把什么写进剪贴板？说「把 XXX 复制到剪贴板」就行。',
            evidence: [{ grade: 'none', label: '未提取到要写入的内容' }],
            confidence: 0.3,
            limits: { gaps: ['内容为空'] },
          };
        }
        if (!inv.host) {
          return {
            answer:
              `我读到了要写的内容「${preview(content)}」，但没有写入剪贴板的权限 —— ` +
              '这个能力要在小葫芦桌面应用里才能写入。',
            evidence: [{ grade: 'none', label: '宿主不支持写入剪贴板' }],
            confidence: 0.4,
            limits: { gaps: ['未接入宿主，无法写入系统剪贴板'] },
          };
        }
        const w = await inv.host.writeClipboard(content);
        if (!w.ok) {
          return {
            answer: `写剪贴板失败了：${w.error ?? '未知原因'}`,
            evidence: [{ grade: 'none', label: '写入失败' }],
            confidence: 0.3,
            limits: { gaps: [w.error ?? '宿主未提供剪贴板写入'] },
          };
        }
        // 写入后再读一次系统剪贴板，把真实落下的内容记进历史。
        // 为什么不直接 add(content)：content 是我们"打算"写的，
        // 系统剪贴板里实际是什么才算事实。读不到就退而记 content。
        let recorded: string | null = null;
        try {
          const back = await inv.host.readClipboard();
          recorded = (back.trim() ? back : content);
        } catch {
          recorded = content;
        }
        const added = await store.add(recorded);
        return {
          answer: `已写进剪贴板：${preview(content, 80)}`,
          data: { written: content, recorded: !!added },
          evidence: [
            { grade: 'direct', label: '你本次原话', ref: 'clipboard:write', quote: u.trim() },
          ],
          confidence: 0.95,
          limits: { caveats: ['写入的是系统剪贴板，会覆盖原有内容'] },
        };
      }

      // ── 看历史 ──
      if (isShowHistory(u) || p.action === 'history') {
        const all = store.all();
        if (all.length === 0) {
          return {
            answer:
              '还没有剪贴板历史。\n\n' +
              '小葫芦在你每次唤起时会看一眼剪贴板 —— 复制点什么再来问就有了。\n' +
              '（看起来像密钥的内容不会被记录。）',
            evidence: [{ grade: 'aggregate', label: '本机剪贴板历史', count: 0 }],
            confidence: 0.9,
            limits: { freshness: '历史为空' },
          };
        }
        const top = all.slice(0, 8);
        const lines = top.map(
          (e, i) => `${i + 1}. [${kindLabel(e.kind)}] ${preview(e.text, 50)}`,
        );
        return {
          answer:
            `剪贴板历史里存了 ${all.length} 条，最近这些：\n\n` + lines.join('\n') +
            (all.length > 8 ? `\n\n…还有 ${all.length - 8} 条` : ''),
          data: { entries: top, total: all.length },
          evidence: [
            { grade: 'aggregate', label: '本机剪贴板历史', count: all.length },
            ...top.slice(0, 3).map(
              (e): Evidence => ({
                grade: 'direct',
                label: `${kindLabel(e.kind)} · ${new Date(e.createdAt).toLocaleString('zh-CN')}`,
                ref: `clipboard:${e.id}`,
                quote: preview(e.text, 120),
              }),
            ),
          ],
          confidence: 0.95,
          limits: { freshness: '读取的是本机持久化历史，最多保留 50 条' },
        };
      }

      // ── 默认：读当前剪贴板（也支持带关键词从历史找回） ──
      const keyword = typeof p.keyword === 'string' ? p.keyword : '';

      // 1) 先看历史里有没有匹配的（「我刚才复制的那个链接」）
      if (keyword) {
        const hit = store.search(keyword);
        if (hit) {
          return {
            answer:
              `找到一条含「${keyword}」的复制记录（${kindLabel(hit.kind)}）：\n\n` +
              hit.text.slice(0, 800) +
              (hit.text.length > 800 ? '\n\n…（已截断）' : ''),
            data: { entry: hit },
            evidence: [
              {
                grade: 'direct',
                label: `本机剪贴板历史 · ${new Date(hit.createdAt).toLocaleString('zh-CN')}`,
                ref: `clipboard:${hit.id}`,
                quote: preview(hit.text, 160),
              },
            ],
            confidence: 0.9,
            limits: { caveats: ['来自本地历史，可能不是当前剪贴板里的内容'] },
          };
        }
      }

      // 2) 读系统剪贴板当前内容
      if (!inv.host) {
        const all = store.all();
        if (all.length > 0 && all[0]) {
          const e = all[0];
          return {
            answer:
              `读不到系统剪贴板（没接入宿主），但历史里最新一条是（${kindLabel(e.kind)}）：\n\n` +
              e.text.slice(0, 800),
            data: { entry: e },
            evidence: [
              {
                grade: 'direct',
                label: `本机剪贴板历史 · ${new Date(e.createdAt).toLocaleString('zh-CN')}`,
                ref: `clipboard:${e.id}`,
                quote: preview(e.text, 160),
              },
            ],
            confidence: 0.7,
            limits: { gaps: ['未接入宿主，无法读取当前剪贴板'] },
          };
        }
        return {
          answer:
            '读不到剪贴板 —— 这个能力要在小葫芦桌面应用里才能读到系统剪贴板，' +
            '而且历史也是空的。',
          evidence: [{ grade: 'none', label: '未接入宿主且历史为空' }],
          confidence: 0.3,
          limits: { gaps: ['无剪贴板来源'] },
        };
      }

      let raw = '';
      try {
        raw = await inv.host.readClipboard();
      } catch (e) {
        return {
          answer: `读剪贴板出错了：${(e as Error).message}`,
          evidence: [{ grade: 'none', label: '读取剪贴板抛异常' }],
          confidence: 0.2,
          limits: { gaps: [(e as Error).message] },
        };
      }

      if (!raw.trim()) {
        return {
          answer: '剪贴板现在是空的（或者里面不是文本 —— 图片/文件这类内容我看不了）。',
          evidence: [{ grade: 'none', label: '剪贴板无文本内容' }],
          confidence: 0.8,
          limits: { caveats: ['只支持文本，不支持图片与文件'] },
        };
      }

      // 顺便记一笔（去重与密钥过滤在 add 里）
      const added = await store.add(raw);
      const kind = classifyClip(raw);
      const secret = looksLikeSecret(raw);

      const notes: string[] = [];
      if (secret) {
        notes.push('这条内容看起来像密钥，我没有把它记进历史。');
      } else if (added) {
        notes.push('（已记进剪贴板历史，之后可以问「剪贴板历史」翻出来。）');
      }

      return {
        answer:
          `你刚才复制的是（${kindLabel(kind)}，${raw.length} 字）：\n\n` +
          raw.slice(0, 800) +
          (raw.length > 800 ? '\n\n…（已截断，完整内容见下方来源）' : '') +
          (notes.length ? '\n\n' + notes.join('\n') : ''),
        data: {
          text: raw.slice(0, MAX_STORE_CHARS),
          kind,
          length: raw.length,
          truncated: raw.length > MAX_STORE_CHARS,
          recorded: !!added,
          secretSkipped: secret,
        },
        evidence: [
          {
            grade: 'direct',
            label: '系统剪贴板（读取时刻）',
            ref: 'clipboard:current',
            quote: preview(raw, 200),
          },
        ],
        confidence: 0.98,
        limits: {
          freshness: `读取时刻 ${new Date().toLocaleString('zh-CN')}`,
          caveats: [
            '只支持文本内容（图片/文件不在范围内）',
            ...(secret ? ['疑似密钥，未写入本地历史'] : []),
          ],
        },
      };
    },
  };
}
