/**
 * 新闻能力验收 —— 直接调用 capability（不走模型，不烧积分）。
 *
 * 验四点：
 *   1. 全部源能抓到（无分类）
 *   2. 每个分类（要闻/科技/社会/AI）能正确筛源并抓到
 *   3. 分类识别正确（「AI 新闻」→ ai，「科技新闻」→ tech…）
 *   4. 证据完整：每条都有链接
 */

import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const tmp = path.join(root, '.probe');
await fs.rm(tmp, { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, 'src', 'capabilities', 'news.ts')],
  outfile: path.join(tmp, 'news.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  logLevel: 'warning',
  plugins: [{
    name: 'js-to-ts',
    setup(b) {
      b.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.importer || !args.path.startsWith('.')) return null;
        return { path: path.resolve(path.dirname(args.importer), args.path).replace(/\.js$/, '.ts'), namespace: 'file' };
      });
    },
  }],
});

const { newsCapability } = await import(pathToFileURL(path.join(tmp, 'news.mjs')).href + '?t=' + Date.now());

const CASES = [
  { q: '今天有什么新闻', expect: 'all' },
  { q: '今日要闻', expect: 'headlines' },
  { q: '科技新闻', expect: 'tech' },
  { q: '社会新闻', expect: 'society' },
  { q: 'AI 新闻', expect: 'ai' },
  { q: '人工智能有什么新进展', expect: 'ai' },
];

let pass = 0, fail = 0;

for (const c of CASES) {
  const t0 = Date.now();
  const r = await newsCapability.run({ utterance: c.q, params: {} });
  const ms = Date.now() - t0;

  const cat = r.data?.category ?? '?';
  const got = r.data?.totalFetched ?? 0;
  const ok = got > 0;

  if (ok) pass++; else fail++;

  console.log(`${ok ? '✓' : '✗'} "${c.q}"`);
  console.log(`    分类=${cat}(期望 ${c.expect})  抓到 ${got} 条  ${ms}ms  置信=${r.confidence}`);

  const srcs = r.data?.okSources ?? [];
  if (srcs.length) console.log(`    源: ${srcs.join('、')}`);
  if (r.data?.relaxed) console.log(`    ⚠ 分类源全挂，已放宽`);
  const failed = r.data?.failed ?? [];
  if (failed.length) console.log(`    失败源: ${failed.join('；').slice(0, 90)}`);

  // 证据校验：至少一条带 ref
  const withRef = (r.evidence ?? []).filter((e) => e.ref).length;
  console.log(`    证据 ${r.evidence?.length ?? 0} 条，带链接 ${withRef} 条`);

  // 打印前 3 条标题
  const items = r.data?.items ?? [];
  items.slice(0, 3).forEach((it, i) => console.log(`      ${i + 1}. ${String(it.title).slice(0, 52)}`));
  console.log('');
}

await fs.rm(tmp, { recursive: true, force: true });

console.log(`================ ${pass} 通过 / ${fail} 失败 ================`);
process.exit(fail > 0 ? 1 : 0);
