import { useEffect, useState } from 'react';
import {
  Check,
  Database,
  Download,
  ExternalLink,
  Loader2,
  Search,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { RichResultView } from './RichResultView';
import {
  api,
  tauriInvoke,
  type WechatArticleFull,
  type WechatArticleMeta,
  type WechatSearchHit,
} from '../lib/api';

export function WechatPanel({ onCountChange }: { onCountChange?: (count: number) => void }) {
  const [articles, setArticles] = useState<WechatArticleMeta[]>([]);
  const [selected, setSelected] = useState<WechatArticleFull | null>(null);
  const [loadingArticle, setLoadingArticle] = useState(false);

  const [input, setInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [fetchingUrl, setFetchingUrl] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<WechatSearchHit[]>([]);
  const [statusMsg, setStatusMsg] = useState('');
  const [filterText, setFilterText] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const loadList = async () => {
    try {
      const res = await api.listWechatArticles();
      setArticles(res.items);
      onCountChange?.(res.items.length);
      if (res.items.length > 0 && !selected) {
        void openArticle(res.items[0]!.id);
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  const openArticle = async (id: string) => {
    setLoadingArticle(true);
    try {
      const res = await api.getWechatArticle(id);
      setSelected(res.article);
    } finally {
      setLoadingArticle(false);
    }
  };

  const handleSearch = async () => {
    const q = input.trim();
    if (!q || searching) return;
    if (/^https?:\/\//i.test(q)) {
      await handleFetch(q);
      return;
    }
    setSearching(true);
    setStatusMsg('');
    try {
      const res = await api.searchWechat(q);
      setSearchHits(res.hits);
      if (res.note) setStatusMsg(res.note);
      else setStatusMsg(`通过 ${res.engine} 找到 ${res.hits.length} 篇相关文章，点击右侧按钮即可抓全文入库`);
    } catch (err) {
      setStatusMsg(`搜索失败：${(err as Error).message}`);
    } finally {
      setSearching(false);
    }
  };

  const handleFetch = async (targetUrl?: string) => {
    const url = (targetUrl ?? input).trim();
    if (!url || fetchingUrl) return;
    setFetchingUrl(url);
    setStatusMsg('');
    try {
      const res = await api.fetchWechatArticle(url);
      setArticles(res.items);
      onCountChange?.(res.items.length);
      setSelected(res.article);
      if (!targetUrl) setInput('');
      setStatusMsg(`已永久抓取入库：《${res.article.title}》（${res.article.account}）`);
    } catch (err) {
      setStatusMsg(`抓取失败：${(err as Error).message}`);
    } finally {
      setFetchingUrl(null);
    }
  };

  const handleSyncLbm = async (id: string) => {
    setSyncingId(id);
    try {
      const res = await api.syncWechatToLbm(id);
      setArticles(res.items);
      if (selected && selected.id === id) {
        setSelected({ ...selected, syncedToLbm: res.ok ? true : selected.syncedToLbm });
      }
      setStatusMsg(res.ok ? '已归档至 LBM 知识库，将参与每日 18:00 主人画像进化' : `同步失败：${res.output}`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await api.deleteWechatArticle(id);
    setArticles(res.items);
    onCountChange?.(res.items.length);
    if (selected?.id === id) {
      setSelected(null);
      if (res.items.length > 0) void openArticle(res.items[0]!.id);
    }
  };

  const handleTurnToNote = async (art: WechatArticleFull) => {
    const { note } = await api.createNote({
      title: art.title.slice(0, 18),
      content: `【${art.account}】\n${art.digest}\n\n原文：${art.url}`,
      visible: true,
    });
    await tauriInvoke('open_note_window', { note });
    setStatusMsg('已生成桌面便签');
  };

  const filteredArticles = filterText.trim()
    ? articles.filter(
        (a) =>
          a.title.toLowerCase().includes(filterText.toLowerCase()) ||
          a.account.toLowerCase().includes(filterText.toLowerCase()),
      )
    : articles;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-6 gap-4 overflow-hidden">
      <header className="pb-3 border-b border-[#eceef2] shrink-0">
        <h1 className="text-[17px] font-bold text-[#141416]">微信公众号采集与阅读库（dsh-search）</h1>
        <p className="text-[12px] text-[#6b7280] mt-0.5">
          粘贴 <span className="font-mono text-[#141416]">mp.weixin.qq.com</span> 链接免 Key 直抓纯净 Markdown，或搜狗微信关键词搜文 · 本地防删存档 + 30 秒 AI 速读
        </p>
      </header>

      {/* Dual Search / Direct Fetch Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSearch();
        }}
        className="flex gap-2 shrink-0"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="粘贴公众号文章链接（https://mp.weixin.qq.com/s/...），或输入关键词/公众号名搜索…"
          className="flex-1 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-3.5 py-2 text-xs outline-none focus:border-[#d95d39] focus:bg-white"
        />
        <button
          type="button"
          disabled={searching || !input.trim()}
          onClick={() => void handleSearch()}
          className="px-3.5 py-2 rounded-xl bg-[#1f1b18] hover:bg-[#322c27] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
          搜公众号文章
        </button>
        <button
          type="button"
          disabled={!!fetchingUrl || !input.trim()}
          onClick={() => void handleFetch()}
          className="px-3.5 py-2 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          {fetchingUrl === input.trim() && fetchingUrl ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          抓原文入库
        </button>
      </form>

      {statusMsg && (
        <div className="px-3.5 py-2 rounded-xl bg-[#fff5eb] border border-[#fed7aa] text-xs text-[#9a3412] font-medium shrink-0">
          {statusMsg}
        </div>
      )}

      {/* Search Hits Drawer (when searching by keyword) */}
      {searchHits.length > 0 && (
        <div className="rounded-2xl border border-[#e5e7eb] bg-[#fafbfc] p-3 space-y-2 max-h-[175px] overflow-y-auto shrink-0">
          <div className="flex items-center justify-between text-[11px] font-bold text-[#525866]">
            <span>搜索结果（{searchHits.length} 篇）</span>
            <button
              type="button"
              onClick={() => setSearchHits([])}
              className="text-[#9ca3af] hover:text-[#141416] cursor-pointer"
            >
              清空结果
            </button>
          </div>
          <div className="space-y-1.5">
            {searchHits.map((h, i) => (
              <div
                key={`${h.url}-${i}`}
                className="rounded-xl bg-white border border-[#eceef2] px-3 py-2 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#141416] truncate">{h.title}</div>
                  {h.snippet && <div className="text-[11px] text-[#6b7280] truncate mt-0.5">{h.snippet}</div>}
                </div>
                {h.url && (
                  <button
                    type="button"
                    disabled={fetchingUrl === h.url}
                    onClick={() => void handleFetch(h.url)}
                    className="px-2.5 py-1 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {fetchingUrl === h.url ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    抓全文
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Master-Detail Local Reader */}
      <div className="flex-1 grid grid-cols-12 gap-4 min-h-0">
        {/* Left List */}
        <div className="col-span-4 rounded-2xl border border-[#e6e8ed] bg-[#fafbfc] p-3 flex flex-col gap-2.5 min-h-0">
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={`筛选已收藏文章（共 ${articles.length} 篇）…`}
            className="rounded-lg border border-[#e5e7eb] bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#d95d39]"
          />

          <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
            {filteredArticles.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#9ca3af] space-y-1">
                <div>还没有抓取过公众号文章</div>
                <div className="text-[11px]">贴一条微信链接或搜一个关键词试试</div>
              </div>
            ) : (
              filteredArticles.map((art) => {
                const isSel = selected?.id === art.id;
                return (
                  <div
                    key={art.id}
                    onClick={() => void openArticle(art.id)}
                    className={`rounded-xl border p-3 space-y-1.5 cursor-pointer transition-colors ${
                      isSel
                        ? 'border-[#fed7aa] bg-[#fffaf5]'
                        : 'border-[#eceef2] bg-white hover:border-[#d6dae1]'
                    }`}
                  >
                    <div className="text-[12.5px] font-bold text-[#141416] line-clamp-2 leading-snug">
                      {art.title}
                    </div>
                    <div className="flex items-center justify-between text-[10.5px] text-[#6b7280]">
                      <span className="truncate font-medium">{art.account}</span>
                      <span className="shrink-0">{art.syncedToLbm ? '✓ 已入 LBM' : art.publishedAt.slice(0, 10)}</span>
                    </div>
                    {art.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {art.tags.slice(0, 3).map((t) => (
                          <span key={t} className="text-[9.5px] px-1.5 py-0.2 rounded bg-[#f3f4f6] text-[#525866]">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Reader */}
        <div className="col-span-8 rounded-2xl border border-[#e6e8ed] bg-white p-4 flex flex-col min-h-0 overflow-hidden">
          {loadingArticle ? (
            <div className="flex-1 flex items-center justify-center text-xs text-[#6b7280] gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              加载正文…
            </div>
          ) : !selected ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-[#9ca3af] gap-2">
              <div className="text-sm font-semibold text-[#525866]">公众号纯净阅读器</div>
              <div>抓取后的文章会永久保存在本地 Markdown 库，不怕公众号删文，支持一键归档进 LBM</div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col min-h-0 gap-3">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#f1f3f5] shrink-0">
                <div className="min-w-0">
                  <h2 className="text-[15px] font-bold text-[#141416] leading-snug">{selected.title}</h2>
                  <div className="text-[11px] text-[#6b7280] mt-1 flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#374151]">{selected.account}</span>
                    {selected.publishedAt && <span>· {selected.publishedAt}</span>}
                    <span>· {selected.charCount} 字</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={syncingId === selected.id}
                    onClick={() => void handleSyncLbm(selected.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                      selected.syncedToLbm
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-[#f7f8fa] hover:bg-[#eceef2] text-[#374151]'
                    }`}
                  >
                    {syncingId === selected.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : selected.syncedToLbm ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Database className="w-3 h-3 text-[#d95d39]" />
                    )}
                    {selected.syncedToLbm ? '已入 LBM' : '存入 LBM'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTurnToNote(selected)}
                    className="px-2.5 py-1 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <StickyNote className="w-3 h-3" />
                    转便签
                  </button>
                  <button
                    type="button"
                    onClick={() => void api.openExternal(selected.url)}
                    className="p-1.5 rounded-lg hover:bg-[#f3f4f6] text-[#6b7280] cursor-pointer"
                    title="浏览器打开原文"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(selected.id)}
                    className="p-1.5 rounded-lg hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                    title="删除存档"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-3 pr-1 select-text">
                {selected.digest && (
                  <div className="rounded-xl bg-[#fff8f1] border-l-[3px] border-[#d95d39] px-3.5 py-2.5 text-[12px] text-[#5c2c16] whitespace-pre-wrap leading-relaxed">
                    <div className="font-bold text-[#9a3412] mb-1">AI 30 秒速读要点</div>
                    {selected.digest}
                  </div>
                )}
                <RichResultView answer={selected.markdown} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
