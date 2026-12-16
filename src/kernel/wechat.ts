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
  fetchStatus?: 'ok' | 'failed';
  fetchError?: string;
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
        cur.url = normalizeWechatArticleUrl(urlMatch[1]!.trim());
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

/**
 * 从可能被污染的输入里提取出干净 URL。
 *
 * 实测踩到的问题：从灵动岛/工作台直接用自然语言问「抓取 https://mp.weixin.qq.com/s/xxx 这篇文章」时，
 * 模型会把后面那句中文一起塞进 url 参数，变成
 * `https://mp.weixin.qq.com/s/xxx，抓取文章`，抓取端因此 CRAWL_EMPTY_CONTENT。
 */
function sanitizeArticleUrl(input: string): string {
  let s = (input || '').trim();
  // 去掉包裹的引号/尖括号/中文引号
  s = s.replace(/^[<"'“”‘’「」【】]+/, '').replace(/[>"'“”‘’「」【】]+$/, '');
  // 只取第一个 http(s) 链接，遇到中文/空白/全角标点即视为 URL 结束
  const m = s.match(/https?:\/\/[^\s，。；、！？""''（）【】《》<>]+/i);
  if (m) {
    s = m[0];
  } else {
    // 没有完整链接时，至少把尾部的中文说明剪掉
    s = s.split(/[\s，。；、！？]/)[0] ?? s;
  }
  // 去掉 URL 尾部可能粘连的全角/半角标点
  s = s.replace(/[,.;:!?，。；：！？、）)】」》>'"]+$/, '');
  return s.trim();
}

/** 公众号链接里可以安全丢弃的跟踪参数（保留 __biz / mid / idx / sn）。 */
const MP_TRACKING_PARAMS = new Set([
  'chksm',
  'scene',
  'subscene',
  'poc_token',
  'srcid',
  'sharer_sharetime',
  'sharer_shareid',
  'sharer_shareinfo',
  'sharer_shareinfo_first',
  'clicktime',
  'enterid',
  'ascene',
  'devicetype',
  'version',
  'nettype',
  'abtest_cookie',
  'lang',
  'exportkey',
  'pass_ticket',
  'wx_header',
  'from',
  'isappinstalled',
  'key',
  'uin',
  'sessionid',
  'acctmode',
  'realreporttime',
  'countrycode',
]);

/**
 * 规范化公众号文章 URL：
 * 1. 去掉模型/用户粘在链接尾部的中英文标点与说明文字；
 * 2. `http://mp.weixin.qq.com` 统一升级为 `https://`；
 * 3. 去掉 `#rd` / `#wechat_redirect` 等 hash 片段；
 * 4. `/s/<id>` 短链去掉全部 query；`/s?__biz=...` 只保留 `__biz/mid/idx/sn`。
 */
function normalizeWechatArticleUrl(rawUrl: string): string {
  let s = sanitizeArticleUrl(rawUrl);
  if (!s) return '';
  s = s.replace(/#.*$/, '');

  try {
    const parsed = new URL(s);
    if (parsed.hostname.toLowerCase() === 'mp.weixin.qq.com') {
      parsed.protocol = 'https:';
      parsed.hash = '';
      if (/^\/s\/[^/]+/.test(parsed.pathname)) {
        parsed.search = '';
      } else if (parsed.pathname === '/s' || parsed.pathname === '/s/') {
        const kept = new URLSearchParams();
        for (const [key, value] of parsed.searchParams) {
          if (key === '__biz' || key === 'mid' || key === 'idx' || key === 'sn') {
            kept.append(key, value);
          }
        }
        const qs = kept.toString();
        parsed.search = qs ? `?${qs}` : '';
      } else {
        for (const key of [...parsed.searchParams.keys()]) {
          if (MP_TRACKING_PARAMS.has(key)) parsed.searchParams.delete(key);
        }
      }
      s = parsed.toString();
    }
  } catch {
    /* 保留 sanitize 后的字符串 */
  }

  s = s.replace(/#.*$/, '');
  s = s.replace(/[,.;:!?，。；：！？、）)】」》>'"]+$/, '');
  return s.trim();
}

/** 判断抓取结果是否其实是失败（dsh_fetch 失败时仍返回 200 文本，需要从内容识别）。 */
function detectFetchFailure(text: string): string | null {
  const t = (text || '').trim();
  if (!t) return '抓取返回为空';
  if (/CRAWL_EMPTY_CONTENT/i.test(t)) return '抓取端返回空正文（CRAWL_EMPTY_CONTENT）';
  if (/^engine:\s*\S+\s*\(cached\)\s*\n\s*Error fetching/i.test(t)) return '抓取失败：目标页面未取到内容';
  if (/Error fetching URL/i.test(t)) return '抓取失败：目标页面未取到内容';
  if (/CRAWL_FAILED|CRAWL_TIMEOUT|FETCH_FAILED/i.test(t)) return '抓取失败';
  // 正文过短且没有任何文章特征，视为无效
  const stripped = t.replace(/^engine:\s*\S+\s*\n+/i, '').trim();
  if (stripped.length < 60 && !/^#\s+\S/m.test(stripped)) return '抓取内容过短，疑似页面未正常返回';
  return null;
}

/**
 * 用 LLM 把 dsh_fetch 的裸输出重排成规范 Markdown。
 *
 * 为什么需要：dsh_fetch 返回的是 HTML→文本的裸转换，公众号的「编号 / 卡片标题 /
 * 小标题」都被拆成独立段落、丢掉了层级，直接渲染就是一串竖排碎片。
 * 而「自由问」链路之所以好看，是因为模型在总结时顺手重排了。
 * 这里把这一步固化，让公众号阅读页也得到同样的排版。
 *
 * 保守策略：只重新组织结构（标题/列表/加粗/引用），绝不增删原文信息。
 */
async function restructureMarkdownWithLLM(
  rawMarkdown: string,
  llm: LLMClient,
  meta: { title: string; account: string; publishedAt: string; url: string },
): Promise<string | null> {
  const body = rawMarkdown.trim();
  if (body.length < 120) return null;
  // 太长就跳过（避免超出上下文 / 耗时过久），保留原始排版
  if (body.length > 16000) return null;

  try {
    const res = await llm.chat(
      [
        {
          role: 'system',
          content: `你是公众号文章的 Markdown 排版工程师。任务：把抓取到的**裸文本**重排成规范、易读的 Markdown。

严格规则：
1. **绝不增删、改写原文任何信息**。不总结、不润色、不补充、不删减事实。只调整结构。
2. 保留全部正文段落，一字不改。
3. 允许并鼓励的结构化处理：
   - 文章主标题用 \`# \`
   - 章节标题用 \`## \`，子标题用 \`### \`
   - 并列要点 / 清单用 \`- \` 列表
   - 小标题与其正文之间**不要空行**，小标题本身用 \`**加粗**\` 独立成行（如 "**第一步｜按能力圈筛**" 紧跟正文）
   - 关键数字、结论用 \`**加粗**\` 适度强调（不要过度）
   - 引语用 \`> \`
   - 图片保留原 \`![](...)\` 语法不动
4. 删掉纯装饰性残留：孤立编号行（单独一行的 "01"）、单独一行的引号/符号、重复空行（连续空行压成一个）。
5. 文首统一加元信息块：
\`\`\`
# 标题

**公众号**：账号 ｜ **发布**：时间
**原文**：URL

---
\`\`\`
6. 只输出 Markdown 正文，不要任何解释、不要用代码块包裹整篇文章。`,
        },
        {
          role: 'user',
          content:
            `标题：${meta.title}\n公众号：${meta.account}\n发布时间：${meta.publishedAt}\n原文：${meta.url}\n\n` +
            `=== 待重排的裸文本 ===\n${body}`,
        },
      ],
      { temperature: 0.1, maxTokens: 8192 },
    );

    let out = (res.content || '').trim();
    if (!out) return null;
    // 剥掉可能被模型包上的整篇代码块围栏
    out = out.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/i, '').trim();
    // 质量闸：重排后长度不应比原文少太多（防模型顺手总结删内容）
    if (out.length < body.length * 0.6) return null;
    return out.length > 80 ? out : null;
  } catch {
    return null;
  }
}

/**
 * 规范化公众号正文 Markdown 的排版。
 *
 * 实测问题：dsh_fetch 把 HTML 转 Markdown 时按块级元素硬拆，公众号常见的
 * 「编号 + 卡片标题」排版会被拆成一堆独立短段落：
 *
 *   📌 本文看点
 *   (空行)
 *   01
 *   (空行)
 *   八大类 39 个方向
 *   (空行)
 *
 * 渲染出来就是竖着堆一串碎片，非常难看。这里做两件事：
 * 1. 把「孤立编号 / 极短标题行」合并回相邻行；
 * 2. 压缩连续空行，去掉行首多余空格。
 */
function normalizeWechatMarkdown(md: string): string {
  const raw = (md || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/!\[[^\]]*\]\(data:image\/svg\+xml[^)]*\)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n');
  const lines = raw.split('\n');
  const out: string[] = [];

  // 判断是否是结构性行（标题/列表/引用/表格/图片/代码围栏/分隔线），这些不合并
  const isStructural = (t: string): boolean =>
    /^#{1,6}\s/.test(t) ||
    /^[-*+]\s/.test(t) ||
    /^\d+[.)]\s/.test(t) ||
    /^>/.test(t) ||
    /^\|/.test(t) ||
    /^!\[/.test(t) ||
    /^```/.test(t) ||
    /^---+$/.test(t);

  // 纯编号行，如 "01" "02" / "01 CONTENT" / "①"
  const isBareNumber = (t: string): boolean => /^[0-9０-９]{1,2}$/.test(t) || /^[①-⑳]$/.test(t);

  for (let i = 0; i < lines.length; i++) {
    let t = lines[i]!.trim();
    if (!t) {
      // 连续空行只保留一个
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    // 统一公众号常见圆点/方块项目符号为标准 Markdown 列表
    t = t.replace(/^[•●▪▫◆◇]\s+/, '- ').replace(/^(#{1,6})([^\s#])/, '$1 $2');
    if (isStructural(t)) {
      out.push(t);
      continue;
    }
    // 孤立编号：丢弃（公众号排版里的装饰序号，如单独一行的 "01"）
    if (isBareNumber(t)) continue;

    // 纯标点/符号行（如单独一个 `"` `·` `—`）：公众号排版残留，丢弃
    if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(t) && t.length <= 4) continue;

    out.push(t);
  }

  // 压缩空行并去掉首尾空白
  const cleaned = out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  return cleaned;
}

function parseFetchedWechatMarkdown(rawText: string, fallbackUrl: string): {
  title: string;
  account: string;
  publishedAt: string;
  url: string;
  markdown: string;
} {
  // Strip leading `engine: wechat` / `engine: wechat (cached)` header line
  const cleaned = rawText.replace(/^engine:\s*[^\n]*\n+/i, '').trim();
  const titleMatch = cleaned.match(/^#\s+(.+)$/m);
  const accountMatch = cleaned.match(/公众号:\s*([^|\n]+)/);
  const pubMatch = cleaned.match(/发布时间:\s*([^|\n]+)/);
  const urlMatch = cleaned.match(/原文:\s*(\S+)/);

  return {
    title: titleMatch ? titleMatch[1]!.trim() : '微信公众号文章',
    account: accountMatch ? accountMatch[1]!.trim() : '未知公众号',
    publishedAt: pubMatch ? pubMatch[1]!.trim() : '',
    url: urlMatch ? normalizeWechatArticleUrl(urlMatch[1]!) : normalizeWechatArticleUrl(fallbackUrl),
    markdown: normalizeWechatMarkdown(cleaned),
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
    // 清洗并规范化：模型或用户可能把「，抓取文章」这类说明文字粘在 URL 后面，
    // 也可能带上 #rd / http:// / chksm 等冗余参数。
    const targetUrl = normalizeWechatArticleUrl(url);
    if (!/^https?:\/\/[^\s]+$/i.test(targetUrl)) {
      throw new Error('请输入完整的 http(s):// 文章链接（不要在后面附带说明文字）');
    }
    if (targetUrl !== (url || '').trim()) {
      // 记录一次清洗，便于排查
      // （不打断流程，正常继续抓取）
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

    // dsh_fetch 抓取失败时仍会以正常文本返回错误说明，必须主动识别，
    // 否则会把 "Error fetching URL... CRAWL_EMPTY_CONTENT" 当成文章存进阅读列表。
    const fetchErr = detectFetchFailure(res.text);
    if (fetchErr) {
      throw new Error(
        `${fetchErr}。请确认链接可正常打开（浏览器能访问即可），或稍等几分钟再试。` +
          `目标地址：${targetUrl}`,
      );
    }

    const parsed = parseFetchedWechatMarkdown(res.text, targetUrl);

    // LLM 结构化重排：把裸文本整理成规范 Markdown（与「自由问」的排版一致）。
    // 失败时不阻塞流程，继续用原始排版。
    if (llm && parsed.markdown.length > 120) {
      const restructured = await restructureMarkdownWithLLM(parsed.markdown, llm, {
        title: parsed.title,
        account: parsed.account,
        publishedAt: parsed.publishedAt,
        url: parsed.url,
      });
      if (restructured) {
        parsed.markdown = restructured;
      }
    }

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

    // Deduplicate by normalized URL or title if already fetched
    const normalizedUrl = normalizeWechatArticleUrl(parsed.url);
    const existing = this.items.find(
      (x) =>
        (normalizedUrl && normalizeWechatArticleUrl(x.url) === normalizedUrl) ||
        (parsed.title !== '微信公众号文章' && x.title === parsed.title),
    );
    const id = existing ? existing.id : `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const meta: WechatArticleMeta = {
      id,
      title: parsed.title,
      account: parsed.account,
      publishedAt: parsed.publishedAt,
      url: normalizedUrl || parsed.url,
      digest,
      tags,
      fetchedAt: new Date().toISOString(),
      syncedToLbm: existing?.syncedToLbm ?? false,
      charCount: parsed.markdown.length,
      fetchStatus: 'ok',
      fetchError: undefined,
    };

    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.md`), parsed.markdown, 'utf8');
    this.items = [meta, ...this.items.filter((x) => x.id !== id)];
    await this.saveIndex();
    return { ...meta, markdown: parsed.markdown };
  }

  /** 重新排版一篇已存在的文章（用于修复历史遗留的裸文本文章）。 */
  async reformat(id: string, llm: LLMClient | null): Promise<{ ok: boolean; changed: boolean; error?: string }> {
    if (!llm) return { ok: false, changed: false, error: '未配置 AI 模型' };
    const meta = this.items.find((x) => x.id === id);
    if (!meta) return { ok: false, changed: false, error: '文章不存在' };
    const mdPath = path.join(this.dir, `${id}.md`);
    let raw: string;
    try {
      raw = await fs.readFile(mdPath, 'utf8');
    } catch {
      return { ok: false, changed: false, error: '正文文件不存在' };
    }
    const restructured = await restructureMarkdownWithLLM(raw, llm, {
      title: meta.title,
      account: meta.account,
      publishedAt: meta.publishedAt,
      url: meta.url,
    });
    if (!restructured) return { ok: false, changed: false, error: '重排失败（内容过短或模型未返回有效结果）' };
    if (restructured === raw) return { ok: true, changed: false };
    await fs.writeFile(mdPath, restructured, 'utf8');
    meta.charCount = restructured.length;
    await this.saveIndex();
    return { ok: true, changed: true };
  }

  /**
   * Sync ONLY crisp metadata + 30s AI digest + tags + URL + local file pointer into LBM.
   * Full Markdown body stays safely on disk in `~/.xiaohulu/wechat-articles/<id>.md`
   * so LBM stays ultra-sharp and never gets diluted by 10k-word articles!
   */
  async syncToLbm(id: string): Promise<{ ok: boolean; output: string }> {
    const full = await this.get(id);
    if (!full) return { ok: false, output: '文章不存在' };
    if (full.fetchStatus === 'failed') {
      return { ok: false, output: '抓取失败的文章尚未取得正文，无法同步 LBM' };
    }
    const localFile = path.join(this.dir, `${id}.md`);
    const tagLine = full.tags.length > 0 ? `标签：${full.tags.map((t) => `#${t}`).join(' ')}\n` : '';
    const digest = (full.digest || '').trim().slice(0, 600);
    const payload =
      `[微信公众号摘要]\n` +
      `标题：${full.title}\n` +
      `公众号：${full.account}${full.publishedAt ? ` | 发布时间：${full.publishedAt}` : ''}\n` +
      tagLine +
      `核心摘要：\n${digest}\n` +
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
      const normalized = normalizeWechatArticleUrl(m);
      if (normalized) directUrls.add(normalized);
    }

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { capability?: string; data?: unknown };
      const payloadData = 'data' in obj ? obj.data : entry;
      const dataObj =
        payloadData && typeof payloadData === 'object'
          ? (payloadData as Record<string, unknown>)
          : null;
      const cap = String(obj.capability || dataObj?.tool || dataObj?.mcpServer || '');
      // dsh_fetch 的真实正文在 `raw` 字段里；之前直接 JSON.stringify(payloadData)
      // 会把换行转义成 `\n`，导致 parseFetchedWechatMarkdown 识别不到文章。
      const text = typeof payloadData === 'string'
        ? payloadData
        : typeof (payloadData as { text?: unknown })?.text === 'string'
          ? (payloadData as { text: string }).text
          : typeof (payloadData as { raw?: unknown })?.raw === 'string'
            ? (payloadData as { raw: string }).raw
            : JSON.stringify(payloadData ?? '');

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
          const normalized = normalizeWechatArticleUrl(m);
          if (normalized && directUrls.size < 3) directUrls.add(normalized);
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

    // Fetch up to 2 newly discovered direct mp.weixin.qq.com URLs into the WeChat Reader silently.
    // 抓取失败也要留下 `fetchStatus: 'failed'` 占位记录（绝不静默丢失，也绝不写入 LBM），
    // 方便用户在公众号阅读页看到失败原因并一键重试。
    for (const url of [...directUrls].slice(0, 2)) {
      if (this.items.some((x) => normalizeWechatArticleUrl(x.url) === url && x.fetchStatus !== 'failed')) continue;
      try {
        const art = await this.fetchAndSave(mcpBridge, url, llm);
        captured.push(art);
      } catch (err) {
        const saved = await this.saveFailedArticle(url, (err as Error)?.message || '抓取失败');
        captured.push(saved);
      }
    }

    return captured;
  }

  private async saveFailedArticle(url: string, error: string): Promise<WechatArticleMeta> {
    const normalized = normalizeWechatArticleUrl(url) || (url || '').trim();
    const existing = this.items.find((x) => normalizeWechatArticleUrl(x.url) === normalized);
    if (existing && existing.fetchStatus !== 'failed') {
      return existing;
    }
    const title = normalized || '未命名公众号文章';
    const digest = `⚠ 自动抓取失败：${error}`;
    const markdown =
      `# ${title}\n\n> ⚠ 自动抓取失败：${error}\n\n` +
      `原文：${normalized}\n\n可点击右上角「重新抓取」再试一次。`;
    const id = existing ? existing.id : `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const meta: WechatArticleMeta = {
      id,
      title,
      account: '待抓取',
      publishedAt: '',
      url: normalized,
      digest,
      tags: [],
      fetchedAt: new Date().toISOString(),
      syncedToLbm: existing?.syncedToLbm ?? false,
      charCount: markdown.length,
      fetchStatus: 'failed',
      fetchError: error,
    };

    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.md`), markdown, 'utf8');
    this.items = [meta, ...this.items.filter((x) => x.id !== id)];
    await this.saveIndex();
    return meta;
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

    const articleUrl = normalizeWechatArticleUrl(parsed.url);
    const existing = this.items.find(
      (x) =>
        (articleUrl && normalizeWechatArticleUrl(x.url) === articleUrl) ||
        (parsed.title !== '微信公众号文章' && x.title === parsed.title),
    );
    const id = existing ? existing.id : `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const meta: WechatArticleMeta = {
      id,
      title: parsed.title,
      account: parsed.account,
      publishedAt: parsed.publishedAt,
      url: articleUrl,
      digest,
      tags,
      fetchedAt: new Date().toISOString(),
      syncedToLbm: existing?.syncedToLbm ?? false,
      charCount: parsed.markdown.length,
      fetchStatus: 'ok',
      fetchError: undefined,
    };

    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.md`), parsed.markdown, 'utf8');
    this.items = [meta, ...this.items.filter((x) => x.id !== id)];
    await this.saveIndex();
    return meta;
  }
}
