/**
 * Thin adapter over local `lbm` CLI (Lossless Block Memory).
 *
 * Design per user decision:
 * - Full federated read access across ALL configured LBM vaults (life + work + etc.).
 * - Writes delegate vault/drawer routing to `lbm` itself (`lbm ingest --note ...`).
 * - Never throws or crashes Xiaohulu if `lbm` is absent or slow.
 */

import { execFile, spawn } from 'node:child_process';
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
  type?: string;
  speaker?: string;
  preview?: string;
  historic?: boolean;
  project?: string;
  decisionState?: string;
  category?: string;
  origin?: string;
  /** 时间簇日期（YYYY-MM-DD），来自 `lbm search` 的簇标题行 */
  date?: string;
}

export interface LbmStatus {
  available: boolean;
  summary: string;
}

/** Search uses exact labels. Keep the stable id first, including for the Chinese UI. */
export function projectLabels(name: string): string[] {
  const label = name.normalize('NFKC').trim();
  return /^(?:小葫芦|xiaohulu)$/i.test(label) ? ['xiaohulu', '小葫芦'] : [label];
}

export function projectId(name: string): string {
  return projectLabels(name)[0]!;
}

export function mentionsProject(text: string, name: string): boolean {
  // The archive header describes the client, not the subject of the conversation.
  const body = text.normalize('NFKC').replace(/\[?小葫芦问答(?:\s*·\s*公众号|\(公众号\))?\]?/g, '');
  return projectLabels(name).some(label => {
    if (!label) return false;
    if (/^[a-zA-Z0-9_-]+$/.test(label)) {
      return new RegExp('(?:^|[^a-z0-9_-])' + label + '(?![a-z0-9_-])', 'i').test(body);
    }
    return body.toLowerCase().includes(label.toLowerCase());
  });
}

async function runLbm(args: string[], timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(resolveLbmBin(), args, {
      timeout: timeoutMs,
      windowsHide: true,
      shell: false,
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

/**
 * Direct binary spawn with stdin pipe (shell: false, no temp files, no cmd/powershell wrapper).
 * Safe on corporate EDR workstations and handles arbitrarily large tool outputs.
 */
function runLbmWithStdin(
  args: string[],
  stdinText: string,
  timeoutMs = 8000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, stdout: string, stderr: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, stdout, stderr });
    };

    let child;
    try {
      child = spawn(resolveLbmBin(), args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish(false, '', (err as Error).message || 'lbm spawn failed');
      return;
    }

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      finish(false, Buffer.concat(outChunks).toString('utf8'), 'lbm stdin timeout');
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', (err) => {
      clearTimeout(timer);
      finish(false, Buffer.concat(outChunks).toString('utf8'), err.message);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(
        code === 0,
        Buffer.concat(outChunks).toString('utf8'),
        Buffer.concat(errChunks).toString('utf8'),
      );
    });

    try {
      child.stdin.end(stdinText, 'utf8');
    } catch (err) {
      clearTimeout(timer);
      finish(false, '', (err as Error).message);
    }
  });
}

function extractRefId(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      ref_id?: string;
      first_ref?: string;
      refId?: string;
      id?: string;
      records?: Array<{ ref_id?: string }>;
    };
    if (typeof parsed?.ref_id === 'string' && parsed.ref_id) return parsed.ref_id;
    if (typeof parsed?.first_ref === 'string' && parsed.first_ref) return parsed.first_ref;
    if (typeof parsed?.refId === 'string' && parsed.refId) return parsed.refId;
    if (typeof parsed?.id === 'string' && parsed.id) return parsed.id;
    const first = parsed?.records?.[0]?.ref_id;
    if (typeof first === 'string' && first) return first;
  } catch {
    /* non-JSON stdout */
  }
  const m = trimmed.match(/ref_id[=:\s"]+([a-zA-Z0-9_-]+)/);
  if (m?.[1]) return m[1];
  const m2 = trimmed.match(/\b((?:st|c|n|d|k)_[a-zA-Z0-9_-]{6,})\b/);
  return m2?.[1] ?? null;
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

function sanitizeFtsQuery(raw: string): string {
  return raw
    .replace(/["'()*:^~\[\]{}\\/|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildFallbackOrQuery(raw: string): string | null {
  const stop = new Set([
    '我', '你', '他', '她', '它', '的', '了', '吗', '呢', '吧', '啊', '呀', '在', '是', '有',
    '帮我', '请问', '查一下', '查查', '找一下', '找找', '看看', '之前', '以前', '记过', '记录',
    '关于', '东西', '事情', '内容', '什么', '怎么', '如何', '有没有', '一下', '里面', '最近',
  ]);
  const cleaned = sanitizeFtsQuery(raw);
  if (!cleaned || /\bOR\b/i.test(cleaned)) return null;

  const tokens: string[] = [];
  // English / alphanumeric terms
  for (const m of cleaned.matchAll(/[A-Za-z0-9_-]{2,}/g)) {
    const t = m[0];
    if (!stop.has(t.toLowerCase())) tokens.push(t);
  }
  // Split Chinese runs by common particles/spaces and extract meaningful 2-4 char chunks
  const zhChunks = cleaned
    .replace(/[A-Za-z0-9_-]+/g, ' ')
    .split(/[\s，。！？、；：,.!?的了是在有和与及或里中给把被让帮我请问查一下之前记过关于]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !stop.has(s));

  for (const chunk of zhChunks) {
    if (chunk.length <= 4) {
      tokens.push(chunk);
    } else {
      // Slice long Chinese phrases into 2-char anchors so FTS5 matches reliably
      tokens.push(chunk.slice(0, 2), chunk.slice(2, 4));
      if (chunk.length >= 6) tokens.push(chunk.slice(-2));
    }
  }

  const unique = [...new Set(tokens)].slice(0, 6);
  if (unique.length < 2) return unique[0] ?? null;
  return unique.join(' OR ');
}

function parseLbmSearchStdout(stdout: string): LbmSearchHit[] {
  const hits: LbmSearchHit[] = [];
  // 簇标题行给出该簇所有 refId 的日期：`1. [2026-12-07 | xiaohulu] 4 hit(s) (refs: a, b)`
  const dateByRef = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const c = line.match(/^\s*\d+\.\s+\[(\d{4}-\d{2}-\d{2})[^\]]*\]\s+\d+\s+hit\(s\)\s+\(refs:\s*([^)]*)\)/);
    if (!c) continue;
    for (const ref of c[2]!.split(',').map((s) => s.trim()).filter(Boolean)) {
      dateByRef.set(ref, c[1]!);
    }
  }
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+\[([^\]]+)\]\s+\(([^)]+)\)\s+(.*)$/);
    if (!m) continue;
    const refId = m[1]!.trim();
    const meta = m[2]!.split('|').map((s) => s.trim());
    hits.push({
      refId,
      drawer: meta[0] ?? 'chat',
      type: meta[0]?.split('/')[1] || meta[0],
      speaker: meta[2]?.toLowerCase(),
      source: meta[1] ?? '',
      snippet: m[3]!.trim(),
      rawLine: line.trim(),
      date: dateByRef.get(refId),
    });
  }
  return hits;
}

/** Preserve the CLI's relevance order. Clusters are for presentation only. */
export function parseSearchHits(stdout: string): LbmSearchHit[] | null {
  let rows: unknown;
  try {
    const result = JSON.parse(stdout);
    if (result?.hits === null && result.total_hits === 0) return [];
    rows = result?.hits;
  } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const out: LbmSearchHit[] = [];
  for (const row of rows) {
    if (!row || typeof row.ref_id !== 'string' || !row.ref_id.trim()) continue;
    const decisionState = String(row.decision_state ?? row.decision_status ?? '').toLowerCase();
    if (decisionState && !['active', 'current', 'valid', 'legacy'].includes(decisionState)) continue;
    const expires = Number(row.expires_at);
    if (expires > 0 && expires * 1000 <= Date.now()) continue;
    const states = [row.state, row.status];
    if (states.some(s => s && !['ok','active','current','valid'].includes(String(s).toLowerCase()))) continue;
    if (row.revoke || (row.confirmed === false && decisionState !== 'legacy') || row.active === false || row.is_active === false || row.decision_active === false || row.is_decision_active === false ||
        row.is_superseded || row.is_revoked || row.is_expired ||
        row.superseded_by || row.superseded || row.revoked || row.expired || row.deleted_at ||
        row.superseded_at || row.revoked_at || row.invalidated_at || row.is_current === false) continue;
    const date = new Date(Number(row.ts) * 1000);
    const type = String(row.source_type || row.kind || '');
    // 0.5.1 only exposes the tags. Never accept conflicting project metadata.
    const projects = new Set<string>();
    if (row.project) projects.add(projectId(String(row.project)));
    for (const raw of String(row.tags ?? '').split(',')) {
      const tag = raw.trim();
      if (tag.startsWith('project:')) projects.add(projectId(tag.slice(8)));
    }
    if (projects.size > 1 || projects.has('')) continue;
    const snippet = String(row.summary || row.preview || '').trim();
    if (!snippet) continue;
    out.push({
      project: projects.values().next().value ?? '', category: String(row.category || ''), decisionState,
      // For ordinary records 0.6 reports the container type, not an author.
      origin: row.source === type && type !== 'decision' ? '' : String(row.source || '').toLowerCase(),
      refId: row.ref_id, drawer: [row.namespace, type].filter(Boolean).join('/'),
      type, speaker: String(row.speakers || row.speaker || row.role || row.agent || '').toLowerCase(),
      snippet, preview: String(row.preview ?? ''), source: String(row.source_path || row.session_id || ''),
      rawLine: snippet, date: Number.isFinite(date.valueOf()) ? date.toLocaleDateString('sv-SE') : undefined,
    });
  }
  return out;
}

export async function rankedSearch(query: string, limit: number, type?: string, project?: string): Promise<LbmSearchHit[]> {
  const q = sanitizeFtsQuery(query);
  if (!q && !project) return [];
  const args = ['-limit', String(limit), ...(type ? ['-type', type] : []),
    ...(project ? ['--project', project] : []), ...(q ? [q] : [])];
  const res = await runLbm(['search', '-json', ...args]);
  if (project && !res.ok && /(?:unknown flag|flag provided but not defined|unrecognized option).*?-project\b/i.test(res.stderr)) {
    // 0.5.1 supports exact tag filtering but cannot resolve ledger state.
    const tagArgs = args.map((arg, i) => arg === '--project' ? '-tag' :
      args[i-1] === '--project' ? 'project:' + project : arg);
    const old = await runLbm(['search', '-json', ...tagArgs]);
    return old.ok ? parseSearchHits(old.stdout) ?? [] : [];
  }
  if (res.ok) {
    const hits = parseSearchHits(res.stdout);
    if (hits) return hits;
    if (!res.stdout.trim().startsWith('{')) return parseLbmSearchStdout(res.stdout);
  }
  if (!/unknown flag|flag provided but not defined|unrecognized option/i.test(res.stderr)) return [];
  const legacy = await runLbm(['search', ...args]);
  return legacy.ok ? parseLbmSearchStdout(legacy.stdout) : [];
}

export async function projectSearch(name: string, limit: number): Promise<LbmSearchHit[]> {
  const labels = projectLabels(name);
  if (!labels[0] || /[,\r\n]/.test(name)) return [];
  const results = await Promise.all(labels.map(label => rankedSearch('', limit, undefined, label)));
  const seen = new Set<string>();
  return results.flat().filter(h => {
    if (h.project ? h.project !== labels[0] : !mentionsProject(h.snippet + ' ' + (h.preview || ''), name)) return false;
    if (seen.has(h.refId)) return false;
    seen.add(h.refId);
    if (h.type === 'decision' && !h.decisionState && h.project) h.decisionState = 'legacy';
    return true;
  });
}

/** Only use explicitly named, unlabelled records for older vaults. */
export async function untaggedProjectSearch(name: string, limit: number): Promise<LbmSearchHit[]> {
  const rows = await rankedSearch(projectLabels(name).join(' OR '), limit);
  return rows.filter(h => !h.project && mentionsProject(h.snippet + ' ' + (h.preview || ''), name))
    .map(h => h.type === 'decision' && !h.decisionState ? {...h, decisionState:'legacy'} : h);
}

export async function lbmSearch(query: string, limit = 10): Promise<LbmSearchHit[]> {
  if (projectLabels(query).length > 1) {
    const scoped = await projectSearch(query, limit);
    const older = scoped.length < limit ? await untaggedProjectSearch(query, limit) : [];
    const seen = new Set(scoped.map(h => h.refId));
    return [...scoped, ...older.filter(h => !seen.has(h.refId))].slice(0, limit);
  }
  const hits = await rankedSearch(query, limit);
  if (hits.length) return hits;
  const fallback = buildFallbackOrQuery(query);
  return fallback && fallback !== query ? rankedSearch(fallback, limit) : [];
}

/** Expand a specific LBM ref_id verbatim (`lbm recall <refId> --around <N>`). */
export async function lbmRecall(refId: string, around = 0): Promise<{ ok: boolean; text: string }> {
  const id = refId.trim();
  if (!/^[a-z0-9_][a-z0-9_:.-]{0,179}$/i.test(id)) return { ok: false, text: '' };
  const safeAround = Math.max(0, Math.min(5, around));
  const res = await runLbm(['recall', id, '--around', String(safeAround)], 8000);
  let text = res.ok ? res.stdout.trim() : '';
  if (!res.ok) {
    const g = await runLbm(['recall', id, '--scope', 'global', '--around', String(safeAround)], 8000);
    text = (g.stdout || g.stderr).trim();
    if (!g.ok) return { ok: false, text };
  }
  // 兜底：即使 around > 0 带出了同 session 的其他段落，也只保留目标 refId 所在的那一段。
  // LBM 输出形如 "=== Segment N: 时间 (session) ===\n[ref:xxx | ...] 正文"，
  // 这里按 [ref:] 标记切段，只留下包含目标 id 的那段。
  if (safeAround > 0) {
    const segments = text.split(/(?=\[ref:)/);
    const hit = segments.find((s) => s.includes(`[ref:${id}`));
    if (hit) text = hit.trim();
  }
  return { ok: true, text };
}

/**
 * Ingest a note or Q&A snippet into LBM, letting LBM's native vault/drawer rules decide placement.
 * Uses stdin JSONL when text is large so we never hit Windows argv limits or invoke a shell.
 */
export async function lbmIngestNote(
  text: string,
  ns?: 'notes' | 'chat' | 'stash' | 'kb',
  opts?: { session?: string; summary?: string; tag?: string },
): Promise<{ ok: boolean; refId: string | null; output: string }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, refId: null, output: 'empty' };

  if (trimmed.length > 3500) {
    const rec: Record<string, unknown> = {
      content: trimmed,
      source_type: ns === 'chat' ? 'chat' : 'note',
      session_id: opts?.session ?? 'xiaohulu',
      tags: (opts?.tag ?? '').split(',').map(tag => tag.trim()).filter(Boolean),
      summary: opts?.summary ?? trimmed.slice(0, 120).replace(/\s+/g, ' '),
      ts: Math.floor(Date.now() / 1000),
    };
    const args = ['ingest', '--jsonl', '-', '--redact', '--json'];
    if (ns) args.push('--ns', ns);
    const res = await runLbmWithStdin(args, JSON.stringify(rec) + '\n', 8000);
    return { ok: res.ok, refId: extractRefId(res.stdout), output: (res.stdout || res.stderr).trim() };
  }

  const args = ['ingest', '--note', trimmed, '--redact', '--json'];
  if (ns) args.push('--ns', ns);
  if (opts?.session) args.push('--session', opts.session);
  if (opts?.summary) args.push('--summary', opts.summary.slice(0, 140));
  if (opts?.tag) args.push('--tag', opts.tag);
  const res = await runLbm(args, 8000);
  return { ok: res.ok, refId: extractRefId(res.stdout), output: (res.stdout || res.stderr).trim() };
}

/**
 * Offload a large tool payload losslessly via `lbm stash` (stdin pipe, auto-redacted, zero shell).
 * Returns the compact ref_id so the model can call `lbm recall <ref_id>` on demand.
 */
export async function lbmStashPayload(
  payload: string,
  opts?: { tag?: string; summary?: string; session?: string },
): Promise<{ ok: boolean; refId: string | null; output: string }> {
  const text = payload.trim();
  if (!text) return { ok: false, refId: null, output: 'empty' };
  const args = [
    'stash',
    '-json',
    '-redact',
    '-session',
    opts?.session ?? 'xiaohulu-tool',
    '-tag',
    opts?.tag ?? 'tool-output',
  ];
  if (opts?.summary) {
    args.push('-summary', opts.summary.slice(0, 140));
  }
  const res = await runLbmWithStdin(args, text, 8000);
  return { ok: res.ok, refId: extractRefId(res.stdout), output: (res.stdout || res.stderr).trim() };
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
