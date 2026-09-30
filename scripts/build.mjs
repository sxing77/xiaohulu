/**
 * 构建脚本
 *
 * 产物：
 *   dist/main/index.cjs    —— Electron 主进程（含内核，打成 CJS）
 *   dist/main/preload.cjs  —— 预加载桥（CJS）
 *   dist/renderer/*        —— 静态界面（原样拷贝）
 *
 * 主进程与 preload 必须是 CJS：Electron 在 sandbox/preload 场景对 ESM 支持有限，
 * 而 package.json 是 "type": "module"，所以显式用 .cjs 后缀。
 */

import { build, context } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 本文件在 scripts/ 下，项目根要往上一级
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

/**
 * 关键插件：把 TS 源码里 `./foo.js` 的导入解析到 `./foo.ts`。
 * 源码用 .js 后缀是为了符合 NodeNext 的 ESM 规范，
 * 但 esbuild 不会自动做这个映射。
 */
const jsToTsPlugin = {
  name: 'js-to-ts',
  setup(b) {
    b.onResolve({ filter: /\.js$/ }, (args) => {
      if (!args.importer) return null;
      if (!args.path.startsWith('.')) return null;
      const abs = path.resolve(path.dirname(args.importer), args.path);
      const ts = abs.replace(/\.js$/, '.ts');
      return { path: ts, namespace: 'file' };
    });
  },
};

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  plugins: [jsToTsPlugin],
  // Electron 与 Node 内置模块保持外部依赖
  external: ['electron'],
};

async function copyRenderer() {
  const from = path.join(srcDir, 'renderer');
  const to = path.join(outDir, 'renderer');
  await fs.mkdir(to, { recursive: true });
  const files = await fs.readdir(from);
  for (const f of files) {
    await fs.copyFile(path.join(from, f), path.join(to, f));
  }
  return files;
}

async function run() {
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(path.join(outDir, 'main'), { recursive: true });

  const mainCfg = {
    ...common,
    entryPoints: [path.join(srcDir, 'main', 'main.ts')],
    outfile: path.join(outDir, 'main', 'index.cjs'),
  };

  const preloadCfg = {
    ...common,
    entryPoints: [path.join(srcDir, 'main', 'preload.ts')],
    outfile: path.join(outDir, 'main', 'preload.cjs'),
  };

  if (watch) {
    const c1 = await context(mainCfg);
    const c2 = await context(preloadCfg);
    await c1.watch();
    await c2.watch();
    const files = await copyRenderer();
    console.log(`[watch] 渲染层已拷贝: ${files.join(', ')}`);
    console.log('[watch] 监听中…');
  } else {
    await build(mainCfg);
    await build(preloadCfg);
    const files = await copyRenderer();
    console.log(`构建完成 → dist/（渲染层: ${files.join(', ')}）`);
  }
}

run().catch((err) => {
  console.error('构建失败:', err);
  process.exit(1);
});
