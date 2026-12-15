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

export interface PendingDigestArchive {
  id: string;
  date: string;
  items: DailyDigestItem[];
  attempts: number;
  lastError?: string;
  lastAttemptAt?: number;
  createdAt: number;
}

export interface PendingDigestArchiveSummary {
  id: string;
  date: string;
  count: number;
  attempts: number;
  lastError?: string;
  lastAttemptAt?: number;
}

interface DigestFile {
  version: number;
  date: string;
  items: DailyDigestItem[];
  pendingArchives?: PendingDigestArchive[];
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
  private pendingArchives: PendingDigestArchive[] = [];
  private archiveLock: Promise<void> = Promise.resolve();

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'daily-digests.json');
  }

  private async withArchiveLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.archiveLock.then(task, task);
    this.archiveLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async load(): Promise<DailyDigestItem[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DigestFile>;
      if (parsed && typeof parsed.date === 'string' && Array.isArray(parsed.items)) {
        this.date = parsed.date;
        this.items = parsed.items;
        this.pendingArchives = Array.isArray(parsed.pendingArchives)
          ? parsed.pendingArchives
              .filter(
                (p): p is PendingDigestArchive =>
                  Boolean(p && typeof p.id === 'string' && typeof p.date === 'string' && Array.isArray(p.items)),
              )
              .map((p) => ({
                id: p.id,
                date: p.date,
                items: p.items,
                attempts: Number(p.attempts) || 0,
                lastError: typeof p.lastError === 'string' ? p.lastError : undefined,
                lastAttemptAt: typeof p.lastAttemptAt === 'number' ? p.lastAttemptAt : undefined,
                createdAt: Number(p.createdAt) || Date.now(),
              }))
          : [];
      } else {
        this.pendingArchives = [];
      }
    } catch {
      this.date = localDateKey();
      this.items = [];
      this.pendingArchives = [];
    }
    await this.rolloverIfNeeded();
    return this.items;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const payload: DigestFile = {
      version: 1,
      date: this.date,
      items: this.items,
      pendingArchives: this.pendingArchives,
    };
    await fs.writeFile(this.file, JSON.stringify(payload, null, 2), 'utf8');
  }

  private buildArchiveNote(date: string, items: DailyDigestItem[]): string {
    const lines = items
      .slice()
      .reverse()
      .map(
        (it) =>
          `- [${it.time}] ${it.shortSummary}（问：${String(it.question ?? '').slice(0, 40)}）`,
      );
    return `[小葫芦每日搜索精华 · ${date}]\n共 ${items.length} 条有价值检索：\n${lines.join('\n')}`;
  }

  private async flushPendingArchives(): Promise<{
    archivedBatches: number;
    archivedItems: number;
    remainingBatches: number;
    error?: string;
    archivedIds: string[];
  }> {
    const snapshot = [...this.pendingArchives];
    if (snapshot.length === 0) {
      return { archivedBatches: 0, archivedItems: 0, remainingBatches: 0, archivedIds: [] };
    }

    let archivedBatches = 0;
    let archivedItems = 0;
    let lastError: string | undefined;
    const archivedIds: string[] = [];

    for (const batch of snapshot) {
      let ok = false;
      let output = '';
      try {
        const res = await lbmIngestNote(this.buildArchiveNote(batch.date, batch.items), 'notes');
        ok = res.ok === true;
        output = res.output || '';
      } catch (err) {
        ok = false;
        output = (err as Error)?.message || 'LBM 归档失败';
      }

      if (ok) {
        this.pendingArchives = this.pendingArchives.filter((p) => p.id !== batch.id);
        archivedBatches += 1;
        archivedItems += batch.items.length;
        archivedIds.push(batch.id);
      } else {
        const target = this.pendingArchives.find((p) => p.id === batch.id);
        const message = output || 'LBM 归档失败';
        lastError = message;
        if (target) {
          target.attempts = (Number(target.attempts) || 0) + 1;
          target.lastAttemptAt = Date.now();
          target.lastError = message;
        }
      }
      // Persist after each batch so a crash cannot re-archive an already-ingested batch.
      await this.save();
    }

    return {
      archivedBatches,
      archivedItems,
      remainingBatches: this.pendingArchives.length,
      error: lastError,
      archivedIds,
    };
  }

  /** If stored date is before today, archive yesterday's digests to LBM and clear UI list. */
  async rolloverIfNeeded(): Promise<{
    archived: boolean;
    count: number;
    archivedDate?: string;
    pendingCount: number;
    error?: string;
  }> {
    return this.withArchiveLock(async () => {
      const today = localDateKey();
      if (this.date === today) {
        if (this.pendingArchives.length > 0) {
          const now = Date.now();
          const lastAttempt = Math.max(0, ...this.pendingArchives.map((p) => p.lastAttemptAt ?? 0));
          if (lastAttempt === 0 || now - lastAttempt >= 60_000) {
            const flush = await this.flushPendingArchives();
            return {
              archived: flush.archivedBatches > 0,
              count: flush.archivedItems,
              pendingCount: this.pendingArchives.length,
              error: flush.error,
            };
          }
        }
        return { archived: false, count: 0, pendingCount: this.pendingArchives.length };
      }

      const prevDate = this.date;
      const prevItems = [...this.items];
      let batchId: string | null = null;
      let batchItemCount = 0;
      if (prevItems.length > 0) {
        const existing = this.pendingArchives.find((p) => p.date === prevDate);
        if (existing) {
          const seen = new Set(existing.items.map((x) => x.id).filter(Boolean));
          const merged = [...existing.items];
          for (const it of prevItems) {
            if (it.id) {
              if (seen.has(it.id)) continue;
              seen.add(it.id);
            }
            merged.push(it);
          }
          existing.items = merged;
          batchId = existing.id;
          batchItemCount = merged.length;
        } else {
          batchId = `pda_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          batchItemCount = prevItems.length;
          this.pendingArchives.push({
            id: batchId,
            date: prevDate,
            items: prevItems,
            attempts: 0,
            createdAt: Date.now(),
          });
        }
      }
      this.date = today;
      this.items = [];
      await this.save();

      let archived = false;
      let count = 0;
      let error: string | undefined;
      if (this.pendingArchives.length > 0) {
        const flush = await this.flushPendingArchives();
        error = flush.error;
        if (batchId && flush.archivedIds.includes(batchId)) {
          archived = true;
          count = batchItemCount;
        }
      }

      return {
        archived,
        count,
        ...(archived ? { archivedDate: prevDate } : {}),
        pendingCount: this.pendingArchives.length,
        ...(error ? { error } : {}),
      };
    });
  }

  async listToday(): Promise<{
    date: string;
    items: DailyDigestItem[];
    pendingArchives: PendingDigestArchiveSummary[];
  }> {
    await this.rolloverIfNeeded();
    return {
      date: this.date,
      items: this.items,
      pendingArchives: this.pendingArchives.map((p) => ({
        id: p.id,
        date: p.date,
        count: p.items.length,
        attempts: p.attempts,
        ...(p.lastError ? { lastError: p.lastError } : {}),
        ...(p.lastAttemptAt !== undefined ? { lastAttemptAt: p.lastAttemptAt } : {}),
      })),
    };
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
    await this.withArchiveLock(async () => {
      this.items = [item, ...this.items.filter((x) => x.question !== q)].slice(0, 30);
      await this.save();
    });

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
            await this.withArchiveLock(async () => {
              const target = this.items.find((x) => x.id === item.id);
              if (target) {
                target.shortSummary = clean;
                await this.save();
              }
            });
          }
        })
        .catch(() => {
          /* keep fallback summary */
        });
    }

    return item;
  }

  /** Retry all queued failed archives without touching today's new items. */
  async retryPendingArchives(): Promise<{
    ok: boolean;
    archivedBatches: number;
    archivedItems: number;
    remainingBatches: number;
    error?: string;
  }> {
    return this.withArchiveLock(async () => {
      if (this.pendingArchives.length === 0) {
        return { ok: true, archivedBatches: 0, archivedItems: 0, remainingBatches: 0 };
      }
      const flush = await this.flushPendingArchives();
      return {
        ok: flush.remainingBatches === 0,
        archivedBatches: flush.archivedBatches,
        archivedItems: flush.archivedItems,
        remainingBatches: flush.remainingBatches,
        ...(flush.error ? { error: flush.error } : {}),
      };
    });
  }

  /** Manually archive today's list into LBM and clear UI display immediately. */
  async archiveAndClear(): Promise<{
    ok: boolean;
    count: number;
    output: string;
    pendingCount: number;
  }> {
    return this.withArchiveLock(async () => {
      if (this.items.length === 0) {
        return {
          ok: true,
          count: 0,
          output: '今日暂无待归档记录',
          pendingCount: this.pendingArchives.length,
        };
      }
      const snapshot = [...this.items];
      const count = snapshot.length;
      const note = this.buildArchiveNote(this.date, snapshot);
      let ok = false;
      let output = '';
      try {
        const res = await lbmIngestNote(note, 'notes');
        ok = res.ok === true;
        output = res.output || '';
      } catch (err) {
        ok = false;
        output = (err as Error)?.message || 'LBM 归档失败';
      }
      if (ok) {
        const snapshotIds = new Set(snapshot.map((x) => x.id));
        this.items = this.items.filter((x) => !snapshotIds.has(x.id));
        await this.save();
      }
      return {
        ok,
        count,
        output: ok ? output : output || 'LBM 归档失败',
        pendingCount: this.pendingArchives.length,
      };
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.withArchiveLock(async () => {
      const before = this.items.length;
      this.items = this.items.filter((x) => x.id !== id);
      if (this.items.length !== before) {
        await this.save();
        return true;
      }
      return false;
    });
  }
}
