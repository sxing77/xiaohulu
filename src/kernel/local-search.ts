/**
 * ES 封装 —— 调用 Everything 的命令行接口。
 *
 * 为什么用 ES 而不是自己遍历磁盘：
 *   Everything 已经在后台维护了全盘文件索引（本机 200 万条），
 *   ES 只是查这个索引 —— **毫秒级**返回。自己遍历 D 盘要几十秒，
 *   而且每次都要重来。这不是"优化"，是数量级的差别。
 *
 * 依赖：Everything 主程序在运行 + es.exe 存在。
 * 两者任一缺失都会优雅降级（调用方负责兜底）。
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * 当前模块所在目录（兼容 CJS 与 ESM）。
 *
 * 主进程打包成 CJS（有 __dirname），但测试里这个模块会被 esbuild 打成 ESM
 * （没有 __dirname），两种都要能跑。
 */
function moduleDir(): string {
  if (typeof __dirname !== 'undefined') return __dirname;
  try {
    // ESM 环境（含 esbuild 打包后的产物）
    return path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  } catch {
    return process.cwd();
  }
}

/** ES 可执行文件候选位置（项目内置优先，其次本机常见安装位置）。 */
function esCandidates(): string[] {
  const list: string[] = [];
  const dir = moduleDir();

  // 项目内置（跟着仓库走，最可靠）
  list.push(path.join(process.cwd(), 'bin', 'es.exe'));
  // 相对源码位置：src/kernel → 项目根
  list.push(path.resolve(dir, '..', '..', 'bin', 'es.exe'));
  // 相对打包位置：dist/main → 项目根
  list.push(path.resolve(dir, '..', '..', 'bin', 'es.exe'));
  // 本机已装 Everything CLI 的标准位置或环境变量
  if (process.env.ES_EXE_PATH) list.push(process.env.ES_EXE_PATH);
  if (process.env.ProgramFiles) list.push(path.join(process.env.ProgramFiles, 'Everything', 'es.exe'));
  if (process.env['ProgramFiles(x86)']) list.push(path.join(process.env['ProgramFiles(x86)'], 'Everything', 'es.exe'));
  if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Everything', 'es.exe'));
  return [...new Set(list)];
}

let cachedEsPath: string | null | undefined;
/** 已缓存的 ES 路径；null 表示确认不可用。 */
let cachedEverythingRunning: boolean | null = null;

/** 定位可用的 es.exe。找不到返回 null。 */
export async function findEs(): Promise<string | null> {
  if (cachedEsPath !== undefined) return cachedEsPath;
  for (const p of esCandidates()) {
    try {
      await fs.access(p);
      cachedEsPath = p;
      return p;
    } catch { /* 继续找 */ }
  }
  cachedEsPath = null;
  return null;
}

/** Everything 主程序是否在运行（ES 依赖它）。 */
export async function everythingRunning(): Promise<boolean> {
  if (cachedEverythingRunning !== null) return cachedEverythingRunning;
  try {
    const es = await findEs();
    if (!es) { cachedEverythingRunning = false; return false; }
    // 用 -get-result-count 做轻量探活：成功说明 Everything 在跑且能通信
    const out = await runEs(es, ['-get-result-count'], 8000);
    cachedEverythingRunning = /^\d+\s*$/.test(out.trim());
  } catch {
    cachedEverythingRunning = false;
  }
  return cachedEverythingRunning;
}

/** 重置缓存（Everything 可能被用户启动/关闭）。 */
export function resetEsCache(): void {
  cachedEsPath = undefined;
  cachedEverythingRunning = null;
}

function runEs(es: string, args: string[], timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      es,
      args,
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          // ES 把错误写在 stderr，且退出码非 0
          const msg = (stderr || err.message || '').trim();
          reject(new Error(msg || 'es.exe 执行失败'));
          return;
        }
        resolve(stdout ?? '');
      },
    );
  });
}

export interface FileHit {
  /** 完整路径 */
  path: string;
  /** 文件名（含扩展名） */
  name: string;
  /** 所在目录 */
  dir: string;
  /** 字节数 */
  size?: number;
  /** 修改时间（本地可读） */
  modified?: string;
  /** 是否是目录 */
  isDir: boolean;
}

export interface SearchOptions {
  /** 最多返回条数 */
  limit?: number;
  /** 限定搜索目录 */
  under?: string;
  /** 只要文件 / 只要目录 / 都要 */
  kind?: 'file' | 'dir' | 'both';
  /** 扩展名过滤，如 ['ts','js'] */
  ext?: string[];
  /** 修改时间范围 */
  modifiedAfter?: Date;
  modifiedBefore?: Date;
  /** 排序 */
  sort?: 'date-modified' | 'size' | 'name' | 'path';
  descending?: boolean;
  /** 排除的路径片段 */
  exclude?: string[];
  /**
   * 多词的组合方式。
   *
   * ⚠ ES 默认多词是 **AND**（文件名要同时含所有词）。
   * 但用户说「xiaohulu 的 agent 文件」本意是"相关就行"，
   * 用 AND 搜 `xiaohulu agent` 会零结果（agent.ts 里没有 xiaohulu）。
   * 所以默认用 OR（ES 语法里是 `a|b`），需要精确时再传 'and'。
   */
  match?: 'or' | 'and';
}

/**
 * 搜索本地文件 —— 走 Everything 索引。
 * 失败时抛错，由能力层决定降级策略。
 */
export async function searchFiles(query: string, opts: SearchOptions = {}): Promise<FileHit[]> {
  const es = await findEs();
  if (!es) throw new Error('找不到 es.exe');

  const args: string[] = [];

  // 输出：JSON + 需要的列（顺序会影响解析，用 -json 就没这问题）
  args.push('-json', '-dm', '-size');

  // 结果数
  args.push('-n', String(Math.min(Math.max(opts.limit ?? 20, 1), 200)));

  // 限定目录
  if (opts.under) args.push('-path', opts.under);

  // 只要文件 / 只要目录
  if (opts.kind === 'file') args.push('/a-d');
  else if (opts.kind === 'dir') args.push('/ad');

  // 排序
  if (opts.sort) {
    args.push('-sort', `${opts.sort}${opts.descending ? '-descending' : '-ascending'}`);
  }

  // ⚠ 关键：每个查询条件必须作为**独立参数**传给 es.exe。
  //
  // 踩过的坑：把它们拼成一个字符串 `"agent ext:ts"` 传进去，
  // ES 会理解成「文件名里要同时出现 agent 和 ext:ts 这两个词」——
  // 于是永远零结果（实测确认）。拆成独立参数才是 AND 语义。
  const conditions: string[] = [];
  const q = query.trim();
  if (q) {
    // 多词组合：OR 用 `|`，AND 直接空格（ES 默认）
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length > 1 && (opts.match ?? 'or') === 'or') {
      conditions.push(words.join('|'));
    } else if (words.length > 1) {
      conditions.push(...words);   // AND：各自独立参数
    } else {
      conditions.push(q);
    }
  }

  if (opts.ext && opts.ext.length) {
    // ES 用 ext:ts;js 形式
    conditions.push(`ext:${opts.ext.map((e) => e.replace(/^\./, '')).join(';')}`);
  }

  // 时间范围：ES 支持 dm:yyyy-mm-dd..yyyy-mm-dd
  if (opts.modifiedAfter || opts.modifiedBefore) {
    const fmt = (d?: Date) =>
      d
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        : '';
    conditions.push(`dm:${fmt(opts.modifiedAfter)}..${fmt(opts.modifiedBefore)}`);
  }

  if (conditions.length === 0) throw new Error('缺少搜索词');
  args.push(...conditions);

  // 排除项也各自独立（!开头 = NOT）
  for (const ex of opts.exclude ?? []) {
    const term = ex.trim().replace(/^!/, '');
    if (term) args.push(`!${term}`);
  }

  const out = await runEs(es, args, 20000);
  return parseHits(out);
}

/** 解析 ES 的 JSON 输出。 */
function parseHits(raw: string): FileHit[] {
  const text = raw.trim();
  if (!text || text === '[]') return [];

  let arr: any[];
  try {
    const parsed = JSON.parse(text);
    arr = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    // 非 JSON（旧版或出错信息）→ 按行当路径处理
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((p) => toHit(p));
  }

  return arr
    .map((o) => {
      const full = String(o.filename ?? o.path ?? '').trim();
      if (!full) return null;
      const hit = toHit(full);
      if (typeof o.size === 'number') hit.size = o.size;
      if (typeof o.date_modified === 'number') hit.modified = filetimeToLocal(o.date_modified);
      return hit;
    })
    .filter((x): x is FileHit => x !== null);
}

function toHit(full: string): FileHit {
  const name = full.split(/[\\/]/).pop() ?? full;
  const dir = full.slice(0, full.length - name.length).replace(/[\\/]$/, '');
  return { path: full, name, dir, isDir: !name.includes('.') };
}

/**
 * Windows FILETIME（自 1601-01-01 起的 100 纳秒数）→ 本地时间字符串。
 * ES 的 -json 输出用的是这个格式，不是 Unix 时间戳。
 */
function filetimeToLocal(ft: number): string {
  // 1601-01-01 到 1970-01-01 的毫秒数
  const EPOCH_DIFF_MS = 11644473600000;
  const ms = ft / 10000 - EPOCH_DIFF_MS;
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 索引总条数（用于状态展示）。 */
export async function indexCount(): Promise<number | null> {
  try {
    const es = await findEs();
    if (!es) return null;
    const out = await runEs(es, ['-get-result-count'], 8000);
    const n = parseInt(out.trim(), 10);
    return isNaN(n) ? null : n;
  } catch {
    return null;
  }
}
