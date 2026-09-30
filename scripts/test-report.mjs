/**
 * 详报验收 —— 直接调能力验证 HTML 生成（不走模型，不烧积分）。
 *
 * 验三点：
 *   1. 天气能力能生成含逐小时/气压/云量的 HTML
 *   2. 新闻能力能生成按分类分组的 HTML
 *   3. HTML 结构完整（不引入任何外部 CDN，纯离线自包含）
 *
 * 用一个假 host 捕获 HTML 而不真的开浏览器，便于检查内容。
 */

import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const tmp = path.join(root, '.probe');
await fs.rm(tmp, { recursive: true, force: true });

async function load(entry, outName) {
  await build({
    entryPoints: [path.join(root, 'src', entry)],
    outfile: path.join(tmp, outName),
    bundle: true, platform: 'node', target: 'node20', format: 'esm', logLevel: 'warning',
    external: ['electron'],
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
  return import(pathToFileURL(path.join(tmp, outName)).href + '?t=' + Date.now());
}

// 假 host：捕获 HTML，不真开浏览器
const captured = [];
const fakeHost = {
  async openHtml(title, html) {
    captured.push({ title, html });
    return { path: '<captured>', ok: true };
  },
};

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

// ── 天气 ──
const { weatherCapability } = await load('capabilities/weather.ts', 'w.mjs');
console.log('══ 天气详报 ══');
const wr = await weatherCapability.run({
  utterance: '杭州未来三天天气',
  params: { city: '杭州', days: 3 },
  host: fakeHost,
});
check('生成了 HTML', captured.length > 0, captured[0] ? `${captured[0].html.length} 字符` : '');

if (captured[0]) {
  const h = captured[0].html;
  check('含逐小时板块', h.includes('未来 24 小时'));
  check('含气压/云量等实况', h.includes('气压') || h.includes('云量'));
  check('含多天预报', /day/.test(h));
  check('无外部 CDN（离线自包含）', !/https?:\/\/[^"']*\.(js|css)/i.test(h));
  check('声明数据源', h.includes('Open-Meteo') || h.includes('met.no'));
  console.log(`  回答里提示: ${wr.answer.split('\n').pop()?.slice(0, 60) ?? '(无)'}`);
  await fs.writeFile(path.join(root, '.probe', 'weather.html'), h, 'utf8');
}

// ── 新闻 ──
const { newsCapability } = await load('capabilities/news.ts', 'n.mjs');
console.log('\n══ 新闻详报 ══');
captured.length = 0;
const nr = await newsCapability.run({
  utterance: '今天有什么新闻',
  params: {},
  host: fakeHost,
});
check('生成了 HTML', captured.length > 0, captured[0] ? `${captured[0].html.length} 字符` : '');
if (captured[0]) {
  const h = captured[0].html;
  check('按分类分组', (h.match(/class="cat-hd"/g) || []).length >= 2, `${(h.match(/class="cat-hd"/g) || []).length} 组`);
  check('每条可点回原文', (h.match(/target="_blank"/g) || []).length >= 5);
  check('无外部 CDN', !/https?:\/\/[^"']*\.(js|css)/i.test(h));
  await fs.writeFile(path.join(root, '.probe', 'news.html'), h, 'utf8');
  const groups = [...h.matchAll(/<span class="nm">([^<]+)<\/span>/g)].map((m) => m[1]);
  console.log(`  分组: ${groups.join(' / ')}`);
  console.log(`  总计 ${nr.data?.totalFetched ?? 0} 条`);
}

console.log(`\nHTML 已存到 .probe/weather.html 与 .probe/news.html（可用浏览器打开查看）`);
console.log(`\n================ ${pass} 通过 / ${fail} 失败 ================`);
process.exit(fail > 0 ? 1 : 0);
