/**
 * 本地文件能力验收 —— 直接调 capability（不走模型，不烧积分）。
 *
 * 验证真实链路：能力 → ES → Everything 索引 → 解析 → 结果。
 * 这是本地搜索的核心价值所在，必须实测。
 */

import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const tmp = path.join(root, '.probe');
await fs.rm(tmp, { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, 'src', 'capabilities', 'local-file.ts')],
  outfile: path.join(tmp, 'lf.mjs'),
  bundle: true, platform: 'node', target: 'node20', format: 'esm', logLevel: 'warning',
  external: ['electron'],
  plugins: [{
    name: 'js-to-ts',
    setup(b) {
      b.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.importer || !args.path.startsWith('.')) return null;
        return {
          path: path.resolve(path.dirname(args.importer), args.path).replace(/\.js$/, '.ts'),
          namespace: 'file',
        };
      });
    },
  }],
});

const { localFileCapability } = await import(pathToFileURL(path.join(tmp, 'lf.mjs')).href + '?t=' + Date.now());

/** 假的 host：记录动作而不真的开窗口 */
const actions = [];
const fakeHost = {
  async openHtml() { return { path: '', ok: true }; },
  async openPath(t) { actions.push({ type: 'open', target: t }); return { ok: true }; },
  async revealInFolder(t) { actions.push({ type: 'reveal', target: t }); return { ok: true }; },
};

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

const CASES = [
  { q: '找一下 xiaohulu 的 agent 文件', expectHit: true },
  { q: `${root}\\src 下的 ts 文件`, expectHit: true },
  { q: '最近一周改过的 ts 文件', expectHit: true, under: `${root}\\src` },
  { q: '本地有哪些 pdf', expectHit: null },
  { q: '图片文件', expectHit: null },
  // 真的搜不到的纯词。
  // ⚠ 别用 "zzzqqq123" 这种混合串测零结果：多词会被 OR 拆开，
  // 其中 "123" 会命中一堆带数字的文件名 —— 那是 OR 语义的正常表现，
  // 不是 bug（我曾因此误判过一次）。
  { q: '找一下 zzqqxxvv 这个文件', expectHit: false, under: root },
];

console.log('══ 本地文件能力 ══\n');
for (const c of CASES) {
  const t0 = Date.now();
  const r = await localFileCapability.run({
    utterance: c.q,
    params: c.under ? { under: c.under } : {},
    host: fakeHost,
  });
  const ms = Date.now() - t0;
  const hits = r.data?.hits ?? [];

  const ok = c.expectHit === null ? true : (hits.length > 0) === c.expectHit;
  check(`"${c.q}"`, ok, `${ms}ms  命中 ${hits.length}  置信 ${r.confidence}`);

  if (hits.length) {
    hits.slice(0, 3).forEach((h) => console.log(`      ${h.name}${h.size ? `  ${Math.round(h.size / 1024)}KB` : ''}${h.modified ? `  ${h.modified}` : ''}`));
  } else if (c.expectHit === false) {
    console.log(`      ${r.answer.split('\n')[0].slice(0, 60)}`);
  }
  console.log('');
}

// ── 动作测试（打开 / 定位） ──
console.log('══ 动作（打开 / 定位） ══');
actions.length = 0;
const openR = await localFileCapability.run({
  utterance: '打开 agent.ts',
  params: { query: 'agent.ts', under: `${root}\\src` },
  host: fakeHost,
});
check('打开文件 → 触发 openPath', actions.some((a) => a.type === 'open'), actions[0]?.target?.split('\\').pop() ?? '');
console.log(`      ${openR.answer.split('\n')[0].slice(0, 70)}`);

actions.length = 0;
const revealR = await localFileCapability.run({
  utterance: '在文件夹里显示 contract.ts',
  params: { query: 'contract.ts', under: `${root}\\src` },
  host: fakeHost,
});
check('定位文件 → 触发 revealInFolder', actions.some((a) => a.type === 'reveal'), actions[0]?.target?.split('\\').pop() ?? '');
console.log(`      ${revealR.answer.split('\n')[0].slice(0, 70)}`);

// ── 降级测试：没有 host 时不应崩 ──
console.log('\n══ 降级（无 host） ══');
const noHost = await localFileCapability.run({ utterance: '找一下 agent 文件', params: {} });
check('无 host 仍返回结果', (noHost.data?.hits?.length ?? 0) > 0, `${noHost.data?.hits?.length ?? 0} 条`);

await fs.rm(tmp, { recursive: true, force: true });
console.log(`\n══ ${pass} 通过 / ${fail} 失败 ══`);
process.exit(fail > 0 ? 1 : 0);
