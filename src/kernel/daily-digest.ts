/**
 * Daily Valuable Search Digest (`~/.xiaohulu/daily-digests.json`).
 *
 * - Captures meaningful Q&A (filters trivial greetings/chitchat).
 * - Distills each into a crisp 1-line summary (16~38 chars) shown as compact items in Workbench.
 * - Automatically archives the previous day's digests into LBM (`notes` drawer) and clears
 *   the visual list on day rollover (or on manual click) so the UI stays clean and memory is lossless.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LLMClient } from './llm.js';
import { lbmIngestNote } from './lbm.js';

export interface DailyDigestItem {
  id: string;
  date: string;
  time: string;
  question: string;
  shortSummary: string;
  answer: string;
  route: string;
  createdAt: number;
  hasImage?: boolean;
  imageName?: string;
}

interface DigestFile {
  version: number;
  date: string;
  items: DailyDigestItem[];
}

const TRIVIAL_RE = /^(你好|您好|hi|hello|在吗|在不在|谢谢|多谢|好的|ok|收到|测试|test|哈哈|嗯|哦|几点了|现在几点)[!！。.?？\s]*$/i;

function localDateKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localTimeHHMM(d = new Date()): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Fast deterministic fallback 1-line distillation before/without LLM. */
function fallbackShortSummary(question: string, answer: string): string {
  const firstMeaningful = answer
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^#+\s*/, '')
        .replace(/^[-*>•]\s*/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim(),
    )
    .find((l) => l.length >= 8 && !l.startsWith('|'));

  const base = firstMeaningful || question.trim();
  const oneSentence = base.split(/[。！？]/)[0]?.trim() || base;
  return oneSentence.length > 44 ? oneSentence.slice(0, 42) + '…' : oneSentence;
}

export class DailyDigestStore {
  private readonly file: string;
  private date: string = localDateKey();
  private items: DailyDigestItem[] = [];

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'daily-digests.json');
  }

  async load(): Promise<DailyDigestItem[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DigestFile>;
      if (parsed && typeof parsed.date === 'string' && Array.isArray(parsed.items)) {
        this.date = parsed.date;
        this.items = parsed.items;
      }
    } catch {
      this.date = localDateKey();
      this.items = [];
    }
    await this.rolloverIfNeeded();
    return this.items;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const payload: DigestFile = { version: 1, date: this.date, items: this.items };
    await fs.writeFile(this.file, JSON.stringify(payload, null, 2), 'utf8');
  }

  /** If stored date is before today, archive yesterday's digests to LBM and clear UI list. */
  async rolloverIfNeeded(): Promise<{ archived: boolean; count: number; archivedDate?: string }> {
    const today = localDateKey();
    if (this.date === today) {
      return { archived: false, count: 0 };
    }
    const prevDate = this.date;
    const prevItems = [...this.items];
    this.date = today;
    this.items = [];
    await this.save();

    if (prevItems.length > 0) {
      const lines = prevItems
        .slice()
        .reverse()
        .map((it) => `- [${it.time}] ${it.shortSummary}（问：${it.question.slice(0, 40)}）`);
      const note = `[小葫芦每日搜索精华 · ${prevDate}]\n共 ${prevItems.length} 条有价值检索：\n${lines.join('\n')}`;
      await lbmIngestNote(note, 'notes');
      return { archived: true, count: prevItems.length, archivedDate: prevDate };
    }
    return { archived: false, count: 0 };
  }

  async listToday(): Promise<{ date: string; items: DailyDigestItem[] }> {
    await this.rolloverIfNeeded();
    return { date: this.date, items: this.items };
  }

  /** Record a valuable Q&A into today's compact list, refining its 1-line summary via LLM in background. */
  async recordIfValuable(
    question: string,
    answer: string,
    route: string,
    llm: LLMClient | null,
    meta?: { hasImage?: boolean; imageName?: string; force?: boolean },
  ): Promise<DailyDigestItem | null> {
    await this.rolloverIfNeeded();
    const q = question.trim();
    const a = answer.trim();
    if (!q || !a) return null;
    // 灵动岛提问没有别的落点（关掉活卡片就没了），必须留痕，所以跳过价值过滤
    if (!meta?.force) {
      if (route === 'fallback') return null;
      if ((!meta?.hasImage && q.length < 4) || a.length < 24 || TRIVIAL_RE.test(q)) return null;
    }

    const now = new Date();
    const item: DailyDigestItem = {
      id: `dg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      date: this.date,
      time: localTimeHHMM(now),
      question: q,
      shortSummary: fallbackShortSummary(q, a),
      answer: a.slice(0, 24000),
      route,
      createdAt: Date.now(),
      hasImage: meta?.hasImage || undefined,
      imageName: meta?.imageName || undefined,
    };

    // Deduplicate identical recent question
    this.items = [item, ...this.items.filter((x) => x.question !== q)].slice(0, 30);
    await this.save();

    // Non-blocking LLM polish into a crisp 18~34 char takeaway
    if (llm) {
      void llm
        .chat(
          [
            {
              role: 'system',
              content:
                '把下面问答提炼成一句极简干货短句（18~36个汉字），保留核心结论与关键数字，不要引号、不要前缀、不要换行。',
            },
            {
              role: 'user',
              content: `问：${q}\n答：${a.slice(0, 1200)}`,
            },
          ],
          { temperature: 0.2, maxTokens: 80 },
        )
        .then(async (res) => {
          const clean = res.content.replace(/[\r\n"“”]/g, '').trim();
          if (clean.length >= 6 && clean.length <= 56) {
            const target = this.items.find((x) => x.id === item.id);
            if (target) {
              target.shortSummary = clean;
              await this.save();
            }
          }
        })
        .catch(() => {
          /* keep fallback summary */
        });
    }

    return item;
  }

  /** Manually archive today's list into LBM and clear UI display immediately. */
  async archiveAndClear(): Promise<{ ok: boolean; count: number; output: string }> {
    if (this.items.length === 0) {
      return { ok: true, count: 0, output: '今日暂无待归档记录' };
    }
    const count = this.items.length;
    const lines = this.items
      .slice()
      .reverse()
      .map((it) => `- [${it.time}] ${it.shortSummary}（问：${it.question.slice(0, 40)}）`);
    const note = `[小葫芦每日搜索精华 · ${this.date}]\n共 ${count} 条有价值检索：\n${lines.join('\n')}`;
    const res = await lbmIngestNote(note, 'notes');
    if (res.ok) {
      this.items = [];
      await this.save();
    }
    return { ok: res.ok, count, output: res.output };
  }

  async remove(id: string): Promise<boolean> {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length !== before) {
      await this.save();
      return true;
    }
    return false;
  }
}
