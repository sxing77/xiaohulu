import { Original } from './workbench/MemorySources';
import { useEffect, useState } from 'react';
import {
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Search,
  StickyNote as StickyNoteIcon,
  Trash2,
} from 'lucide-react';
import {
  api,
  type LbmSearchHit,
  type LbmSpaceOverview,
  type StickyNote,
} from '../lib/api';

export interface FilesPanelProps {
  notes: StickyNote[];
  lbmSummary?: string;
  onCreateNote: () => Promise<void>;
  onToggleNoteVisible: (note: StickyNote) => Promise<void>;
  onDeleteNote: (id: string) => Promise<void>;
}

/**
 * Focused 「便签与 LBM 记忆」 center (Directory Organizer removed for simplicity & lightness).
 */
export function FilesPanel({
  notes,
  lbmSummary,
  onCreateNote,
  onToggleNoteVisible,
  onDeleteNote,
}: FilesPanelProps) {
  const [lbmSpace, setLbmSpace] = useState<LbmSpaceOverview | null>(null);
  const [lbmQuery, setLbmQuery] = useState('');
  const [lbmHits, setLbmHits] = useState<LbmSearchHit[]>([]);
  const [lbmSearching, setLbmSearching] = useState(false);
  const [detail, setDetail] = useState('');
  const [searchError, setSearchError] = useState('');
  const [lbmSearchedOnce, setLbmSearchedOnce] = useState(false);
  const [quickMemo, setQuickMemo] = useState('');
  const [memoSaved, setMemoSaved] = useState('');
  const [memoSaving, setMemoSaving] = useState(false);

  useEffect(() => {
    void api
      .getLbmSpace()
      .then((space) => setLbmSpace(space))
      .catch(() => setSearchError('暂时无法连接记忆库，请稍后重试。'));
  }, []);

  const handleLbmSearch = async () => {
    const q = lbmQuery.trim();
    if (!q || lbmSearching) return;
    setLbmSearching(true);
    setSearchError('');
    setDetail('');
    setLbmSearchedOnce(true);
    try {
      const res = await api.lbmSearch(q, 14);
      setLbmHits(res.hits ?? []);
    } catch {
      setSearchError('记忆检索失败，请重试。');
    } finally {
      setLbmSearching(false);
    }
  };

  const handleQuickMemo = async () => {
    const t = quickMemo.trim();
    if (!t || memoSaving) return;
    setMemoSaving(true);
    setMemoSaved('');
    try {
      const res = await api.lbmIngest(t, 'notes');
      if (res.ok) {
        setQuickMemo('');
        setMemoSaved('已写入 LBM 长期记忆库，随时可在对话中检索回忆');
      } else {
        setMemoSaved(`写入失败：${res.output || '请检查 lbm CLI'}`);
      }
    } catch (err) {
      setMemoSaved(`写入失败：${(err as Error).message}`);
    } finally {
      setMemoSaving(false);
    }
  };

  return (
    <div className="notes-page scene-page">
      <header className="page-heading">
        <h1>便签与记忆</h1>
        <span>桌面便签与本地记录</span>
        <div className="flex items-center gap-2 shrink-0">
          {lbmSpace?.globalFolder && (
            <button
              type="button"
              onClick={() => void api.openExternal(lbmSpace.globalFolder)}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-[#fff3e6] border border-[#e8e3d8] text-[12px] text-[#6f685c] hover:text-[#302c25] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              打开 LBM 记忆目录
            </button>
          )}
          <button
            type="button"
            onClick={() => void onCreateNote()}
            className="px-3.5 py-1.5 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            新建桌面便签
          </button>
        </div>
      </header>

      <div className="notes-split">
        {/* Left: Sticky Notes Manager */}
        <section className="lg:col-span-5 min-w-0 rounded-[20px] border border-[#e8e3d8] bg-white p-4 flex flex-col gap-3 min-h-0 shadow-[0_8px_24px_rgba(48,44,37,0.04)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#fff3e6] text-[#d97630] inline-flex items-center justify-center">
                <StickyNoteIcon className="w-3.5 h-3.5" />
              </span>
              <h2 className="text-[14px] font-semibold text-[#302c25]">
                桌面便签 · {notes.length}
              </h2>
            </div>
            <span className="text-[11px] text-[#969081]">点眼睛切换可见性</span>
          </div>

          <div className="note-papers flex-1 overflow-y-auto space-y-2 pr-0.5">
            {notes.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[#969081] space-y-1">
                <div>还没有桌面便签</div>
                <div className="text-[11.5px]">点右上角「新建桌面便签」或在首页便签卡里随手记一条</div>
              </div>
            ) : (
              notes.map((n) => (
                <div
                  key={n.id}
                  className="rounded-[14px] border border-[#eee8dc] bg-[#fffaf6] p-3 flex items-start justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#302c25] truncate">
                        {n.title || '无标题便签'}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${
                          n.visible
                            ? 'bg-[#fff3e6] text-[#d97630] font-medium'
                            : 'bg-[#f1ecdf] text-[#8c8578]'
                        }`}
                      >
                        {n.visible ? '贴在桌面' : '已收起'}
                      </span>
                    </div>
                    <div className="text-[12px] text-[#6f685c] whitespace-pre-wrap line-clamp-3 leading-relaxed">
                      {n.content || '（空白内容）'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onToggleNoteVisible(n)}
                      className="p-1.5 rounded-lg hover:bg-[#fff3e6] text-[#8c8578] hover:text-[#d97630] cursor-pointer"
                      title={n.visible ? '从桌面收起' : '贴到桌面'}
                    >
                      {n.visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteNote(n.id)}
                      className="p-1.5 rounded-lg hover:bg-rose-50 text-[#969081] hover:text-rose-600 cursor-pointer"
                      title="删除便签"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Right: LBM Federated Full-Text Search + Quick Memo + Vault Map */}
        <section className="lg:col-span-7 min-w-0 rounded-[20px] border border-[#e8e3d8] bg-white p-4 flex flex-col gap-3.5 min-h-0 shadow-[0_8px_24px_rgba(48,44,37,0.04)] overflow-hidden">
          <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#fff3e6] text-[#d97630] inline-flex items-center justify-center">
                <Database className="w-3.5 h-3.5" />
              </span>
              <h2 className="text-[14px] font-semibold text-[#302c25]">长期记忆</h2>
            </div>
            <span className="text-[11px] text-[#8c8578] font-mono tnum">
              {lbmSummary || (lbmSpace?.available ? 'LBM 全库已连接' : '检测中…')}
            </span>
          </div>

          {/* Federated Search Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleLbmSearch();
            }}
            className="flex gap-2 shrink-0"
          >
            <input
              type="text"
              value={lbmQuery}
              onChange={(e) => setLbmQuery(e.target.value)}
              placeholder="搜索对话、微信记录或便签…"
              className="flex-1 min-w-0 rounded-xl border border-[#e5dfd5] bg-[#fffaf6] focus:bg-white px-3.5 py-2 text-[12.5px] text-[#302c25] outline-none focus:border-[#ff9955]"
            />
            <button
              type="submit"
              disabled={lbmSearching || !lbmQuery.trim()}
              className="px-4 py-2 rounded-xl bg-[#302c25] hover:bg-[#453f35] disabled:opacity-50 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              {lbmSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              检索记忆
            </button>
          </form>

          {/* Search Hits or Vault Structure */}
          <div className="flex-1 overflow-y-auto space-y-2 pr-0.5 min-h-0">
            {lbmSearching ? <p className="loading-line" role="status">正在查找记忆…</p> : searchError ? <p role="alert">{searchError}</p> : lbmHits.length > 0 ? (
              lbmHits.map((h) => (
                <div
                  key={h.refId}
                  className="rounded-[12px] border border-[#eee8dc] bg-[#fffaf6] p-3 space-y-1 text-[12px]"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded-[6px] bg-[#fff3e6] text-[#d97630] font-semibold">
                      {h.drawer}
                    </span>
                    <span className="font-mono text-[#969081] truncate">
                      {h.refId} {h.source ? `· ${h.source}` : ''}
                    </span>
                  </div>
                  <div className="text-[#302c25] leading-relaxed whitespace-pre-wrap">{h.snippet}</div>
                  <button className="text-[var(--accent-ink)]" onClick={() => setDetail(detail === h.refId ? '' : h.refId)}>{detail === h.refId ? '收起原文' : '查看原文'}</button>
                  {detail === h.refId && <Original id={h.refId}/>}
                </div>
              ))
            ) : lbmSearchedOnce ? (
              <div className="py-8 text-center text-[12px] text-[#969081]">
                暂未命中与「{lbmQuery}」相关的 LBM 记忆，可以换个更简短的关键词试试
              </div>
            ) : lbmSpace?.nodes?.length ? (
              <div className="rounded-[14px] border border-[#eee8dc] bg-[#fffaf6] p-3.5 space-y-2">
                <div className="text-[12px] font-semibold text-[#6f685c]">LBM 抽屉分布</div>
                <div className="flex flex-wrap gap-2">
                  {lbmSpace.nodes.slice(0, 16).map((nd, idx) => (
                    <span
                      key={`${nd.name}-${idx}`}
                      className="px-2.5 py-1 rounded-[8px] bg-white border border-[#eee8dc] text-[11.5px] text-[#302c25] tnum"
                    >
                      {nd.name}
                      {nd.count !== undefined ? ` (${nd.count})` : ''}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-[12px] text-[#969081]">
                在这里查找历史对话、微信记录与便签。
              </div>
            )}
          </div>

          {/* Quick LBM Memo */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleQuickMemo();
            }}
            className="pt-2.5 border-t border-[#eee8dc] space-y-1.5 shrink-0"
          >
            <div className="flex gap-2">
              <input
                type="text"
                value={quickMemo}
                onChange={(e) => setQuickMemo(e.target.value)}
                placeholder="随手记一条永久备忘写入 LBM（例如：偏好、客户约定、重要结论）…"
                className="flex-1 min-w-0 rounded-xl border border-[#e5dfd5] bg-[#fffaf6] focus:bg-white px-3.5 py-2 text-[12.5px] text-[#302c25] outline-none focus:border-[#ff9955]"
              />
              <button
                type="submit"
                disabled={memoSaving || !quickMemo.trim()}
                className="px-3.5 py-2 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-50 text-white text-[12px] font-semibold cursor-pointer shrink-0"
              >
                {memoSaving ? '写入中…' : '记入 LBM'}
              </button>
            </div>
            {memoSaved && <div className="text-[11.5px] text-[#d97630] font-medium">{memoSaved}</div>}
          </form>
        </section>
      </div>
    </div>
  );
}
