/**
 * 网页搜索 —— 按实测可靠性排序的多源检索。
 *
 * 关键教训：之前 15 秒才返回，不是搜索本身慢，
 * 而是把一个「100% 不通」的源（DuckDuckGo）放在第一位，
 * 每次都先死等它超时，再回退到 Bing。
 *
 * 实测数据（本机网络，3 次取样）：
 *   Bing HTML        3/3   493ms   ← 主源
 *   HN Algolia       3/3   843ms   ← 技术类补充
 *   Exa keyless MCP  2/3  1082ms   ← 能拿正文
 *   百度             3/3  1236ms   ← 中文补充
 *   Mojeek           3/3  1272ms   ← 独立索引
 *   DuckDuckGo       0/3  超时     ← 本网络完全不通，禁用
 *   Wikipedia        0/3  ECONNRESET
 *   SearXNG/Startpage/Brave  0/3 超时
 *
 * 所以策略是：短超时 + 按成功率排序 + 记住哪些源坏了。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { fetchText, fetchJson } from '../kernel/http.js';
import { getSecret } from '../kernel/secrets.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export interface SearchHit {
  title: string;
  url: string;
  snippet?: string;
  /** Tavily 等 API 源会返回相关性评分 */
  score?: number;
}

/* ============================================================
   源健康度记忆
   坏掉的源不该每次都重试 —— 那是在浪费用户的等待时间。
   ============================================================ */
const health = new Map<string, { fails: number; lastFail: number }>();
const FAIL_COOLDOWN_MS = 5 * 60 * 1000; // 连续失败后冷却 5 分钟

function isHealthy(name: string): boolean {
  const h = health.get(name);
  if (!h) return true;
  if (h.fails >= 2 && Date.now() - h.lastFail < FAIL_COOLDOWN_MS) return false;
  return true;
}

function markFail(name: string): void {
  const h = health.get(name) ?? { fails: 0, lastFail: 0 };
  h.fails += 1;
  h.lastFail = Date.now();
  health.set(name, h);
}

function markOk(name: string): void {
  health.delete(name);
}

/* ============================================================
   各源实现
   ============================================================ */

/**
 * Tavily —— 有 key 时作为最高优先源。
 *
 * 实测（本机，各 3 次取样）：
 *   档位          平均耗时   结果数   正文均长
 *   fast          429ms     5        649 字    ← 最快，选它
 *   ultra-fast   1183ms     5       2036 字
 *   basic        1491ms     5       1015 字
 *   advanced     3382ms     5       1782 字（且计费翻倍）
 *
 * 额度：Researcher 计划 1000 次/月。用 /usage 端点可查。
 */
async function fromTavily(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const key = await getSecret('TAVILY_API_KEY');
  if (!key) throw new Error('未配置 TAVILY_API_KEY');

  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 8000);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        max_results: 6,
        // fast 档实测最快（429ms）
        search_depth: 'fast',
      }),
      signal: controller.signal,
    });

    const text = await res.text();
    if (res.status === 401) throw new Error('key 无效');
    if (res.status === 429) throw new Error('额度用尽');
    if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 100)}`);

    const json = JSON.parse(text) as any;
    const results = json?.results;
    if (!Array.isArray(results) || results.length === 0) throw new Error('无结果');

    return results.map((r: any): SearchHit => ({
      title: String(r.title ?? '(无标题)'),
      url: String(r.url ?? ''),
      snippet: r.content ? String(r.content).replace(/\s+/g, ' ').slice(0, 220) : undefined,
      score: typeof r.score === 'number' ? r.score : undefined,
    }));
  } finally {
    clearTimeout(t);
  }
}

/** Bing —— 实测最快最稳的免密钥源。 */
async function fromBing(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-CN&mkt=zh-CN`;
  const html = await fetchText(url, { timeoutMs: 6000, retries: 1, headers: { 'User-Agent': UA } }, signal);

  const hits: SearchHit[] = [];
  const re = /<h2[^>]*>\s*<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && hits.length < 10) {
    const u = decodeEntities(m[1]!);
    const t = stripTags(m[2]!);
    if (t && u && !u.includes('bing.com') && !u.includes('microsoft.com/bing')) {
      hits.push({ title: t, url: u });
    }
  }

  // 抓取摘要：Bing 的 <p> 段落跟在结果块里
  const snips = [...html.matchAll(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/gi)];
  snips.slice(0, hits.length).forEach((s, i) => {
    const txt = stripTags(s[1]!);
    if (txt && hits[i] && !hits[i]!.snippet) hits[i]!.snippet = txt.slice(0, 160);
  });

  if (hits.length === 0) throw new Error('解析不出结果');
  return hits;
}

/** Exa 免密钥 MCP —— 返回正文片段，信息量最大。 */
async function fromExa(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 8000);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const res = await fetch('https://mcp.exa.ai/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'web_search_exa', arguments: { query, numResults: 5 } },
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.text();

    // SSE 格式：event: message \n data: {...}
    const dataLines = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim());
    if (dataLines.length === 0) throw new Error('无 SSE 数据');

    const payload = JSON.parse(dataLines.join(''));
    const content = payload?.result?.content;
    if (!Array.isArray(content)) throw new Error('结果结构异常');

    const text = content.map((c: any) => c.text ?? '').join('\n');
    const hits: SearchHit[] = [];

    // Exa 返回的是 "Title: xxx\nURL: xxx\nText: xxx" 形式
    const blocks = text.split(/\n(?=Title:)/);
    for (const b of blocks) {
      const title = b.match(/Title:\s*(.+)/)?.[1]?.trim();
      const url = b.match(/URL:\s*(\S+)/)?.[1]?.trim();
      const body = b.match(/Text:\s*([\s\S]+)/)?.[1]?.trim();
      if (title && url) {
        hits.push({ title, url, snippet: body ? body.slice(0, 200) : undefined });
      }
    }

    if (hits.length === 0) throw new Error('解析不出结果');
    return hits.slice(0, 6);
  } finally {
    clearTimeout(t);
  }
}

/** 百度 —— 中文场景补充。 */
async function fromBaidu(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`;
  const html = await fetchText(url, { timeoutMs: 6000, retries: 1, headers: { 'User-Agent': UA } }, signal);

  const hits: SearchHit[] = [];
  // 百度结果标题在 <h3 class="t"> 或 <h3 class="c-title">
  const re = /<h3[^>]*class="[^"]*(?:t|c-title|t-title)[^"]*"[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && hits.length < 10) {
    const t = stripTags(m[2]!);
    const u = m[1]!;
    if (t) hits.push({ title: t, url: u });
  }
  if (hits.length === 0) throw new Error('解析不出结果（可能被反爬）');
  return hits;
}

/** HN Algolia —— 技术类内容质量高。 */
async function fromHN(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=6`;
  const json = await fetchJson<any>(url, { timeoutMs: 6000, retries: 0 }, signal);
  const hits = (json?.hits ?? [])
    .filter((h: any) => h.title || h.story_title)
    .map((h: any): SearchHit => ({
      title: String(h.title ?? h.story_title),
      url: String(h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`),
      snippet: `${h.points ?? 0} 分 · ${h.num_comments ?? 0} 评论（Hacker News）`,
    }));
  if (hits.length === 0) throw new Error('无结果');
  return hits;
}

/** Mojeek —— 独立索引，不依赖主流引擎。 */
async function fromMojeek(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`;
  const html = await fetchText(url, { timeoutMs: 7000, retries: 0, headers: { 'User-Agent': UA } }, signal);

  const hits: SearchHit[] = [];
  const re = /<a[^>]+class="[^"]*title[^"]*"[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && hits.length < 8) {
    const t = stripTags(m[2]!);
    if (t) hits.push({ title: t, url: decodeEntities(m[1]!) });
  }
  if (hits.length === 0) {
    // 退而求其次：任意结果链接
    const re2 = /<h2>\s*<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = re2.exec(html)) !== null && hits.length < 8) {
      const t = stripTags(m[2]!);
      if (t) hits.push({ title: t, url: decodeEntities(m[1]!) });
    }
  }
  if (hits.length === 0) throw new Error('解析不出结果');
  return hits;
}

/* ============================================================
   源清单 —— 顺序就是实测可靠性顺序
   Tavily 有 key 时排第一（429ms 且带相关性评分与正文）
   ============================================================ */
const SOURCES: Array<{ name: string; run: (q: string, s?: AbortSignal) => Promise<SearchHit[]> }> = [
  { name: 'Tavily', run: fromTavily },
  { name: 'Bing', run: fromBing },
  { name: 'Exa', run: fromExa },
  { name: '百度', run: fromBaidu },
  { name: 'Hacker News', run: fromHN },
  { name: 'Mojeek', run: fromMojeek },
];

function extractQuery(utterance: string, params: Record<string, unknown>): string {
  if (typeof params.query === 'string' && params.query.trim()) return params.query.trim();
  return utterance
    .replace(/帮我|搜一下|搜索|查一下|查下|搜下|搜|网上|网页|请问|看看/g, ' ')
    .replace(/[?？。，,、!！]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const webSearchCapability: Capability = {
  id: 'web-search',
  name: '网页搜索',
  description: '在多个搜索引擎上检索信息，返回真实来源链接与正文摘要',
  routing: {
    examples: ['搜一下', '搜索', '查一下', '网上查', '帮我找', '什么是', '是谁', '怎么回事'],
    fastPath: false,
    priority: 3,
  },
  params: [{ name: 'query', description: '搜索关键词', required: true }],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const query = extractQuery(inv.utterance, inv.params);
    if (!query) {
      return {
        answer: '你想搜什么？直接说关键词就行。',
        evidence: [{ grade: 'none', label: '未识别到搜索词' }],
        confidence: 0.3,
        limits: { gaps: ['缺少 query 参数'] },
      };
    }

    const t0 = Date.now();
    const attempts: Array<{ name: string; ok: boolean; ms: number; n?: number; error?: string }> = [];
    let best: { source: string; hits: SearchHit[] } | null = null;

    // 按可靠性顺序尝试，第一个成功即返回 —— 不等待其他源
    for (const src of SOURCES) {
      if (!isHealthy(src.name)) {
        attempts.push({ name: src.name, ok: false, ms: 0, error: '冷却中（近期连续失败）' });
        continue;
      }
      const s0 = Date.now();
      try {
        const hits = await src.run(query, inv.signal);
        const ms = Date.now() - s0;
        attempts.push({ name: src.name, ok: true, ms, n: hits.length });
        markOk(src.name);
        if (!best) best = { source: src.name, hits };
        // 拿到足够结果就不再问其他源 —— 速度优先
        if (hits.length >= 5) break;
      } catch (err) {
        const ms = Date.now() - s0;
        attempts.push({ name: src.name, ok: false, ms, error: (err as Error).message });
        markFail(src.name);
      }
      if (inv.signal?.aborted) break;
    }

    const totalMs = Date.now() - t0;

    if (!best) {
      const detail = attempts.map((a) => `${a.name}：${a.error}`).join('\n');
      return {
        answer:
          `搜索没成功 —— ${SOURCES.length} 个源都没取到结果。\n\n${detail}\n\n` +
          `我不会编造搜索结果给你。`,
        evidence: [{ grade: 'none', label: '所有搜索源均失败' }],
        confidence: 0.1,
        limits: { gaps: attempts.map((a) => `${a.name} ${a.error}`), caveats: ['未取得任何真实搜索结果'] },
      };
    }

    const top = best.hits.slice(0, 6);
    const lines = top.map((h, i) => {
      const score = typeof h.score === 'number' ? `  [相关度 ${h.score.toFixed(2)}]` : '';
      const snip = h.snippet ? `\n   ${h.snippet.slice(0, 140)}` : '';
      return `${i + 1}. ${h.title}${score}${snip}\n   ${h.url}`;
    });

    const okSources = attempts.filter((a) => a.ok).map((a) => `${a.name}(${a.ms}ms)`);
    const failedSources = attempts.filter((a) => !a.ok && a.error !== '冷却中（近期连续失败）');

    const evidence: Evidence[] = [
      {
        grade: 'aggregate',
        label: `来源：${best.source} · ${best.hits.length} 条`,
        count: best.hits.length,
      },
      ...top.slice(0, 4).map((h): Evidence => ({
        grade: 'direct',
        label: h.title.slice(0, 60) + (typeof h.score === 'number' ? `（${h.score.toFixed(2)}）` : ''),
        ref: h.url,
        quote: h.snippet ? h.snippet.slice(0, 160) : h.title,
      })),
    ];

    return {
      answer:
        `搜到 ${best.hits.length} 条「${query}」（via ${best.source}）：\n\n` +
        lines.join('\n') +
        (failedSources.length
          ? `\n\n（其他源未取到：${failedSources.map((a) => a.name).join('、')}）`
          : ''),
      data: { query, engine: best.source, hits: top, attempts, totalMs },
      evidence,
      confidence: best.hits.length >= 4 ? 0.82 : 0.68,
      limits: {
        gaps: failedSources.length
          ? failedSources.map((a) => `${a.name} 失败：${a.error}`)
          : undefined,
        freshness: `检索耗时 ${totalMs}ms，成功源 ${okSources.join('、') || '无'}`,
        caveats: [
          '结果为搜索引擎返回的标题与摘要，未逐条打开原文核实',
          '排名由搜索引擎决定，不代表权威性',
        ],
      },
    };
  },
};
