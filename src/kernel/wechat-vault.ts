/**
 * Thin Xiaohulu Controller over standalone `wechat-lbm-bridge`.
 *
 * Keeps WeChat DB decryption 100% decoupled from `xiaohulu.exe` while giving the user
 * native 1-click Sync, Visual Allowlist / Strategy-A WebP Image Settings, and 3-second
 * Daily WeChat Report generation directly inside Workbench -> 「微信中心」.
 */

import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LLMClient } from './llm.js';
import { lbmIngestNote, lbmSearch } from './lbm.js';
import type { WechatArticleMeta } from './wechat.js';

const execFileAsync = promisify(execFile);

export interface WechatBridgeConfig {
  sourceId: string;
  dbRoot: string;
  scope: string;
  mode: string;
  lbmBin: string;
  cleanupOldSnapshots: boolean;
  privacy: {
    allowChats: string[];
    allowAllChats: boolean;
    denyChats: string[];
    syncFavorites: boolean;
    syncPending: boolean;
    syncMoments: boolean;
    historyLimitPerChat: number;
    favoritesLimit: number;
    pendingSince: string;
    redactSensitive: boolean;
  };
  images: {
    enabled: boolean;
    strategy: 'A' | 'B';
    mediaDir: string;
    maxEdge: number;
    webpQuality: number;
    minOcrChars: number;
    limitPerChat: number;
  };
}

export interface WechatStandardEvent {
  id: string;
  date: string;
  time: string;
  chat: string;
  sender: string;
  kind: string;
  summary: string;
  body?: string;
  items?: string[];
  url?: string;
  ocrText?: string;
  mediaPath?: string;
}

export interface WechatDailyReport {
  id: string;
  date: string;
  title: string;
  markdown: string;
  eventsCount: number;
  createdAt: string;
  syncedToLbm: boolean;
}

export interface WechatBridgeStatus {
  installed: boolean;
  bridgeDir: string;
  python?: string;
  zstandard?: boolean;
  pillow?: boolean;
  vaultCliReady?: boolean;
  lbmReady?: boolean;
  latestSnapshot?: string | null;
  lastSyncAt?: string | null;
  totalSynced?: number;
  totalImagesArchived?: number;
  todayEventsCount?: number;
  config?: WechatBridgeConfig;
  error?: string;
}

function locateBridgeDir(): string | null {
  const candidates: string[] = [];
  if (process.env.WECHAT_BRIDGE_DIR) {
    candidates.push(process.env.WECHAT_BRIDGE_DIR);
  }
  candidates.push(path.join(os.homedir(), '.xiaohulu', 'wechat-lbm-bridge'));

  // Walk up from cwd and __dirname to discover sibling `wechat-lbm-bridge` repo portably
  for (const seed of [process.cwd(), __dirname]) {
    let cur = path.resolve(seed);
    for (let i = 0; i < 4; i++) {
      candidates.push(path.join(cur, 'wechat-lbm-bridge'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'bridge.py'))) {
      return dir;
    }
  }
  return null;
}

function localDateKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class WechatVaultService {
  private readonly reportsFile: string;
  private reports: WechatDailyReport[] = [];

  constructor(homeDir: string) {
    this.reportsFile = path.join(homeDir, 'wechat-reports.json');
  }

  async load(): Promise<WechatDailyReport[]> {
    try {
      const raw = await fs.readFile(this.reportsFile, 'utf8');
      const parsed = JSON.parse(raw) as { items?: WechatDailyReport[] };
      if (Array.isArray(parsed?.items)) {
        this.reports = parsed.items;
      }
    } catch {
      this.reports = [];
    }
    return this.reports;
  }

  private async saveReports(): Promise<void> {
    await fs.mkdir(path.dirname(this.reportsFile), { recursive: true });
    await fs.writeFile(
      this.reportsFile,
      JSON.stringify({ version: 1, items: this.reports.slice(0, 30) }, null, 2),
      'utf8',
    );
  }

  listReports(): WechatDailyReport[] {
    return this.reports;
  }

  async deleteReport(id: string): Promise<boolean> {
    const before = this.reports.length;
    this.reports = this.reports.filter((r) => r.id !== id);
    if (this.reports.length !== before) {
      await this.saveReports();
      return true;
    }
    return false;
  }

  private async runBridge(args: string[], timeoutMs = 120_000): Promise<{ ok: boolean; stdout: string; stderr: string; dir: string }> {
    const dir = locateBridgeDir();
    if (!dir) {
      return { ok: false, stdout: '', stderr: '未检测到本机 wechat-lbm-bridge 独立同步桥', dir: '' };
    }
    try {
      const { stdout, stderr } = await execFileAsync('python', [path.join(dir, 'bridge.py'), ...args], {
        cwd: dir,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '', dir };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? 'bridge error',
        dir,
      };
    }
  }

  async getStatus(): Promise<WechatBridgeStatus> {
    const dir = locateBridgeDir();
    if (!dir) {
      return { installed: false, bridgeDir: '' };
    }
    const res = await this.runBridge(['status', '--json'], 15_000);
    if (!res.ok) {
      return { installed: true, bridgeDir: dir, error: res.stderr.trim() };
    }
    try {
      const parsed = JSON.parse(res.stdout.trim()) as Partial<WechatBridgeStatus>;
      return { installed: true, bridgeDir: dir, ...parsed };
    } catch {
      return { installed: true, bridgeDir: dir, error: '无法解析 bridge.py status 输出' };
    }
  }

  async getEvents(date = localDateKey()): Promise<{ date: string; items: WechatStandardEvent[] }> {
    const dir = locateBridgeDir();
    if (!dir) return { date, items: [] };
    const file = path.join(dir, 'events', `${date}.jsonl`);
    if (!existsSync(file)) return { date, items: [] };
    try {
      const raw = await fs.readFile(file, 'utf8');
      const items: WechatStandardEvent[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        try {
          items.push(JSON.parse(t) as WechatStandardEvent);
        } catch {
          /* skip malformed line */
        }
      }
      return { date, items };
    } catch {
      return { date, items: [] };
    }
  }

  async discover(): Promise<{ ok: boolean; stdout: string; stderr: string; data?: unknown }> {
    const res = await this.runBridge(['discover', '--json'], 35_000);
    try {
      const parsed = JSON.parse(res.stdout.trim()) as { ok: boolean; stdout: string; stderr: string; data?: unknown };
      return parsed;
    } catch {
      return { ok: res.ok, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
    }
  }

  async saveConfig(patch: Partial<WechatBridgeConfig>): Promise<{ ok: boolean; config?: WechatBridgeConfig; error?: string }> {
    const dir = locateBridgeDir();
    if (!dir) return { ok: false, error: '未检测到 wechat-lbm-bridge' };
    const st = await this.getStatus();
    if (!st.config) return { ok: false, error: st.error || '无法读取当前配置' };

    const next: WechatBridgeConfig = {
      ...st.config,
      ...patch,
      privacy: {
        ...st.config.privacy,
        ...(patch.privacy ?? {}),
      },
      images: {
        ...st.config.images,
        ...(patch.images ?? {}),
      },
    };
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(next, null, 2), 'utf8');
    return { ok: true, config: next };
  }

  async runSync(opts: { dryRun?: boolean; skipCapture?: boolean } = {}): Promise<{
    ok: boolean;
    stats?: Record<string, number>;
    error?: string;
  }> {
    const args = ['sync', '--json'];
    if (opts.dryRun) args.push('--dry-run');
    if (opts.skipCapture) args.push('--skip-capture');
    const res = await this.runBridge(args, 300_000);
    try {
      const parsed = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        stats?: Record<string, number>;
        error?: string;
      };
      return parsed;
    } catch {
      return { ok: false, error: (res.stderr || res.stdout || '同步失败').trim().slice(0, 300) };
    }
  }

  /**
   * Generate a crisp structured Daily WeChat Report from already-standardized events + LBM hits + today's OA articles.
   * Fast (3 seconds!), zero heavy SQLite scanning!
   */
  async generateDailyReport(
    date: string | undefined,
    llm: LLMClient | null,
    recentArticles: WechatArticleMeta[],
    skillPrompt?: string,
  ): Promise<WechatDailyReport> {
    if (!llm) throw new Error('请先在「AI 模型与 MCP」中配置 AI 模型');
    const targetDate = (date || localDateKey()).trim();

    const [{ items: stdEvents }, lbmHits] = await Promise.all([
      this.getEvents(targetDate),
      lbmSearch('微信 OR 微信收藏 OR 微信待回复 OR 合并转发', 14),
    ]);

    const todayArticles = recentArticles
      .filter((a) => (a.fetchedAt || '').startsWith(targetDate))
      .slice(0, 8);

    const sections: string[] = [];
    if (stdEvents.length > 0) {
      const lines = stdEvents.slice(0, 60).map((ev) => {
        if (ev.kind === 'forward') {
          return `- [${ev.time}] [${ev.chat}] [合并转发] ${ev.sender}: ${ev.summary} | 子条目: ${(ev.items ?? []).slice(0, 6).join(' ; ')}`;
        }
        if (ev.kind === 'image') {
          return `- [${ev.time}] [${ev.chat}] [截图OCR] ${ev.sender}: ${(ev.ocrText || '').slice(0, 220)}${ev.mediaPath ? ` (图片:${ev.mediaPath})` : ''}`;
        }
        return `- [${ev.time}] [${ev.chat}] [${ev.kind}] ${ev.sender}: ${(ev.body || ev.summary).slice(0, 220)}`;
      });
      sections.push(`【今日标准化微信沉淀事件（共 ${stdEvents.length} 条）】\n${lines.join('\n')}`);
    }
    if (todayArticles.length > 0) {
      sections.push(
        `【今日阅读/收藏的公众号文章（共 ${todayArticles.length} 篇）】\n` +
          todayArticles.map((a) => `- 《${a.title}》（${a.account}）：${a.digest.slice(0, 140)}`).join('\n'),
      );
    }
    if (lbmHits.length > 0) {
      sections.push(
        `【LBM 关联微信记忆（近期待关注）】\n` +
          lbmHits.slice(0, 10).map((h) => `- [${h.refId}] (${h.drawer}) ${h.snippet.slice(0, 180)}`).join('\n'),
      );
    }

    if (sections.length === 0) {
      throw new Error(
        `暂未找到 ${targetDate} 的微信沉淀数据。请先点击「增量同步今日微信」或在「公众号阅读」里抓取文章后再生成日报。`,
      );
    }

    const systemMsg = `你是小葫芦的「微信资产与每日日报助手」。
${skillPrompt ? `\n参考技能规范：\n${skillPrompt}\n` : ''}
任务：基于下面已经标准化脱敏的微信事件、合并转发记录、截图 OCR 与公众号摘要，生成一份极易扫读的 Markdown《今日微信日报 · ${targetDate}》。

固定结构（缺数据的板块如实写「今日无新增」，绝不编造任何消息或人名）：
## 🔔 待回复与漏看提醒
- 按紧急程度列出需要主人回复或跟进的私聊 / 群 @ / 转账

## 💬 重点群聊精华 & 合并转发要点
- 按群或主题归纳核心结论，把合并转发里的关键决策与链接提炼出来

## 🖼️ 重要截图 OCR 与微信收藏
- 提炼截图里的关键数据/日程/报价与收藏干货（如有本地 WebP 路径保留路径方便点开）

## ✅ 下一步待办建议
> 用引用块列出最值得立刻处理的 1~3 件事`;

    const res = await llm.chat(
      [
        { role: 'system', content: systemMsg },
        { role: 'user', content: sections.join('\n\n') },
      ],
      { temperature: 0.3, maxTokens: 1500 },
    );

    const markdown = res.content.trim();
    const report: WechatDailyReport = {
      id: `wxr_${targetDate}_${Date.now().toString(36)}`,
      date: targetDate,
      title: `今日微信日报 · ${targetDate}`,
      markdown,
      eventsCount: stdEvents.length + todayArticles.length,
      createdAt: new Date().toISOString(),
      syncedToLbm: false,
    };

    // Archive concise report into LBM `notes` drawer (feeds 18:00 Master Persona!)
    const ingestRes = await lbmIngestNote(`[${report.title}]\n${markdown.slice(0, 1400)}`, 'notes');
    report.syncedToLbm = ingestRes.ok;

    this.reports = [report, ...this.reports.filter((r) => r.date !== targetDate || r.id !== report.id)].slice(0, 30);
    await this.saveReports();
    return report;
  }
}
