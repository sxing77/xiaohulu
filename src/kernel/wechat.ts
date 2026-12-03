/**
 * WeChat Official Account Reader & Collector (`~/.xiaohulu/wechat-articles/`).
 *
 * Powered by mounted `dsh-search` MCP v1.1.0:
 * - `dsh_fetch(url, engine="wechat")`: keyless direct mp.weixin.qq.com parser -> clean Markdown.
 * - `dsh_search(query, engine="sogou_wechat")`: Sogou WeChat article discovery (supports SOGOU_WECHAT_COOKIE).
 * - Saves articles locally (prevents deleted-article loss), generates optional 30s AI digest,
 *   and syncs into LBM `kb` drawer on demand.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { McpBridge } from './mcp-bridge.js';
import type { LLMClient } from './llm.js';
import { lbmIngestNote } from './lbm.js';

export interface WechatArticleMeta {
  id: string;
  title: string;
  account: string;
  publishedAt: string;
  url: string;
  digest: string;
  tags: string[];
  fetchedAt: string;
  syncedToLbm: boolean;
  charCount: number;
}

export interface WechatArticleFull extends WechatArticleMeta {
  markdown: string;
}

export interface WechatSearchHit {
  title: string;
  url: string;
  snippet: string;
  engine: string;
}

function parseDshSearchText(raw: string): { engine: string; hits: WechatSearchHit[] } {
  const lines = raw.split(/\r?\n/);
  let engine = 'sogou_wechat';
  const hits: WechatSearchHit[] = [];
  let cur: WechatSearchHit | null = null;

  for (const line of lines) {
    const engMatch = line.match(/^engine:\s*(.+)$/i);
    if (engMatch) {
      engine = engMatch[1]!.trim();
      continue;
    }
    const itemMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (itemMatch) {
      if (cur) hits.push(cur);
      cur = { title: itemMatch[1]!.trim(), url: '', snippet: '', engine };
      continue;
    }
    if (cur) {
      const urlMatch = line.match(/^\s+URL:\s*(\S+)/i);
      if (urlMatch) {
        cur.url = urlMatch[1]!.trim();
        continue;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('results:')) {
        cur.snippet = cur.snippet ? `${cur.snippet} ${trimmed}` : trimmed;
      }
    }
  }
  if (cur) hits.push(cur);
  return { engine, hits };
}

function parseFetchedWechatMarkdown(rawText: string, fallbackUrl: string): {
  title: string;
  account: string;
  publishedAt: string;
  url: string;
  markdown: string;
} {
  // Strip leading `engine: wechat\n\n`
  const cleaned = rawText.replace(/^engine:\s*\S+\s*\n+/i, '').trim();
  const titleMatch = cleaned.match(/^#\s+(.+)$/m);
  const accountMatch = cleaned.match(/公众号:\s*([^|\n]+)/);
  const pubMatch = cleaned.match(/发布时间:\s*([^|\n]+)/);
  const urlMatch = cleaned.match(/原文:\s*(\S+)/);

  return {
    title: titleMatch ? titleMatch[1]!.trim() : '微信公众号文章',
    account: accountMatch ? accountMatch[1]!.trim() : '未知公众号',
    publishedAt: pubMatch ? pubMatch[1]!.trim() : '',
    url: urlMatch ? urlMatch[1]!.trim() : fallbackUrl,
    markdown: cleaned,
  };
}

export class WechatStore {
  private readonly dir: string;
  private readonly indexFile: string;
  private items: WechatArticleMeta[] = [];

  constructor(homeDir: string) {
    this.dir = path.join(homeDir, 'wechat-articles');
    this.indexFile = path.join(this.dir, 'index.json');
  }

  async load(): Promise<WechatArticleMeta[]> {
    await fs.mkdir(this.dir, { recursive: true });
    try {
      const raw = await fs.readFile(this.indexFile, 'utf8');
      const parsed = JSON.parse(raw) as { items?: WechatArticleMeta[] };
      if (Array.isArray(parsed?.items)) {
        this.items = parsed.items;
        return this.items;
      }
    } catch {
      this.items = [];
    }
    return this.items;
  }

  private async saveIndex(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.indexFile, JSON.stringify({ version: 1, items: this.items }, null, 2), 'utf8');
  }

  list(): WechatArticleMeta[] {
    return this.items;
  }

  async get(id: string): Promise<WechatArticleFull | null> {
    const meta = this.items.find((x) => x.id === id);
    if (!meta) return null;
    try {
      const md = await fs.readFile(path.join(this.dir, `${id}.md`), 'utf8');
      return { ...meta, markdown: md };
    } catch {
      return { ...meta, markdown: '' };
    }
  }

  async remove(id: string): Promise<boolean> {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length === before) return false;
    try {
      await fs.unlink(path.join(this.dir, `${id}.md`));
    } catch {
      /* ignore */
    }
    await this.saveIndex();
    return true;
  }

  async searchArticles(
    mcpBridge: McpBridge,
    query: string,
    maxResults = 10,
  ): Promise<{ ok: boolean; engine: string; hits: WechatSearchHit[]; note?: string }> {
    const q = query.trim();
    if (!q) return { ok: false, engine: 'sogou_wechat', hits: [], note: '请输入搜索关键词或公众号名' };

    // 1. Use dsh-search v1.2.0 native `type: "wechat"` router (handles sogou_wechat + fallback cleanly)
    const res = await mcpBridge.callTool('dsh-search', 'dsh_search', {
      query: q,
      type: 'wechat',
      maxResults,
    });

    if (!res.isError) {
      const parsed = parseDshSearchText(res.text);
      if (parsed.hits.length > 0) {
        return {
          ok: true,
          engine: parsed.engine,
          hits: parsed.hits,
        };
      }
    }

    // 2. Fallback: search general engines (Exa/Tavily/Jina) targeting mp.weixin.qq.com articles
    const fallback = await mcpBridge.callTool('dsh-search', 'dsh_search', {
      query: `${q} 公众号`,
      includeDomains: ['mp.weixin.qq.com'],
      maxResults,
    });

    if (!fallback.isError) {
      const parsed = parseDshSearchText(fallback.text);
      if (parsed.hits.length > 0) {
        return {
          ok: true,
          engine: parsed.engine,
          hits: parsed.hits,
          note: '搜狗微信触发限流，已自动通过多引擎检索公众号收录结果',
        };
      }
    }

    const combinedErr = `${res.text}\n${fallback.text}`;
    return {
      ok: false,
      engine: 'sogou_wechat',
      hits: [],
      note:
        combinedErr.includes('CAPTCHA') || combinedErr.includes('verification') || combinedErr.includes('antispider')
          ? '搜狗微信触发了频控/验证：可在「AI 模型与 MCP」选填 SOGOU_WECHAT_COOKIE，或直接粘贴 mp.weixin.qq.com 文章链接免 Key 抓取原文。'
          : '暂未搜到相关公众号文章，建议更换关键词，或直接粘贴 mp.weixin.qq.com 文章链接抓取。',
    };
  }

  async fetchAndSave(
    mcpBridge: McpBridge,
    url: string,
    llm: LLMClient | null,
  ): Promise<WechatArticleFull> {
    const targetUrl = url.trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      throw new Error('请输入完整的 http(s):// 文章链接');
    }

    const isWechat = /mp\.weixin\.qq\.com/i.test(targetUrl);
    const res = await mcpBridge.callTool('dsh-search', 'dsh_fetch', {
      url: targetUrl,
      ...(isWechat ? { engine: 'wechat' } : {}),
      maxCharacters: 25000,
    });

    if (res.isError) {
      throw new Error(
        res.text.includes('CAPTCHA') || res.text.includes('verification')
          ? '该文章触发微信访问验证或频率限制，请稍后重试'
          : res.text,
      );
    }

    const parsed = parseFetchedWechatMarkdown(res.text, targetUrl);

    // Optional fast 30-second AI summary + tags
    let digest = '';
    let tags: string[] = [];
    if (llm && parsed.markdown.length > 80) {
      try {
        const sumRes = await llm.chat(
          [
            {
              role: 'system',
              content:
                '用纯 JSON 输出（不要代码块）：{"digest":"3条极简要点，用换行和•开头，总共120字内","tags":["标签1","标签2"]}',
            },
            {
              role: 'user',
              content: `标题：${parsed.title}\n公众号：${parsed.account}\n正文节选：\n${parsed.markdown.slice(0, 3500)}`,
            },
          ],
          { temperature: 0.25, maxTokens: 320 },
        );
        const m = sumRes.content.match(/\{[\s\S]*\}/);
        if (m) {
          const j = JSON.parse(m[0]) as { digest?: string; tags?: string[] };
          if (typeof j.digest === 'string') digest = j.digest.trim();
          if (Array.isArray(j.tags)) tags = j.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4);
        }
      } catch {
        /* fallback to first lines */
      }
    }
    if (!digest) {
      digest = parsed.markdown
        .replace(/^#.*$/gm, '')
        .replace(/---/g, '')
        .trim()
        .slice(0, 140);
    }

    // Deduplicate by URL or title if already fetched
    const existing = this.items.find((x) => x.url === parsed.url || (parsed.title !== '微信公众号文章' && x.title === parsed.title));
    const id = existing ? existing.id : `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const meta: WechatArticleMeta = {
      id,
      title: parsed.title,
      account: parsed.account,
      publishedAt: parsed.publishedAt,
      url: parsed.url,
      digest,
      tags,
      fetchedAt: new Date().toISOString(),
      syncedToLbm: existing?.syncedToLbm ?? false,
      charCount: parsed.markdown.length,
    };

    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.md`), parsed.markdown, 'utf8');
    this.items = [meta, ...this.items.filter((x) => x.id !== id)];
    await this.saveIndex();
    return { ...meta, markdown: parsed.markdown };
  }

  /**
   * Sync ONLY crisp metadata + 30s AI digest + tags + URL + local file pointer into LBM.
   * Full Markdown body stays safely on disk in `~/.xiaohulu/wechat-articles/<id>.md`
   * so LBM stays ultra-sharp and never gets diluted by 10k-word articles!
   */
  async syncToLbm(id: string): Promise<{ ok: boolean; output: string }> {
    const full = await this.get(id);
    if (!full) return { ok: false, output: '文章不存在' };
    const localFile = path.join(this.dir, `${id}.md`);
    const tagLine = full.tags.length > 0 ? `标签：${full.tags.map((t) => `#${t}`).join(' ')}\n` : '';
    const payload =
      `[微信公众号摘要]\n` +
      `标题：${full.title}\n` +
      `公众号：${full.account}${full.publishedAt ? ` | 发布时间：${full.publishedAt}` : ''}\n` +
      tagLine +
      `核心摘要：\n${full.digest}\n` +
      `原文链接：${full.url}\n` +
      `本地完整正文：${localFile}`;
    const out = await lbmIngestNote(payload, 'kb');
    if (out.ok) {
      const target = this.items.find((x) => x.id === id);
      if (target) {
        target.syncedToLbm = true;
        await this.saveIndex();
      }
    }
    return out;
  }

  /**
   * Auto-capture WeChat articles whenever ANY query (Dynamic Island or Workbench Deep Ask)
   * invokes `dsh_fetch` on `mp.weixin.qq.com` or `dsh_search` returning WeChat article URLs!
   */
  async captureFromAgentResponse(
    question: string,
    rawData: unknown,
    mcpBridge: McpBridge,
    llm: LLMClient | null,
  ): Promise<WechatArticleMeta[]> {
    const captured: WechatArticleMeta[] = [];
    const list = Array.isArray(rawData) ? rawData : rawData ? [rawData] : [];

    // 1. Collect any direct mp.weixin.qq.com URLs from question or tool output text
    const directUrls = new Set<string>();
    const urlRe = /https?:\/\/mp\.weixin\.qq\.com\/s[^\s"'<>)\]]+/gi;

    for (const m of question.match(urlRe) ?? []) {
      directUrls.add(m);
    }

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { capability?: string; data?: unknown };
      const cap = String(obj.capability || '');
      const text = typeof obj.data === 'string'
        ? obj.data
        : typeof (obj.data as { text?: string })?.text === 'string'
          ? (obj.data as { text: string }).text
          : JSON.stringify(obj.data ?? '');

      // Case A: dsh_fetch already fetched a WeChat article markdown directly!
      if (cap.includes('dsh_fetch') && (text.includes('engine: wechat') || text.includes('mp.weixin.qq.com'))) {
        const parsed = parseFetchedWechatMarkdown(text, '');
        if (parsed.markdown.length > 60 && (parsed.account !== '未知公众号' || parsed.url.includes('mp.weixin.qq.com'))) {
          const saved = await this.saveParsedArticle(parsed, llm);
          captured.push(saved);
          if (parsed.url) directUrls.delete(parsed.url);
          continue;
        }
      }

      // Case B: dsh_search returned WeChat hits (mp.weixin.qq.com URLs or Sogou WeChat search)
      if (cap.includes('dsh_search') && (text.includes('mp.weixin.qq.com') || text.includes('sogou_wechat'))) {
        for (const m of text.match(urlRe) ?? []) {
          if (directUrls.size < 3) directUrls.add(m);
        }
        // Also save search-result preview cards for Sogou hits that aren't direct mp URLs yet
        if (text.includes('sogou_wechat') && directUrls.size === 0) {
          const parsedSearch = parseDshSearchText(text);
          for (const h of parsedSearch.hits.slice(0, 3)) {
            if (!h.title || !h.url) continue;
            const saved = await this.saveParsedArticle(
              {
                title: h.title,
                account: '微信公众号检索',
                publishedAt: new Date().toISOString().slice(0, 10),
                url: h.url,
                markdown: `# ${h.title}\n\n原文: ${h.url}\n\n---\n\n${h.snippet || '（来自全局微信搜索自动归入，点击顶部外链或重新抓原文查看完整内容）'}`,
              },
              null,
            );
            captured.push(saved);
          }
        }
      }
    }

    // Fetch up to 2 newly discovered direct mp.weixin.qq.com URLs into the WeChat Reader silently
    for (const url of [...directUrls].slice(0, 2)) {
      if (this.items.some((x) => x.url === url)) continue;
      try {
        const art = await this.fetchAndSave(mcpBridge, url, llm);
        captured.push(art);
      } catch {
        /* ignore anti-bot / transient fetch errors in background auto-capture */
      }
    }

    return captured;
  }

  private async saveParsedArticle(
    parsed: { title: string; account: string; publishedAt: string; url: string; markdown: string },
    llm: LLMClient | null,
  ): Promise<WechatArticleMeta> {
    let digest = parsed.markdown
      .replace(/^#.*$/gm, '')
      .replace(/---/g, '')
      .trim()
      .slice(0, 140);
    let tags: string[] = [];

    if (llm && parsed.markdown.length > 150) {
      try {
        const sumRes = await llm.chat(
          [
            {
              role: 'system',
              content:
                '用纯 JSON 输出（不要代码块）：{"digest":"3条极简要点，用换行和•开头，总共120字内","tags":["标签1","标签2"]}',
            },
            {
              role: 'user',
              content: `标题：${parsed.title}\n公众号：${parsed.account}\n正文节选：\n${parsed.markdown.slice(0, 3000)}`,
            },
          ],
          { temperature: 0.25, maxTokens: 280 },
        );
        const m = sumRes.content.match(/\{[\s\S]*\}/);
        if (m) {
          const j = JSON.parse(m[0]) as { digest?: string; tags?: string[] };
          if (typeof j.digest === 'string' && j.digest.trim()) digest = j.digest.trim();
          if (Array.isArray(j.tags)) tags = j.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4);
        }
      } catch {
        /* keep fallback digest */
      }
    }

    const existing = this.items.find(
      (x) => (parsed.url && x.url === parsed.url) || (parsed.title !== '微信公众号文章' && x.title === parsed.title),
    );
    const id = existing ? existing.id : `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const meta: WechatArticleMeta = {
      id,
      title: parsed.title,
      account: parsed.account,
      publishedAt: parsed.publishedAt,
      url: parsed.url,
      digest,
      tags,
      fetchedAt: new Date().toISOString(),
      syncedToLbm: existing?.syncedToLbm ?? false,
      charCount: parsed.markdown.length,
    };

    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.md`), parsed.markdown, 'utf8');
    this.items = [meta, ...this.items.filter((x) => x.id !== id)];
    await this.saveIndex();
    return meta;
  }
}
