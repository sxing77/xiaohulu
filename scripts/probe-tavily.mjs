/**
 * Tavily 连接测试 —— 验证 key 有效、延迟、结果质量、额度消耗特性。
 *
 * key 从 ~/.xiaohulu/.env 读取，不从命令行传（避免留在进程列表/历史里）。
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const envFile = path.join(os.homedir(), '.xiaohulu', '.env');

async function loadKey() {
  if (process.env.TAVILY_API_KEY) return process.env.TAVILY_API_KEY;
  try {
    const raw = await fs.readFile(envFile, 'utf8');
    const m = raw.match(/^\s*TAVILY_API_KEY\s*=\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  } catch { /* 文件不存在 */ }
  return null;
}

function mask(k) {
  if (!k) return '(无)';
  return k.slice(0, 10) + '…' + k.slice(-4) + `  长度=${k.length}`;
}

const key = await loadKey();
console.log('Tavily key: ' + mask(key));
if (!key) {
  console.log('✗ 未找到 key');
  process.exit(1);
}

async function tavily(query, opts = {}) {
  const t0 = Date.now();
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      query,
      max_results: opts.maxResults ?? 5,
      search_depth: opts.depth ?? 'basic',
      include_answer: opts.answer ?? false,
      include_raw_content: false,
    }),
    signal: AbortSignal.timeout(25000),
  });
  const ms = Date.now() - t0;
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${text.slice(0, 220)}`);
  return { json: JSON.parse(text), ms };
}

let failures = 0;
const latencies = [];

/* ── 1. 英文查询 ── */
console.log('\n=========== 1. 英文查询 ===========');
try {
  const { json, ms } = await tavily('DeepSeek V4 release');
  latencies.push(ms);
  const n = json.results?.length ?? 0;
  console.log(`✓ ${ms}ms   结果 ${n} 条   response_time=${json.response_time ?? '-'}`);
  (json.results ?? []).slice(0, 5).forEach((r, i) => {
    console.log(`  ${i + 1}. ${String(r.title).slice(0, 58)}   [score ${r.score != null ? Number(r.score).toFixed(2) : '-'}]`);
    console.log(`     ${String(r.url).slice(0, 76)}`);
    const c = String(r.content || '').replace(/\s+/g, ' ');
    if (c) console.log(`     ${c.slice(0, 96)}`);
  });
} catch (e) {
  console.log('✗ ' + e.message);
  failures++;
}

/* ── 2. 中文查询 ── */
console.log('\n=========== 2. 中文查询 ===========');
try {
  const { json, ms } = await tavily('杭州未来一周天气');
  latencies.push(ms);
  const n = json.results?.length ?? 0;
  console.log(`✓ ${ms}ms   结果 ${n} 条`);
  (json.results ?? []).slice(0, 4).forEach((r, i) => {
    console.log(`  ${i + 1}. ${String(r.title).slice(0, 58)}`);
    console.log(`     ${String(r.url).slice(0, 76)}`);
  });
} catch (e) {
  console.log('✗ ' + e.message);
  failures++;
}

/* ── 3. 延迟稳定性 ── */
console.log('\n=========== 3. 延迟采样（3 次） ===========');
for (let i = 0; i < 3; i++) {
  try {
    const { ms } = await tavily('latest AI news', { maxResults: 3 });
    latencies.push(ms);
    console.log(`  #${i + 1}  ${ms}ms`);
  } catch (e) {
    console.log(`  #${i + 1}  ✗ ${e.message}`);
    failures++;
  }
}

/* ── 4. include_answer ── */
console.log('\n=========== 4. 直答能力（include_answer） ===========');
try {
  const { json, ms } = await tavily('什么是 MCP 协议', { answer: true, maxResults: 3 });
  console.log(`✓ ${ms}ms`);
  console.log(`  answer 字段: ${json.answer ? '有' : '无'}`);
  if (json.answer) console.log(`  → ${String(json.answer).slice(0, 200)}`);
} catch (e) {
  console.log('✗ ' + e.message);
  failures++;
}

/* ── 5. advanced 深度 ── */
console.log('\n=========== 5. advanced 深度对比 ===========');
try {
  const { json, ms } = await tavily('DeepSeek V4 技术报告', { depth: 'advanced', maxResults: 3 });
  const n = json.results?.length ?? 0;
  const avgLen = n
    ? Math.round(json.results.reduce((a, r) => a + String(r.content || '').length, 0) / n)
    : 0;
  console.log(`✓ ${ms}ms   结果 ${n} 条   正文平均 ${avgLen} 字`);
  console.log('  注意：advanced 在 Tavily 计费里通常消耗 2 倍额度');
} catch (e) {
  console.log('✗ ' + e.message);
  failures++;
}

/* ── 汇总 ── */
console.log('\n═══════════════ 汇总 ═══════════════');
if (latencies.length) {
  const avg = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  console.log(`成功调用: ${latencies.length} 次`);
  console.log(`平均延迟: ${avg}ms   最快 ${Math.min(...latencies)}ms   最慢 ${Math.max(...latencies)}ms`);
}
console.log(`失败: ${failures} 次`);
console.log(failures === 0 && latencies.length >= 4 ? '\n✓ Tavily 连接正常，可以接入' : '\n⚠ 存在问题，需进一步排查');
process.exit(failures > 0 ? 1 : 0);
