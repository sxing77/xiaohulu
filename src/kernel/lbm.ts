/**
 * Thin adapter over local `lbm` CLI (Lossless Block Memory).
 *
 * Design per user decision:
 * - Full federated read access across ALL configured LBM vaults (life + work + etc.).
 * - Writes delegate vault/drawer routing to `lbm` itself (`lbm ingest --note ...`).
 * - Never throws or crashes Xiaohulu if `lbm` is absent or slow.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Resolve lbm executable cleanly even when launched from a GUI session whose PATH hasn't refreshed. */
function resolveLbmBin(): string {
  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'lbm', 'lbm.exe') : '',
      path.join(os.homedir(), 'AppData', 'Local', 'lbm', 'lbm.exe'),
    ].filter(Boolean);
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  }
  return 'lbm';
}

export interface LbmSearchHit {
  refId: string;
  drawer: string;
  source: string;
  snippet: string;
  rawLine: string;
}

export interface LbmStatus {
  available: boolean;
  summary: string;
}

async function runLbm(args: string[], timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(resolveLbmBin(), args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? 'lbm unavailable',
    };
  }
}

export async function lbmStatus(): Promise<LbmStatus> {
  const res = await runLbm(['brief'], 5000);
  if (!res.ok) {
    return { available: false, summary: '未检测到 lbm CLI' };
  }
  const mapLine = res.stdout
    .split(/\r?\n/)
    .find((l) => l.includes('total=') || l.includes('GLOBAL'))
    ?.trim();
  return {
    available: true,
    summary: mapLine ?? 'LBM 已连接',
  };
}

export async function lbmSearch(query: string, limit = 10): Promise<LbmSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await runLbm(['search', q, '--limit', String(limit)], 8000);
  if (!res.ok) return [];

  const hits: LbmSearchHit[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+\[([^\]]+)\]\s+\(([^)]+)\)\s+(.*)$/);
    if (!m) continue;
    const refId = m[1]!.trim();
    const meta = m[2]!.split('|').map((s) => s.trim());
    hits.push({
      refId,
      drawer: meta[0] ?? 'chat',
      source: meta[1] ?? '',
      snippet: m[3]!.trim(),
      rawLine: line.trim(),
    });
  }
  return hits;
}

/**
 * Ingest a note or Q&A snippet into LBM, letting LBM's native vault/drawer rules decide placement.
 */
export async function lbmIngestNote(text: string, ns?: 'notes' | 'chat' | 'stash' | 'kb'): Promise<{ ok: boolean; output: string }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, output: 'empty' };
  const args = ['ingest', '--note', trimmed];
  if (ns) args.push('--ns', ns);
  const res = await runLbm(args, 8000);
  return { ok: res.ok, output: (res.stdout || res.stderr).trim() };
}

export interface LbmTreeNode {
  name: string;
  count?: number;
  depth: number;
  drawer?: string;
}

export interface LbmSpaceOverview {
  available: boolean;
  globalFolder: string;
  rawTree: string;
  nodes: LbmTreeNode[];
  briefText: string;
}

/** Read LBM configured vault folder (`lbm config show`) and structured drawer tree (`lbm tree`). */
export async function lbmSpaceOverview(): Promise<LbmSpaceOverview> {
  const [cfgRes, treeRes, briefRes] = await Promise.all([
    runLbm(['config', 'show'], 5000),
    runLbm(['tree'], 6000),
    runLbm(['brief'], 5000),
  ]);

  if (!cfgRes.ok && !treeRes.ok) {
    return {
      available: false,
      globalFolder: '',
      rawTree: '',
      nodes: [],
      briefText: '',
    };
  }

  let globalFolder = '';
  for (const line of cfgRes.stdout.split(/\r?\n/)) {
    const m = line.match(/global memory folder:\s*(.+)$/i);
    if (m && m[1]) {
      globalFolder = m[1].trim();
      break;
    }
  }

  const nodes: LbmTreeNode[] = [];
  let currentDrawer: string | undefined;
  for (const rawLine of treeRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    if (!line.includes('├') && !line.includes('└')) {
      const mRoot = line.match(/^(.+?)\s*\((\d+)\s*items?\)/i);
      nodes.push({
        name: mRoot ? mRoot[1]!.trim() : line.trim(),
        count: mRoot ? Number(mRoot[2]) : undefined,
        depth: 0,
      });
      continue;
    }
    const prefixMatch = line.match(/^([│\s]*)[├└]──\s*(.+)$/);
    if (!prefixMatch) continue;
    const prefix = prefixMatch[1] ?? '';
    const depth = Math.floor(prefix.length / 4) + 1;
    const rest = prefixMatch[2]!.trim();
    const countMatch = rest.match(/^(.+?)\s*\((\d+)\)$/);
    const name = countMatch ? countMatch[1]!.trim() : rest;
    const count = countMatch ? Number(countMatch[2]) : undefined;
    if (depth === 1) currentDrawer = name;
    nodes.push({ name, count, depth, drawer: currentDrawer });
  }

  return {
    available: true,
    globalFolder,
    rawTree: treeRes.stdout.trim(),
    nodes,
    briefText: briefRes.stdout.trim(),
  };
}

/** Link a local directory into LBM (`lbm ingest <dir> --link-only`) so files become searchable by LBM. */
export async function lbmLinkDirectory(dirPath: string): Promise<{ ok: boolean; output: string }> {
  const res = await runLbm(['ingest', dirPath, '--link-only', '--ns', 'kb'], 15_000);
  return { ok: res.ok, output: (res.stdout || res.stderr).trim() };
}

/** Pull a broad sample of recent LBM memory snippets for daily Master Persona evolution. */
export async function lbmSampleForProfile(): Promise<{ summary: string; snippets: string[] }> {
  const [briefRes, q1, q2, q3] = await Promise.all([
    runLbm(['brief'], 5000),
    lbmSearch('偏好 OR 喜欢 OR 希望 OR 效果图 OR 风格', 8),
    lbmSearch('黄金 OR 手机 OR 新闻 OR 公众号 OR 文件夹', 8),
    lbmSearch('便签 OR 工作台 OR 灵动岛 OR 个人助理', 8),
  ]);
  const seen = new Set<string>();
  const snippets: string[] = [];
  for (const hit of [...q1, ...q2, ...q3]) {
    if (seen.has(hit.refId)) continue;
    seen.add(hit.refId);
    snippets.push(`[${hit.drawer}] ${hit.snippet.slice(0, 180)}`);
  }
  return {
    summary: briefRes.ok ? briefRes.stdout.trim().slice(0, 600) : '',
    snippets: snippets.slice(0, 22),
  };
}
