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
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  'node_modules',
  'target',
  'dist',
  'build',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

const SKIP_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store', 'lbm.yaml']);
const SKIP_EXTS = new Set(['.lnk', '.url', '.sys', '.dll', '.tmp']);
const PROJECT_MARKERS = [
  'lbm.yaml',
  '.git',
  'package.json',
  'Cargo.toml',
  'pyproject.toml',
  'pom.xml',
  'go.mod',
];

function isCodeProjectDir(dirPath: string): boolean {
  return PROJECT_MARKERS.some((m) => existsSync(path.join(dirPath, m)));
}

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

/**
 * Collect a compact, root-first snapshot for AI organization analysis:
 * - Always prioritizes loose files sitting directly in `baseDir` (up to 60 files).
 * - Skips Windows desktop shortcuts (`.lnk`/`.url`) and system files (`desktop.ini`).
 * - Never walks inside software project repositories (`.git` / `package.json` / `Cargo.toml`) so source files stay untouched.
 * - Only inspects 1 level into regular subfolders when root has fewer than 5 loose files.
 */
async function scanForAnalysis(baseDir: string): Promise<{
  files: Array<{ rel: string; size: number; mtime: string }>;
  existingDirs: string[];
}> {
  const files: Array<{ rel: string; size: number; mtime: string }> = [];
  const existingDirs: string[] = [];
  const candidateSubdirs: string[] = [];

  let rootDirents;
  try {
    rootDirents = await fs.readdir(baseDir, { withFileTypes: true });
  } catch {
    return { files, existingDirs };
  }

  for (const d of rootDirents) {
    if (d.name.startsWith('.') || SKIP_DIRS.has(d.name)) continue;
    const lowerName = d.name.toLowerCase();
    if (SKIP_FILES.has(lowerName)) continue;
    const full = path.join(baseDir, d.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');

    if (d.isDirectory()) {
      if (existingDirs.length < 50) existingDirs.push(rel);
      if (!isCodeProjectDir(full) && candidateSubdirs.length < 20) {
        candidateSubdirs.push(full);
      }
    } else if (d.isFile()) {
      const ext = path.extname(lowerName);
      if (SKIP_EXTS.has(ext)) continue;
      if (files.length >= 60) continue;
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

  // Only inspect 1 level into non-project subdirectories when root itself has very few loose files
  if (files.length < 5) {
    for (const sub of candidateSubdirs) {
      if (files.length >= 45) break;
      let subDirents;
      try {
        subDirents = await fs.readdir(sub, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of subDirents) {
        if (files.length >= 45) break;
        if (!d.isFile() || d.name.startsWith('.')) continue;
        const lowerName = d.name.toLowerCase();
        if (SKIP_FILES.has(lowerName) || SKIP_EXTS.has(path.extname(lowerName))) continue;
        const full = path.join(sub, d.name);
        const rel = path.relative(baseDir, full).replace(/\\/g, '/');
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

  return { files, existingDirs };
}

interface RawPlanPayload {
  summary?: string;
  namingRule?: string;
  recommendedFolders?: Array<{ name?: string; purpose?: string }>;
  moves?: Array<{ fromRel?: string; toRel?: string; action?: string; reason?: string }>;
}

/**
 * Resilient JSON parser for LLM directory plans:
 * 1. Strips markdown code fences and parses balanced JSON directly.
 * 2. Repairs truncated JSON (e.g. if a small model hits max_tokens mid-array) by rewinding to the
 *    last complete object/element and closing open brackets.
 * 3. Falls back to field-level object salvage so unescaped inner quotes never cause a 500 failure.
 */
function parseOrganizePlanJson(raw: string): RawPlanPayload {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  if (start === -1) {
    throw new Error('模型未返回有效的目录整理方案 JSON');
  }
  const body = cleaned.slice(start);

  // Stage 1: Direct parse (or balanced root object slice)
  try {
    return JSON.parse(body) as RawPlanPayload;
  } catch {
    /* continue to repair */
  }

  // Stage 2: Structural bracket & truncation repair
  let inStr = false;
  let escaped = false;
  const stack: Array<'{' | '['> = [];
  let lastSafeCut = -1;
  let lastSafeStack: Array<'{' | '['> = [];

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      if (stack.length === 0) {
        // Balanced root object ended here — ignore any trailing commentary!
        try {
          return JSON.parse(body.slice(0, i + 1)) as RawPlanPayload;
        } catch {
          break;
        }
      }
      // Record safe checkpoint whenever a nested item (`{...}` inside `[...]` or `[...]` inside root) closes
      if (stack.length <= 2) {
        lastSafeCut = i + 1;
        lastSafeStack = [...stack];
      }
    }
  }

  if (lastSafeCut > 0 && lastSafeStack.length > 0) {
    const prefix = body.slice(0, lastSafeCut).replace(/,\s*$/, '');
    const closers = [...lastSafeStack]
      .reverse()
      .map((open) => (open === '[' ? ']' : '}'))
      .join('');
    try {
      return JSON.parse(prefix + closers) as RawPlanPayload;
    } catch {
      /* continue to Stage 3 salvage */
    }
  }

  // Stage 3: Field-level regex salvage
  const summaryMatch = body.match(/"summary"\s*:\s*"((?:\\.|[^"\\])*)"/);
  const ruleMatch = body.match(/"namingRule"\s*:\s*"((?:\\.|[^"\\])*)"/);

  const recommendedFolders: Array<{ name?: string; purpose?: string }> = [];
  const folderRe = /\{\s*"name"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"purpose"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g;
  let fm: RegExpExecArray | null;
  while ((fm = folderRe.exec(body)) !== null) {
    recommendedFolders.push({ name: fm[1], purpose: fm[2] });
  }

  const moves: Array<{ fromRel?: string; toRel?: string; action?: string; reason?: string }> = [];
  const moveObjRe = /\{[^{}]*"fromRel"\s*:\s*"((?:\\.|[^"\\])*)"[^{}]*"toRel"\s*:\s*"((?:\\.|[^"\\])*)"[^{}]*\}/g;
  let mm: RegExpExecArray | null;
  while ((mm = moveObjRe.exec(body)) !== null) {
    const chunk = mm[0];
    const act = chunk.match(/"action"\s*:\s*"(move|rename)"/)?.[1] ?? 'move';
    const rsn = chunk.match(/"reason"\s*:\s*"((?:\\.|[^"\\])*)"/)?.[1] ?? '按分类归档';
    moves.push({
      fromRel: mm[1]?.replace(/\\"/g, '"'),
      toRel: mm[2]?.replace(/\\"/g, '"'),
      action: act,
      reason: rsn,
    });
  }

  if (summaryMatch || recommendedFolders.length > 0 || moves.length > 0) {
    return {
      summary: summaryMatch?.[1],
      namingRule: ruleMatch?.[1],
      recommendedFolders,
      moves,
    };
  }

  throw new Error('模型返回的目录诊断内容无法解析，请重试');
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

  let stat;
  try {
    stat = await fs.stat(baseDir);
  } catch {
    throw new Error(`目录不存在或无法访问：${baseDir}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`目标路径不是文件夹：${baseDir}`);
  }

  // Protect LBM Managed Vault directories from ever having lbm.yaml / hot / packs / ledger moved!
  if (existsSync(path.join(baseDir, 'lbm.yaml'))) {
    return {
      baseDir,
      scannedFiles: 0,
      summary:
        '当前目录是 LBM 外挂记忆库受管空间（含 lbm.yaml、hot、packs、ledger 等核心架构），由 lbm 自动维护索引与冷热分层，已开启防误移保护，无需手动整理内部文件。',
      namingRule: '由 lbm CLI 自动生成标准块 ID 与抽屉分流（无需手动重命名）',
      recommendedFolders: [
        { name: 'hot', purpose: '近期活跃热记忆块（自动维护）' },
        { name: 'packs', purpose: '历史无损压缩归档包（自动维护）' },
        { name: 'pins', purpose: '核心置顶常驻记忆（自动维护）' },
        { name: 'ledger', purpose: '写入流水与一致性账本（自动维护）' },
      ],
      moves: [],
    };
  }

  const { files, existingDirs } = await scanForAnalysis(baseDir);

  if (files.length === 0 && existingDirs.length === 0) {
    return {
      baseDir,
      scannedFiles: 0,
      summary: '这个目录目前没有散落文件（系统快捷方式已自动保护跳过），结构很清爽。',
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

  // Case A: Directory has subdirectories (e.g. code workspace or organized root) and 0 loose files
  if (files.length === 0) {
    try {
      const dirOnlyRes = await llm.chat(
        [
          {
            role: 'system',
            content: `你是小葫芦的「目录结构规划顾问」。当前目录根目录没有散落文件（桌面快捷方式或代码仓库内部已自动保护），仅包含子文件夹。请根据已有子文件夹名称，用纯 JSON 输出简短结构评估与分区建议（moves 固定为空数组）：
{
  "summary": "2句精炼诊断（当前子目录分布特点 + 维护建议）",
  "namingRule": "适合该目录的子目录或文件命名建议",
  "recommendedFolders": [
    { "name": "建议分区目录名", "purpose": "用途说明(18字内)" }
  ],
  "moves": []
}`,
          },
          {
            role: 'user',
            content: `目录：${baseDir}\n已有子文件夹（共 ${existingDirs.length} 个）：${existingDirs.slice(0, 40).join(', ')}`,
          },
        ],
        { temperature: 0.2, maxTokens: 1200, jsonMode: true },
      );
      const parsedDirs = parseOrganizePlanJson(dirOnlyRes.content);
      return {
        baseDir,
        scannedFiles: 0,
        summary:
          parsedDirs.summary?.trim() ||
          `当前根目录无散落杂乱文件（共识别 ${existingDirs.length} 个子目录，代码仓与系统快捷方式已自动保护）。`,
        namingRule: parsedDirs.namingRule?.trim() || 'YYYYMMDD_主题关键词_版本.扩展名',
        recommendedFolders: (parsedDirs.recommendedFolders ?? [])
          .filter((f) => f.name)
          .slice(0, 6)
          .map((f) => ({ name: String(f.name).trim(), purpose: String(f.purpose || '').trim() })),
        moves: [],
      };
    } catch {
      return {
        baseDir,
        scannedFiles: 0,
        summary: `当前根目录无需要搬移的散落文件（共 ${existingDirs.length} 个子目录，代码仓库与桌面快捷方式已自动跳过保护）。`,
        namingRule: 'YYYYMMDD_主题关键词_版本.扩展名',
        recommendedFolders: [
          { name: '01_活跃项目或文档', purpose: '近期高频使用的资料' },
          { name: '99_历史归档', purpose: '低频与历史完结内容' },
        ],
        moves: [],
      };
    }
  }

  const systemMsg = `你是小葫芦的「办公文件整理与目录规划专家」。
${skillPrompt ? `\n参考技能规范：\n${skillPrompt}\n` : ''}
安全铁律：
1. 只能建议「移动」或「重命名」，**绝不删除任何文件**。
2. 所有目标路径必须是相对于当前目录的相对路径（使用正斜杠 \`/\`，禁止出现 \`..\` 或盘符）。
3. 精选最需要分类或规范命名的散落文件生成 \`moves\`（**最多 18 条**，优先整理根目录散落文件；已经规范的文件保持不动；\`reason\` 控制在 12 字以内）。
4. 严格输出合法纯 JSON 对象（不要 markdown 代码块，字符串内如遇双引号请转义）：
{
  "summary": "2句精炼诊断（当前目录主要问题 + 整理后的改善）",
  "namingRule": "建议的文件命名规范（如 YYYYMMDD_主题_版本.扩展名）",
  "recommendedFolders": [
    { "name": "01_文件夹名", "purpose": "建议放什么文件(18字内)" }
  ],
  "moves": [
    { "fromRel": "原相对路径（必须完全匹配下方清单）", "toRel": "新相对路径", "action": "move", "reason": "简短理由" }
  ]
}`;

  const userMsg = `当前待整理目录：${baseDir}
已有子文件夹：${existingDirs.slice(0, 35).join(', ') || '（无）'}

当前待整理文件清单（共 ${files.length} 个）：
${files.map((f) => `- ${f.rel} (${Math.max(1, Math.round(f.size / 1024))}KB, ${f.mtime})`).join('\n')}`;

  const res = await llm.chat(
    [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userMsg },
    ],
    { temperature: 0.2, maxTokens: 3200, jsonMode: true },
  );

  const parsed = parseOrganizePlanJson(res.content);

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
