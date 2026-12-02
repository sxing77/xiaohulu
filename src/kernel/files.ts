/**
 * Local Folder Explorer + AI Office File Organizer (Safe Move/Rename Only + 1-Click Undo).
 *
 * Security invariants:
 * - NEVER deletes files. Only creates subfolders and moves/renames inside the selected root directory.
 * - Rejects any path escaping `baseDir` (path traversal guard).
 * - Never overwrites an existing target file (auto-suffixes if name collides).
 * - Persists every applied batch to `~/.xiaohulu/fs-undo-log.json` for 1-click restoration.
 */

import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LLMClient } from './llm.js';

export interface FolderBookmark {
  id: string;
  label: string;
  path: string;
  kind: 'lbm' | 'system' | 'custom';
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  ext: string;
  mtimeMs: number;
}

export interface PlannedMove {
  id: string;
  fromRel: string;
  toRel: string;
  action: 'move' | 'rename';
  reason: string;
}

export interface OrganizePlan {
  baseDir: string;
  scannedFiles: number;
  summary: string;
  namingRule: string;
  recommendedFolders: Array<{ name: string; purpose: string }>;
  moves: PlannedMove[];
}

export interface UndoBatch {
  id: string;
  at: string;
  baseDir: string;
  items: Array<{ from: string; to: string }>;
  undone?: boolean;
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  '.cache',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

function bookmarksFile(homeDir: string): string {
  return path.join(homeDir, 'bookmarks.json');
}

function undoFile(homeDir: string): string {
  return path.join(homeDir, 'fs-undo-log.json');
}

export async function loadBookmarks(homeDir: string, lbmFolder?: string): Promise<FolderBookmark[]> {
  let saved: FolderBookmark[] = [];
  try {
    const raw = await fs.readFile(bookmarksFile(homeDir), 'utf8');
    const parsed = JSON.parse(raw) as { items?: FolderBookmark[] };
    if (Array.isArray(parsed?.items)) saved = parsed.items;
  } catch {
    const home = os.homedir();
    const candidates: FolderBookmark[] = [
      ...(lbmFolder && existsSync(lbmFolder)
        ? [{ id: 'bm_lbm', label: 'LBM 记忆库', path: lbmFolder, kind: 'lbm' as const }]
        : []),
      { id: 'bm_desktop', label: '桌面 (Desktop)', path: path.join(home, 'Desktop'), kind: 'system' },
      { id: 'bm_downloads', label: '下载 (Downloads)', path: path.join(home, 'Downloads'), kind: 'system' },
      { id: 'bm_docs', label: '文档 (Documents)', path: path.join(home, 'Documents'), kind: 'system' },
    ];
    saved = candidates.filter((c) => existsSync(c.path));
    await saveBookmarks(homeDir, saved);
  }

  // Always ensure active LBM folder appears at top if present
  if (lbmFolder && existsSync(lbmFolder) && !saved.some((b) => path.resolve(b.path) === path.resolve(lbmFolder))) {
    saved = [{ id: 'bm_lbm', label: 'LBM 记忆库', path: lbmFolder, kind: 'lbm' }, ...saved];
  }
  return saved;
}

export async function saveBookmarks(homeDir: string, items: FolderBookmark[]): Promise<FolderBookmark[]> {
  await fs.mkdir(homeDir, { recursive: true });
  await fs.writeFile(bookmarksFile(homeDir), JSON.stringify({ version: 1, items }, null, 2), 'utf8');
  return items;
}

export async function listDirectory(dirPath: string): Promise<{
  path: string;
  parent: string | null;
  entries: FsEntry[];
}> {
  const resolved = path.resolve(dirPath);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`不是有效文件夹：${resolved}`);
  }

  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries: FsEntry[] = [];
  for (const d of dirents.slice(0, 200)) {
    const full = path.join(resolved, d.name);
    try {
      const st = await fs.stat(full);
      entries.push({
        name: d.name,
        path: full,
        isDir: d.isDirectory(),
        size: d.isDirectory() ? 0 : st.size,
        ext: d.isDirectory() ? '' : path.extname(d.name).toLowerCase(),
        mtimeMs: st.mtimeMs,
      });
    } catch {
      /* skip inaccessible system entries */
    }
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const parentDir = path.dirname(resolved);
  return {
    path: resolved,
    parent: parentDir !== resolved ? parentDir : null,
    entries,
  };
}

/** Collect a compact snapshot of files (depth <= 2, capped at 120) for AI organization analysis. */
async function scanForAnalysis(baseDir: string): Promise<{
  files: Array<{ rel: string; size: number; mtime: string }>;
  existingDirs: string[];
}> {
  const files: Array<{ rel: string; size: number; mtime: string }> = [];
  const existingDirs: string[] = [];

  async function walk(cur: string, depth: number) {
    if (files.length >= 120) return;
    let dirents;
    try {
      dirents = await fs.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (files.length >= 120) break;
      if (d.name.startsWith('.') || SKIP_DIRS.has(d.name)) continue;
      const full = path.join(cur, d.name);
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (d.isDirectory()) {
        existingDirs.push(rel);
        if (depth < 1) {
          await walk(full, depth + 1);
        }
      } else if (d.isFile()) {
        try {
          const st = await fs.stat(full);
          files.push({
            rel,
            size: st.size,
            mtime: new Date(st.mtimeMs).toISOString().slice(0, 10),
          });
        } catch {
          /* ignore */
        }
      }
    }
  }

  await walk(baseDir, 0);
  return { files, existingDirs };
}

function isInsideBase(baseDir: string, candidate: string): boolean {
  const base = path.resolve(baseDir);
  const target = path.resolve(candidate);
  const rel = path.relative(base, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Ask the LLM (guided by office-file-organizer Skill) to produce a structured move/rename plan. */
export async function analyzeDirectory(
  dirPath: string,
  llm: LLMClient | null,
  skillPrompt?: string,
): Promise<OrganizePlan> {
  const baseDir = path.resolve(dirPath);
  const { files, existingDirs } = await scanForAnalysis(baseDir);

  if (files.length === 0) {
    return {
      baseDir,
      scannedFiles: 0,
      summary: '这个目录目前没有需要整理的散落文件。',
      namingRule: 'YYYYMMDD_主题关键词_版本.扩展名',
      recommendedFolders: [
        { name: '01_核心文档', purpose: '合同、立项、方案与重要资料' },
        { name: '02_过程记录', purpose: '周报、会议纪要与沟通记录' },
        { name: '03_素材与交付', purpose: 'PPT、图表、最终输出物' },
        { name: '99_归档与草稿', purpose: '历史旧版与临时草稿' },
      ],
      moves: [],
    };
  }

  if (!llm) {
    throw new Error('尚未配置 AI 模型，请先在「AI 模型与 MCP」中配置模型');
  }

  const systemMsg = `你是小葫芦的「办公文件整理与目录规划专家」。
${skillPrompt ? `\n参考技能规范：\n${skillPrompt}\n` : ''}
安全铁律：
1. 只能建议「移动」或「重命名」，**绝不删除任何文件**。
2. 所有目标路径必须是相对于当前目录的相对路径（使用正斜杠 \`/\`，禁止出现 \`..\` 或盘符）。
3. 只为确实需要分类或规范命名的文件生成 \`moves\`（最多 30 条，优先整理根目录散落文件）；已经整齐的文件保持不动。
4. 严格输出纯 JSON（不要 markdown 代码块）：
{
  "summary": "2句精炼诊断（当前目录主要问题 + 整理后的改善）",
  "namingRule": "建议的文件命名规范（如 YYYYMMDD_主题_版本.扩展名）",
  "recommendedFolders": [
    { "name": "01_文件夹名", "purpose": "建议放什么文件" }
  ],
  "moves": [
    { "fromRel": "原相对路径（必须完全匹配下方清单）", "toRel": "新相对路径", "action": "move | rename", "reason": "简短理由(15字内)" }
  ]
}`;

  const userMsg = `当前待整理目录：${baseDir}
已有子文件夹：${existingDirs.slice(0, 30).join(', ') || '（无）'}

当前文件清单（共 ${files.length} 个）：
${files.map((f) => `- ${f.rel} (${Math.max(1, Math.round(f.size / 1024))}KB, ${f.mtime})`).join('\n')}`;

  const res = await llm.chat(
    [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userMsg },
    ],
    { temperature: 0.25, maxTokens: 1600 },
  );

  const jsonMatch = res.content.trim().match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('模型未返回有效的目录整理方案 JSON');
  }

  const parsed = JSON.parse(jsonMatch[0]) as {
    summary?: string;
    namingRule?: string;
    recommendedFolders?: Array<{ name?: string; purpose?: string }>;
    moves?: Array<{ fromRel?: string; toRel?: string; action?: string; reason?: string }>;
  };

  const validFilesSet = new Set(files.map((f) => f.rel));
  const moves: PlannedMove[] = [];

  for (const [idx, m] of (parsed.moves ?? []).entries()) {
    const fromRel = (m.fromRel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const toRel = (m.toRel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!fromRel || !toRel || fromRel === toRel) continue;
    if (!validFilesSet.has(fromRel)) continue;
    const absFrom = path.resolve(baseDir, fromRel);
    const absTo = path.resolve(baseDir, toRel);
    if (!isInsideBase(baseDir, absFrom) || !isInsideBase(baseDir, absTo)) continue;
    moves.push({
      id: `mv_${idx + 1}`,
      fromRel,
      toRel,
      action: m.action === 'rename' ? 'rename' : 'move',
      reason: (m.reason || '按目录结构归类').slice(0, 40),
    });
  }

  return {
    baseDir,
    scannedFiles: files.length,
    summary: parsed.summary?.trim() || '已扫描目录并生成结构化整理建议。',
    namingRule: parsed.namingRule?.trim() || 'YYYYMMDD_主题关键词_版本.扩展名',
    recommendedFolders: (parsed.recommendedFolders ?? [])
      .filter((f) => f.name)
      .slice(0, 8)
      .map((f) => ({ name: String(f.name).trim(), purpose: String(f.purpose || '').trim() })),
    moves,
  };
}

async function readUndoLog(homeDir: string): Promise<UndoBatch[]> {
  try {
    const raw = await fs.readFile(undoFile(homeDir), 'utf8');
    const parsed = JSON.parse(raw) as { batches?: UndoBatch[] };
    return Array.isArray(parsed?.batches) ? parsed.batches : [];
  } catch {
    return [];
  }
}

async function writeUndoLog(homeDir: string, batches: UndoBatch[]): Promise<void> {
  await fs.mkdir(homeDir, { recursive: true });
  await fs.writeFile(undoFile(homeDir), JSON.stringify({ version: 1, batches: batches.slice(0, 20) }, null, 2), 'utf8');
}

export async function listUndoBatches(homeDir: string): Promise<UndoBatch[]> {
  return readUndoLog(homeDir);
}

/** Find a non-colliding destination path so we NEVER overwrite an existing file. */
function safeDestPath(targetPath: string): string {
  if (!existsSync(targetPath)) return targetPath;
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const base = path.basename(targetPath, ext);
  for (let i = 2; i < 100; i++) {
    const candidate = path.join(dir, `${base}_${i}${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}_${Date.now()}${ext}`);
}

/** Execute user-approved move/rename operations safely inside baseDir and save an Undo batch. */
export async function applyMoves(
  homeDir: string,
  baseDir: string,
  moves: Array<{ fromRel: string; toRel: string }>,
): Promise<{ moved: number; failed: Array<{ fromRel: string; error: string }>; batch: UndoBatch | null }> {
  const resolvedBase = path.resolve(baseDir);
  const applied: Array<{ from: string; to: string }> = [];
  const failed: Array<{ fromRel: string; error: string }> = [];

  for (const m of moves) {
    const absFrom = path.resolve(resolvedBase, m.fromRel);
    const absToRaw = path.resolve(resolvedBase, m.toRel);
    if (!isInsideBase(resolvedBase, absFrom) || !isInsideBase(resolvedBase, absToRaw)) {
      failed.push({ fromRel: m.fromRel, error: '路径越界，已拒绝' });
      continue;
    }
    if (!existsSync(absFrom)) {
      failed.push({ fromRel: m.fromRel, error: '源文件不存在' });
      continue;
    }
    try {
      await fs.mkdir(path.dirname(absToRaw), { recursive: true });
      const finalTo = safeDestPath(absToRaw);
      await fs.rename(absFrom, finalTo);
      applied.push({ from: absFrom, to: finalTo });
    } catch (err) {
      failed.push({ fromRel: m.fromRel, error: (err as Error).message });
    }
  }

  let batch: UndoBatch | null = null;
  if (applied.length > 0) {
    batch = {
      id: `undo_${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      baseDir: resolvedBase,
      items: applied,
      undone: false,
    };
    const prev = await readUndoLog(homeDir);
    await writeUndoLog(homeDir, [batch, ...prev]);
  }

  return { moved: applied.length, failed, batch };
}

/** Restore a previously applied move batch back to exact original paths. */
export async function undoBatch(
  homeDir: string,
  batchId?: string,
): Promise<{ ok: boolean; restored: number; message: string }> {
  const batches = await readUndoLog(homeDir);
  const target = batchId
    ? batches.find((b) => b.id === batchId && !b.undone)
    : batches.find((b) => !b.undone);

  if (!target) {
    return { ok: false, restored: 0, message: '没有可撤销的整理记录' };
  }

  let restored = 0;
  for (const item of [...target.items].reverse()) {
    if (!existsSync(item.to)) continue;
    try {
      await fs.mkdir(path.dirname(item.from), { recursive: true });
      const dest = safeDestPath(item.from);
      await fs.rename(item.to, dest);
      restored += 1;
    } catch {
      /* continue restoring remaining files */
    }
  }

  target.undone = true;
  await writeUndoLog(homeDir, batches);
  return {
    ok: true,
    restored,
    message: `已将 ${restored} 个文件还原回原始位置`,
  };
}
