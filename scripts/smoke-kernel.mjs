/**
 * 内核冒烟测试 —— 不开 Electron 窗口，直接验证路由、能力、证据层。
 *
 * 这个脚本的价值：把「智能部分」和「界面部分」解耦验证。
 * 界面出问题不会掩盖逻辑问题，反之亦然。
 *
 * 运行：node scripts/smoke-kernel.mjs
 */

import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { promises as fs } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 把内核单独打成临时 ESM，便于直接 import 测试
const tmp = path.join(root, '.smoke');
await fs.rm(tmp, { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, 'src', 'kernel', 'index.ts')],
  outfile: path.join(tmp, 'kernel.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  logLevel: 'warning',
  plugins: [
    {
      name: 'js-to-ts',
      setup(b) {
        b.onResolve({ filter: /\.js$/ }, (args) => {
          if (!args.importer || !args.path.startsWith('.')) return null;
          const abs = path.resolve(path.dirname(args.importer), args.path);
          return { path: abs.replace(/\.js$/, '.ts'), namespace: 'file' };
        });
      },
    },
  ],
});

// Windows 上动态 import 必须用 file:// URL，不能用裸盘符路径
const { pathToFileURL } = await import('node:url');
const kernelUrl = pathToFileURL(path.join(tmp, 'kernel.mjs')).href + '?t=' + Date.now();
const { Kernel } = await import(kernelUrl);

// 用独立数据目录，避免污染真实记忆
const homeDir = path.join(tmp, 'home');
const kernel = new Kernel({ homeDir, llm: null, env: {} });
await kernel.init();

const cases = [
  '现在几点了',
  '今天星期几',
  '杭州天气怎么样',
  '你会什么',
  '记住：我住在杭州，习惯用 PowerShell',
  '记住：不要用 bash，我在 Windows 上',
  '你记得什么',
  '今天有什么新闻',
  'asdfghjkl 完全无关的内容',
];

const results = [];

for (const c of cases) {
  const t0 = Date.now();
  let r;
  try {
    r = await kernel.handle(c);
  } catch (err) {
    results.push({ input: c, error: err.message });
    continue;
  }
  results.push({
    input: c,
    route: r.route,
    cap: r.capabilityId,
    ms: Date.now() - t0,
    conf: r.result.confidence,
    evidenceCount: r.result.evidence?.length ?? 0,
    grades: [...new Set((r.result.evidence ?? []).map((e) => e.grade))],
    hasLimits: !!(r.result.limits && (
      (r.result.limits.gaps?.length) ||
      (r.result.limits.caveats?.length) ||
      r.result.limits.freshness
    )),
    answerHead: String(r.result.answer).split('\n')[0].slice(0, 62),
    notes: r.notes,
  });
}

console.log('\n================ 内核冒烟测试 ================\n');

let pass = 0;
let fail = 0;

for (const r of results) {
  if (r.error) {
    console.log(`✗ "${r.input}"\n    异常: ${r.error}\n`);
    fail++;
    continue;
  }
  const ok = r.evidenceCount > 0;
  if (ok) pass++; else fail++;

  const routeTag = r.route === 'fast' ? '快' : r.route === 'kernel' ? '理解' : '未命中';
  console.log(`${ok ? '✓' : '✗'} "${r.input}"`);
  console.log(`    路径=${routeTag}  能力=${r.cap ?? '-'}  耗时=${r.ms}ms  置信=${r.conf}`);
  console.log(`    证据=${r.evidenceCount}条 [${r.grades.join(',')}]  有局限=${r.hasLimits ? '是' : '否'}`);
  console.log(`    回答: ${r.answerHead}`);
  if (r.notes && r.notes.length) {
    console.log(`    路由注记: ${r.notes.join(' | ')}`);
  }
  console.log('');
}

// 记忆持久化验证：重新加载实例，确认记住了
const k2 = new Kernel({ homeDir, llm: null, env: {} });
await k2.init();
const remembered = k2.memory.all();
console.log('================ 记忆持久化 ================');
console.log(`磁盘上共 ${remembered.length} 条：`);
for (const m of remembered) {
  console.log(`  [${m.track}] ${m.text}`);
}

// 证据契约校验：确认没有「无证据却高置信」的漏网之鱼
console.log('\n================ 证据契约审计 ================');
let violations = 0;
for (const r of results) {
  if (r.error) continue;
  if (r.evidenceCount === 0 && r.conf >= 0.6) {
    console.log(`✗ 违规："${r.input}" 无证据但置信度 ${r.conf}`);
    violations++;
  }
}
console.log(violations === 0
  ? '✓ 没有「无证据却高置信」的结论'
  : `✗ 发现 ${violations} 处违规`);

console.log(`\n结论: ${pass} 通过 / ${fail} 失败 / ${violations} 契约违规`);

await fs.rm(tmp, { recursive: true, force: true });
process.exit(fail > 0 || violations > 0 ? 1 : 0);
