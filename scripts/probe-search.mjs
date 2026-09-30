/**
 * 搜索能力实测 —— 横向对比各免费源的「成功率 / 延迟 / 结果质量」。
 *
 * 目的：不要凭印象说"哪个好用"，直接测出来。
 * 每个源跑 3 次，记录成功次数与耗时。
 */

const QUERY = 'DeepSeek V4 release';
const ROUNDS = 3;
const TIMEOUT = 12000;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

async function timed(fn) {
  const t0 = Date.now();
  try {
    const value = await fn();
    return { ok: true, ms: Date.now() - t0, value };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.name === 'AbortError' ? 'timeout' : e.message };
  }
}

async function get(url, opts = {}) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), opts.timeout ?? TIMEOUT);
  try {
    const res = await fetch(url, {
      signal: c.signal,
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', ...(opts.headers || {}) },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return opts.json ? await res.json() : await res.text();
  } finally {
    clearTimeout(t);
  }
}

// ── 各源实现 ─────────────────────────────────────────────

const SOURCES = [
  {
    name: 'DDG HTML',
    kind: 'scrape',
    run: async () => {
      const html = await get('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(QUERY));
      const hits = [...html.matchAll(/class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"/gi)];
      if (!hits.length) throw new Error('0 结果');
      return hits.length + ' 条';
    },
  },
  {
    name: 'Bing HTML',
    kind: 'scrape',
    run: async () => {
      const html = await get('https://www.bing.com/search?q=' + encodeURIComponent(QUERY) + '&setlang=zh-CN');
      const hits = [...html.matchAll(/<h2[^>]*>\s*<a[^>]+href="(https?:\/\/[^"]+)"/gi)];
      if (!hits.length) throw new Error('0 结果');
      return hits.length + ' 条';
    },
  },
  {
    name: 'Wikipedia API',
    kind: 'api',
    run: async () => {
      const j = await get(
        'https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=' +
          encodeURIComponent(QUERY) + '&format=json&srlimit=5&origin=*',
        { json: true },
      );
      const n = j?.query?.search?.length ?? 0;
      if (!n) throw new Error('0 结果');
      return n + ' 条';
    },
  },
  {
    name: 'SearXNG (priv.au)',
    kind: 'meta',
    run: async () => {
      const j = await get('https://priv.au/search?q=' + encodeURIComponent(QUERY) + '&format=json', { json: true });
      const n = j?.results?.length ?? 0;
      if (!n) throw new Error('0 结果');
      return n + ' 条';
    },
  },
  {
    name: 'SearXNG (searx.be)',
    kind: 'meta',
    run: async () => {
      const j = await get('https://searx.be/search?q=' + encodeURIComponent(QUERY) + '&format=json', { json: true });
      const n = j?.results?.length ?? 0;
      if (!n) throw new Error('0 结果');
      return n + ' 条';
    },
  },
  {
    name: 'Exa (keyless MCP)',
    kind: 'api',
    run: async () => {
      const r = await fetch('https://mcp.exa.ai/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'web_search_exa', arguments: { query: QUERY, numResults: 5 } },
        }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const txt = await r.text();
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!txt.includes('title') && !txt.includes('url')) throw new Error('无结构化结果');
      return txt.length + 'B';
    },
  },
  {
    name: 'HN Algolia',
    kind: 'api',
    run: async () => {
      const j = await get(
        'https://hn.algolia.com/api/v1/search?query=' + encodeURIComponent(QUERY) + '&hitsPerPage=5',
        { json: true },
      );
      const n = j?.hits?.length ?? 0;
      if (!n) throw new Error('0 结果');
      return n + ' 条';
    },
  },
  {
    name: 'Brave (无 key)',
    kind: 'api',
    run: async () => {
      const j = await get('https://api.search.brave.com/res/v1/web/search?q=' + encodeURIComponent(QUERY), { json: true });
      const n = j?.web?.results?.length ?? 0;
      if (!n) throw new Error('0 结果');
      return n + ' 条';
    },
  },
];

// ── 执行 ─────────────────────────────────────────────────

console.log(`查询: "${QUERY}"   每源 ${ROUNDS} 次   超时 ${TIMEOUT}ms\n`);
console.log('源'.padEnd(22) + '类型'.padEnd(9) + '成功   平均耗时   最好   备注');
console.log('─'.repeat(88));

const summary = [];

for (const s of SOURCES) {
  const results = [];
  for (let i = 0; i < ROUNDS; i++) {
    results.push(await timed(s.run));
  }
  const okN = results.filter((r) => r.ok).length;
  const okTimes = results.filter((r) => r.ok).map((r) => r.ms);
  const avg = okTimes.length ? Math.round(okTimes.reduce((a, b) => a + b, 0) / okTimes.length) : null;
  const best = okTimes.length ? Math.min(...okTimes) : null;
  const note = results.find((r) => r.ok)?.value ?? results[0]?.error ?? '';

  summary.push({ name: s.name, okN, avg, best });

  console.log(
    s.name.padEnd(22) +
      s.kind.padEnd(9) +
      `${okN}/${ROUNDS}`.padEnd(7) +
      (avg !== null ? (avg + 'ms').padEnd(11) : '—'.padEnd(11)) +
      (best !== null ? (best + 'ms').padEnd(7) : '—'.padEnd(7)) +
      String(note).slice(0, 30),
  );
}

console.log('\n════════ 按「可用性 + 速度」排序 ════════');
summary
  .slice()
  .sort((a, b) => (b.okN - a.okN) || ((a.avg ?? 99999) - (b.avg ?? 99999)))
  .forEach((s, i) => {
    console.log(
      `${i + 1}. ${s.name.padEnd(22)} 成功 ${s.okN}/${ROUNDS}   平均 ${s.avg ?? '—'}ms`,
    );
  });
