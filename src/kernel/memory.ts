/**
 * 记忆层 —— 分轨存储，不是聊天记录堆。
 *
 * 四轨：事实 / 偏好 / 决策 / 陷阱。
 * 与「聊天历史」的区别：聊天历史是流水账，记忆是能被复用的结论。
 *
 * 关键纪律：记忆不是「用户说的每句话」，而是「值得下次不用再说一遍的东西」。
 * 检索质量随噪音线性下降 —— 所以写入要克制。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

export type MemoryTrack = 'fact' | 'preference' | 'decision' | 'pitfall';

export interface MemoryEntry {
  id: string;
  track: MemoryTrack;
  /** 压缩后的一句话结论 */
  text: string;
  /** 支撑它的原始来源（可回溯） */
  source?: string;
  createdAt: number;
  /** 被引用次数，用于排序 */
  hits: number;
}

const TRACK_LABEL: Record<MemoryTrack, string> = {
  fact: '事实',
  preference: '偏好',
  decision: '决策',
  pitfall: '陷阱',
};

export class MemoryStore {
  private entries: MemoryEntry[] = [];
  private file: string;
  private dirty = false;

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'memory.json');
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.entries)) this.entries = parsed.entries;
    } catch {
      // 首次运行没有文件是正常的
      this.entries = [];
    }
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(
      this.file,
      JSON.stringify({ version: 1, entries: this.entries }, null, 2),
      'utf8',
    );
    this.dirty = false;
  }

  add(track: MemoryTrack, text: string, source?: string): MemoryEntry {
    const entry: MemoryEntry = {
      id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      track,
      text: text.trim(),
      source,
      createdAt: Date.now(),
      hits: 0,
    };
    this.entries.push(entry);
    this.dirty = true;
    return entry;
  }

  remove(id: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      this.dirty = true;
      return true;
    }
    return false;
  }

  all(): MemoryEntry[] {
    return [...this.entries].sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * 检索 —— 关键词命中 + 时间衰减。
   * 刻意不用向量检索：个人助手早期，条目少，简单方法更可预测、更好调试。
   *
   * 重要纪律：必须先有「文本相关」这个前提，才能谈排序。
   * 之前的 bug 是新近度/频次加分让所有条目都 > 0，
   * 于是问「今天天气」也会把所有记忆都倒出来。
   */
  recall(query: string, limit = 6): MemoryEntry[] {
    const q = query.toLowerCase().trim();
    if (!q) return [];

    const picked = this.entries
      .map((e) => {
        const text = e.text.toLowerCase();
        let relevance = 0;

        // 整词包含是最强信号
        if (q.length >= 2 && text.includes(q)) relevance += 20;

        // 反向：记忆内容片段出现在问题里
        for (let i = 0; i < text.length - 1; i++) {
          const gram = text.slice(i, i + 2);
          if (gram.trim().length === 2 && q.includes(gram)) relevance += 3;
        }

        // 正向二字滑窗（问题片段出现在记忆里）
        for (let i = 0; i < q.length - 1; i++) {
          const gram = q.slice(i, i + 2);
          if (gram.trim().length === 2 && text.includes(gram)) relevance += 2;
        }

        return { e, relevance };
      })
      .filter((s) => s.relevance >= 6) // ← 必须有真实文本相关性
      .map((s) => {
        // 频次与新近度只作为「同等相关」时的排序依据，不制造相关性
        const freq = Math.min(s.e.hits, 5) * 0.5;
        const days = (Date.now() - s.e.createdAt) / 86_400_000;
        const fresh = Math.max(0, 2 - days / 30);
        return { e: s.e, score: s.relevance + freq + fresh };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((s) => s.e);

    for (const e of picked) e.hits++;
    if (picked.length) this.dirty = true;
    return picked;
  }

  /** 渲染成注入 LLM 的上下文块。 */
  toContextBlock(entries: MemoryEntry[]): string {
    if (entries.length === 0) return '';
    const lines = entries.map((e) => `- [${TRACK_LABEL[e.track]}] ${e.text}`);
    return `关于用户的已知信息（来自过往交互，供参考，冲突时以本次对话为准）：\n${lines.join('\n')}`;
  }

  stats(): Record<MemoryTrack, number> {
    const out = { fact: 0, preference: 0, decision: 0, pitfall: 0 } as Record<MemoryTrack, number>;
    for (const e of this.entries) out[e.track]++;
    return out;
  }
}

export { TRACK_LABEL };
