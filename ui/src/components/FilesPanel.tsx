import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  api,
  type FolderBookmark,
  type FsEntry,
  type LbmSearchHit,
  type LbmSpaceOverview,
  type OrganizePlan,
  type StickyNote,
  type UndoBatch,
} from '../lib/api';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface FilesPanelProps {
  notes: StickyNote[];
  lbmSummary?: string;
  onCreateNote: () => Promise<void>;
  onToggleNoteVisible: (note: StickyNote) => Promise<void>;
  onDeleteNote: (id: string) => Promise<void>;
}

export function FilesPanel({
  notes,
  lbmSummary,
  onCreateNote,
  onToggleNoteVisible,
  onDeleteNote,
}: FilesPanelProps) {
  const [subTab, setSubTab] = useState<'organizer' | 'notes'>('organizer');

  const [lbmSpace, setLbmSpace] = useState<LbmSpaceOverview | null>(null);
  const [bookmarks, setBookmarks] = useState<FolderBookmark[]>([]);
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);

  // Add custom bookmark
  const [newPathInput, setNewPathInput] = useState('');
  const [showAddBm, setShowAddBm] = useState(false);

  // AI Organization Plan (Move/Rename only, user decides whether to apply)
  const [analyzing, setAnalyzing] = useState(false);
  const [plan, setPlan] = useState<OrganizePlan | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [undoBatches, setUndoBatches] = useState<UndoBatch[]>([]);
  const [feedback, setFeedback] = useState('');

  // Notes & LBM Federated Search / Quick Memo state
  const [lbmQuery, setLbmQuery] = useState('');
  const [lbmHits, setLbmHits] = useState<LbmSearchHit[]>([]);
  const [lbmSearching, setLbmSearching] = useState(false);
  const [quickMemo, setQuickMemo] = useState('');
  const [memoSaved, setMemoSaved] = useState('');

  const openDir = async (dirPath: string) => {
    if (!dirPath) return;
    setLoadingDir(true);
    setFeedback('');
    setPlan(null);
    try {
      const res = await api.listDir(dirPath);
      setCurrentPath(res.path);
      setParentPath(res.parent);
      setEntries(res.entries);
    } catch (err) {
      setFeedback(`无法打开目录：${(err as Error).message}`);
    } finally {
      setLoadingDir(false);
    }
  };

  const loadAll = async () => {
    try {
      const [space, bm, undo] = await Promise.all([
        api.getLbmSpace(),
        api.getBookmarks(),
        api.getUndoBatches(),
      ]);
      setLbmSpace(space);
      setBookmarks(bm.items);
      setUndoBatches(undo.batches);
      const initial = bm.items[0]?.path || space.globalFolder;
      if (initial && !currentPath) {
        void openDir(initial);
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const addBookmark = async () => {
    const p = newPathInput.trim().replace(/^["']|["']$/g, '');
    if (!p) return;
    setFeedback('');
    try {
      const listing = await api.listDir(p);
      const label = listing.path.split(/[\\/]/).filter(Boolean).pop() || listing.path;
      const next: FolderBookmark[] = [
        ...bookmarks.filter((b) => b.path.toLowerCase() !== listing.path.toLowerCase()),
        { id: `bm_${Date.now().toString(36)}`, label, path: listing.path, kind: 'custom' },
      ];
      await api.saveBookmarks(next);
      setBookmarks(next);
      setCurrentPath(listing.path);
      setParentPath(listing.parent);
      setEntries(listing.entries);
      setNewPathInput('');
      setShowAddBm(false);
    } catch (err) {
      setFeedback(`添加文件夹失败：${(err as Error).message}`);
    }
  };

  const removeBookmark = async (id: string) => {
    const next = bookmarks.filter((b) => b.id !== id);
    await api.saveBookmarks(next);
    setBookmarks(next);
  };

  const handleAnalyze = async () => {
    if (!currentPath || analyzing) return;
    setAnalyzing(true);
    setFeedback('');
    try {
      const res = await api.analyzeDir(currentPath);
      setPlan(res.plan);
      setCheckedIds(new Set(res.plan.moves.map((m) => m.id)));
      setFeedback(
        res.plan.moves.length > 0
          ? `已扫描 ${res.plan.scannedFiles} 个散落文件，精选 ${res.plan.moves.length} 项安全整理建议（仅移动/重命名、绝不删文件，系统快捷方式与代码仓已自动保护）`
          : res.plan.summary,
      );
    } catch (err) {
      setFeedback(`诊断失败：${(err as Error).message}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleMoveCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplyMoves = async () => {
    if (!plan || applying) return;
    const selected = plan.moves.filter((m) => checkedIds.has(m.id));
    if (selected.length === 0) return;
    setApplying(true);
    try {
      const res = await api.applyMoves(
        plan.baseDir,
        selected.map((m) => ({ fromRel: m.fromRel, toRel: m.toRel })),
      );
      const undoRes = await api.getUndoBatches();
      setUndoBatches(undoRes.batches);
      setPlan(null);
      setFeedback(
        `已完成安全整理：移动 ${res.moved} 个文件${res.failed.length ? `（跳过 ${res.failed.length} 个）` : ''}，可随时点击「撤销上次整理」还原。`,
      );
      void openDir(currentPath);
    } catch (err) {
      setFeedback(`执行失败：${(err as Error).message}`);
    } finally {
      setApplying(false);
    }
  };

  const handleUndo = async () => {
    const res = await api.undoMoves();
    setFeedback(res.message);
    const undoRes = await api.getUndoBatches();
    setUndoBatches(undoRes.batches);
    if (currentPath) void openDir(currentPath);
  };

  const handleLinkToLbm = async () => {
    if (!currentPath) return;
    setFeedback('正在将该目录以 link-only 方式挂入 LBM 索引…');
    const res = await api.linkDirToLbm(currentPath);
    setFeedback(res.ok ? `已挂入 LBM 记忆索引：${res.output.slice(0, 120)}` : `挂入失败：${res.output}`);
    const space = await api.getLbmSpace();
    setLbmSpace(space);
  };

  const runLbmSearch = async () => {
    if (!lbmQuery.trim()) return;
    setLbmSearching(true);
    try {
      const { hits } = await api.lbmSearch(lbmQuery.trim(), 15);
      setLbmHits(hits);
    } finally {
      setLbmSearching(false);
    }
  };

  const submitQuickMemo = async () => {
    if (!quickMemo.trim()) return;
    const text = quickMemo.trim();
    setQuickMemo('');
    const out = await api.lbmIngest(text);
    setMemoSaved(out.ok ? '已交由 LBM 自动归档' : `写入失败：${out.output}`);
    const space = await api.getLbmSpace().catch(() => null);
    if (space) setLbmSpace(space);
    setTimeout(() => setMemoSaved(''), 2600);
  };

  const activeUndo = undoBatches.find((b) => !b.undone);

  return (
    <div className="flex-1 flex flex-col min-h-0 p-6 gap-4 overflow-hidden">
      <header className="flex items-center justify-between pb-3 border-b border-[#eceef2] gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-[17px] font-bold text-[#141416]">空间整理、便签 &amp; LBM 记忆台</h1>
          <p className="text-[12px] text-[#6b7280] mt-0.5 truncate">
            {subTab === 'organizer'
              ? '直连 LBM 与常用目录，AI 给出分类方案——只挪文件不删除，自动跳过快捷方式与代码仓'
              : `桌面常驻便签与 LBM 全局联邦检索 · 写入自动遵循 LBM 规则分流（${lbmSummary || '全库可读'}）`}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-[#f3f4f6] p-1 rounded-xl text-xs">
            <button
              type="button"
              onClick={() => setSubTab('organizer')}
              className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors ${
                subTab === 'organizer' ? 'bg-white text-[#141416] shadow-xs font-semibold' : 'text-[#525866]'
              }`}
            >
              目录浏览 &amp; AI整理
            </button>
            <button
              type="button"
              onClick={() => setSubTab('notes')}
              className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors ${
                subTab === 'notes' ? 'bg-white text-[#141416] shadow-xs font-semibold' : 'text-[#525866]'
              }`}
            >
              桌面便签 &amp; LBM检索 ({notes.length})
            </button>
          </div>

          {subTab === 'organizer' ? (
            <>
              {activeUndo && (
                <button
                  type="button"
                  onClick={() => void handleUndo()}
                  className="px-3 py-1.5 rounded-xl border border-[#d6dae1] bg-white hover:bg-[#f7f8fa] text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  title={`还原 ${activeUndo.items.length} 个已移动文件`}
                >
                  <RotateCcw className="w-3.5 h-3.5 text-[#d95d39]" />
                  撤销 ({activeUndo.items.length})
                </button>
              )}
              <button
                type="button"
                disabled={!currentPath || analyzing}
                onClick={() => void handleAnalyze()}
                className="px-3.5 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {analyzing ? 'AI 诊断中…' : 'AI 诊断整理当前目录'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void onCreateNote()}
              className="px-3.5 py-1.5 rounded-xl bg-[#1f1b18] hover:bg-[#322c27] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新建桌面便签
            </button>
          )}
        </div>
      </header>

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 1: 目录浏览 & AI整理
      ═══════════════════════════════════════════════════════════ */}
      {subTab === 'organizer' && (
        <>
          {feedback && (
            <div className="px-3.5 py-2 rounded-xl bg-[#fff5eb] border border-[#fed7aa] text-xs text-[#9a3412] font-medium shrink-0">
              {feedback}
            </div>
          )}

          <div className="flex-1 grid grid-cols-12 gap-4 min-h-0">
            {/* Left Sidebar: LBM Tree + Local Directory Bookmarks */}
            <div className="col-span-4 rounded-2xl border border-[#e6e8ed] bg-[#fafbfc] p-3.5 flex flex-col gap-4 overflow-y-auto">
              {/* LBM Structure */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#525866] flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-[#d95d39]" />
                    LBM 记忆空间树
                  </span>
                  {lbmSpace?.globalFolder && (
                    <button
                      type="button"
                      onClick={() => void openDir(lbmSpace.globalFolder)}
                      className="text-[10.5px] text-[#d95d39] hover:underline cursor-pointer"
                    >
                      浏览库目录
                    </button>
                  )}
                </div>

                {lbmSpace?.available ? (
                  <div className="rounded-xl bg-white border border-[#eceef2] p-2.5 space-y-1">
                    <div className="text-[10.5px] font-mono text-[#6b7280] truncate" title={lbmSpace.globalFolder}>
                      {lbmSpace.globalFolder}
                    </div>
                    <div className="space-y-0.5 pt-1">
                      {lbmSpace.nodes
                        .filter((n) => n.depth <= 1)
                        .map((n, i) => (
                          <div
                            key={i}
                            style={{ paddingLeft: `${n.depth * 14}px` }}
                            className="flex items-center justify-between text-[11.5px] py-0.5 text-[#374151]"
                          >
                            <span className={n.depth === 0 ? 'font-bold text-[#141416]' : ''}>
                              {n.depth === 0 ? '📦 ' : '📂 '}
                              {n.name}
                            </span>
                            {n.count !== undefined && (
                              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#f3f4f6] text-[#525866]">
                                {n.count}
                              </span>
                            )}
                          </div>
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-[#9ca3af]">未检测到本地 LBM CLI</div>
                )}
              </div>

              {/* Local Bookmarks */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#525866]">直达常用目录</span>
                  <button
                    type="button"
                    onClick={() => setShowAddBm((v) => !v)}
                    className="text-[10.5px] text-[#525866] hover:text-[#141416] flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    添加路径
                  </button>
                </div>

                {showAddBm && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void addBookmark();
                    }}
                    className="flex gap-1"
                  >
                    <input
                      type="text"
                      value={newPathInput}
                      onChange={(e) => setNewPathInput(e.target.value)}
                      placeholder="粘贴文件夹路径如 D:\工作资料"
                      className="flex-1 min-w-0 rounded-lg border border-[#d6dae1] bg-white px-2 py-1 text-[11px] font-mono outline-none focus:border-[#d95d39]"
                    />
                    <button
                      type="submit"
                      className="px-2 py-1 rounded-lg bg-[#1f1b18] text-white text-[11px] cursor-pointer shrink-0"
                    >
                      加
                    </button>
                  </form>
                )}

                <div className="space-y-1">
                  {bookmarks.map((bm) => {
                    const selected = currentPath.toLowerCase() === bm.path.toLowerCase();
                    return (
                      <div
                        key={bm.id}
                        className={`rounded-xl px-2.5 py-2 flex items-center justify-between gap-1.5 text-xs cursor-pointer transition-colors ${
                          selected
                            ? 'bg-white border border-[#fed7aa] text-[#9a3412] font-semibold'
                            : 'hover:bg-[#eef0f4] text-[#374151] border border-transparent'
                        }`}
                        onClick={() => void openDir(bm.path)}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Folder className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-[#d95d39]' : 'text-[#6b7280]'}`} />
                          <div className="min-w-0">
                            <div className="truncate">{bm.label}</div>
                            <div className="text-[10px] font-mono text-[#9ca3af] truncate">{bm.path}</div>
                          </div>
                        </div>
                        {bm.kind === 'custom' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void removeBookmark(bm.id);
                            }}
                            className="p-1 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Workspace: Directory Browser + AI Structured Plan */}
            <div className="col-span-8 rounded-2xl border border-[#e6e8ed] bg-white p-4 flex flex-col gap-3 min-h-0 overflow-hidden">
              {/* Path Bar */}
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#f1f3f5] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {parentPath && (
                    <button
                      type="button"
                      onClick={() => void openDir(parentPath)}
                      className="p-1.5 rounded-lg bg-[#f3f4f6] hover:bg-[#e5e7eb] text-[#374151] cursor-pointer shrink-0"
                      title="返回上级目录"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <span className="text-xs font-mono font-semibold text-[#141416] truncate" title={currentPath}>
                    {currentPath || '请选择左侧目录'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={!currentPath}
                    onClick={() => void handleLinkToLbm()}
                    className="px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eceef2] text-[#374151] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                    title="将该文件夹以 link-only 索引进 LBM，不复制文件"
                  >
                    <Link2 className="w-3 h-3 text-[#d95d39]" />
                    挂入 LBM
                  </button>
                  <button
                    type="button"
                    disabled={!currentPath}
                    onClick={() => void api.openExternal(currentPath)}
                    className="px-2.5 py-1 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    打开文件夹
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                {/* AI Plan Preview (when generated) */}
                {plan && (
                  <div className="rounded-2xl border border-[#fed7aa] bg-[#fffaf5] p-3.5 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[13px] font-bold text-[#9a3412]">AI 结构化目录改造建议</div>
                        <div className="text-[11.5px] text-[#5c2c16] mt-0.5">{plan.summary}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPlan(null)}
                        className="text-[11px] text-[#9a3412] hover:underline cursor-pointer shrink-0"
                      >
                        收起方案
                      </button>
                    </div>

                    {/* Recommended Folders + Naming Rule */}
                    <div className="grid grid-cols-2 gap-2">
                      {plan.recommendedFolders.map((f) => (
                        <div key={f.name} className="rounded-xl bg-white border border-[#f5d0a9] px-2.5 py-1.5 text-[11px]">
                          <div className="font-mono font-bold text-[#141416]">📁 {f.name}/</div>
                          <div className="text-[#6b7280] mt-0.5">{f.purpose}</div>
                        </div>
                      ))}
                    </div>
                    <div className="text-[11px] text-[#7c2d12]">
                      推荐命名规范：
                      <span className="font-mono font-semibold bg-white px-1.5 py-0.5 rounded border border-[#f5d0a9] ml-1">
                        {plan.namingRule}
                      </span>
                    </div>

                    {/* Checkable Move/Rename Table */}
                    {plan.moves.length > 0 && (
                      <>
                        <div className="rounded-xl border border-[#f5d0a9] bg-white overflow-x-auto">
                          <table className="w-full text-[11px] text-left border-collapse">
                            <thead className="bg-[#fff5eb] text-[#7c2d12]">
                              <tr>
                                <th className="px-2 py-1.5 w-7">选</th>
                                <th className="px-2 py-1.5">原文件</th>
                                <th className="px-2 py-1.5">目标路径</th>
                                <th className="px-2 py-1.5">理由</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#f3f4f6]">
                              {plan.moves.map((m) => (
                                <tr key={m.id} className="hover:bg-[#fafbfc]">
                                  <td className="px-2 py-1.5">
                                    <input
                                      type="checkbox"
                                      checked={checkedIds.has(m.id)}
                                      onChange={() => toggleMoveCheck(m.id)}
                                      className="accent-[#d95d39] cursor-pointer"
                                    />
                                  </td>
                                  <td className="px-2 py-1.5 font-mono text-[#374151]">{m.fromRel}</td>
                                  <td className="px-2 py-1.5 font-mono text-[#c2410c] font-medium">{m.toRel}</td>
                                  <td className="px-2 py-1.5 text-[#6b7280]">{m.reason}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] text-[#7c2d12]">
                            🔒 仅移动/重命名、绝不删文件；已勾选 <strong>{checkedIds.size}</strong> 项，可一键执行或手动参照整理
                          </span>
                          <button
                            type="button"
                            disabled={applying || checkedIds.size === 0}
                            onClick={() => void handleApplyMoves()}
                            className="px-3.5 py-1.5 rounded-xl bg-[#1f1b18] hover:bg-[#322c27] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                            一键移动已选 ({checkedIds.size})
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Live Directory Entries */}
                {loadingDir ? (
                  <div className="py-10 flex items-center justify-center text-xs text-[#6b7280] gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    读取目录中…
                  </div>
                ) : entries.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#9ca3af]">这个文件夹目前是空的</div>
                ) : (
                  <div className="divide-y divide-[#f3f4f6]">
                    {entries.map((ent) => (
                      <div
                        key={ent.path}
                        onClick={() => (ent.isDir ? void openDir(ent.path) : void api.openExternal(ent.path))}
                        className="py-2 px-2 rounded-lg hover:bg-[#f7f8fa] flex items-center justify-between gap-3 cursor-pointer text-xs group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {ent.isDir ? (
                            <Folder className="w-4 h-4 text-[#d95d39] shrink-0" />
                          ) : (
                            <FileText className="w-4 h-4 text-[#9ca3af] shrink-0" />
                          )}
                          <span className="truncate font-medium text-[#141416] group-hover:text-[#d95d39]">
                            {ent.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-[#6b7280] font-mono shrink-0">
                          <span>{ent.isDir ? '文件夹' : formatSize(ent.size)}</span>
                          <span>{new Date(ent.mtimeMs).toLocaleDateString('zh-CN')}</span>
                          <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 2: 桌面便签 & LBM检索
      ═══════════════════════════════════════════════════════════ */}
      {subTab === 'notes' && (
        <div className="flex-1 flex flex-col gap-5 overflow-y-auto pr-1">
          {/* Desktop Sticky Notes Grid */}
          <section className="space-y-2.5">
            <div className="text-xs font-semibold text-[#525866]">桌面常驻便签（{notes.length}）</div>
            {notes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#e5e7eb] bg-[#fafbfc] p-6 text-center text-xs text-[#9ca3af]">
                暂无桌面便签，点击右上角「新建桌面便签」或在提问回答上点「转便签」即可贴在桌面
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-2xl border border-[#eee0b8] bg-[#fffcf2] p-3.5 flex flex-col justify-between gap-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-bold text-[#785314] truncate">{n.title}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void onToggleNoteVisible(n)}
                          className="px-2 py-0.5 rounded-md bg-white border border-[#e8dab5] text-[11px] text-[#5c4213] flex items-center gap-1 cursor-pointer hover:bg-[#fef8e6]"
                        >
                          {n.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                          {n.visible ? '桌面显示中' : '贴到桌面'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteNote(n.id)}
                          className="p-1 rounded-md hover:bg-red-500/10 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="text-[12px] text-[#4b5563] line-clamp-3 whitespace-pre-wrap">
                      {n.content || '（空白便签）'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Quick LBM Ingest + Federated Search */}
          <section className="space-y-3 pt-3 border-t border-[#eceef2]">
            <div className="text-xs font-semibold text-[#525866]">LBM 全局联邦检索 &amp; 随手归档</div>

            <div className="grid grid-cols-2 gap-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitQuickMemo();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={quickMemo}
                  onChange={(e) => setQuickMemo(e.target.value)}
                  placeholder="随手记一条灵感直接进 LBM…"
                  className="flex-1 rounded-xl border border-[#d6dae1] px-3 py-2 text-xs outline-none focus:border-[#d95d39]"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-xl bg-[#d95d39] text-white text-xs font-semibold cursor-pointer shrink-0"
                >
                  存入
                </button>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLbmSearch();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={lbmQuery}
                  onChange={(e) => setLbmQuery(e.target.value)}
                  placeholder="跨所有 LBM 库检索历史记忆…"
                  className="flex-1 rounded-xl border border-[#d6dae1] px-3 py-2 text-xs outline-none focus:border-[#141416]"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-xl bg-[#1f1b18] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  {lbmSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  搜记忆
                </button>
              </form>
            </div>

            {memoSaved && <div className="text-xs text-emerald-700 font-medium">{memoSaved}</div>}

            {lbmHits.length > 0 && (
              <div className="space-y-2">
                {lbmHits.map((h) => (
                  <div
                    key={h.refId}
                    className="rounded-xl border border-[#e8eaef] bg-[#fafbfc] p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-mono text-[#d95d39] font-semibold">{h.refId}</span>
                      <span className="text-[#6b7280]">
                        {h.drawer} · {h.source}
                      </span>
                    </div>
                    <div className="text-[12px] text-[#374151] leading-relaxed">{h.snippet}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
