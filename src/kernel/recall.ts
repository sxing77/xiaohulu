import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LbmSearchHit } from './lbm.js';
import { sourceLabel } from './harness/recall-policy.js';

export function pickRecallItems(hits: LbmSearchHit[]) {
  return hits.map(h => ({
    refId: h.refId, date: h.date || '', source: sourceLabel(h),
    question: h.snippet.replace(/^\[?小葫芦问答\]?[：:\s]*(?:问[：:])?/, '').split(/\s*答[：:]/)[0]!.slice(0, 160),
    stale: !!h.historic || (!!h.date && Date.now() - Date.parse(h.date) > 90 * 86400000),
  }));
}

export interface RecallFilter {
  refId: string;
  reason: 'stale' | 'irrelevant';
  at: number;
}

/** Only opaque ids and reasons are stored. Keep old dismissals reversible too. */
export class RecallDismissStore {
  private readonly file: string;
  private filters = new Map<string, RecallFilter>();
  private queue = Promise.resolve();

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'recall-dismissed.json');
  }

  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
      for (const id of data.ids ?? []) {
        if (typeof id === 'string') this.filters.set(id, {refId:id, reason:'irrelevant', at:0});
      }
      for (const f of data.filters ?? []) {
        if (typeof f?.refId === 'string') this.filters.set(f.refId, f);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('记忆过滤记录读取失败');
    }
  }

  has(id: string) { return this.filters.has(id); }
  list() { return Array.from(this.filters.values()).sort((a,b) => b.at - a.at); }

  update(id: string, reason: RecallFilter['reason'] | null) {
    const task = this.queue.then(async () => {
      const next = new Map(this.filters);
      if (reason) next.set(id, {refId:id, reason, at:Date.now()});
      else next.delete(id);
      await fs.mkdir(path.dirname(this.file), {recursive:true});
      const tmp = this.file + '.tmp';
      await fs.writeFile(tmp, JSON.stringify({filters:[...next.values()]}), 'utf8');
      await fs.rename(tmp, this.file);
      this.filters = next;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
