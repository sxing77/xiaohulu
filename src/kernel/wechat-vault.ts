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
import { lbmIngestNote } from './lbm.js';
import type { WechatArticleMeta } from './wechat.js';

export class WechatVaultDataError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'WechatVaultDataError';
  }
}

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
  chatId?: string;
  date: string;
  time: string;
  chat: string;
  chatType?: 'group' | 'private';
  sender: string;
  kind: string;
  summary: string;
  body?: string;
  items?: string[];
  url?: string;
  ocrText?: string;
  mediaPath?: string;
}

export interface WechatChatGroupSummary {
  chat: string;
  chatId?: string;
  chatType: 'group' | 'private' | 'favorite' | 'pending';
  count: number;
  lastTime: string;
  preview: string;
  topSenders: Array<{ name: string; count: number }>;
  kinds: Record<string, number>;
  items: WechatStandardEvent[];
}

export interface WechatStructuredDay {
  date: string;
  totalEvents: number;
  chats: WechatChatGroupSummary[];
  /** 当日标准化事件原文（供 status 接口直接复用，避免重复读文件） */
  events: WechatStandardEvent[];
}

export interface WechatSessionItem {
  id: string;
  name: string;
  chatType: 'group' | 'private' | 'official_account' | 'folded';
  unreadCount?: number;
  lastTime?: string;
}

export interface WechatDailyReportStats {
  messageCount: number;
  uniqueSenders: number;
  peakHour?: string;
  topSenders: Array<{ name: string; count: number }>;
  hotWords: string[];
  domains: string[];
  totalCount?: number;
  coveredCount?: number;
  segments?: number;
  coverageGaps?: string[];
}

export type LbmArchiveStatus = 'archived' | 'failed' | 'pending';

export interface WechatReportFailure {
  target: string;
  chatName: string;
  chatId?: string;
  error: string;
}

export interface WechatDailyReport {
  id: string;
  date: string;
  chatId?: string;
  chatName?: string;
  title: string;
  markdown: string;
  eventsCount: number;
  sourceSummary?: string;
  targetChats?: string[];
  stats?: WechatDailyReportStats;
  createdAt: string;
  syncedToLbm: boolean;
  lbmArchiveStatus?: LbmArchiveStatus;
  lbmArchiveError?: string;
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

  /**
   * status 缓存。
   *
   * 为什么需要：每次 `bridge.py status` 都要起一个 Python 进程（~135ms 启动 +
   * ~235ms 导入依赖）+ 一次 `lbm brief` 子进程（~143ms），合计约 500ms。
   * 而前端每次进「微信中心」、每次切子 Tab 都会请求，用户感受就是「挂载很慢」。
   * 桥本身是本地固定路径，状态变化不频繁，缓存 8 秒完全够用。
   */
  private statusCache: { at: number; value: WechatBridgeStatus } | null = null;
  private statusInflight: Promise<WechatBridgeStatus> | null = null;
  private static readonly STATUS_TTL_MS = 8_000;

  constructor(homeDir: string) {
    this.reportsFile = path.join(homeDir, 'wechat-reports.json');
  }

  /** 让缓存立即失效（同步完成、保存配置后调用）。 */
  invalidateStatusCache(): void {
    this.statusCache = null;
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

  getBridgeDir(): string | null {
    return locateBridgeDir();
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
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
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

  async getStatus(opts?: { force?: boolean }): Promise<WechatBridgeStatus> {
    const now = Date.now();
    if (!opts?.force && this.statusCache && now - this.statusCache.at < WechatVaultService.STATUS_TTL_MS) {
      return this.statusCache.value;
    }
    if (this.statusInflight) return this.statusInflight;

    this.statusInflight = (async (): Promise<WechatBridgeStatus> => {
      const dir = locateBridgeDir();
      if (!dir) {
        return { installed: false, bridgeDir: '' };
      }

      // 极速直读（< 3ms，零 Python 进程开销）：直接读 bridge 目录的 config.json / state.json / 今日事件计数
      try {
        const [cfgRaw, stateRaw, todayEvs] = await Promise.all([
          fs.readFile(path.join(dir, 'config.json'), 'utf8').catch(() => ''),
          fs.readFile(path.join(dir, 'state.json'), 'utf8').catch(() => ''),
          this.getEvents(),
        ]);
        const config = cfgRaw ? (JSON.parse(cfgRaw) as WechatBridgeConfig) : undefined;
        const state = stateRaw
          ? (JSON.parse(stateRaw) as {
              lastSyncAt?: string | null;
              totalSynced?: number;
              totalImagesArchived?: number;
            })
          : {};
        const vaultCliExists =
          existsSync(path.join(dir, 'vendor', 'yichen-skills', 'yichen-wechat-local-vault', 'scripts', 'vault_cli.py')) ||
          existsSync(path.join(dir, 'yichen-skills', 'yichen-wechat-vault', 'scripts', 'vault_cli.py'));
        if (config) {
          return {
            installed: true,
            bridgeDir: dir,
            vaultCliReady: vaultCliExists,
            lbmReady: true,
            lastSyncAt: state.lastSyncAt ?? null,
            totalSynced: state.totalSynced ?? 0,
            totalImagesArchived: state.totalImagesArchived ?? 0,
            todayEventsCount: todayEvs.items.length,
            config,
          };
        }
      } catch {
        /* fallback to python bridge status if config.json hasn't been initialized yet */
      }

      const res = await this.runBridge(['status', '--json', '--fast'], 15_000);
      if (!res.ok) {
        return { installed: true, bridgeDir: dir, error: res.stderr.trim() };
      }
      try {
        const parsed = JSON.parse(res.stdout.trim()) as Partial<WechatBridgeStatus>;
        return { installed: true, bridgeDir: dir, ...parsed };
      } catch {
        return { installed: true, bridgeDir: dir, error: '无法解析 bridge.py status 输出' };
      }
    })()
      .then((value) => {
        this.statusCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        this.statusInflight = null;
      });

    return this.statusInflight;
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

  private groupEventsByChat(items: WechatStandardEvent[]): Array<{
    chat: string;
    chatId?: string;
    chatType: WechatChatGroupSummary['chatType'];
    evs: WechatStandardEvent[];
  }> {
    const idsByChat = new Map<string, Set<string>>();
    for (const ev of items) {
      const chat = (ev.chat || '未分类会话').trim();
      const chatId = (ev.chatId || '').trim();
      if (!chatId) continue;
      const ids = idsByChat.get(chat) ?? new Set<string>();
      ids.add(chatId);
      idsByChat.set(chat, ids);
    }

    const byBucket = new Map<string, { chat: string; chatId?: string; evs: WechatStandardEvent[] }>();
    for (const ev of items) {
      const chat = (ev.chat || '未分类会话').trim();
      const explicitId = (ev.chatId || '').trim();
      const inferredIds = idsByChat.get(chat);
      const chatId = explicitId || (inferredIds && inferredIds.size === 1 ? [...inferredIds][0]! : '');
      const key = chatId ? `id:${chatId}` : `name:${chat}`;
      const bucket = byBucket.get(key) ?? { chat, chatId: chatId || undefined, evs: [] };
      if (!bucket.chatId && chatId) bucket.chatId = chatId;
      bucket.evs.push(ev);
      byBucket.set(key, bucket);
    }

    return [...byBucket.values()].map(({ chat, chatId, evs }) => {
      const senderCount = new Map<string, number>();
      const kinds: Record<string, number> = {};
      for (const ev of evs) {
        const s = (ev.sender || '未知').trim();
        senderCount.set(s, (senderCount.get(s) ?? 0) + 1);
        kinds[ev.kind] = (kinds[ev.kind] ?? 0) + 1;
      }
      const explicitType = evs.find((e) => e.chatType === 'group' || e.chatType === 'private')?.chatType;
      const chatType: WechatChatGroupSummary['chatType'] =
        chat === '微信收藏夹' || (kinds.favorite ?? 0) === evs.length
          ? 'favorite'
          : chat === '漏看待回复检查' || (kinds.pending ?? 0) === evs.length
            ? 'pending'
            : explicitType
              ? explicitType
              : senderCount.size > 2 || /群|组|团队|项目|交流|社|圈/.test(chat)
                ? 'group'
                : 'private';
      return { chat, chatId, chatType, evs };
    });
  }

  async getStructuredDay(date = localDateKey()): Promise<WechatStructuredDay> {
    const { items } = await this.getEvents(date);
    const chats: WechatChatGroupSummary[] = [];

    for (const { chat, chatId, chatType, evs } of this.groupEventsByChat(items)) {
      const senderCount = new Map<string, number>();
      const kinds: Record<string, number> = {};
      let lastTime = '';
      for (const ev of evs) {
        const s = (ev.sender || '未知').trim();
        senderCount.set(s, (senderCount.get(s) ?? 0) + 1);
        kinds[ev.kind] = (kinds[ev.kind] ?? 0) + 1;
        if (ev.time && ev.time > lastTime) lastTime = ev.time;
      }
      const topSenders = [...senderCount.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, count]) => ({ name, count }));

      const latest = evs[evs.length - 1];
      chats.push({
        chat,
        ...(chatId ? { chatId } : {}),
        chatType,
        count: evs.length,
        lastTime: lastTime || latest?.time || '',
        preview: (latest?.summary || latest?.body || '').slice(0, 120),
        topSenders,
        kinds,
        items: evs.slice(-40),
      });
    }

    chats.sort((a, b) => {
      const order = { pending: 0, group: 1, private: 2, favorite: 3 };
      if (order[a.chatType] !== order[b.chatType]) return order[a.chatType] - order[b.chatType];
      return b.count - a.count;
    });

    return { date, totalEvents: items.length, chats, events: items };
  }

  async listSessions(limit = 120): Promise<{ ok: boolean; sessions: WechatSessionItem[]; error?: string }> {
    const res = await this.runBridge(['sessions', '--json', '--limit', String(limit)], 45_000);
    try {
      const parsed = JSON.parse(res.stdout.trim()) as { ok?: boolean; sessions?: WechatSessionItem[]; error?: string };
      return {
        ok: Boolean(parsed.ok),
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        error: parsed.error,
      };
    } catch {
      return { ok: false, sessions: [], error: (res.stderr || res.stdout || '读取本机会话列表失败').trim().slice(0, 200) };
    }
  }

  async discover(dbRootOverride?: string): Promise<{ ok: boolean; stdout: string; stderr: string; data?: unknown }> {
    if (typeof dbRootOverride === 'string') {
      await this.saveConfig({ dbRoot: dbRootOverride.trim() });
    }
    const res = await this.runBridge(['discover', '--json'], 35_000);
    try {
      const parsed = JSON.parse(res.stdout.trim()) as { ok: boolean; stdout: string; stderr: string; data?: unknown };
      return parsed;
    } catch {
      return { ok: res.ok, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
    }
  }

  private async readConfigFile(dir: string): Promise<WechatBridgeConfig> {
    const defaults: WechatBridgeConfig = {
      sourceId: '',
      dbRoot: '',
      scope: 'all',
      mode: 'incremental',
      lbmBin: '',
      cleanupOldSnapshots: true,
      privacy: {
        allowChats: [],
        allowAllChats: false,
        denyChats: ['微信支付', '微信团队', '服务通知'],
        syncFavorites: true,
        syncPending: true,
        syncMoments: false,
        historyLimitPerChat: 40,
        favoritesLimit: 30,
        pendingSince: '48h',
        redactSensitive: true,
      },
      images: {
        enabled: true,
        strategy: 'A',
        mediaDir: path.join(os.homedir(), '.xiaohulu', 'wechat-media'),
        maxEdge: 1280,
        webpQuality: 78,
        minOcrChars: 8,
        limitPerChat: 12,
      },
    };
    const cfgPath = path.join(dir, 'config.json');
    try {
      const raw = await fs.readFile(cfgPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WechatBridgeConfig>;
      return {
        ...defaults,
        ...parsed,
        privacy: {
          ...defaults.privacy,
          ...(parsed.privacy ?? {}),
        },
        images: {
          ...defaults.images,
          ...(parsed.images ?? {}),
        },
      };
    } catch {
      return defaults;
    }
  }

  async saveConfig(patch: Partial<WechatBridgeConfig>): Promise<{ ok: boolean; config?: WechatBridgeConfig; error?: string }> {
    const dir = locateBridgeDir();
    if (!dir) return { ok: false, error: '未检测到 wechat-lbm-bridge' };
    try {
      const current = await this.readConfigFile(dir);
      const next: WechatBridgeConfig = {
        ...current,
        ...patch,
        privacy: {
          ...current.privacy,
          ...(patch.privacy ?? {}),
        },
        images: {
          ...current.images,
          ...(patch.images ?? {}),
        },
      };
      await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(next, null, 2), 'utf8');
      this.invalidateStatusCache();
      return { ok: true, config: next };
    } catch (err) {
      return { ok: false, error: (err as Error).message || '写入配置失败' };
    }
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
    this.invalidateStatusCache();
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

  private computeChatStats(evs: WechatStandardEvent[]): WechatDailyReportStats {
    const senderCounts = new Map<string, number>();
    const hourCounts = new Map<string, number>();
    const wordCounts = new Map<string, number>();
    const domainCounts = new Map<string, number>();
    const stopWords = new Set([
      '什么', '怎么', '没有', '不是', '这个', '那个', '就是', '可以', '已经', '觉得', '现在', '今天',
      '感觉', '一下', '还是', '应该', '问题', '大家', '知道', '因为', '所以', '如果', '但是', '然后',
      '链接', '文件', '图片', '表情', '视频', '语音', '哈哈', '哈哈哈', '确实', '不过', '比较', '直接',
      'http', 'https', 'www', 'com', 'cn', 'org', 'net', 'html', 'mp', 'weixin', 'qq',
    ]);

    for (const ev of evs) {
      const s = (ev.sender || '').trim();
      if (s && s !== '群聊' && s !== '系统') {
        senderCounts.set(s, (senderCounts.get(s) ?? 0) + 1);
      }
      const hm = (ev.time || '').match(/^(\d{2}):/);
      if (hm?.[1]) {
        hourCounts.set(hm[1], (hourCounts.get(hm[1]) ?? 0) + 1);
      }
      const text = `${ev.body || ''} ${ev.summary || ''} ${ev.ocrText || ''}`;
      for (const m of text.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) {
        const host = m[1]!.replace(/^www\./i, '').toLowerCase();
        if (host && !host.endsWith('.qq.com') && host !== 'qq.com') {
          domainCounts.set(host, (domainCounts.get(host) ?? 0) + 1);
        }
      }
      for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9._-]{2,18}|[\u4e00-\u9fa5]{2,4}/g)) {
        const tok = m[0].trim();
        const low = tok.toLowerCase();
        if (stopWords.has(low) || stopWords.has(tok)) continue;
        wordCounts.set(low, (wordCounts.get(low) ?? 0) + 1);
      }
    }

    const topSenders = [...senderCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name, count]) => ({ name, count }));

    const peakEntry = [...hourCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const peakHour = peakEntry ? `${peakEntry[0]}:00–${peakEntry[0]}:59（${peakEntry[1]} 条）` : undefined;

    const hotWords = [...wordCounts.entries()]
      .filter(([, c]) => c >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([w, c]) => `${w}(${c})`);

    const domains = [...domainCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([d, c]) => `${d}(${c})`);

    return {
      messageCount: evs.length,
      uniqueSenders: senderCounts.size,
      peakHour,
      topSenders,
      hotWords,
      domains,
    };
  }

  private async generateSingleGroupReport(
    chatName: string,
    targetDate: string,
    evs: WechatStandardEvent[],
    llm: LLMClient,
    skillPrompt?: string,
    chatId?: string,
  ): Promise<WechatDailyReport> {
    const uniqueEvs: WechatStandardEvent[] = [];
    const seenEvKeys = new Set<string>();
    for (const ev of evs) {
      const explicitId = (ev.id || '').trim();
      const key =
        explicitId ||
        `${ev.date}|${ev.time}|${ev.sender}|${ev.kind}|${ev.summary}|${ev.body ?? ''}`;
      if (seenEvKeys.has(key)) continue;
      seenEvKeys.add(key);
      uniqueEvs.push(ev);
    }

    const stats = this.computeChatStats(uniqueEvs);
    const formatEv = (ev: WechatStandardEvent) => {
      if (ev.kind === 'forward') {
        return `- [${ev.time}] [合并转发] ${ev.sender}: ${ev.summary} | 子条目: ${(ev.items ?? []).slice(0, 6).join(' ; ')}`;
      }
      if (ev.kind === 'image') {
        return `- [${ev.time}] [截图OCR] ${ev.sender}: ${(ev.ocrText || '').slice(0, 220)}${ev.mediaPath ? ` (图片:${ev.mediaPath})` : ''}`;
      }
      if (ev.kind === 'link') {
        return `- [${ev.time}] [链接] ${ev.sender}: ${(ev.body || ev.summary).slice(0, 220)}${ev.url ? ` (${ev.url})` : ''}`;
      }
      return `- [${ev.time}] ${ev.sender}: ${(ev.body || ev.summary).slice(0, 240)}`;
    };

    const totalCount = uniqueEvs.length;
    const CHUNK_SIZE = 120;
    const MAX_SEGMENTS = 12;
    const coverageGaps: string[] = [];
    let coveredCount = 0;
    let segments = 0;
    const statsHeader = (coverageDetail: string) =>
      [
        `【单群真实统计（脚本统计，零幻觉）】`,
        `- 群名：${chatName}`,
        `- 日期：${targetDate}`,
        `- 消息总量：${stats.messageCount} 条 · 发言人数：${stats.uniqueSenders} 人`,
        coverageDetail,
        stats.peakHour ? `- 活跃高峰：${stats.peakHour}` : '',
        stats.topSenders.length ? `- 活跃发言人 Top：${stats.topSenders.map((s) => `${s.name}(${s.count})`).join('、')}` : '',
        stats.domains.length ? `- 分享链接域名：${stats.domains.join('、')}` : '',
        stats.hotWords.length ? `- 高频热词：${stats.hotWords.join('、')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

    let userPayload = '';
    if (totalCount <= 160) {
      segments = 1;
      coveredCount = totalCount;
      const statsBlock = statsHeader(`- 数据覆盖：${coveredCount}/${totalCount} 条（分 ${segments} 段汇总，未截断）`);
      userPayload = `${statsBlock}\n\n【今日聊天记录原文（共 ${totalCount} 条，覆盖 ${coveredCount}/${totalCount} 条）】\n${uniqueEvs
        .map(formatEv)
        .join('\n')}`;
    } else {
      const chunkCount = Math.ceil(totalCount / CHUNK_SIZE);
      const allChunkIndexes = Array.from({ length: chunkCount }, (_, i) => i);
      let selectedChunkIndexes = allChunkIndexes;
      if (chunkCount > MAX_SEGMENTS) {
        const half = Math.floor(MAX_SEGMENTS / 2);
        selectedChunkIndexes = [
          ...allChunkIndexes.slice(0, half),
          ...allChunkIndexes.slice(chunkCount - half),
        ];
        const omittedChunks = chunkCount - MAX_SEGMENTS;
        const omittedMessages = omittedChunks * CHUNK_SIZE;
        coverageGaps.push(
          `中间 ${omittedChunks} 段（约 ${omittedMessages} 条，原始第 ${half * CHUNK_SIZE + 1}-${(chunkCount - half) * CHUNK_SIZE} 条）超过 ${MAX_SEGMENTS} 段上限未纳入`,
        );
      }

      const segmentNotes: string[] = [];
      for (const idx of selectedChunkIndexes) {
        const start = idx * CHUNK_SIZE;
        const end = Math.min(totalCount, start + CHUNK_SIZE);
        const chunk = uniqueEvs.slice(start, end);
        try {
          const segRes = await llm.chat(
            [
              {
                role: 'system',
                content:
                  '你是群聊日报的分段摘要助手。请从这段真实聊天记录中压缩提炼所有高价值事实，绝不编造。' +
                  '保留发言人姓名、时间、真实工具/平台/链接、问答、踩坑经验、数据与关键原话。' +
                  '输出 5-10 条要点，每条尽量简洁但信息完整。',
              },
              {
                role: 'user',
                content: `群名：${chatName}\n日期：${targetDate}\n原始第 ${start + 1}-${end} 条（共 ${chunk.length} 条）：\n${chunk.map(formatEv).join('\n')}`,
              },
            ],
            { temperature: 0.2, maxTokens: 900 },
          );
          const note = (segRes.content || '').trim();
          if (!note) {
            coverageGaps.push(`原始第 ${start + 1}-${end} 条（${chunk.length} 条）分段摘要为空`);
            continue;
          }
          segments += 1;
          coveredCount += chunk.length;
          segmentNotes.push(`【分段 ${segments} · 原始第 ${start + 1}-${end} 条（${chunk.length} 条）】\n${note}`);
        } catch (err) {
          const reason = (err as Error)?.message || '未知错误';
          coverageGaps.push(`原始第 ${start + 1}-${end} 条（${chunk.length} 条）分段摘要失败：${reason.slice(0, 80)}`);
        }
      }
      if (segments === 0) {
        throw new Error(`分段摘要全部失败：${coverageGaps.join('；') || '模型未返回内容'}`);
      }

      const coverageDetail = [
        `- 数据覆盖：${coveredCount}/${totalCount} 条（分 ${segments} 段汇总）`,
        coverageGaps.length ? `- 覆盖缺口：${coverageGaps.join('；')}` : `- 覆盖缺口：无`,
      ].join('\n');
      const statsBlock = statsHeader(coverageDetail);
      userPayload = `${statsBlock}\n\n【分段摘要（因原始消息超过 160 条，按每段 ${CHUNK_SIZE} 条分段提炼；共覆盖 ${coveredCount}/${totalCount} 条、${segments} 段）】\n${segmentNotes.join('\n\n')}`;
    }

    const coverageLine = `> 本次覆盖 ${coveredCount}/${totalCount} 条，分 ${segments} 段汇总${
      coverageGaps.length ? `；缺口：${coverageGaps.join('；')}` : '；无缺口'
    }`;

    const systemMsg = `你是小葫芦的「单群深度日报助手」（排版与信息密度参考 qianshuixia.org 社群日报）。
${skillPrompt ? `\n参考技能规范：\n${skillPrompt}\n` : ''}
数据来源声明：本次输入严格仅包含单个微信群「${chatName}」在 ${targetDate} 的真实沉淀记录（去重后 ${totalCount} 条，实际覆盖 ${coveredCount} 条），不混入任何其他群聊或公众号。

严格规则：
1. 只提炼真实消息，**绝不编造**任何发言人、问答、踩坑、工具名或数字。
2. 如果该群今天主要是闲聊/水群、没有硬核干货，请在「01 今日主线」里**坦诚直说**，不要硬编深度总结。
3. 某个维度今天没有对应内容时，**直接省略该小节**（只保留有干货的维度），绝不凑字数。
4. 保留关键发言人姓名、时间点、真实工具/平台名称与关键原话摘录。
5. 输入可能是分段摘要，必须同时保留首尾两端的核心事实；若存在覆盖缺口，必须如实说明，绝不假装覆盖全部消息。

固定结构（按需保留有内容的维度）：
## 01 今日主线
- **一句话概括**：总结今天群里最核心的讨论方向或氛围
- **最值得关注的 1~3 件事**：简洁列出高价值结论

## 02 问答对
- 用「**问（发言人）** → **答（发言人）**」形式列出今天有人提问且有人解答的真实问答

## 03 经验与踩坑
- 列出群友亲历踩坑、实测对比结论或可直接复用的经验（标注发言人）

## 04 资源与工具分享
- 列出提到的工具、平台、AI 模型、网站链接、项目或截图干货，并附群友的一句真实点评

## 05 值得关注的讨论与产品反馈
- 整理多轮交锋的核心观点与落点，或对具体产品/模型的吐槽与建议

## 06 数据与热度
- 直接呈现上方脚本统计的客观数据（消息量、发言人数、活跃高峰、Top 发言人、高频词/域名）
- 必须原样保留下面这行覆盖说明（不得改写或省略）：
${coverageLine}`;

    const res = await llm.chat(
      [
        { role: 'system', content: systemMsg },
        { role: 'user', content: userPayload },
      ],
      { temperature: 0.25, maxTokens: 2400 },
    );

    stats.totalCount = totalCount;
    stats.coveredCount = coveredCount;
    stats.segments = segments;
    stats.coverageGaps = coverageGaps;

    const rawMarkdown = res.content.trim();
    const markdown =
      rawMarkdown.includes(coverageLine) || rawMarkdown.includes(`${coveredCount}/${totalCount}`)
        ? rawMarkdown
        : `${rawMarkdown}\n\n${coverageLine}`;
    const fullCoverage = coveredCount >= totalCount && coverageGaps.length === 0;
    const sourceSummary = fullCoverage
      ? `${chatName} · ${stats.messageCount} 条消息 · ${stats.uniqueSenders} 人发言 · 分 ${segments} 段汇总 ${coveredCount}/${totalCount} 条`
      : `${chatName} · ${stats.messageCount} 条消息 · ${stats.uniqueSenders} 人发言 · 覆盖 ${coveredCount}/${totalCount} 条（省略 ${totalCount - coveredCount} 条）`;
    const reportTitle = `${chatName} · ${targetDate}`;
    const report: WechatDailyReport = {
      id: `wxr_${targetDate}_${Buffer.from(chatId || chatName).toString('hex').slice(0, 10)}_${Date.now().toString(36)}`,
      date: targetDate,
      ...(chatId ? { chatId } : {}),
      chatName,
      title: reportTitle,
      markdown,
      eventsCount: stats.messageCount,
      sourceSummary,
      targetChats: [chatName],
      stats,
      createdAt: new Date().toISOString(),
      syncedToLbm: false,
      lbmArchiveStatus: 'pending',
    };

    try {
      const ingestRes = await lbmIngestNote(
        `[群聊日报 | ${reportTitle} | ${sourceSummary}]\n${markdown.slice(0, 2200)}`,
        'notes',
      );
      if (ingestRes.ok === true) {
        report.syncedToLbm = true;
        report.lbmArchiveStatus = 'archived';
        report.lbmArchiveError = undefined;
      } else {
        report.syncedToLbm = false;
        report.lbmArchiveStatus = 'failed';
        report.lbmArchiveError = ingestRes.output || 'LBM 归档失败';
      }
    } catch (err) {
      report.syncedToLbm = false;
      report.lbmArchiveStatus = 'failed';
      report.lbmArchiveError = (err as Error)?.message || 'LBM 归档失败';
    }
    return report;
  }

  /**
   * Strictly 1 Group = 1 Independent Daily Report (NEVER merges unrelated groups together!).
   * Resolves target chats from: explicit `targetChats` -> configured `allowChats` -> top 3 active groups today.
   */
  async generatePerGroupReports(
    date: string | undefined,
    llm: LLMClient | null,
    skillPrompt?: string,
    targetChats?: string[],
  ): Promise<{
    report: WechatDailyReport;
    generated: WechatDailyReport[];
    failed: WechatReportFailure[];
    skipped: string[];
    reports: WechatDailyReport[];
  }> {
    if (!llm) throw new WechatVaultDataError('请先在「设置 → AI 模型」中配置 AI 模型');
    const targetDate = (date || localDateKey()).trim();

    const [{ items: allStdEvents }, bridgeStatus, structuredDay] = await Promise.all([
      this.getEvents(targetDate),
      this.getStatus(),
      this.getStructuredDay(targetDate),
    ]);

    if (allStdEvents.length === 0) {
      if (!bridgeStatus.installed) {
        throw new WechatVaultDataError(`暂未找到 ${targetDate} 的微信聊天沉淀记录：本机未检测到独立微信同步桥。`);
      }
      if (!bridgeStatus.config?.sourceId?.trim()) {
        throw new WechatVaultDataError(
          `暂无 ${targetDate} 的微信聊天沉淀记录：请先点击「白名单与配置」→「发现本机微信 sourceId」保存后，再点击「沉淀聊天记录」。`,
        );
      }
      throw new WechatVaultDataError(
        `暂无 ${targetDate} 的微信聊天沉淀记录（今日 0 条）。请先点击「沉淀聊天记录」沉淀今日所有会话，再为指定群聊生成独立日报。`,
      );
    }

    const explicitTargets = (targetChats ?? []).map((s) => s.trim()).filter(Boolean);
    const configTargets = (bridgeStatus.config?.privacy?.allowChats ?? []).map((s) => s.trim()).filter(Boolean);

    const resolvedTargets: string[] = [];
    if (explicitTargets.length > 0) {
      resolvedTargets.push(...explicitTargets);
    } else if (configTargets.length > 0) {
      resolvedTargets.push(...configTargets);
    } else {
      resolvedTargets.push(
        ...structuredDay.chats
          .filter((c) => c.chatType === 'group')
          .slice(0, 3)
          .map((c) => c.chatId || c.chat),
      );
      if (resolvedTargets.length === 0) {
        throw new WechatVaultDataError(
          '今日没有可生成日报的群聊（不会自动选择单聊、收藏或待处理会话）。请在左侧今日会话里勾选群聊，或在「白名单与配置」中设置群聊。',
        );
      }
    }

    const candidateGroups = this.groupEventsByChat(allStdEvents).filter(
      (g) => g.chatType !== 'favorite' && g.chatType !== 'pending',
    );

    // Match each target strictly: stable chatId -> unique exact chatName -> skipped (never fuzzy includes)
    const buckets: Array<{
      bucketKey: string;
      chatId?: string;
      chatName: string;
      chatType: WechatChatGroupSummary['chatType'];
      evs: WechatStandardEvent[];
    }> = [];
    const skipped: string[] = [];
    const seenBuckets = new Set<string>();

    for (const target of resolvedTargets) {
      let matches = candidateGroups.filter((g) => g.chatId && g.chatId === target);
      if (matches.length === 0) {
        matches = candidateGroups.filter((g) => g.chat === target);
      }
      if (matches.length === 0) {
        skipped.push(target);
        continue;
      }
      if (matches.length > 1) {
        throw new WechatVaultDataError(
          `目标会话「${target}」匹配到多个群聊（${matches
            .map((m) => (m.chatId ? `${m.chat}（${m.chatId}）` : m.chat))
            .join('、')}），请先明确选择会话 ID。`,
        );
      }
      const group = matches[0]!;
      const bucketKey = group.chatId ? `id:${group.chatId}` : `name:${group.chat}`;
      if (seenBuckets.has(bucketKey)) continue;
      seenBuckets.add(bucketKey);
      buckets.push({
        bucketKey,
        chatId: group.chatId,
        chatName: group.chat,
        chatType: group.chatType,
        evs: group.evs,
      });
    }

    if (buckets.length === 0) {
      throw new WechatVaultDataError(
        `今日沉淀记录中暂未找到指定群聊「${resolvedTargets.join('、')}」的新消息。请先点击「沉淀聊天记录」或在左侧今日会话里勾选有消息的群聊。`,
      );
    }

    // Generate 1 independent report per group in parallel batches (max 6 in flight), keeping all batches
    const generated: WechatDailyReport[] = [];
    const failed: WechatReportFailure[] = [];
    for (let i = 0; i < buckets.length; i += 6) {
      const batch = buckets.slice(i, i + 6);
      const settled = await Promise.allSettled(
        batch.map((b) =>
          this.generateSingleGroupReport(b.chatName, targetDate, b.evs, llm, skillPrompt, b.chatId),
        ),
      );
      for (const [idx, outcome] of settled.entries()) {
        if (outcome.status === 'fulfilled') {
          generated.push(outcome.value);
        } else {
          const b = batch[idx]!;
          failed.push({
            target: b.chatId || b.chatName,
            chatName: b.chatName,
            ...(b.chatId ? { chatId: b.chatId } : {}),
            error: (outcome.reason as Error)?.message || '生成失败',
          });
        }
      }
    }
    if (generated.length === 0) {
      if (failed.length > 0) {
        throw new WechatVaultDataError(
          `指定群聊的日报均生成失败：${failed
            .map((f) => `${f.chatName}（${f.error}）`)
            .join('；')}。请检查 AI 模型配置后重试。`,
        );
      }
      throw new WechatVaultDataError(
        `指定群聊「${resolvedTargets.join('、')}」的日报均生成失败，请检查 AI 模型配置后重试。`,
      );
    }

    // Upsert each group's report by (date + stable chatId/chatName) so each group keeps 1 clean row per day
    const reportKey = (r: WechatDailyReport) => `${r.date}::${r.chatId || r.chatName || r.title}`;
    const genKeys = new Set(generated.map(reportKey));
    const generatedChatNamesWithId = new Set(
      generated.filter((r) => r.chatId && r.chatName).map((r) => r.chatName),
    );
    const kept = this.reports.filter((r) => {
      // Drop legacy same-day merged multi-group report (no chatName) once per-group reports are generated
      if (r.date === targetDate && !r.chatName) return false;
      if (genKeys.has(reportKey(r))) return false;
      // Replace legacy same-day report without chatId once a stable chatId report exists for that chat
      if (
        r.date === targetDate &&
        !r.chatId &&
        r.chatName &&
        generatedChatNamesWithId.has(r.chatName)
      ) {
        return false;
      }
      return true;
    });
    this.reports = [...generated, ...kept].slice(0, 60);
    await this.saveReports();

    return {
      report: generated[0]!,
      generated,
      failed,
      skipped,
      reports: this.reports,
    };
  }
}
