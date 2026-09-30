/**
 * Tavily 额度与能力边界探测。
 * 免费 key 必须先搞清楚额度，否则用着用着就 429。
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const envFile = path.join(os.homedir(), '.xiaohulu', '.env');
const raw = await fs.readFile(envFile, 'utf8');
const key = raw.match(/^\s*TAVILY_API_KEY\s*=\s*(.+)$/m)[1].trim();

async function probe(label, url, opts = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
      body: opts.body,
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    console.log(`${label.padEnd(26)} HTTP ${res.status}  ${Date.now() - t0}ms`);
    if (text) console.log('   ' + text.slice(0, 400).replace(/\s+/g, ' '));
    return { status: res.status, text };
  } catch (e) {
    console.log(`${label.padEnd(26)} FAIL ${e.message}`);
    return { status: 0, text: '' };
  }
}

console.log('=========== 额度相关端点 ===========\n');
await probe('/usage (GET)', 'https://api.tavily.com/usage');
await probe('/search 空查询', 'https://api.tavily.com/search', {
  method: 'POST',
  body: JSON.stringify({ query: '' }),
});
await probe('错误 key 的行为', 'https://api.tavily.com/search', {
  method: 'POST',
  body: JSON.stringify({ query: 'test', max_results: 1 }),
  headers: { Authorization: 'Bearer tvly-dev-invalid-key-for-test-000000000000' },
});

console.log('\n=========== 参数边界 ===========\n');
const cases = [
  ['max_results=20 (上限?)', { query: 'test', max_results: 20 }],
  ['search_depth=advanced', { query: 'test', search_depth: 'advanced', max_results: 1 }],
  ['include_raw_content', { query: 'test', max_results: 1, include_raw_content: true }],
  ['topic=news', { query: 'AI', max_results: 2, topic: 'news' }],
  ['days 参数', { query: 'AI', max_results: 1, topic: 'news', days: 3 }],
  ['非法 depth', { query: 'test', max_results: 1, search_depth: 'bogus' }],
];

for (const [label, body] of cases) {
  const t0 = Date.now();
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    let note = '';
    try {
      const j = JSON.parse(text);
      if (res.ok) {
        const n = j.results?.length ?? 0;
        const first = j.results?.[0];
        note = `${n} 条` + (first ? `  正文${String(first.content||'').length}字` + (j.results[0].raw_content ? `  raw${String(j.results[0].raw_content).length}字` : '') : '');
        if (j.answer) note += `  answer有`;
      } else {
        note = (j.detail || j.error || text).slice(0, 120);
      }
    } catch { note = text.slice(0, 100); }
    console.log(`${label.padEnd(26)} HTTP ${res.status}  ${String(Date.now()-t0).padStart(5)}ms  ${note}`);
  } catch (e) {
    console.log(`${label.padEnd(26)} FAIL ${e.message}`);
  }
}
