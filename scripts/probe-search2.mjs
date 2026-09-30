/**
 * 深挖搜索源 —— 区分「网络不通」和「我调用方式不对」。
 *
 * 上一轮很多源 fetch failed。需要判断：
 *   · 是域名解析不了（网络层）
 *   · 还是请求方式不对（参数/头/方法）
 * 这两者的修法完全不同。
 */

const QUERY = 'DeepSeek V4';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

async function diag(label, url, opts = {}) {
  const t0 = Date.now();
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), opts.timeout ?? 10000);
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      signal: c.signal,
      headers: { 'User-Agent': UA, ...(opts.headers || {}) },
      body: opts.body,
    });
    const txt = await res.text();
    console.log(`${label.padEnd(30)} HTTP ${res.status}  ${String(txt.length).padStart(7)}B  ${Date.now() - t0}ms`);
    if (opts.show) console.log('    ' + txt.slice(0, 300).replace(/\s+/g, ' '));
    return txt;
  } catch (e) {
    const cause = e.cause ? ` (cause: ${e.cause.code || e.cause.message})` : '';
    console.log(`${label.padEnd(30)} FAIL  ${e.name === 'AbortError' ? 'timeout' : e.message}${cause}  ${Date.now() - t0}ms`);
    return null;
  } finally {
    clearTimeout(t);
  }
}

console.log('=========== 连通性诊断 ===========\n');

// 1. 基础连通
console.log('--- 基础网络 ---');
await diag('bing.com', 'https://www.bing.com/search?q=test');
await diag('duckduckgo.com', 'https://duckduckgo.com/');
await diag('html.duckduckgo.com', 'https://html.duckduckgo.com/html/?q=test');
await diag('lite.duckduckgo.com', 'https://lite.duckduckgo.com/lite/?q=test');
await diag('zh.wikipedia.org', 'https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=test&format=json');

// 2. 国内可访问的
console.log('\n--- 国内可访问 ---');
await diag('baidu.com', 'https://www.baidu.com/s?wd=test');
await diag('so.com (360)', 'https://www.so.com/s?q=test');
await diag('sogou.com', 'https://www.sogou.com/web?query=test');
await diag('bilibili 搜索API', 'https://api.bilibili.com/x/web-interface/search/all/v2?keyword=test');
await diag('知乎搜索', 'https://www.zhihu.com/api/v4/search_v3?t=general&q=test');

// 3. 免 key 的 API
console.log('\n--- 免 key API ---');
await diag('HN Algolia', 'https://hn.algolia.com/api/v1/search?query=test&hitsPerPage=3');
await diag('Wikipedia(EN)', 'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=test&format=json');
await diag('DuckDuckGo IA API', 'https://api.duckduckgo.com/?q=test&format=json');
await diag('Exa MCP', 'https://mcp.exa.ai/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  show: true,
});
await diag('SearXNG 公共实例', 'https://searx.be/search?q=test&format=json');
await diag('Startpage', 'https://www.startpage.com/sp/search?query=test');
await diag('Mojeek', 'https://www.mojeek.com/search?q=test');
await diag('Marginalia', 'https://search.marginalia.nu/search?query=test');

// 4. Bing 结果质量细看
console.log('\n--- Bing 结果解析质量 ---');
const bingHtml = await diag('bing (中文查询)', 'https://www.bing.com/search?q=' + encodeURIComponent('杭州天气') + '&setlang=zh-CN&mkt=zh-CN');
if (bingHtml) {
  const hits = [...bingHtml.matchAll(/<h2[^>]*>\s*<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  console.log(`    解析到 ${hits.length} 条`);
  hits.slice(0, 5).forEach((m, i) => {
    const title = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    console.log(`      ${i + 1}. ${title.slice(0, 55)}`);
    console.log(`         ${m[1].slice(0, 70)}`);
  });
}
