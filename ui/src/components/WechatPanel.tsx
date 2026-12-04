import { useEffect, useState } from 'react';
import {
  Check,
  Database,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { RichResultView } from './RichResultView';
import {
  api,
  tauriInvoke,
  type LiveCardPayload,
  type WechatArticleFull,
  type WechatArticleMeta,
  type WechatDailyReport,
  type WechatSearchHit,
  type WechatVaultStatusResponse,
} from '../lib/api';

const KIND_BADGE: Record<string, { label: string; cls: string }> = {
  forward: { label: '合并转发', cls: 'bg-[#f1f3f7] text-[#363c48]' },
  image: { label: '截图OCR', cls: 'bg-[#fff5f2] text-[#b84523]' },
  link: { label: '链接', cls: 'bg-[#eff6ff] text-[#1d4ed8]' },
  favorite: { label: '微信收藏', cls: 'bg-emerald-50 text-emerald-700' },
  pending: { label: '待回复', cls: 'bg-rose-50 text-rose-700' },
  file: { label: '文件', cls: 'bg-[#eef1f5] text-[#545b6b]' },
  text: { label: '消息', cls: 'bg-[#f4f6f9] text-[#545b6b]' },
};

export function WechatPanel({ onCountChange }: { onCountChange?: (count: number) => void }) {
  const [subTab, setSubTab] = useState<'oa' | 'vault'>('oa');

  // ── Sub-tab 1: Official Account Reader ──────────────────────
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

  // ── Sub-tab 2: Local WeChat Vault & Daily Report ────────────
  const [vault, setVault] = useState<WechatVaultStatusResponse | null>(null);
  const [activeReport, setActiveReport] = useState<WechatDailyReport | null>(null);
  const [showVaultConfig, setShowVaultConfig] = useState(false);
  const [vaultSyncing, setVaultSyncing] = useState(false);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoverOut, setDiscoverOut] = useState('');
  const [vaultMsg, setVaultMsg] = useState('');

  // Editable vault config drafts
  const [sourceIdDraft, setSourceIdDraft] = useState('');
  const [allowChatsDraft, setAllowChatsDraft] = useState('');
  const [mediaDirDraft, setMediaDirDraft] = useState('');
  const [imgEnabledDraft, setImgEnabledDraft] = useState(true);
  const [syncFavDraft, setSyncFavDraft] = useState(true);
  const [syncPendingDraft, setSyncPendingDraft] = useState(true);
  const [redactDraft, setRedactDraft] = useState(true);
  const [cleanupDraft, setCleanupDraft] = useState(true);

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

  const loadVault = async () => {
    try {
      const st = await api.getWechatVaultStatus();
      setVault(st);
      if (st.config) {
        setSourceIdDraft(st.config.sourceId || '');
        setAllowChatsDraft((st.config.privacy.allowChats ?? []).join(', '));
        setMediaDirDraft(st.config.images?.mediaDir || '');
        setImgEnabledDraft(st.config.images?.enabled !== false);
        setSyncFavDraft(st.config.privacy.syncFavorites !== false);
        setSyncPendingDraft(st.config.privacy.syncPending !== false);
        setRedactDraft(st.config.privacy.redactSensitive !== false);
        setCleanupDraft(st.config.cleanupOldSnapshots !== false);
      }
      if (st.reports.length > 0 && !activeReport) {
        setActiveReport(st.reports[0]!);
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void loadList();
    void loadVault();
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
      setStatusMsg(res.ok ? '已仅同步 30 秒摘要进 LBM（完整正文保留在本地，不撑爆记忆库）' : `同步失败：${res.output}`);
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

  const handleTurnToNote = async (title: string, content: string) => {
    const { note } = await api.createNote({
      title: title.slice(0, 18),
      content,
      visible: true,
    });
    await tauriInvoke('open_note_window', { note });
    setStatusMsg('已生成桌面便签');
    setVaultMsg('已转为桌面便签');
  };

  const handlePopReportCard = async (rep: WechatDailyReport) => {
    const payload: LiveCardPayload = {
      id: `card_${Date.now()}`,
      question: rep.title,
      answer: rep.markdown,
      streaming: false,
      route: 'kernel',
      confidence: 0.92,
      evidence: [{ grade: 'aggregate', label: `微信标准化沉淀 (${rep.eventsCount} 条)` }],
      createdAt: Date.now(),
    };
    await tauriInvoke('show_live_card', { payload });
  };

  // ── Vault Actions ───────────────────────────────────────────
  const handleDiscover = async () => {
    setDiscovering(true);
    setDiscoverOut('');
    try {
      const res = await api.discoverWechatAccounts();
      setDiscoverOut(res.stdout || res.stderr || '未发现本机微信数据目录');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSaveVaultConfig = async () => {
    if (!vault?.config) return;
    const allowChats = allowChatsDraft
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await api.saveWechatVaultConfig({
      sourceId: sourceIdDraft.trim(),
      cleanupOldSnapshots: cleanupDraft,
      privacy: {
        ...vault.config.privacy,
        allowChats,
        syncFavorites: syncFavDraft,
        syncPending: syncPendingDraft,
        redactSensitive: redactDraft,
      },
      images: {
        ...vault.config.images,
        enabled: imgEnabledDraft,
        strategy: 'A',
        mediaDir: mediaDirDraft.trim() || vault.config.images?.mediaDir || '',
      },
    });
    if (res.ok) {
      setVaultMsg('已保存白名单与方案 A 图片策略配置');
      setShowVaultConfig(false);
      await loadVault();
    } else {
      setVaultMsg(`保存失败：${res.error}`);
    }
  };

  const handleVaultSync = async () => {
    if (vaultSyncing) return;
    setVaultSyncing(true);
    setVaultMsg('正在执行增量微信标准化抽取（含合并转发展开与方案 A 截图 OCR/WebP 归档）…');
    try {
      const res = await api.syncWechatVault();
      if (!res.ok) {
        setVaultMsg(`同步未完成：${res.error || '请检查微信是否已登录以及 sourceId 是否已配置'}`);
      } else {
        const st = res.stats ?? {};
        setVaultMsg(
          `同步完成：新增标准化事件 ${st.eventsExtracted ?? 0} 条（合并转发 ${st.forwardsExpanded ?? 0} 条 · 截图 WebP ${st.imagesArchived ?? 0} 张），写入 LBM ${st.lbmBlocksSynced ?? 0} 块`,
        );
        await loadVault();
      }
    } catch (err) {
      setVaultMsg(`同步失败：${(err as Error).message}`);
    } finally {
      setVaultSyncing(false);
    }
  };

  const handleGenerateReport = async () => {
    if (generatingReport) return;
    setGeneratingReport(true);
    setVaultMsg('正在汇总今日标准化微信事件、合并转发、截图 OCR 与收藏生成日报…');
    try {
      const res = await api.generateWechatReport();
      setActiveReport(res.report);
      setVault((prev) => (prev ? { ...prev, reports: res.reports } : prev));
      setVaultMsg(`已生成《${res.report.title}》，日报摘要已自动归档 LBM`);
    } catch (err) {
      setVaultMsg(`生成日报失败：${(err as Error).message}`);
    } finally {
      setGeneratingReport(false);
    }
  };

  const filteredArticles = filterText.trim()
    ? articles.filter(
        (a) =>
          a.title.toLowerCase().includes(filterText.toLowerCase()) ||
          a.account.toLowerCase().includes(filterText.toLowerCase()),
      )
    : articles;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-4 sm:p-5 gap-3.5 overflow-hidden bg-[#f2f3f6]/40">
      <header className="flex flex-wrap items-center justify-between pb-3 border-b border-[#e2e5ec] gap-2 min-w-0 shrink-0">
        <div className="min-w-0 flex-1">
          <h1 className="text-[16px] font-bold text-[#161922] tracking-tight truncate">微信中心（公众号阅读 &amp; 聊天沉淀日报）</h1>
          <p className="text-[12px] text-[#545b6b] mt-0.5 truncate">
            公众号全文本地防删存档（LBM 仅存 30 秒摘要） · 本地聊天标准化沉淀（支持合并转发 + 方案 A 截图 OCR/WebP）
          </p>
        </div>

        <div className="flex items-center gap-1 bg-[#e8ebf0] p-1 rounded-xl text-xs shrink-0">
          <button
            type="button"
            onClick={() => setSubTab('oa')}
            className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors whitespace-nowrap ${
              subTab === 'oa' ? 'bg-[#181c26] text-white shadow-xs font-semibold' : 'text-[#545b6b] hover:text-[#161922]'
            }`}
          >
            公众号阅读 ({articles.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('vault')}
            className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors whitespace-nowrap ${
              subTab === 'vault' ? 'bg-[#181c26] text-white shadow-xs font-semibold' : 'text-[#545b6b] hover:text-[#161922]'
            }`}
          >
            聊天沉淀 &amp; 每日日报 ({vault?.reports.length ?? 0})
          </button>
        </div>
      </header>

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 1: 公众号阅读
      ═══════════════════════════════════════════════════════════ */}
      {subTab === 'oa' && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearch();
            }}
            className="flex flex-wrap sm:flex-nowrap gap-2 shrink-0 min-w-0"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="粘贴公众号文章链接（https://mp.weixin.qq.com/s/...），或输入关键词搜索（灵动岛/深度提问搜到的也会自动入库）…"
              className="flex-1 min-w-[200px] rounded-xl border border-[#cfd4df] bg-white px-3.5 py-2 text-xs text-[#161922] outline-none focus:border-[#d95d39]"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={searching || !input.trim()}
                onClick={() => void handleSearch()}
                className="px-3.5 py-2 rounded-xl bg-[#181c26] hover:bg-[#262c3a] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                搜公众号文章
              </button>
              <button
                type="button"
                disabled={!!fetchingUrl || !input.trim()}
                onClick={() => void handleFetch()}
                className="px-3.5 py-2 rounded-xl bg-[#d95d39] hover:bg-[#c54e2b] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {fetchingUrl === input.trim() && fetchingUrl ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                抓原文入库
              </button>
            </div>
          </form>

          {statusMsg && (
            <div className="px-3.5 py-2 rounded-xl bg-[#fff5f2] border border-[#f3c4b5] text-xs text-[#b84523] font-medium shrink-0">
              {statusMsg}
            </div>
          )}

          {searchHits.length > 0 && (
            <div className="rounded-xl border border-[#e2e5ec] bg-white p-3 space-y-2 max-h-[175px] overflow-y-auto shrink-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <div className="flex items-center justify-between text-[11px] font-bold text-[#545b6b]">
                <span>搜索结果（{searchHits.length} 篇）</span>
                <button
                  type="button"
                  onClick={() => setSearchHits([])}
                  className="text-[#838b9c] hover:text-[#161922] cursor-pointer"
                >
                  清空结果
                </button>
              </div>
              <div className="space-y-1.5">
                {searchHits.map((h, i) => (
                  <div
                    key={`${h.url}-${i}`}
                    className="rounded-xl bg-[#f7f8fa] border border-[#e2e5ec] px-3 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#161922] truncate">{h.title}</div>
                      {h.snippet && <div className="text-[11px] text-[#545b6b] truncate mt-0.5">{h.snippet}</div>}
                    </div>
                    {h.url && (
                      <button
                        type="button"
                        disabled={fetchingUrl === h.url}
                        onClick={() => void handleFetch(h.url)}
                        className="px-2.5 py-1 rounded-lg bg-[#fff5f2] hover:bg-[#fde8e1] border border-[#f3c4b5] text-[#b84523] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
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

          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-3.5 min-h-0">
            <div className="md:col-span-4 min-w-0 rounded-xl border border-[#e2e5ec] bg-white p-3 flex flex-col gap-2.5 min-h-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={`筛选已收藏文章（共 ${articles.length} 篇）…`}
                className="rounded-lg border border-[#cfd4df] bg-[#f7f8fa] focus:bg-white px-2.5 py-1.5 text-xs text-[#161922] outline-none focus:border-[#d95d39]"
              />

              <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                {filteredArticles.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#838b9c] space-y-1">
                    <div>还没有抓取过公众号文章</div>
                    <div className="text-[11px]">贴一条微信链接，或在灵动岛/深度提问里搜公众号都会自动入库</div>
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
                            ? 'border-[#f3c4b5] bg-[#fffaf8]'
                            : 'border-[#e2e5ec] bg-[#f7f8fa]/70 hover:border-[#cfd4df] hover:bg-white'
                        }`}
                      >
                        <div className="text-[12.5px] font-bold text-[#161922] line-clamp-2 leading-snug">
                          {art.title}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#545b6b]">
                          <span className="truncate font-medium">{art.account}</span>
                          <span className="shrink-0 text-[#838b9c]">{art.syncedToLbm ? '✓ 摘要已入 LBM' : art.publishedAt.slice(0, 10)}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="md:col-span-8 min-w-0 rounded-xl border border-[#e2e5ec] bg-white p-4 flex flex-col min-h-0 overflow-hidden shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              {loadingArticle ? (
                <div className="flex-1 flex items-center justify-center text-xs text-[#545b6b] gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  加载正文…
                </div>
              ) : !selected ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-[#838b9c] gap-2">
                  <div className="text-sm font-semibold text-[#545b6b]">公众号纯净阅读器</div>
                  <div>完整正文永久保存在本地 Markdown 库；点「存摘要入 LBM」只写 30 秒摘要，绝不撑爆记忆库</div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col min-h-0 gap-3 min-w-0">
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#e2e5ec] shrink-0 min-w-0">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-[15px] font-bold text-[#161922] leading-snug break-words">{selected.title}</h2>
                      <div className="text-[11px] text-[#545b6b] mt-1 flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#161922]">{selected.account}</span>
                        {selected.publishedAt && <span>· {selected.publishedAt}</span>}
                        <span>· {selected.charCount} 字</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={syncingId === selected.id}
                        onClick={() => void handleSyncLbm(selected.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                          selected.syncedToLbm
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] text-[#161922]'
                        }`}
                      >
                        {syncingId === selected.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : selected.syncedToLbm ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Database className="w-3 h-3 text-[#d95d39]" />
                        )}
                        {selected.syncedToLbm ? '摘要已入 LBM' : '存摘要入 LBM'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleTurnToNote(
                            selected.title,
                            `【${selected.account}】\n${selected.digest}\n\n原文：${selected.url}`,
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#fff5f2] hover:bg-[#fde8e1] border border-[#f3c4b5] text-[#b84523] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <StickyNote className="w-3 h-3" />
                        转便签
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.openExternal(selected.url)}
                        className="p-1.5 rounded-lg hover:bg-[#eff1f5] text-[#545b6b] cursor-pointer"
                        title="浏览器打开原文"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(selected.id)}
                        className="p-1.5 rounded-lg hover:bg-red-50 text-[#838b9c] hover:text-red-600 cursor-pointer"
                        title="删除存档"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto space-y-3 pr-1 select-text min-w-0">
                    {selected.digest && (
                      <div className="rounded-xl bg-[#fffaf8] border-l-[3px] border-[#d95d39] px-3.5 py-2.5 text-[12px] text-[#545b6b] whitespace-pre-wrap leading-relaxed">
                        <div className="font-bold text-[#b84523] mb-1">AI 30 秒速读要点（仅此摘要同步 LBM）</div>
                        {selected.digest}
                      </div>
                    )}
                    <RichResultView answer={selected.markdown} />
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════
          SUB-TAB 2: 聊天沉淀 & 每日日报 (方案 A 图片 WebP + 合并转发标准化)
      ═══════════════════════════════════════════════════════════ */}
      {subTab === 'vault' && (
        <div className="flex-1 flex flex-col min-h-0 gap-3 overflow-hidden">
          {!vault?.installed ? (
            <div className="rounded-xl border border-[#e2e5ec] bg-white p-6 text-center space-y-2 text-xs text-[#545b6b]">
              <div className="text-sm font-bold text-[#161922]">本机未检测到独立微信同步桥（可选挂载）</div>
              <div>
                为保持小葫芦轻量干净与零杀软风控，微信本地数据库解析放在独立的 <span className="font-mono">wechat-lbm-bridge</span> 目录中。装好后这里会自动亮起一键同步与微信日报。
              </div>
            </div>
          ) : (
            <>
              {/* Control Bar */}
              <div className="rounded-xl border border-[#e2e5ec] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0 min-w-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="font-bold text-[#161922]">独立微信标准化同步桥</span>
                    <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                      ● 就绪 · 方案 A（OCR进LBM + 截图WebP独立存）
                    </span>
                    <span className="text-[10.5px] text-[#545b6b] font-mono tnum">
                      今日 {vault.todayEventsCount ?? 0} 事件 · 累计 {vault.totalSynced ?? 0} 块 · 归档 {vault.totalImagesArchived ?? 0} 图
                    </span>
                  </div>
                  <div className="text-[11px] text-[#545b6b] truncate">
                    白名单：{vault.config?.privacy.allowChats?.length ? vault.config.privacy.allowChats.join('、') : '仅微信收藏 + 待回复检查（点右侧配置添加群聊）'} · 图片目录：{vault.config?.images?.mediaDir}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowVaultConfig((v) => !v)}
                    className="px-2.5 py-1.5 rounded-xl border border-[#cfd4df] bg-white hover:bg-[#eff1f5] text-[#161922] text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Settings2 className="w-3.5 h-3.5 text-[#545b6b]" />
                    白名单与配置
                  </button>
                  <button
                    type="button"
                    disabled={vaultSyncing}
                    onClick={() => void handleVaultSync()}
                    className="px-3 py-1.5 rounded-xl bg-[#181c26] hover:bg-[#262c3a] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {vaultSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    {vaultSyncing ? '同步中…' : '增量同步进 LBM'}
                  </button>
                  <button
                    type="button"
                    disabled={generatingReport}
                    onClick={() => void handleGenerateReport()}
                    className="px-3.5 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#c54e2b] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {generatingReport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    {generatingReport ? '写日报中…' : '一键生成今日微信日报'}
                  </button>
                </div>
              </div>

              {vaultMsg && (
                <div className="px-3.5 py-2 rounded-xl bg-[#fff5f2] border border-[#f3c4b5] text-xs text-[#b84523] font-medium shrink-0">
                  {vaultMsg}
                </div>
              )}

              {/* Visual Allowlist & Strategy A Config Drawer */}
              {showVaultConfig && (
                <div className="rounded-xl border border-[#f3c4b5] bg-[#fffaf8] p-4 space-y-3 text-xs shrink-0 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#b84523]">微信同步白名单 &amp; 方案 A 图片防膨胀配置</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={discovering}
                        onClick={() => void handleDiscover()}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#f3c4b5] text-[#b84523] font-medium cursor-pointer"
                      >
                        {discovering ? '扫描中…' : '发现本机微信 sourceId'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.openExternal(mediaDirDraft)}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#e2e5ec] text-[#545b6b] flex items-center gap-1 cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" />
                        打开图片目录
                      </button>
                    </div>
                  </div>

                  {discoverOut && (
                    <pre className="p-2.5 rounded-xl bg-white border border-[#e2e5ec] text-[10.5px] font-mono text-[#161922] max-h-[90px] overflow-auto whitespace-pre-wrap">
                      {discoverOut}
                    </pre>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#545b6b] block mb-1">本机账号 sourceId</label>
                      <input
                        type="text"
                        value={sourceIdDraft}
                        onChange={(e) => setSourceIdDraft(e.target.value)}
                        placeholder="点上方「发现本机微信」获取"
                        className="w-full rounded-lg border border-[#cfd4df] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#545b6b] block mb-1">允许同步的群聊/联系人白名单（逗号分隔）</label>
                      <input
                        type="text"
                        value={allowChatsDraft}
                        onChange={(e) => setAllowChatsDraft(e.target.value)}
                        placeholder="如：AI效率群, 项目交付群"
                        className="w-full rounded-lg border border-[#cfd4df] bg-white px-2.5 py-1.5 text-[11px] text-[#161922] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#545b6b] block mb-1">方案 A 独立 WebP 图片归档目录</label>
                      <input
                        type="text"
                        value={mediaDirDraft}
                        onChange={(e) => setMediaDirDraft(e.target.value)}
                        placeholder="留空使用默认 ~/.xiaohulu/wechat-media（或填独立媒体目录）"
                        className="w-full rounded-lg border border-[#cfd4df] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <div className="flex items-center gap-4 flex-wrap text-[11.5px] text-[#545b6b]">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={imgEnabledDraft} onChange={(e) => setImgEnabledDraft(e.target.checked)} className="accent-[#d95d39]" />
                        启用截图 OCR + WebP 压缩（过滤表情包）
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={syncFavDraft} onChange={(e) => setSyncFavDraft(e.target.checked)} className="accent-[#d95d39]" />
                        同步微信收藏
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={syncPendingDraft} onChange={(e) => setSyncPendingDraft(e.target.checked)} className="accent-[#d95d39]" />
                        漏看待回复雷达
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={redactDraft} onChange={(e) => setRedactDraft(e.target.checked)} className="accent-[#d95d39]" />
                        手机号/证件脱敏
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={cleanupDraft} onChange={(e) => setCleanupDraft(e.target.checked)} className="accent-[#d95d39]" />
                        用完自动清理旧大快照
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleSaveVaultConfig()}
                      className="px-4 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#c54e2b] text-white font-semibold cursor-pointer"
                    >
                      保存配置
                    </button>
                  </div>
                </div>
              )}

              {/* Master-Detail: Left (Reports + Today Events) | Right (Report Markdown Viewer) */}
              <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-3.5 min-h-0">
                <div className="md:col-span-4 min-w-0 rounded-xl border border-[#e2e5ec] bg-white p-3 flex flex-col gap-3 min-h-0 overflow-y-auto shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-[#545b6b]">历史微信日报（{vault.reports.length}）</div>
                    {vault.reports.length === 0 ? (
                      <div className="text-[11px] text-[#838b9c] py-2">还没有生成过微信日报，点右上角一键生成</div>
                    ) : (
                      vault.reports.map((rep) => (
                        <div
                          key={rep.id}
                          onClick={() => setActiveReport(rep)}
                          className={`rounded-xl border px-3 py-2 cursor-pointer flex items-center justify-between gap-2 text-xs ${
                            activeReport?.id === rep.id
                              ? 'border-[#f3c4b5] bg-[#fffaf8] font-semibold text-[#b84523]'
                              : 'border-[#e2e5ec] bg-[#f7f8fa]/70 hover:border-[#cfd4df] hover:bg-white'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate">{rep.title}</div>
                            <div className="text-[10px] text-[#838b9c]">
                              {rep.eventsCount} 条素材 {rep.syncedToLbm ? '· ✓ 已入 LBM' : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const res = await api.deleteWechatReport(rep.id);
                              setVault((prev) => (prev ? { ...prev, reports: res.reports } : prev));
                              if (activeReport?.id === rep.id) setActiveReport(res.reports[0] ?? null);
                            }}
                            className="p-1 text-[#838b9c] hover:text-red-600 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-[#e2e5ec]">
                    <div className="text-[11px] font-bold text-[#545b6b]">
                      今日标准化沉淀事件（{vault.todayEvents.length}）
                    </div>
                    {vault.todayEvents.length === 0 ? (
                      <div className="text-[11px] text-[#838b9c]">今日暂无同步事件（支持合并转发展开与截图 OCR）</div>
                    ) : (
                      vault.todayEvents.slice(0, 20).map((ev) => {
                        const kb = KIND_BADGE[ev.kind] ?? KIND_BADGE.text!;
                        return (
                          <div
                            key={ev.id}
                            className="rounded-xl border border-[#e2e5ec] bg-[#f7f8fa]/70 p-2.5 space-y-1 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className={`text-[9.5px] px-1.5 py-0.2 rounded font-semibold shrink-0 ${kb.cls}`}>
                                {kb.label}
                              </span>
                              <span className="text-[10px] text-[#838b9c] truncate">{ev.chat} · {ev.time}</span>
                            </div>
                            <div className="text-[#161922] line-clamp-2 leading-snug">{ev.summary}</div>
                            {ev.mediaPath && (
                              <button
                                type="button"
                                onClick={() => void api.openExternal(ev.mediaPath!)}
                                className="text-[10px] text-[#2563eb] hover:underline flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3 h-3" />
                                查看压缩 WebP 截图 ↗
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="md:col-span-8 min-w-0 rounded-xl border border-[#e2e5ec] bg-white p-4 flex flex-col min-h-0 overflow-hidden shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                  {!activeReport ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 text-xs text-[#838b9c]">
                      <FileText className="w-9 h-9 text-[#d95d39]/60" />
                      <div className="text-sm font-semibold text-[#545b6b]">微信每日日报阅读台</div>
                      <div className="max-w-md leading-relaxed">
                        点击右上角「增量同步进 LBM」沉淀聊天、合并转发与带文字截图后，点击「一键生成今日微信日报」，3 秒钟自动提炼漏看待回复、群聊干货与下一步待办。
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 flex flex-col min-h-0 gap-3 min-w-0">
                      <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-[#e2e5ec] shrink-0 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="text-[15px] font-bold text-[#161922] break-words">{activeReport.title}</div>
                          <div className="text-[11px] text-[#545b6b]">
                            基于 {activeReport.eventsCount} 条标准化素材生成 {activeReport.syncedToLbm ? '· 已归档 LBM' : ''}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handlePopReportCard(activeReport)}
                            className="px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] text-[#161922] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            甩出活卡片
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTurnToNote(activeReport.title, activeReport.markdown)}
                            className="px-2.5 py-1 rounded-lg bg-[#fff5f2] hover:bg-[#fde8e1] border border-[#f3c4b5] text-[#b84523] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <StickyNote className="w-3 h-3" />
                            转便签
                          </button>
                        </div>
                      </div>
                      <div className="flex-1 overflow-y-auto pr-1 select-text min-w-0">
                        <RichResultView answer={activeReport.markdown} />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
