/**
 * 记忆复现（Memory Resurfacing）。
 *
 * pre-invoke 每次提问前已经跑过 `lbm search`，这里只在同一批命中里挑出
 * 「你之前问过、而且真的相关」的 1~2 条交给界面复现 —— 不新增检索、不新增 LLM 调用。
 *
 * 只认 `chat` 抽屉里的小葫芦问答归档：`stash` 是工具原始输出、`kb/doc` 是工作文档，
 * 混进来立刻变成噪音。宁可漏，不可滥。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LbmSearchHit } from './lbm.js';

export interface RecallItem {
  refId: string;
  /** YYYY-MM-DD，来自 LBM 时间簇 */
  date: string;
  question: string;
  /** 超过 STALE_DAYS 天，界面标「可能已过期」 */
  stale: boolean;
}

const MAX_ITEMS = 2;
const STALE_DAYS = 90;

const STOP = new Set([
  '我', '你', '他', '她', '它', '的', '了', '吗', '呢', '吧', '啊', '呀', '在', '是', '有',
  '帮我', '请问', '查一下', '查查', '找一下', '找找', '看看', '之前', '以前', '记过', '记录',
  '关于', '东西', '事情', '内容', '什么', '怎么', '如何', '有没有', '一下', '里面', '最近',
  '今天', '现在', '这个', '那个', '哪些', '多少', '为什么',
]);

function queryTerms(raw: string): string[] {
  const cleaned = raw.replace(/["'()*:^~\[\]{}\\/|]+/g, ' ').replace(/\s+/g, ' ').trim();
  const terms: string[] = [];
  for (const m of cleaned.matchAll(/[A-Za-z0-9_-]{2,}/g)) {
    const t = m[0].toLowerCase();
    if (!STOP.has(t)) terms.push(t);
  }
  const zhChunks = cleaned
    .replace(/[A-Za-z0-9_-]+/g, ' ')
    .split(/[\s，。！？、；：,.!?的了是在有和与及或里中给把被让帮我请问查一下之前记过关于]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !STOP.has(s));
  for (const chunk of zhChunks) {
    if (chunk.length <= 4) terms.push(chunk);
    else terms.push(chunk.slice(0, 2), chunk.slice(2, 4), chunk.slice(-2));
  }
  return [...new Set(terms)];
}

/** 从归档摘要里还原当初的问题：`小葫芦问答：<q>` 或 `[小葫芦问答] 问：<q> 答：…` */
function extractArchivedQuestion(snippet: string): string | null {
  if (!snippet.includes('小葫芦问答')) return null;
  const body = snippet
    .replace(/^\[?小葫芦问答\]?[：:\s]*/, '')
    .replace(/^问[：:]\s*/, '');
  const q = body.split(/\s*答[：:]/)[0]?.trim() ?? '';
  if (q.length < 4) return null;
  return q.length > 60 ? `${q.slice(0, 58)}…` : q;
}

function daysBetween(dateStr: string, now = new Date()): number {
  const t = Date.parse(`${dateStr}T00:00:00`);
  if (!Number.isFinite(t)) return 0;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today.getTime() - t) / 86_400_000));
}

/** 从 pre-invoke 的命中里挑出值得复现的旧问答。 */
export function pickRecallItems(
  utterance: string,
  hits: LbmSearchHit[],
  dismissed: (refId: string) => boolean,
): RecallItem[] {
  const terms = queryTerms(utterance);
  if (terms.length === 0) return [];
  const need = Math.min(2, terms.length);

  const picked: RecallItem[] = [];
  const seenQuestions = new Set<string>();
  for (const h of hits) {
    if (!h.drawer.startsWith('chat')) continue;
    const question = extractArchivedQuestion(h.snippet);
    if (!question) continue;
    const key = question.replace(/\s+/g, '');
    // 同一问题归档过多次时只留第一条 —— 否则「别再提」屏蔽掉一条，下一条重复的又会冒出来
    if (seenQuestions.has(key)) continue;

    const haystack = `${question} ${h.snippet}`.toLowerCase();
    const overlap = terms.filter((t) => haystack.includes(t)).length;
    if (overlap < need) continue;

    seenQuestions.add(key);
    if (dismissed(h.refId)) continue;
    picked.push({
      refId: h.refId,
      date: h.date ?? '',
      question,
      stale: h.date ? daysBetween(h.date) > STALE_DAYS : false,
    });
  }

  return picked
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, MAX_ITEMS);
}

/** 「别再提这条」的永久屏蔽名单。 */
export class RecallDismissStore {
  private readonly file: string;
  private ids = new Set<string>();

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'recall-dismissed.json');
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as { ids?: unknown };
      if (Array.isArray(parsed?.ids)) {
        this.ids = new Set(parsed.ids.filter((x): x is string => typeof x === 'string'));
      }
    } catch {
      this.ids = new Set();
    }
  }

  has(refId: string): boolean {
    return this.ids.has(refId);
  }

  async dismiss(refId: string): Promise<void> {
    const id = refId.trim();
    if (!id || this.ids.has(id)) return;
    this.ids.add(id);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify({ ids: [...this.ids] }, null, 2), 'utf8');
  }
}
