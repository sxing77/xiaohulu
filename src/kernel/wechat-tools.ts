/**
 * WeChat Group Tool & Platform Radar (inspired by https://qianshuixia.org/tools/).
 *
 * Scans settled local WeChat events (`wechat-lbm-bridge/events/*.jsonl`) to automatically:
 *   1. Count and rank repeatedly mentioned tools, AI models, platforms, and shared domains.
 *   2. Collect real member quotes ("群友怎么说") and source groups.
 *   3. Optionally run AI categorization & 1-line summary + community verdict enrichment.
 */

import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import type { LLMClient } from './llm.js';
import type { WechatStandardEvent } from './wechat-vault.js';

export interface WechatToolQuote {
  sender: string;
  chat: string;
  date: string;
  text: string;
}

export interface WechatToolEntry {
  id: string;
  name: string;
  category: string;
  mentions: number;
  uniqueSenders: number;
  chats: string[];
  dates: string[];
  lastSeen: string;
  urls: string[];
  summary: string;
  communityVerdict: string;
  quotes: WechatToolQuote[];
}

export interface WechatToolRadarSnapshot {
  updatedAt: string;
  totalEventsScanned: number;
  totalDaysScanned: number;
  items: WechatToolEntry[];
}

interface CatalogRule {
  name: string;
  category: string;
  summary: string;
  aliases: RegExp;
}

const KNOWN_CATALOG: CatalogRule[] = [
  // AI 编程与 Agent
  { name: 'Antigravity', category: 'AI 编程与 Agent', summary: 'Google 推出的 Agentic AI 编程助手', aliases: /\b(antigravity|agv|agy)\b|反重力/i },
  { name: 'Codex', category: 'AI 编程与 Agent', summary: 'OpenAI 代码代理与终端编程工具', aliases: /\bcodex\b/i },
  { name: 'Claude Code', category: 'AI 编程与 Agent', summary: 'Anthropic 官方命令行 AI 编程代理', aliases: /\b(claude\s*code|cc)\b/i },
  { name: 'Cursor', category: 'AI 编程与 Agent', summary: 'AI 原生代码编辑器', aliases: /\bcursor\b/i },
  { name: 'Windsurf', category: 'AI 编程与 Agent', summary: 'Codeium 推出的 AI IDE', aliases: /\bwindsurf\b/i },
  { name: 'Muse', category: 'AI 编程与 Agent', summary: '个人 AI 代理与自动化助手', aliases: /\bmuse(\.ai)?\b/i },
  { name: 'OpenCode', category: 'AI 编程与 Agent', summary: '开源终端 AI 编程代理', aliases: /\bopencode\b/i },
  { name: 'T3 Code', category: 'AI 编程与 Agent', summary: '轻量多模型 AI 编程工具', aliases: /\bt3\s*code\b/i },
  { name: 'WorkBuddy', category: 'AI 编程与 Agent', summary: '职场与多模型 AI 协作助手', aliases: /\bworkbuddy\b/i },
  // AI 模型与 API
  { name: 'Gemini', category: 'AI 模型与 API', summary: 'Google 多模态大模型家族', aliases: /\bgemini\b/i },
  { name: 'ChatGPT / GPT', category: 'AI 模型与 API', summary: 'OpenAI 对话与推理大模型', aliases: /\b(chatgpt|gpt[-\s]?[456o]|openai)\b/i },
  { name: 'Claude', category: 'AI 模型与 API', summary: 'Anthropic Claude 系列大模型', aliases: /\bclaude(?![\s-]*code)\b/i },
  { name: 'DeepSeek', category: 'AI 模型与 API', summary: '高性价比国产开源推理与编程大模型', aliases: /\bdeepseek\b|深度求索/i },
  { name: 'Google Flow', category: 'AI 图像与视频', summary: 'Google AI 视频生成与创作工具', aliases: /\bgoogle\s*flow\b|\bflow\b(?=.*视频)/i },
  { name: 'Kimi', category: 'AI 模型与 API', summary: '月之暗面长文本与 Agent 大模型', aliases: /\bkimi\b/i },
  { name: 'Qwen / 通义', category: 'AI 模型与 API', summary: '阿里开源与云端通义千问模型', aliases: /\bqwen\b|通义千问/i },
  { name: 'GLM / 智谱', category: 'AI 模型与 API', summary: '智谱 AI 大模型平台', aliases: /\bglm[-\s]?[45]?\b|智谱/i },
  { name: 'Ollama', category: 'AI 模型与 API', summary: '本地私有化大模型运行框架', aliases: /\bollama\b/i },
  { name: '豆包', category: 'AI 模型与 API', summary: '字节跳动 AI 对话与多模态助手', aliases: /豆包|\bdoubao\b/i },
  { name: 'Midjourney', category: 'AI 图像与视频', summary: 'AI 图像生成平台', aliases: /\bmidjourney\b|\bmj\b/i },
  { name: 'fal.ai', category: 'AI 图像与视频', summary: '高速 AI 图像/视频生成 API 平台', aliases: /\bfal\.ai\b/i },
  // 出海、SEO 与社媒
  { name: 'Ahrefs', category: '出海与 SEO', summary: '外链分析、关键词研究与竞品 SEO 平台', aliases: /\bahrefs\b/i },
  { name: 'Semrush', category: '出海与 SEO', summary: '全栈 SEO 与流量竞品分析工具', aliases: /\bsemrush\b/i },
  { name: 'Google Trends', category: '出海与 SEO', summary: '谷歌实时热词与趋势挖掘工具', aliases: /\bgoogle\s*trends\b/i },
  { name: 'Pinterest', category: '出海与 SEO', summary: '海外视觉种草与独立站引流社媒平台', aliases: /\bpinterest\b/i },
  { name: 'Reddit', category: '出海与 SEO', summary: '海外垂直社区与冷启动获客平台', aliases: /\breddit\b/i },
  { name: 'X / Twitter', category: '出海与 SEO', summary: '海外开发者与独立产品发布主阵地', aliases: /\btwitter\b|\b推特\b/i },
  { name: 'YouTube', category: '出海与 SEO', summary: '长短视频内容营销与流量平台', aliases: /\byoutube\b|\bytb\b/i },
  { name: 'TikTok', category: '出海与 SEO', summary: '海外短视频爆款流量平台', aliases: /\btiktok\b/i },
  { name: 'GuestPostLinks', category: '出海与 SEO', summary: '海外软文与外链采购平台', aliases: /\bguestpostlinks\b/i },
  { name: 'Collaborator.pro', category: '出海与 SEO', summary: '海外 PR 稿件与外链投放市场', aliases: /\bcollaborator(\.pro)?\b/i },
  // 建站、支付与云服务
  { name: 'Cloudflare', category: '建站与云服务', summary: '边缘计算 Workers/R2/CDN 与域名服务', aliases: /\bcloudflare\b|\bcf\b(?=.*(worker|cdn|域名|pages|r2))/i },
  { name: 'Vercel', category: '建站与云服务', summary: '前端与全栈应用云部署平台', aliases: /\bvercel\b/i },
  { name: 'Supabase', category: '建站与云服务', summary: '开源 Postgres + Auth + Storage 后端平台', aliases: /\bsupabase\b/i },
  { name: 'GitHub', category: '建站与云服务', summary: '全球代码托管与开源项目社区', aliases: /\bgithub\b/i },
  { name: 'Stripe', category: '支付与变现', summary: '海外独立站主流在线收款与订阅网关', aliases: /\bstripe\b/i },
  { name: 'Creem / Dodo / LemonSqueezy', category: '支付与变现', summary: '面向出海独立开发者的 MoR 收款平台', aliases: /\b(creem|dodopayments|lemonsqueezy)\b/i },
  // 效率与文档平台
  { name: '飞书 / Feishu', category: '效率与内容平台', summary: '团队协作文档与知识库平台', aliases: /飞书|\bfeishu\b/i },
  { name: 'Notion', category: '效率与内容平台', summary: '模块化知识库与项目管理工具', aliases: /\bnotion\b/i },
  { name: 'Obsidian', category: '效率与内容平台', summary: '本地 Markdown 双链笔记软件', aliases: /\bobsidian\b/i },
  { name: 'n8n', category: '效率与内容平台', summary: '开源可视化 AI 工作流自动化引擎', aliases: /\bn8n\b/i },
  { name: 'Dify', category: '效率与内容平台', summary: '开源 LLM 应用编排与工作流平台', aliases: /\bdify\b/i },
  { name: '小红书', category: '效率与内容平台', summary: '国内图文/种草内容与流量平台', aliases: /小红书/i },
  { name: '知乎', category: '效率与内容平台', summary: '中文问答与长文内容平台', aliases: /知乎/i },
  { name: '闲鱼', category: '效率与内容平台', summary: '二手交易与虚拟权益/账号流转平台', aliases: /闲鱼/i },
  { name: '淘宝', category: '效率与内容平台', summary: '电商与工具订阅采购平台', aliases: /淘宝/i },
];

const IGNORED_DOMAINS = new Set([
  'mp.weixin.qq.com',
  'weixin.qq.com',
  'qq.com',
  'wx.qq.com',
  'localhost',
  '127.0.0.1',
  't.cn',
  'bit.ly',
]);

function extractDomain(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (!host || IGNORED_DOMAINS.has(host) || host.endsWith('.qq.com')) return null;
    return host;
  } catch {
    return null;
  }
}

export class WechatToolsStore {
  private readonly storeFile: string;
  private snapshot: WechatToolRadarSnapshot = {
    updatedAt: '',
    totalEventsScanned: 0,
    totalDaysScanned: 0,
    items: [],
  };

  constructor(homeDir: string) {
    this.storeFile = path.join(homeDir, 'wechat-tools.json');
  }

  async load(): Promise<WechatToolRadarSnapshot> {
    try {
      const raw = await fs.readFile(this.storeFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WechatToolRadarSnapshot>;
      if (Array.isArray(parsed?.items)) {
        this.snapshot = {
          updatedAt: parsed.updatedAt ?? '',
          totalEventsScanned: parsed.totalEventsScanned ?? 0,
          totalDaysScanned: parsed.totalDaysScanned ?? 0,
          items: parsed.items,
        };
      }
    } catch {
      /* empty store */
    }
    return this.snapshot;
  }

  getSnapshot(): WechatToolRadarSnapshot {
    return this.snapshot;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.storeFile), { recursive: true });
    await fs.writeFile(this.storeFile, JSON.stringify(this.snapshot, null, 2), 'utf8');
  }

  /** Read all settled `events/*.jsonl` files from `wechat-lbm-bridge` and recompute tool/platform frequencies. */
  async scanFromBridgeDir(bridgeDir: string | null, opts?: { chatFilter?: string[] }): Promise<WechatToolRadarSnapshot> {
    if (!bridgeDir) return this.snapshot;
    const eventsDir = path.join(bridgeDir, 'events');
    if (!existsSync(eventsDir)) return this.snapshot;

    let files: string[] = [];
    try {
      files = (await fs.readdir(eventsDir))
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .sort()
        .slice(-30); // Up to recent 30 days
    } catch {
      return this.snapshot;
    }

    const filterTargets = (opts?.chatFilter ?? []).map((s) => s.trim()).filter(Boolean);
    const events: WechatStandardEvent[] = [];

    for (const file of files) {
      try {
        const raw = await fs.readFile(path.join(eventsDir, file), 'utf8');
        for (const line of raw.split(/\r?\n/)) {
          const t = line.trim();
          if (!t) continue;
          try {
            const ev = JSON.parse(t) as WechatStandardEvent;
            if (filterTargets.length > 0) {
              const hit = filterTargets.some((ft) => ev.chat === ft || ev.chat.includes(ft) || ft.includes(ev.chat));
              if (!hit) continue;
            }
            events.push(ev);
          } catch {
            /* skip malformed */
          }
        }
      } catch {
        /* skip unreadable */
      }
    }

    // Preserve previous AI-enriched summaries/verdicts where available
    const prevById = new Map(this.snapshot.items.map((it) => [it.id, it]));

    interface Acc {
      id: string;
      name: string;
      category: string;
      summary: string;
      mentions: number;
      senders: Set<string>;
      chats: Set<string>;
      dates: Set<string>;
      urls: Set<string>;
      quotes: WechatToolQuote[];
    }

    const map = new Map<string, Acc>();
    const bump = (
      key: string,
      meta: { name: string; category: string; summary: string },
      ev: WechatStandardEvent,
      text: string,
      url?: string,
    ) => {
      let acc = map.get(key);
      if (!acc) {
        acc = {
          id: key,
          name: meta.name,
          category: meta.category,
          summary: meta.summary,
          mentions: 0,
          senders: new Set(),
          chats: new Set(),
          dates: new Set(),
          urls: new Set(),
          quotes: [],
        };
        map.set(key, acc);
      }
      acc.mentions += 1;
      if (ev.sender && ev.sender !== '群聊' && ev.sender !== '系统') acc.senders.add(ev.sender);
      if (ev.chat) acc.chats.add(ev.chat);
      if (ev.date) acc.dates.add(ev.date);
      if (url) acc.urls.add(url);
      const cleanQuote = text.replace(/\s+/g, ' ').trim().slice(0, 140);
      if (
        cleanQuote.length >= 6 &&
        acc.quotes.length < 6 &&
        !acc.quotes.some((q) => q.text === cleanQuote)
      ) {
        acc.quotes.push({
          sender: ev.sender || '群友',
          chat: ev.chat || '微信群',
          date: ev.date || '',
          text: cleanQuote,
        });
      }
    };

    for (const ev of events) {
      const text = [ev.body || '', ev.summary || '', ev.ocrText || '', ...(ev.items ?? [])]
        .join(' ')
        .trim();
      if (!text) continue;

      // 1) Match curated high-signal tool/platform catalog
      for (const rule of KNOWN_CATALOG) {
        if (rule.aliases.test(text)) {
          const key = `tool_${rule.name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')}`;
          bump(key, { name: rule.name, category: rule.category, summary: rule.summary }, ev, ev.body || ev.summary, ev.url);
        }
      }

      // 2) Auto-discover shared external domains (like qianshuixia.org/tools/)
      const urls = [...text.matchAll(/https?:\/\/[^\s)\]>\"'，。！？]+/gi)].map((m) => m[0]);
      if (ev.url) urls.push(ev.url);
      for (const rawUrl of new Set(urls)) {
        const domain = extractDomain(rawUrl);
        if (!domain) continue;
        // Skip if already covered by an existing catalog name
        const dupCatalog = KNOWN_CATALOG.find(
          (r) => domain.includes(r.name.toLowerCase().split(' ')[0]!) || r.aliases.test(domain),
        );
        if (dupCatalog) {
          const key = `tool_${dupCatalog.name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')}`;
          const existing = map.get(key);
          if (existing) existing.urls.add(rawUrl);
          continue;
        }
        const key = `dom_${domain.replace(/[^a-z0-9.-]+/g, '_')}`;
        bump(
          key,
          { name: domain, category: '群友分享网站', summary: `群聊中分享的外部站点（${domain}）` },
          ev,
          ev.body || ev.summary,
          rawUrl,
        );
      }
    }

    const items: WechatToolEntry[] = [...map.values()]
      .sort((a, b) => b.mentions - a.mentions || b.senders.size - a.senders.size)
      .slice(0, 80)
      .map((acc) => {
        const dates = [...acc.dates].sort();
        const prev = prevById.get(acc.id);
        const fallbackVerdict = acc.quotes[0]
          ? `${acc.quotes[0].sender}：「${acc.quotes[0].text.slice(0, 70)}」`
          : '群聊中多次提及';
        return {
          id: acc.id,
          name: acc.name,
          category: prev?.category && prev.category !== '群友分享网站' ? prev.category : acc.category,
          mentions: acc.mentions,
          uniqueSenders: acc.senders.size,
          chats: [...acc.chats],
          dates,
          lastSeen: dates[dates.length - 1] ?? '',
          urls: [...acc.urls].slice(0, 5),
          summary: prev?.summary && !prev.summary.startsWith('群聊中分享的外部站点') ? prev.summary : acc.summary,
          communityVerdict: prev?.communityVerdict || fallbackVerdict,
          quotes: acc.quotes.slice(0, 4),
        };
      });

    this.snapshot = {
      updatedAt: new Date().toISOString(),
      totalEventsScanned: events.length,
      totalDaysScanned: files.length,
      items,
    };
    await this.save();
    return this.snapshot;
  }

  /** Use LLM to enrich top tools/platforms with crisp 1-line descriptions & "群友怎么说" community verdicts. */
  async enrichWithLLM(llm: LLMClient | null): Promise<WechatToolRadarSnapshot> {
    if (!llm || this.snapshot.items.length === 0) return this.snapshot;
    const top = this.snapshot.items.slice(0, 18);
    const payload = top.map((it) => ({
      id: it.id,
      name: it.name,
      category: it.category,
      mentions: it.mentions,
      quotes: it.quotes.slice(0, 3).map((q) => `${q.sender}(${q.chat}): ${q.text}`),
    }));

    const res = await llm.chat(
      [
        {
          role: 'system',
          content:
            '你是「群聊工具箱提炼助手」（参考 qianshuixia.org/tools 风格）。根据每个工具/平台的真实群友发言摘录，只输出合法 JSON 数组（不要 markdown 代码块），每项包含：{"id":"原id","category":"从 AI 编程与 Agent / AI 模型与 API / AI 图像与视频 / 出海与 SEO / 建站与云服务 / 支付与变现 / 效率与内容平台 中选一个","summary":"不超过24字的一句话简介","communityVerdict":"不超过45字的「群友怎么说」真实点评，严禁编造"}。',
        },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      { temperature: 0.2, maxTokens: 1600 },
    );

    const raw = res.content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
      const parsed = JSON.parse(raw) as Array<{
        id?: string;
        category?: string;
        summary?: string;
        communityVerdict?: string;
      }>;
      if (Array.isArray(parsed)) {
        const byId = new Map(parsed.filter((x) => x?.id).map((x) => [x.id!, x]));
        this.snapshot.items = this.snapshot.items.map((it) => {
          const hit = byId.get(it.id);
          if (!hit) return it;
          return {
            ...it,
            category: hit.category?.trim() || it.category,
            summary: hit.summary?.trim() || it.summary,
            communityVerdict: hit.communityVerdict?.trim() || it.communityVerdict,
          };
        });
        this.snapshot.updatedAt = new Date().toISOString();
        await this.save();
      }
    } catch {
      /* keep deterministic scan result */
    }
    return this.snapshot;
  }
}
