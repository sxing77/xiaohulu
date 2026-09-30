/**
 * 新闻能力 —— 多源聚合（RSS/Atom + Hacker News）。
 *
 * 证据纪律（这是本能力的核心）：
 * - 每条新闻都必须带真实链接与来源名，可点回原文。
 * - 如果所有源都失败，返回 grade=none + 低置信度，明说「没取到」，
 *   绝不编造「今日要闻」。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { newsReportHtml } from '../main/report-html.js';

interface Source {
  id: string;
  name: string;
  url: string;
  kind: 'rss' | 'hn';
  /** 所属分类：headlines / tech / society / ai */
  category?: string;
}

/**
 * 默认源 —— 全部实测过可用性与延迟（本机网络，各测 1-2 次）。
 *
 * 挑选原则：
 *   · 国内官媒/门户优先（稳定、免 key、无墙）
 *   · 每个分类至少两个源，一个挂了另一个顶上
 *   · 不收录实测为 0 条或被墙的源（曾踩过：中新网 IT 频道是空壳、
 *     HuggingFace/Supabase 直连不通、cnBeta 证书异常）
 *
 * 实测数据：
 * | 源 | 分类 | 结果 | 延迟 |
 * |---|---|---|---|
 * | 中新网·要闻 | headlines | 30 条 | 163ms |
 * | 中新网·即时 | instant  | 30 条 | 26ms  |
 * | IT之家      | tech     | 60 条 | 135ms |
 * | Solidot     | tech     | 16 条 | 240ms |
 * | 中新网·社会 | society  | 30 条 | 88ms  |
 * | 中新网·财经 | finance  | 30 条 | 65ms  |
 * | 量子位      | ai       | 10 条 | 100ms |
 * | InfoQ 中文  | ai/tech  | 20 条 | 199ms |
 * | Hacker News | tech(国际)| 10 条 | —     |
 */
const DEFAULT_SOURCES: Source[] = [
  // ── 要闻 ──
  { id: 'cn-headlines', name: '中新网·要闻', url: 'https://www.chinanews.com.cn/rss/importnews.xml', kind: 'rss', category: 'headlines' },
  { id: 'cn-instant',   name: '中新网·即时', url: 'https://www.chinanews.com.cn/rss/scroll-news.xml', kind: 'rss', category: 'headlines' },
  // ── 科技 ──
  { id: 'ithome',       name: 'IT之家',      url: 'https://www.ithome.com/rss/', kind: 'rss', category: 'tech' },
  { id: 'solidot',      name: 'Solidot 奇客', url: 'https://www.solidot.org/index.rss', kind: 'rss', category: 'tech' },
  // ── 社会 ──
  { id: 'cn-society',   name: '中新网·社会', url: 'https://www.chinanews.com.cn/rss/society.xml', kind: 'rss', category: 'society' },
  { id: 'cn-finance',   name: '中新网·财经', url: 'https://www.chinanews.com.cn/rss/finance.xml', kind: 'rss', category: 'society' },
  // ── AI ──
  { id: 'qbitai',       name: '量子位',      url: 'https://www.qbitai.com/feed', kind: 'rss', category: 'ai' },
  { id: 'infoq',        name: 'InfoQ 中文',  url: 'https://www.infoq.cn/feed', kind: 'rss', category: 'ai' },
  // ── 国际技术 ──
  { id: 'hn', name: 'Hacker News 首页', url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10', kind: 'hn', category: 'tech' },
];

/** 分类标签 → 中文名（用于界面与模型理解） */
const CATEGORY_LABEL: Record<string, string> = {
  headlines: '要闻',
  tech: '科技',
  society: '社会',
  ai: 'AI',
};

/**
 * 分类关键词 → 分类 id，供「科技新闻」「AI 新闻」这类说法路由。
 *
 * ⚠ 踩过的坑：关键词里别放「新闻」这种泛词 —— 否则「今天有什么新闻」
 * 这种没指定分类的问法也会被归到某一类，反而少抓了源（实测被判成社会类，
 * 只抓 2 个源而不是全部 9 个）。这里只留**真正的分类限定词**。
 */
const CATEGORY_KEYWORDS: Array<{ id: string; words: string[] }> = [
  { id: 'ai', words: ['ai', '人工智能', '大模型', 'gpt', 'llm', '机器学习', '智能体', 'agent', '算力'] },
  { id: 'tech', words: ['科技', '数码', 'it之家', '硬件', '手机', '互联网', '编程', '开发', '芯片'] },
  { id: 'society', words: ['社会', '民生', '财经', '经济', '国内'] },
  { id: 'headlines', words: ['要闻', '头条', '热点'] },
];

/** 从话里识别用户想看哪个分类。没识别到返回 null（= 全部）。 */
function detectCategory(utterance: string, params: Record<string, unknown>): string | null {
  const fromParam = params.category;
  if (typeof fromParam === 'string' && CATEGORY_LABEL[fromParam]) return fromParam;
  const lower = utterance.toLowerCase();
  for (const { id, words } of CATEGORY_KEYWORDS) {
    if (words.some((w) => lower.includes(w))) return id;
  }
  return null;
}

interface NewsItem {
  title: string;
  link: string;
  source: string;
  publishedAt?: string;
  summary?: string;
  /** 同一新闻的其他报道源（多源转载时填充，去重时记录） */
  alsoOn?: string[];
}

/**
 * 标题归一化 —— 用于去重比对。
 * 去掉标点/空白/全角差异，只留中日韩文字、字母与数字。
 */
function normalizeTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[^\u4e00-\u9fa5a-z0-9]/g, '')
    .slice(0, 60);
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/**
 * 剥掉摘要里的 HTML。
 *
 * ⚠ 踩过的坑：原来只做「先剥标签、再解实体」一遍 ——
 * 但 RSS 里常见的是**实体转义的 HTML**（`&lt;p data-vmark="..."&gt;正文`）。
 * 第一遍剥标签时它还不是标签，剥不掉；等实体解码成 `<p>` 时已经收工了，
 * 结果界面上直接显示出裸标签（IT之家的摘要就这么中招）。
 *
 * 正确做法：解码 → 剥标签 → 再解码，循环到稳定（最多 3 轮）。
 * 最后再清掉残留的孤立尖括号片段。
 */
function stripTags(s: string): string {
  let out = s;
  for (let i = 0; i < 3; i++) {
    const next = decodeEntities(out.replace(/<[^>]*>/g, ' '));
    if (next === out) break;
    out = next;
  }
  return out
    // 残留的未闭合标签片段（如 `<span class="x"` 没有右尖括号）
    .replace(/<\/?[a-zA-Z][^>]{0,400}$/g, ' ')
    // 编码残留
    .replace(/&#\d{2,5};/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 轻量 RSS/Atom 解析 —— 只取 title/link/pubDate/description。 */
function parseFeed(xml: string, sourceName: string): NewsItem[] {
  const items: NewsItem[] = [];

  // RSS <item> 与 Atom <entry> 一起处理
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];

  for (const block of blocks.slice(0, 12)) {
    const title =
      block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    if (!title.trim()) continue;

    let link = '';
    const rssLink = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1];
    if (rssLink && rssLink.trim()) {
      link = rssLink.trim();
    } else {
      // Atom: <link href="..."/>
      link = block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ?? '';
    }

    const date =
      block.match(/<(pubDate|published|updated)[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? '';

    const desc =
      block.match(/<(description|summary|content)[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? '';

    items.push({
      title: stripTags(title),
      link: decodeEntities(link),
      source: sourceName,
      publishedAt: date.trim() || undefined,
      summary: desc ? stripTags(desc).slice(0, 120) : undefined,
    });
  }

  return items;
}

async function fetchSource(src: Source, signal?: AbortSignal): Promise<NewsItem[]> {
  const res = await fetch(src.url, {
    signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; XiaohuluAssistant/0.1)',
      Accept: 'application/rss+xml, application/atom+xml, application/json, text/xml, */*',
    },
  });
  if (!res.ok) throw new Error(`${src.name} HTTP ${res.status}`);

  if (src.kind === 'hn') {
    const json = (await res.json()) as any;
    return (json?.hits ?? []).slice(0, 10).map((h: any): NewsItem => ({
      title: String(h.title ?? h.story_title ?? '(无标题)'),
      link: String(h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`),
      source: src.name,
      publishedAt: h.created_at,
      summary: typeof h.points === 'number' ? `${h.points} 分 · ${h.num_comments ?? 0} 评论` : undefined,
    }));
  }

  const xml = await res.text();
  return parseFeed(xml, src.name);
}

/** 由来源名反查它属于哪个分类（用于详报分组）。 */
function itemCategory(sources: Source[], sourceName: string): string {
  const hit = sources.find((s) => s.name === sourceName);
  return hit?.category ?? 'other';
}

export const newsCapability: Capability = {
  id: 'news',
  name: '新闻',
  description:
    '聚合多个公开新闻源，按分类给出要闻并附原文链接。' +
    '支持分类：要闻(headlines) / 科技(tech) / 社会(society) / AI(ai)。' +
    '用户提到某分类时用 category 参数指定；没提就不传，返回综合要闻。',
  routing: {
    examples: [
      '新闻', '今天有什么新闻', '最近发生了什么', '有什么新鲜事',
      '科技新闻', 'AI 新闻', '人工智能新闻', '社会新闻', '今日要闻', '财经新闻',
    ],
    fastPath: false,
    priority: 5,
  },
  params: [
    {
      name: 'category',
      description: '新闻分类：headlines/tech/society/ai。用户没指定时留空',
      required: false,
    },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const wanted = detectCategory(inv.utterance, inv.params);
    const wantedLabel = wanted ? CATEGORY_LABEL[wanted] : null;

    // 按分类选源；没指定分类就用全部
    const picked = wanted
      ? DEFAULT_SOURCES.filter((s) => s.category === wanted)
      : DEFAULT_SOURCES;

    // 留出总预算，避免一个慢源拖死整次请求
    const controller = new AbortController();
    const budget = setTimeout(() => controller.abort(), 12_000);
    const signal = inv.signal
      ? anySignal([inv.signal, controller.signal])
      : controller.signal;

    let results = await Promise.allSettled(picked.map((s) => fetchSource(s, signal)));
    let usedSources = picked;

    // ⭐ 兜底：指定了分类但一个都没抓到 → 放宽到全部源再试一次。
    // 不能因为用户说了「AI 新闻」就空手而归 —— 那比给综合要闻更糟。
    let relaxed = false;
    if (wanted && results.every((r) => r.status === 'rejected' || r.value.length === 0)) {
      relaxed = true;
      usedSources = DEFAULT_SOURCES;
      const c2 = new AbortController();
      const b2 = setTimeout(() => c2.abort(), 12_000);
      results = await Promise.allSettled(usedSources.map((s) => fetchSource(s, c2.signal)));
      clearTimeout(b2);
    }
    clearTimeout(budget);

    const items: NewsItem[] = [];
    const failed: string[] = [];
    const okSources: string[] = [];

    results.forEach((r, i) => {
      const src = usedSources[i]!;
      if (r.status === 'fulfilled' && r.value.length > 0) {
        okSources.push(src.name);
        items.push(...r.value);
      } else {
        failed.push(
          r.status === 'rejected' ? `${src.name}（${(r.reason as Error).message}）` : `${src.name}（空）`,
        );
      }
    });

    if (items.length === 0) {
      return {
        answer:
          `没能取到新闻 —— ${usedSources.length} 个源全部失败。\n\n` +
          `失败明细：\n${failed.map((f) => `· ${f}`).join('\n')}\n\n` +
          `这通常是网络问题，或者这些源临时不可用。我不会替你编新闻，稍后再试吧。`,
        evidence: [{ grade: 'none', label: `全部 ${usedSources.length} 个源失败` }],
        confidence: 0.1,
        limits: {
          gaps: failed,
          caveats: ['未取得任何真实数据，本结果不含新闻内容'],
        },
      };
    }

    // 按时间排序（能解析出时间的优先靠前）
    items.sort((a, b) => {
      const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
      const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
      return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta);
    });

    // 去重：不同源常转载同一条新闻（中新网·要闻 与 即时 就大量重叠）。
    // 按标题归一化后比对 —— 不这么做，详报里会出现两条一模一样的新闻。
    const deduped: NewsItem[] = [];
    const seen = new Map<string, NewsItem>();
    for (const it of items) {
      const key = normalizeTitle(it.title);
      if (!key) continue;
      const prev = seen.get(key);
      if (prev) {
        // 已存在 → 记录为「多源报道」，保留先出现的那条（时间更近）
        prev.alsoOn = prev.alsoOn ?? [];
        if (it.source !== prev.source && !prev.alsoOn.includes(it.source)) {
          prev.alsoOn.push(it.source);
        }
        continue;
      }
      seen.set(key, it);
      deduped.push(it);
    }
    const dupCount = items.length - deduped.length;
    if (dupCount > 0) {
      // 用去重后的列表继续
      items.length = 0;
      items.push(...deduped);
    }

    const top = items.slice(0, 8);
    const lines = top.map((it, i) => {
      const src = it.summary ? `（${it.source} · ${it.summary}）` : `（${it.source}）`;
      return `${i + 1}. ${it.title}${src}`;
    });

    const evidence: Evidence[] = [
      {
        grade: 'aggregate',
        label: `成功源：${okSources.join('、')}`,
        count: items.length,
      },
      ...top.slice(0, 5).map((it): Evidence => ({
        grade: 'direct',
        label: `${it.source}：${it.title}`,
        ref: it.link,
        quote: it.title,
      })),
    ];

    const limitNotes: string[] = [];
    if (failed.length) limitNotes.push(`未取到的源：${failed.join('；')}`);

    // 标题前缀：说明这是什么分类
    const head = wantedLabel
      ? `【${wantedLabel}】聚合了 ${items.length} 条`
      : `为你聚合了 ${items.length} 条`;

    const relaxNote = relaxed
      ? `\n\n（${wantedLabel}类源这次都没取到，已放宽到全部源，下面是综合要闻）`
      : '';

    // ── 详报：按分类分组，浏览器里能放几十条 ──
    if (inv.host) {
      try {
        // 分组：按源所属分类归堆（无分类的源归入「其他」）
        const groupsMap = new Map<string, NewsItem[]>();
        for (const it of items) {
          const cat = itemCategory(usedSources, it.source);
          if (!groupsMap.has(cat)) groupsMap.set(cat, []);
          groupsMap.get(cat)!.push(it);
        }
        const groups = [...groupsMap.entries()]
          .map(([cat, list]) => ({
            label: CATEGORY_LABEL[cat] ?? '其他',
            // 每组最多 12 条，避免单组过长
            items: list.slice(0, 12),
          }));

        const html = newsReportHtml({
          groups,
          okSources,
          failed,
          category: wantedLabel ?? '综合',
          total: items.length,
          dupCount,
          relaxed,
        });
        const opened = await inv.host.openHtml(`新闻详情 · ${wantedLabel ?? '综合'}`, html);
        if (opened.ok) {
          return {
            answer:
              `为你聚合了 ${items.length} 条${
                wantedLabel ? `【${wantedLabel}】` : ''
              }，已按分类在浏览器打开详细报告（可直接点标题看原文）。\n\n` +
              `要点：\n${lines.slice(0, 5).join('\n')}` +
              relaxNote,
            data: {
              items: top, totalFetched: items.length, okSources, failed,
              category: wanted ?? 'all', categoryLabel: wantedLabel ?? '综合',
              relaxed, reportPath: opened.path,
            },
            evidence,
            confidence: failed.length === 0 ? 0.85 : 0.65,
            limits: {
              gaps: limitNotes,
              freshness: `抓取时刻 ${new Date().toLocaleTimeString('zh-CN')}`,
              caveats: ['新闻源为公开 RSS/API，排序与筛选未经人工编辑'],
            },
          };
        }
      } catch (e) {
        // 详报失败 → 静默降级为面板内文字输出
      }
    }

    return {
      answer:
        `${head}，以下是最近的 ${top.length} 条：\n\n` +
        lines.join('\n') +
        (failed.length ? `\n\n（${failed.length} 个源没取到，见下方局限）` : '') +
        relaxNote,
      data: {
        items: top,
        totalFetched: items.length,
        okSources,
        failed,
        category: wanted ?? 'all',
        categoryLabel: wantedLabel ?? '综合',
        relaxed,
      },
      evidence,
      confidence: failed.length === 0 ? 0.85 : 0.65,
      limits: {
        gaps: limitNotes,
        freshness: `抓取时刻 ${new Date().toLocaleTimeString('zh-CN')}`,
        caveats: ['新闻源为公开 RSS/API，排序与筛选未经人工编辑'],
      },
    };
  },
};

/** 合并多个 AbortSignal。 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      c.abort();
      break;
    }
    s.addEventListener('abort', () => c.abort(), { once: true });
  }
  return c.signal;
}
