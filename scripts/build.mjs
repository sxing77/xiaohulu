/**
 * 小葫芦 2.1 内核 & 内置 MCP 构建脚本
 *
 * 产物：
 *   dist/kernel/server.cjs    —— 本地 Kernel + MCP + LBM + 便签 + 画像 HTTP/SSE 服务
 *   dist/mcp/dsh-search.mjs   —— 随小葫芦内置封装的 dsh-search v1.2.0 MCP（换电脑零配置即用）
 */

import { build, context } from 'esbuild';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

const jsToTsPlugin = {
  name: 'js-to-ts',
  setup(b) {
    b.onResolve({ filter: /\.js$/ }, (args) => {
      if (!args.importer) return null;
      if (!args.path.startsWith('.')) return null;
      const abs = path.resolve(path.dirname(args.importer), args.path);
      return { path: abs.replace(/\.js$/, '.ts'), namespace: 'file' };
    });
  },
};

const serverCfg = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  plugins: [jsToTsPlugin],
  entryPoints: [path.join(srcDir, 'kernel', 'server.ts')],
  outfile: path.join(outDir, 'kernel', 'server.cjs'),
};

function locateDshSearchEntry() {
  const candidates = [
    process.env.DSH_SEARCH_MCP_PATH,
    'D:\\project\\testProject\\dsh-search\\mcp\\server.mjs',
    'D:\\giteeWorkspace\\dsh-search\\mcp\\server.mjs',
    path.resolve(root, '..', 'dsh-search', 'mcp', 'server.mjs'),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function bundleDshSearch() {
  const entry = locateDshSearchEntry();
  if (!entry) {
    console.warn('[warn] 未检测到本地 dsh-search 源码，跳过内置打包（保留已有产物）');
    return;
  }
  await fs.mkdir(path.join(outDir, 'mcp'), { recursive: true });
  await build({
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    logLevel: 'info',
    entryPoints: [entry],
    outfile: path.join(outDir, 'mcp', 'dsh-search.mjs'),
  });
  console.log('内置封装完成 → dist/mcp/dsh-search.mjs');

  // dsh-search v1.2 reads .dsh-search.env from its PROJECT_ROOT (the dist/ dir
  // for the bundled MCP). Copy the source repo's local keys alongside it so
  // updated API keys take effect after a rebuild.
  const srcEnv = path.resolve(path.dirname(entry), '..', '.dsh-search.env');
  if (existsSync(srcEnv)) {
    await fs.copyFile(srcEnv, path.join(outDir, '.dsh-search.env'));
    console.log('已同步 dsh-search keys → dist/.dsh-search.env');
  } else {
    console.warn('[warn] 未检测到 dsh-search 的 .dsh-search.env，跳过 key 同步');
  }
}

async function run() {
  await fs.mkdir(path.join(outDir, 'kernel'), { recursive: true });
  await fs.mkdir(path.join(outDir, 'mcp'), { recursive: true });

  if (watch) {
    await bundleDshSearch();
    const ctx = await context(serverCfg);
    await ctx.watch();
    console.log('[watch] Kernel 服务监听中…');
  } else {
    await build(serverCfg);
    console.log('构建完成 → dist/kernel/server.cjs');
    await bundleDshSearch();
  }
}

run().catch((err) => {
  console.error('构建失败:', err);
  process.exit(1);
});
