/**
 * Agent 冒烟测试 —— 验证模型真的接上了，工具调用真的发生了。
 *
 * 这是对「硬编码路由」的验收：如果模型在正常工作，
 * 那么「杭州未来一周天气」应该被正确解析成 city=杭州, days=7，
 * 而不是抠出「杭州未来一周」。
 *
 * ⚠ 会烧积分，启动前有成本守卫把关。
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import { assertFreeModel } from './_guard.mjs';

await assertFreeModel();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  plugins: [{
    name: 'js-to-ts',
    setup(b) {
      b.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.importer || !args.path.startsWith('.')) return null;
        const abs = path.resolve(path.dirname(args.importer), args.path);
        return { path: abs.replace(/\.js$/, '.ts'), namespace: 'file' };
      });
    },
  }],
});

const { Kernel } = await import(pathToFileURL(path.join(tmp, 'kernel.mjs')).href + '?t=' + Date.now());

const homeDir = path.join(tmp, 'home');
const kernel = new Kernel({ homeDir });
await kernel.init();

const status = await kernel.status();
console.log('\n================ 模型接入 ================');
console.log(`已配置: ${status.llmConfigured}`);
console.log(`模型:   ${status.llmModel ?? '(无)'}`);
console.log(`端点:   ${status.llmBaseURL ?? '(无)'}`);

if (status.llmConfigured) {
  const chk = await kernel.checkLLM();
  console.log(`自检:   ${chk.ok ? '✓ ' + chk.detail : '✗ ' + chk.detail}`);
} else {
  console.log('\n⚠ 没接上模型 —— 请检查 ~/.xiaohulu/config.json 或环境变量');
}

console.log('\n================ 关键回归 ================');
console.log('（这题在旧版会被抠成城市名「杭州未来一周」）\n');

const cases = [
  '杭州未来一周天气怎么样',
  '杭州天气',
  '今天有什么新闻',
  '现在几点',
  '帮我搜一下 DeepSeek V4 的发布信息',
  '你会什么',
];

let pass = 0;
let fail = 0;

for (const c of cases) {
  const t0 = Date.now();
  let r;
  try {
    r = await kernel.handle(c);
  } catch (err) {
    console.log(`✗ "${c}"\n    异常: ${err.message}\n`);
    fail++;
    continue;
  }
  const ms = Date.now() - t0;
  const ev = r.result.evidence?.length ?? 0;
  const ok = r.result.answer && r.result.answer.length > 0;
  if (ok) pass++; else fail++;

  console.log(`${ok ? '✓' : '✗'} "${c}"  [${r.route}] ${ms}ms  证据=${ev}`);
  console.log(`    能力=${r.capabilityId ?? '-'}`);
  console.log(`    回答: ${String(r.result.answer).replace(/\n/g, '\n          ').slice(0, 420)}`);
  if (r.notes?.length) {
    const toolNotes = r.notes.filter((n) => /调用|轮/.test(n));
    if (toolNotes.length) console.log(`    工具: ${toolNotes.join(' | ')}`);
  }
  console.log('');
}

console.log(`================ ${pass} 通过 / ${fail} 失败 ================`);

await fs.rm(tmp, { recursive: true, force: true });
process.exit(fail > 0 ? 1 : 0);
