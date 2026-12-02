/**
 * 新闻能力 —— 多源聚合（RSS/Atom + Hacker News）。
 *
 * 证据纪律（这是本能力的核心）：
 * - 每条新闻都必须带真实链接与来源名，可点回原文。
 * - 如果所有源都失败，返回 grade=none + 低置信度，明说「没取到」，
 *   绝不编造「今日要闻」。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import { newsReportHtml } from '../kernel/report-html.js';
import { loadExtras } from '../kernel/extras.js';

interface Source {
  id: string;
  name: string;
  url: string;
  kind: 'rss' | 'hn' | 'toutiao' | 'tencent' | 'baidu-hot' | 'sina-fin' | 'thepaper' | 'newsnow';
  /** 所属分类：hot / finance / tech / ai / headlines */
  category: string;
}

const DEFAULT_SOURCES: Source[] = [
  // ── 全网热榜（实时热度） ──
  { id: 'toutiao',      name: '今日头条热榜', url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc', kind: 'toutiao', category: 'hot' },
  { id: 'tencent',      name: '腾讯新闻热榜', url: 'https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=15', kind: 'tencent', category: 'hot' },
  { id: 'baidu-hot',    name: '百度热搜',     url: 'https://top.baidu.com/api/board?platform=wise&tab=realtime', kind: 'baidu-hot', category: 'hot' },
  // ── 财经行情 ──
  { id: 'sina-fin',     name: '新浪财经',     url: 'https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&k=&num=12&page=1', kind: 'sina-fin', category: 'finance' },
  { id: 'cn-finance',   name: '中新网·财经',  url: 'https://www.chinanews.com.cn/rss/finance.xml', kind: 'rss', category: 'finance' },
  // ── 科技数码 ──
  { id: '36kr',         name: '36氪',         url: 'https://36kr.com/feed', kind: 'rss', category: 'tech' },
  { id: 'ifanr',        name: '爱范儿',       url: 'https://www.ifanr.com/feed', kind: 'rss', category: 'tech' },
  { id: 'ithome',       name: 'IT之家',       url: 'https://www.ithome.com/rss/', kind: 'rss', category: 'tech' },
  // ── AI 前沿 ──
  { id: 'qbitai',       name: '量子位',       url: 'https://www.qbitai.com/feed', kind: 'rss', category: 'ai' },
  { id: 'infoq',        name: 'InfoQ 中文',   url: 'https://www.infoq.cn/feed', kind: 'rss', category: 'ai' },
  { id: 'hn',           name: 'Hacker News',  url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10', kind: 'hn', category: 'ai' },
  // ── 深度要闻 ──
  { id: 'thepaper',     name: '澎湃新闻',     url: 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar', kind: 'thepaper', category: 'headlines' },
  { id: 'cn-headlines', name: '中新网·要闻',  url: 'https://www.chinanews.com.cn/rss/importnews.xml', kind: 'rss', category: 'headlines' },
];

/** 分类标签 → 中文名（用于界面与模型理解） */
const CATEGORY_LABEL: Record<string, string> = {
  hot: '全网热榜',
  finance: '财经',
  tech: '科技数码',
  ai: 'AI',
  headlines: '深度要闻',
};

const CATEGORY_KEYWORDS: Array<{ id: string; words: string[] }> = [
  { id: 'ai', words: ['ai', '人工智能', '大模型', 'gpt', 'llm', '机器学习', '智能体', 'agent', '算力'] },
  { id: 'finance', words: ['财经', '经济', '股市', '黄金', '金融', '宏观', '汇率', '基金', '投资'] },
  { id: 'tech', words: ['科技', '数码', 'it之家', '36氪', '爱范儿', '硬件', '手机', '互联网', '芯片'] },
  { id: 'hot', words: ['热榜', '热搜', '头条', '热点', '社会', '民生'] },
  { id: 'headlines', words: ['要闻', '深度', '澎湃', '国内'] },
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
  category?: string;
  hotValue?: string;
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
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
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
      category: src.category,
      hotValue: typeof h.points === 'number' ? `${h.points} 分` : undefined,
      publishedAt: h.created_at,
      summary: typeof h.points === 'number' ? `${h.points} 分 · ${h.num_comments ?? 0} 评论` : undefined,
    }));
  }

  if (src.kind === 'toutiao') {
    const json = (await res.json()) as any;
    return (json?.data ?? []).slice(0, 10).map((it: any, idx: number): NewsItem => {
      const hv = Number(it.HotValue);
      const hotText = Number.isFinite(hv) && hv > 0 ? `${Math.round(hv / 10000)}万热度` : `热榜 #${idx + 1}`;
      return {
        title: String(it.Title ?? '').trim(),
        link: String(it.Url ?? ''),
        source: src.name,
        category: src.category,
        hotValue: hotText,
        publishedAt: new Date().toISOString(),
        summary: it.LabelDesc ? String(it.LabelDesc) : hotText,
      };
    }).filter((x: NewsItem) => !!x.title);
  }

  if (src.kind === 'tencent') {
    const json = (await res.json()) as any;
    const raw = json?.idlist?.[0]?.newslist ?? [];
    return raw
      .filter((it: any) => it?.articletype !== '560' && it?.title)
      .slice(0, 10)
      .map((it: any, idx: number): NewsItem => ({
        title: String(it.title).trim(),
        link: String(it.url ?? it.surl ?? ''),
        source: src.name,
        category: src.category,
        hotValue: `热榜 #${idx + 1}`,
        publishedAt: it.time ? String(it.time) : undefined,
        summary: it.abstract ? stripTags(String(it.abstract)).slice(0, 100) : undefined,
      }));
  }

  if (src.kind === 'baidu-hot') {
    const json = (await res.json()) as any;
    const raw = json?.data?.cards?.[0]?.content?.[0]?.content ?? [];
    return raw
      .filter((it: any) => it?.word)
      .slice(0, 10)
      .map((it: any, idx: number): NewsItem => ({
        title: String(it.word).trim(),
        link: String(it.url ?? `https://www.baidu.com/s?wd=${encodeURIComponent(it.word)}`),
        source: src.name,
        category: src.category,
        hotValue: it.hotScore ? `${Math.round(Number(it.hotScore) / 10000)}万` : `热搜 #${idx + 1}`,
        publishedAt: new Date().toISOString(),
        summary: it.desc ? stripTags(String(it.desc)).slice(0, 100) : undefined,
      }));
  }

  if (src.kind === 'sina-fin') {
    const json = (await res.json()) as any;
    const raw = json?.result?.data ?? [];
    return raw
      .filter((it: any) => it?.title)
      .slice(0, 10)
      .map((it: any): NewsItem => ({
        title: String(it.title).trim(),
        link: String(it.url ?? it.wapurl ?? ''),
        source: src.name,
        category: src.category,
        publishedAt: it.ctime ? new Date(Number(it.ctime) * 1000).toISOString() : undefined,
        summary: it.intro ? stripTags(String(it.intro)).slice(0, 110) : undefined,
      }));
  }

  if (src.kind === 'thepaper') {
    const json = (await res.json()) as any;
    const raw = json?.data?.hotNews ?? [];
    return raw
      .filter((it: any) => it?.name || it?.title)
      .slice(0, 10)
      .map((it: any): NewsItem => ({
        title: String(it.name ?? it.title).trim(),
        link: it.contId ? `https://www.thepaper.cn/newsDetail_forward_${it.contId}` : String(it.link ?? ''),
        source: src.name,
        category: src.category,
        hotValue: it.praiseTimes ? `${it.praiseTimes} 赞` : undefined,
        publishedAt: it.pubTimeLong ? new Date(Number(it.pubTimeLong)).toISOString() : undefined,
        summary: it.nodeInfo?.name ? String(it.nodeInfo.name) : undefined,
      }));
  }

  if (src.kind === 'newsnow') {
    const json = (await res.json()) as any;
    const raw = Array.isArray(json?.items) ? json.items : Array.isArray(json?.data) ? json.data : [];
    return raw
      .filter((it: any) => it?.title)
      .slice(0, 10)
      .map((it: any, idx: number): NewsItem => ({
        title: String(it.title).trim(),
        link: String(it.url ?? it.mobileUrl ?? ''),
        source: src.name,
        category: src.category,
        hotValue: it.extra?.info ? String(it.extra.info) : `热榜 #${idx + 1}`,
        publishedAt: it.pubDate ? new Date(it.pubDate).toISOString() : undefined,
        summary: it.extra?.hover ? stripTags(String(it.extra.hover)).slice(0, 100) : undefined,
      }));
  }

  const xml = await res.text();
  return parseFeed(xml, src.name).map((it) => ({ ...it, category: src.category }));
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
    '聚合多源实时热榜、财经快讯、科技数码、AI 前沿与深度要闻并附原文链接。' +
    '支持分类：全网热榜(hot) / 财经(finance) / 科技数码(tech) / AI(ai) / 深度要闻(headlines)。' +
    '用户提到某分类时用 category 参数指定；没提就不传，返回全部分类聚合。',
  /** 抓 RSS / 公开 API —— 只往外拿，不提交任何本机内容 */
  permissions: CapabilityPermission.NetworkAccess,
  routing: {
    examples: [
      '新闻', '今天有什么新闻', '热榜', '热搜', '最近发生了什么',
      '科技新闻', 'AI 新闻', '财经新闻', '今日要闻',
    ],
    fastPath: false,
    priority: 5,
  },
  params: [
    {
      name: 'category',
      description: '新闻分类：hot/finance/tech/ai/headlines。用户没指定时留空',
      required: false,
    },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const wanted = detectCategory(inv.utterance, inv.params);
    const wantedLabel = wanted ? CATEGORY_LABEL[wanted] : null;

    // 若用户配置了 NewsNow 上游（~/.xiaohulu/extras.json），自动挂载财联社/华尔街见闻/知乎/微博热榜
    const extras = await loadExtras();
    const extraSources: Source[] = [];
    if (extras.newsnowBaseUrl) {
      const base = extras.newsnowBaseUrl.replace(/\/+$/, '');
      extraSources.push(
        { id: 'nn-wscn', name: '华尔街见闻(NewsNow)', url: `${base}/api/s?id=wallstreetcn-quick`, kind: 'newsnow', category: 'finance' },
        { id: 'nn-cls', name: '财联社电报(NewsNow)', url: `${base}/api/s?id=cls-telegraph`, kind: 'newsnow', category: 'finance' },
        { id: 'nn-zhihu', name: '知乎热榜(NewsNow)', url: `${base}/api/s?id=zhihu`, kind: 'newsnow', category: 'hot' },
        { id: 'nn-weibo', name: '微博热搜(NewsNow)', url: `${base}/api/s?id=weibo`, kind: 'newsnow', category: 'hot' },
        { id: 'nn-gh', name: 'GitHub Trending', url: `${base}/api/s?id=github-trending-today`, kind: 'newsnow', category: 'ai' },
      );
    }
    const allSources = [...extraSources, ...DEFAULT_SOURCES];

    // 按分类选源；没指定分类就用全部
    const picked = wanted
      ? allSources.filter((s) => s.category === wanted)
      : allSources;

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

    // 分组：供活卡片/工作台按分类 Tab 展示 + 生成可选详报
    const groupsMap = new Map<string, NewsItem[]>();
    for (const it of items) {
      const cat = it.category || itemCategory(usedSources, it.source);
      if (!groupsMap.has(cat)) groupsMap.set(cat, []);
      groupsMap.get(cat)!.push(it);
    }
    const groups = [...groupsMap.entries()].map(([cat, list]) => ({
      id: cat,
      label: CATEGORY_LABEL[cat] ?? '其他',
      items: list.slice(0, 12),
    }));

    // ── 详报：静默落盘返回路径，供用户在活卡片/工作台按需点击「查看详报」 ──
    let reportPath: string | undefined;
    if (inv.host) {
      try {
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
        if (opened.ok && opened.path) {
          reportPath = opened.path;
        }
      } catch {
        // 详报失败 → 静默降级
      }
    }

    return {
      answer:
        `${head}，精选要点：\n\n` +
        lines.join('\n') +
        relaxNote,
      data: {
        kind: 'news',
        items: items.slice(0, 40),
        groups,
        totalFetched: items.length,
        okSources,
        failed,
        category: wanted ?? 'all',
        categoryLabel: wantedLabel ?? '综合',
        relaxed,
        reportPath,
      },
      evidence,
      confidence: failed.length === 0 ? 0.9 : 0.72,
      limits: {
        gaps: limitNotes,
        freshness: `抓取时刻 ${new Date().toLocaleTimeString('zh-CN')}`,
        caveats: ['新闻源为公开实时热榜与 RSS，点击标题可直达原文'],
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
