import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Database,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  StickyNote,
  Trash2,
  Wrench,
} from 'lucide-react';
import { RichResultView } from './RichResultView';
import { markdownToPlainOneLine, stripDuplicateArticleHeader } from '../lib/markdown';
import {
  api,
  tauriInvoke,
  type LiveCardPayload,
  type WechatArticleFull,
  type WechatArticleMeta,
  type WechatDailyReport,
  type WechatReportFailure,
  type WechatSearchHit,
  type WechatSessionItem,
  type WechatVaultStatusResponse,
} from '../lib/api';

const CHAT_TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  group: { label: '群聊', cls: 'bg-[#fff3e6] text-[#d97630]' },
  private: { label: '私聊', cls: 'bg-[#e8f3ff] text-[#1679d1]' },
  pending: { label: '待回复', cls: 'bg-rose-50 text-rose-700' },
  favorite: { label: '收藏', cls: 'bg-[#e9f5ec] text-[#2f7d46]' },
};

const KIND_BADGE: Record<string, { label: string; cls: string }> = {
  forward: { label: '合并转发', cls: 'bg-[#f1f3f7] text-[#363c48]' },
  image: { label: '截图OCR', cls: 'bg-[#fff3e6] text-[#d97630]' },
  link: { label: '链接', cls: 'bg-[#eff6ff] text-[#1d4ed8]' },
  favorite: { label: '微信收藏', cls: 'bg-emerald-50 text-emerald-700' },
  pending: { label: '待回复', cls: 'bg-rose-50 text-rose-700' },
  file: { label: '文件', cls: 'bg-[#eef1f5] text-[#6f685c]' },
  text: { label: '消息', cls: 'bg-[#f4f6f9] text-[#6f685c]' },
};

function getReportArchiveState(rep: WechatDailyReport): 'archived' | 'failed' | 'pending' | 'unsynced' {
  if (rep.lbmArchiveStatus === 'archived' || rep.syncedToLbm) return 'archived';
  if (rep.lbmArchiveStatus === 'failed') return 'failed';
  if (rep.lbmArchiveStatus === 'pending') return 'pending';
  return 'unsynced';
}

function reportArchiveSuffix(rep: WechatDailyReport, scope: 'list' | 'detail'): string {
  const state = getReportArchiveState(rep);
  if (state === 'archived') return scope === 'detail' ? '· ✓ 已归档 LBM' : '· ✓ 已入 LBM';
  if (state === 'failed') {
    return scope === 'detail'
      ? `· ⚠ 本地已保存，LBM 归档失败${rep.lbmArchiveError ? `：${rep.lbmArchiveError}` : ''}`
      : `· ⚠ 本地已保存，LBM 归档失败${rep.lbmArchiveError ? `：${rep.lbmArchiveError}` : ''}`;
  }
  if (state === 'pending') return '· … 本地已保存，LBM 归档待确认';
  return '· 本地已保存，未同步 LBM';
}

export function WechatPanel({ subTab, onCountChange }: { subTab: 'oa' | 'vault'; onCountChange?: (count: number) => void }) {
  const [vaultLoading, setVaultLoading] = useState(true);
  const [listLoading, setListLoading] = useState(true);
  const [reading, setReading] = useState(false);
  const [showSync, setShowSync] = useState(false);
  const articleRequest = useRef(0);
  useEffect(() => setReading(false), [subTab]);

  // ── Sub-tab 1: Official Account Reader ──────────────────────
  const [articles, setArticles] = useState<WechatArticleMeta[]>([]);
  const [selected, setSelected] = useState<WechatArticleFull | null>(null);
  const [loadingArticle, setLoadingArticle] = useState(false);

  const [input, setInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [fetchingUrl, setFetchingUrl] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<WechatSearchHit[]>([]);
  const [searchHitsCollapsed, setSearchHitsCollapsed] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [filterText, setFilterText] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [reformattingId, setReformattingId] = useState<string | null>(null);

  // ── Sub-tab 2: Local WeChat Vault & Daily Report ────────────
  const [vault, setVault] = useState<WechatVaultStatusResponse | null>(null);
  const [activeReport, setActiveReport] = useState<WechatDailyReport | null>(null);
  const [showVaultConfig, setShowVaultConfig] = useState(false);
  const [vaultSyncing, setVaultSyncing] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoverOut, setDiscoverOut] = useState('');
  const [discoveredAccounts, setDiscoveredAccounts] = useState<
    Array<{ source_id: string; chat_databases: number; account_dir?: string; db_root?: string; last_active?: string }>
  >([]);
  const [sessions, setSessions] = useState<WechatSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [selectedTargetChats, setSelectedTargetChats] = useState<string[]>([]);
  const [vaultMsg, setVaultMsg] = useState('');
  const [vaultView, setVaultView] = useState<'reports' | 'tools'>('reports');
  const [chatFilterType, setChatFilterType] = useState<'all' | 'group' | 'private'>('all');
  const [reportGroupFilter, setReportGroupFilter] = useState<string>('全部');
  const [toolCatFilter, setToolCatFilter] = useState<string>('全部');
  const [refreshingTools, setRefreshingTools] = useState(false);
  const [lastRunResult, setLastRunResult] = useState<{
    succeeded: Array<{ chatName: string; chatId?: string; syncedToLbm?: boolean }>;
    failed: WechatReportFailure[];
    skipped: string[];
  } | null>(null);

  // Editable vault config drafts
  const [sourceIdDraft, setSourceIdDraft] = useState('');
  const [dbRootDraft, setDbRootDraft] = useState('');
  const [allowChatsDraft, setAllowChatsDraft] = useState('');
  const [allowAllDraft, setAllowAllDraft] = useState(true);
  const [mediaDirDraft, setMediaDirDraft] = useState('');
  const [imgEnabledDraft, setImgEnabledDraft] = useState(true);
  const [syncFavDraft, setSyncFavDraft] = useState(false);
  const [syncPendingDraft, setSyncPendingDraft] = useState(false);
  const [redactDraft, setRedactDraft] = useState(true);
  const [cleanupDraft, setCleanupDraft] = useState(true);

  const loadList = async () => {
    setListLoading(true);
    try {
      const res = await api.listWechatArticles();
      setArticles(res.items);
      onCountChange?.(res.items.length);
      if (!res.items.length) {
        articleRequest.current++;
        setSelected(null);
        setLoadingArticle(false);
      } else {
        void openArticle(res.items.find(a => a.id === selected?.id)?.id ?? res.items[0]!.id);
      }
    } catch { setStatusMsg('文章列表读取失败，请刷新重试'); }
    finally { setListLoading(false); }
  };

  const loadVault = async () => {
    setVaultLoading(true);
    try {
      const st = await api.getWechatVaultStatus();
      setVault(st);
      if (st.config) {
        setSourceIdDraft(st.config.sourceId || '');
        setDbRootDraft(st.config.dbRoot || '');
        setAllowChatsDraft((st.config.privacy.allowChats ?? []).join(', '));
        setAllowAllDraft(Boolean(st.config.privacy.allowAllChats));
        setMediaDirDraft(st.config.images?.mediaDir || '');
        setImgEnabledDraft(st.config.images?.enabled !== false);
        setSyncFavDraft(st.config.privacy.syncFavorites !== false);
        setSyncPendingDraft(st.config.privacy.syncPending !== false);
        setRedactDraft(st.config.privacy.redactSensitive !== false);
        setCleanupDraft(st.config.cleanupOldSnapshots !== false);
      }
      setActiveReport(prev => st.reports.find(r => r.id === prev?.id) ?? st.reports[0] ?? null);
      setVaultMsg(prev => prev.startsWith('读取微信同步桥状态失败') ? '' : prev);
      if (st.error) {
        setVaultMsg(`同步桥状态异常：${st.error}`);
      }
    } catch (err) {
      const reason = (err as Error).message;
      setVaultMsg(reason === 'Failed to fetch' ? '读取微信同步桥状态失败，请检查本机服务是否已启动。' : '读取微信同步桥状态失败。' + reason);
    } finally { setVaultLoading(false); }
  };

  const opened = useRef(new Set<string>());
  useEffect(() => {
    if (opened.current.has(subTab)) return;
    opened.current.add(subTab);
    void (subTab === 'oa' ? loadList() : loadVault());
  }, [subTab]);

  const openArticle = async (id: string) => {
    const seq = ++articleRequest.current;
    setStatusMsg(prev => prev.startsWith('文章读取失败') ? '' : prev);
    setLoadingArticle(true);
    try {
      const res = await api.getWechatArticle(id);
      if (seq === articleRequest.current) setSelected(res.article);
    } catch {
      if (seq === articleRequest.current) setStatusMsg('文章读取失败，请重选文章或刷新列表。');
    } finally {
      if (seq === articleRequest.current) setLoadingArticle(false);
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
      setSearchHitsCollapsed(false);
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
      setSearchHitsCollapsed(true);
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

  const handleReformatArticle = async (id: string) => {
    if (reformattingId) return;
    setReformattingId(id);
    setStatusMsg('正在按规范 Markdown 无损重排公众号正文（不改写原文）…');
    try {
      const res = await api.reformatWechatArticle(id);
      if (res.ok && res.article) {
        setSelected(res.article);
        setArticles(res.items);
        setStatusMsg(res.changed ? '正文 Markdown 已完成结构化重排' : '当前文章排版已较规范，无需改动');
      } else {
        setStatusMsg(res.error || '重排未完成，请确认已配置 AI 模型');
      }
    } catch (err) {
      setStatusMsg(`重排失败：${(err as Error).message}`);
    } finally {
      setReformattingId(null);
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
    try {
      const { note } = await api.createNote({
        title: title.slice(0, 18),
        content,
        visible: true,
      });
      await tauriInvoke('open_note_window', { note });
      setStatusMsg('已生成桌面便签');
      setVaultMsg('已转为桌面便签');
    } catch (err) {
      const msg = `生成便签失败：${(err as Error).message}`;
      setStatusMsg(msg);
      setVaultMsg(msg);
    }
  };

  const handlePopReportCard = async (rep: WechatDailyReport) => {
    try {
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
      setVaultMsg('已弹出桌面活卡片');
    } catch (err) {
      setVaultMsg(`弹出活卡片失败：${(err as Error).message}`);
    }
  };

  const handleOpenExternalSafe = async (target: string, label: string) => {
    const clean = target.trim();
    if (!clean) {
      setVaultMsg(`请先填写${label}后再打开`);
      return;
    }
    try {
      await api.openExternal(clean);
    } catch (err) {
      setVaultMsg(`无法打开${label}：${(err as Error).message}`);
    }
  };

  // ── Vault Actions ───────────────────────────────────────────
  const handleDiscover = async () => {
    setDiscovering(true);
    setDiscoverOut('');
    try {
      // If dbRootDraft already points to a single account's db_storage, scan auto-roots so all accounts on this PC stay visible
      const rawRoot = dbRootDraft.trim();
      const scanRoot = /[\\/]db_storage[\\/]?$/i.test(rawRoot) ? '' : rawRoot;
      const res = await api.discoverWechatAccounts(scanRoot);
      const accounts = (res.data?.accounts ?? []).filter((a): a is {
        source_id: string;
        chat_databases: number;
        account_dir?: string;
        db_root?: string;
        last_active?: string;
      } => Boolean(a.source_id));
      const procs = res.data?.weixin_processes ?? [];
      setDiscoveredAccounts(accounts);
      if (accounts.length > 0) {
        const top = accounts[0]!;
        setSourceIdDraft(top.source_id);
        if (top.db_root) setDbRootDraft(top.db_root);
        setDiscoverOut(
          `已自动识别到 ${accounts.length} 个本机微信 4.x 账号，已选中最近活跃账号（${top.account_dir || top.source_id}），点右下角「保存配置」即可生效：`,
        );
      } else if (procs.length > 0) {
        setDiscoverOut(
          `检测到本机正在运行微信 4.x（${procs.length} 个进程），但在${
            scanRoot ? `指定目录「${scanRoot}」` : '默认目录与微信配置目录'
          }未找到加密聊天库。\n` +
            `请打开微信「设置 → 文件管理」查看文件存储位置，把其中的 xwechat_files 目录路径填到下方「微信 4.x 数据目录」后再重新扫描。`,
        );
      } else {
        setDiscoverOut(res.stdout || res.stderr || '未发现本机微信进程或数据目录（请确认电脑版微信 4.x 已登录）');
      }
    } catch (err) {
      setDiscoverOut(`扫描失败：${(err as Error).message}`);
      setVaultMsg(`扫描失败：${(err as Error).message}`);
    } finally {
      setDiscovering(false);
    }
  };

  const handleSaveVaultConfig = async () => {
    if (savingConfig) return;
    setSavingConfig(true);
    try {
      const allowChats = allowChatsDraft
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const basePrivacy = vault?.config?.privacy ?? {
        allowChats: [],
        allowAllChats: false,
        denyChats: ['微信支付', '微信团队', '服务通知'],
        syncFavorites: true,
        syncPending: true,
        syncMoments: false,
        historyLimitPerChat: 40,
        favoritesLimit: 30,
        pendingSince: '48h',
        redactSensitive: true,
      };
      const baseImages = vault?.config?.images ?? {
        enabled: true,
        strategy: 'A' as const,
        mediaDir: '',
        maxEdge: 1280,
        webpQuality: 78,
        minOcrChars: 8,
        limitPerChat: 12,
      };
      const res = await api.saveWechatVaultConfig({
        sourceId: sourceIdDraft.trim(),
        dbRoot: dbRootDraft.trim(),
        cleanupOldSnapshots: cleanupDraft,
        privacy: {
          ...basePrivacy,
          allowChats,
          allowAllChats: allowAllDraft,
          syncFavorites: syncFavDraft,
          syncPending: syncPendingDraft,
          redactSensitive: redactDraft,
        },
        images: {
          ...baseImages,
          enabled: imgEnabledDraft,
          strategy: 'A',
          mediaDir: mediaDirDraft.trim() || baseImages.mediaDir || '',
        },
      });
      if (res.ok) {
        setVaultMsg(
          `已保存配置（账号 ${sourceIdDraft.trim() || '未绑定'} · ${
            allowAllDraft ? '同步全部非屏蔽会话' : allowChats.length ? `白名单 ${allowChats.length} 个会话` : '仅收藏+待回复'
          }）`,
        );
        setShowVaultConfig(false);
        await loadVault();
      } else {
        setVaultMsg(`保存失败：${res.error || '未知错误'}`);
      }
    } catch (err) {
      setVaultMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleVaultSync = async () => {
    if (vaultSyncing) return;
    setVaultSyncing(true);
    setVaultMsg('正在沉淀已选微信群聊记录到本地与 LBM（含合并转发与方案 A 截图 OCR）…');
    try {
      const res = await api.syncWechatVault();
      if (!res.ok) {
        setVaultMsg(`沉淀未完成：${res.error || '请检查微信是否已登录以及 sourceId 是否已配置'}`);
      } else {
        const st = res.stats ?? {};
        setVaultMsg(
          `沉淀完成：新增 ${st.eventsExtracted ?? 0} 条聊天记录（合并转发 ${st.forwardsExpanded ?? 0} 条 · 截图 ${st.imagesArchived ?? 0} 张），写入 LBM ${st.lbmBlocksSynced ?? 0} 块`,
        );
        await loadVault();
      }
    } catch (err) {
      setVaultMsg(`沉淀失败：${(err as Error).message}`);
    } finally {
      setVaultSyncing(false);
    }
  };

  const handleLoadSessions = async () => {
    if (loadingSessions) return;
    setLoadingSessions(true);
    try {
      const res = await api.listWechatSessions(120);
      if (res.ok) {
        setSessions(res.sessions);
        setVaultMsg(`已从本机微信快照加载 ${res.sessions.length} 个真人/群聊会话（点选即可加入白名单）`);
      } else {
        setVaultMsg(res.error || '请先执行一次「沉淀聊天记录」后再读取本机群聊列表');
      }
    } catch (err) {
      setVaultMsg(`读取会话列表失败：${(err as Error).message}`);
    } finally {
      setLoadingSessions(false);
    }
  };

  const toggleChatInAllowlist = (name: string) => {
    const list = allowChatsDraft
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = list.includes(name);
    const next = exists ? list.filter((x) => x !== name) : [...list, name];
    setAllowChatsDraft(next.join(', '));
  };

  const toggleSelectedTargetChat = (chat: string) => {
    setSelectedTargetChats((prev) =>
      prev.includes(chat) ? prev.filter((c) => c !== chat) : [...prev, chat],
    );
  };

  const handleGenerateReport = async (overrideTargets?: string[]) => {
    if (generatingReport) return;
    const targets = overrideTargets ?? selectedTargetChats;
    setGeneratingReport(true);
    setVaultMsg(
      targets.length > 0
        ? `正在为 ${targets.length} 个指定群聊分别生成独立日报（1 群 1 份，互不混编）…`
        : '正在为已选指定群聊分别生成独立单群日报（并刷新工具与平台榜）…',
    );
    try {
      const res = await api.generateWechatReport(
        targets.length > 0 ? { targetChats: targets } : undefined,
      );
      setActiveReport(res.report);
      setVault((prev) =>
        prev ? { ...prev, reports: res.reports, ...(res.tools ? { tools: res.tools } : {}) } : prev,
      );
      const generatedReports = res.generated?.length
        ? res.generated
        : res.report
          ? [res.report]
          : [];
      const genCount = generatedReports.length || res.generated?.length || 1;
      const runFailed = res.failed ?? [];
      const runSkipped = res.skipped ?? [];
      setLastRunResult({
        succeeded: generatedReports.map((r) => ({
          chatName: r.chatName || r.title,
          ...(r.chatId ? { chatId: r.chatId } : {}),
          syncedToLbm: r.syncedToLbm,
        })),
        failed: runFailed,
        skipped: runSkipped,
      });
      const archivedReports = generatedReports.filter((r) => getReportArchiveState(r) === 'archived');
      const failedReports = generatedReports.filter((r) => getReportArchiveState(r) === 'failed');
      const pendingReports = generatedReports.filter((r) => getReportArchiveState(r) === 'pending');
      const unsyncedReports = generatedReports.filter((r) => getReportArchiveState(r) === 'unsynced');
      const skippedHint = res.skipped?.length ? `（跳过今日无消息：${res.skipped.join('、')}）` : '';
      const failedHint = runFailed.length
        ? `（${runFailed.length} 个群生成失败：${runFailed.map((f) => f.chatName).join('、')}）`
        : '';
      const firstError = failedReports[0]?.lbmArchiveError;
      let archiveHint: string;
      if (failedReports.length > 0) {
        archiveHint =
          archivedReports.length > 0
            ? `本地已保存：${archivedReports.length} 份已归档 LBM，${failedReports.length} 份 LBM 归档失败${pendingReports.length > 0 ? `，${pendingReports.length} 份待确认` : ''}${firstError ? `（${firstError}）` : ''}`
            : `本地已保存，但 LBM 归档失败${firstError ? `：${firstError}` : '（请检查 LBM 连接）'}${pendingReports.length > 0 ? `，另有 ${pendingReports.length} 份待确认` : ''}`;
      } else if (pendingReports.length > 0) {
        archiveHint = `本地已保存，${pendingReports.length} 份 LBM 归档待确认${archivedReports.length > 0 ? `，${archivedReports.length} 份已归档 LBM` : ''}`;
      } else if (unsyncedReports.length > 0) {
        archiveHint = `本地已保存，${unsyncedReports.length} 份尚未同步 LBM`;
      } else {
        archiveHint = '并已同步归档至 LBM';
      }
      setVaultMsg(
        `已独立生成 ${genCount} 份单群日报（最新：${res.report.title}）${skippedHint}${failedHint}，${archiveHint}`,
      );
      setVaultView('reports');
    } catch (err) {
      setVaultMsg((err as Error).message);
      if (!vault?.config?.sourceId?.trim()) {
        setShowVaultConfig(true);
      }
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleRefreshTools = async (enrich: boolean) => {
    if (refreshingTools) return;
    setRefreshingTools(true);
    setVaultMsg(enrich ? '正在用 AI 从沉淀群聊中提炼工具简介与「群友怎么说」…' : '正在重新统计所有已沉淀群聊的工具与平台频次…');
    try {
      const res = await api.refreshWechatTools({ enrich });
      setVault((prev) => (prev ? { ...prev, tools: res.tools } : prev));
      setVaultMsg(`工具与平台榜已更新：共收录 ${res.tools.items.length} 个工具/平台（扫描 ${res.tools.totalEventsScanned} 条记录）`);
    } catch (err) {
      setVaultMsg(`更新工具榜失败：${(err as Error).message}`);
    } finally {
      setRefreshingTools(false);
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
    <div className="library scene-page" data-reading={reading && (subTab === 'oa' ? !!selected : !!activeReport && vaultView === 'reports')}>
      <header className="page-heading">
        <h1>{subTab === 'oa' ? '公众号阅读' : '微信日报'}</h1>
        <span>{subTab === 'oa' ? articles.length + ' 篇收藏' : (vault?.reports.length ?? 0) + ' 份归档'}</span>
        <button title="刷新" onClick={() => { setStatusMsg(''); setVaultMsg(''); void (subTab === 'oa' ? loadList() : loadVault()); }}><RefreshCw size={15}/></button>
        {subTab === 'vault' && vault?.installed && <>
          <div className="view-tabs">
            <button aria-pressed={vaultView === 'reports'} onClick={() => setVaultView('reports')}>群聊日报</button>
            <button aria-pressed={vaultView === 'tools'} onClick={() => { setReading(false); setVaultView('tools'); }}>工具榜</button>
          </div>
          <button className="sync-options" onClick={() => { setReading(false); setShowSync(!showSync); }} aria-expanded={showSync}><Settings2 size={15}/>同步详情</button>
        </>}
        {((subTab === 'oa' && selected) || (subTab === 'vault' && activeReport && vaultView === 'reports')) &&
          <button className="read-focus" onClick={() => setReading(!reading)}>{reading ? '显示列表' : '专注阅读'}</button>}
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
              placeholder="输入文章关键词，或粘贴公众号链接…"
              className="flex-1 min-w-[200px] rounded-xl border border-[#e5dfd5] bg-white px-3.5 py-2 text-xs text-[#302c25] outline-none focus:border-[#ff9955]"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={searching || !input.trim()}
                onClick={() => void handleSearch()}
                className="px-3.5 py-2 rounded-xl bg-[#302c25] hover:bg-[#453f35] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                搜索文章
              </button>
              <button
                type="button"
                disabled={!!fetchingUrl || !input.trim()}
                onClick={() => void handleFetch()}
                className="px-3.5 py-2 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {fetchingUrl === input.trim() && fetchingUrl ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                收藏原文
              </button>
            </div>
          </form>

          {statusMsg && (
            <div className="px-3.5 py-2 rounded-xl bg-[#fff3e6] border border-[#f2d0b1] text-xs text-[#d97630] font-medium shrink-0">
              {statusMsg}
            </div>
          )}

          {searchHits.length > 0 && (
            <div className="rounded-xl border border-[#eee8dc] bg-white px-3 py-2 space-y-2 max-h-[185px] overflow-y-auto shrink-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <div className="flex items-center justify-between text-[11px] font-bold text-[#6f685c]">
                <button
                  type="button"
                  onClick={() => setSearchHitsCollapsed((v) => !v)}
                  className="inline-flex items-center gap-1.5 hover:text-[#302c25] cursor-pointer"
                >
                  <span>搜索结果（{searchHits.length} 篇）</span>
                  <span className="text-[10.5px] font-normal text-[#d97630]">
                    {searchHitsCollapsed ? '展开 ▾' : '收起 ▴'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchHits([]);
                    setSearchHitsCollapsed(false);
                  }}
                  className="text-[#969081] hover:text-[#302c25] cursor-pointer"
                >
                  清空结果
                </button>
              </div>
              {!searchHitsCollapsed && (
                <div className="space-y-1.5">
                  {searchHits.map((h, i) => {
                    const cleanSnippet = h.snippet ? markdownToPlainOneLine(h.snippet, 120) : '';
                    return (
                      <div
                        key={`${h.url}-${i}`}
                        className="rounded-xl bg-[#fffaf6] border border-[#eee8dc] px-3 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#302c25] truncate">{h.title}</div>
                          {cleanSnippet && (
                            <div className="text-[11px] text-[#6f685c] truncate mt-0.5">{cleanSnippet}</div>
                          )}
                        </div>
                        {h.url && (
                          <button
                            type="button"
                            disabled={fetchingUrl === h.url}
                            onClick={() => void handleFetch(h.url)}
                            className="px-2.5 py-1 rounded-lg bg-[#fff3e6] hover:bg-[#ffe8cf] border border-[#f2d0b1] text-[#d97630] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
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
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="reading-split">
            <div className="reading-index md:col-span-4 min-w-0 rounded-xl border border-[#eee8dc] bg-white p-3 flex flex-col gap-2.5 min-h-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={`筛选已收藏文章（共 ${articles.length} 篇）…`}
                className="rounded-lg border border-[#e5dfd5] bg-[#fffaf6] focus:bg-white px-2.5 py-1.5 text-xs text-[#302c25] outline-none focus:border-[#ff9955]"
              />

              <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                {listLoading ? <p className="loading-line" role="status">正在读取收藏…</p> : filteredArticles.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#969081] space-y-1">
                    <div>{filterText ? '没有匹配的文章' : statusMsg.startsWith('文章列表读取失败') ? '暂时无法读取收藏' : '还没有收藏的文章'}</div>
                    <div className="text-[11px]">试试搜索文章，或粘贴链接收藏原文。</div>
                  </div>
                ) : (
                  filteredArticles.map((art) => {
                    const isSel = selected?.id === art.id;
                    return (
                      <div
                        key={art.id}
                        data-current={isSel} role="button" tabIndex={0}
                      onKeyDown={e => { if(e.key === 'Enter') void openArticle(art.id); }}
                      onClick={() => void openArticle(art.id)}
                        className={`rounded-xl border p-3 space-y-1.5 cursor-pointer transition-colors ${
                          isSel
                            ? 'border-[#f2d0b1] bg-[#fffaf2]'
                            : 'border-[#eee8dc] bg-[#fffaf6]/70 hover:border-[#e5dfd5] hover:bg-white'
                        }`}
                      >
                        <div className="text-[12.5px] font-bold text-[#302c25] line-clamp-2 leading-snug">
                          {art.title}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#6f685c]">
                          <span className="truncate font-medium">{art.account}</span>
                          <span
                            className={`shrink-0 ${
                              art.fetchStatus === 'failed'
                                ? 'text-rose-600 font-semibold'
                                : 'text-[#969081]'
                            }`}
                          >
                            {art.fetchStatus === 'failed'
                              ? '⚠ 抓取失败'
                              : art.syncedToLbm
                                ? '✓ 摘要已入 LBM'
                                : art.publishedAt.slice(0, 10)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="reading-sheet md:col-span-8 min-w-0 rounded-xl border border-[#eee8dc] bg-white p-4 flex flex-col min-h-0 overflow-hidden shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              {loadingArticle ? (
                <div className="flex-1 flex items-center justify-center text-xs text-[#6f685c] gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  加载正文…
                </div>
              ) : !selected ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-[#969081] gap-2">
                  <FileText size={30} className="text-[var(--accent)] mb-2" />
                  <div className="text-base font-semibold text-[var(--ink)]">
                    {listLoading ? '正在整理文章…' : articles.length ? '从左侧选择文章' : '搜索公众号文章，或粘贴链接收藏'}
                  </div>
                  <div>正文保存在本机。你可以单独把摘要存入记忆库。</div>
                </div>
              ) : (
                <div key={selected.id} className="reader-page">
                  <div className="reader-heading flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#eee8dc] shrink-0 min-w-0">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-[15px] font-bold text-[#302c25] leading-snug break-words">{selected.title}</h2>
                      <div className="text-[11px] text-[#6f685c] mt-1 flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#302c25]">{selected.account}</span>
                        {selected.publishedAt && <span>· {selected.publishedAt}</span>}
                        <span>· {selected.charCount} 字</span>
                      </div>
                    </div>
                    <div className="article-tools flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={reformattingId === selected.id}
                        onClick={() => void handleReformatArticle(selected.id)}
                        className="px-2.5 py-1 rounded-lg bg-[#fffaf6] hover:bg-[#f6f1e7] border border-[#eee8dc] text-[#302c25] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                        title="用 AI 无损重排标题、列表与段落层级（不删改原文）"
                      >
                        {reformattingId === selected.id ? (
                          <Loader2 className="w-3 h-3 animate-spin text-[#ff9955]" />
                        ) : (
                          <Sparkles className="w-3 h-3 text-[#ff9955]" />
                        )}
                        重排排版
                      </button>
                      <button
                        type="button"
                        disabled={syncingId === selected.id || selected.fetchStatus === 'failed'}
                        onClick={() => void handleSyncLbm(selected.id)}
                        title={selected.fetchStatus === 'failed' ? '抓取失败的文章尚未取得正文，无法同步 LBM' : undefined}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                          selected.syncedToLbm
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-[#fffaf6] hover:bg-[#f6f1e7] border border-[#eee8dc] text-[#302c25]'
                        }`}
                      >
                        {syncingId === selected.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : selected.syncedToLbm ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Database className="w-3 h-3 text-[#ff9955]" />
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
                        className="px-2.5 py-1 rounded-lg bg-[#fff3e6] hover:bg-[#ffe8cf] border border-[#f2d0b1] text-[#d97630] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <StickyNote className="w-3 h-3" />
                        转便签
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.openExternal(selected.url)}
                        className="p-1.5 rounded-lg hover:bg-[#f6f1e7] text-[#6f685c] cursor-pointer"
                        title="浏览器打开原文"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(selected.id)}
                        className="p-1.5 rounded-lg hover:bg-red-50 text-[#969081] hover:text-red-600 cursor-pointer"
                        title="删除存档"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto space-y-3 pr-1 select-text min-w-0">
                    {selected.fetchStatus === 'failed' && (
                      <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700">
                        <div className="leading-relaxed min-w-0">
                          该文章自动抓取失败
                          {selected.fetchError ? `：${selected.fetchError}` : ''}。
                          可稍后点击右侧按钮重新抓取原文。
                        </div>
                        <button
                          type="button"
                          disabled={!!fetchingUrl}
                          onClick={() => void handleFetch(selected.url)}
                          className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          {fetchingUrl ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          重新抓取
                        </button>
                      </div>
                    )}
                    {selected.digest && (
                      <div className="rounded-xl bg-[#fffaf2] border-l-[3px] border-[#ff9955] px-3.5 py-2.5">
                        <div className="text-[11.5px] font-bold text-[#d97630] mb-1">
                          30 秒速读
                        </div>
                        <RichResultView answer={selected.digest} />
                      </div>
                    )}
                    <RichResultView answer={stripDuplicateArticleHeader(selected.markdown, selected.title)} />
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
        <div className="vault-stack flex-1 flex flex-col min-h-0 gap-3 overflow-y-auto">
          {!vault && vaultLoading ? <p className="loading-line" role="status">正在读取本机日报…</p>
          : !vault && vaultMsg ? <p className="loading-line read-error" role="alert">{vaultMsg} <button onClick={() => void loadVault()}>重试</button></p>
          : !vault?.installed ? (
            <div className="rounded-xl border border-[#eee8dc] bg-white p-6 text-center space-y-2 text-xs text-[#6f685c]">
              <div className="text-sm font-bold text-[#302c25]">本机未检测到独立微信同步桥（可选挂载）</div>
              <div>
                本机聊天同步依赖独立的 <span className="font-mono">wechat-lbm-bridge</span> 。安装后刷新，可同步聊天并生成分群日报。
              </div>
            </div>
          ) : (
            <>
              {/* Control Bar */}
              <div className="sync-bar rounded-xl border border-[#eee8dc] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0 min-w-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                <div className="sync-meta space-y-1 min-w-0 flex-1" data-expanded={showSync}>
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="font-bold text-[#302c25]">本机微信</span>
                    {!vault.config?.sourceId?.trim() ? (
                      <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-medium">
                        ○ 未绑定微信账号（请先配置 sourceId）
                      </span>
                    ) : !vault.lastSyncAt ? (
                      <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f1f3f7] text-[#6f685c] border border-[#e5dfd5] font-medium">
                        ○ 已绑定账号 · 尚未同步本机微信
                      </span>
                    ) : (
                      <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                        ● 已连接 · 最近同步 {vault.lastSyncAt.slice(5, 16).replace('T', ' ')}
                      </span>
                    )}
                    <span className="text-[10.5px] text-[#6f685c] font-mono tnum">
                      今日 {vault.todayEventsCount ?? 0} 事件 · 累计 {vault.totalSynced ?? 0} 块 · 归档 {vault.totalImagesArchived ?? 0} 图
                    </span>
                  </div>
                  <div className="text-[11px] text-[#6f685c] truncate">
                    沉淀模式：{vault.config?.privacy.allowAllChats ? '全量今日单聊+群聊 → LBM' : '仅指定会话'}
                    {' · '}重点日报群：
                    {vault.config?.privacy.allowChats?.length
                      ? vault.config.privacy.allowChats.join('、')
                      : '未指定（点右侧指定群聊）'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setShowVaultConfig(true);
                      if (sessions.length === 0) void handleLoadSessions();
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-[#f2d0b1] bg-[#fff3e6] hover:bg-[#ffe8cf] text-[#d97630] text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Search className="w-3.5 h-3.5" />
                    指定群聊 ({vault.config?.privacy.allowChats?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowVaultConfig((v) => !v)}
                    className="px-2.5 py-1.5 rounded-xl border border-[#e5dfd5] bg-white hover:bg-[#f6f1e7] text-[#302c25] text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Settings2 className="w-3.5 h-3.5 text-[#6f685c]" />
                    白名单与配置
                  </button>
                  <button
                    type="button"
                    disabled={vaultSyncing}
                    onClick={() => void handleVaultSync()}
                    className="px-3 py-1.5 rounded-xl bg-[#302c25] hover:bg-[#453f35] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {vaultSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    {vaultSyncing ? '沉淀中…' : '沉淀聊天记录'}
                  </button>
                  <button
                    type="button"
                    disabled={generatingReport}
                    onClick={() => void handleGenerateReport()}
                    className="px-3.5 py-1.5 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {generatingReport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    {generatingReport
                      ? '写日报中…'
                      : selectedTargetChats.length > 0
                        ? `生成指定群日报 (${selectedTargetChats.length})`
                        : '生成今日日报'}
                  </button>
                </div>
              </div>

              {!vault.config?.sourceId?.trim() && !showVaultConfig && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 shrink-0">
                  <div className="leading-relaxed">
                    <span className="font-semibold">尚未连接本机微信聊天库：</span>
                    群聊日报严格基于本机沉淀出的真实微信聊天记录（与公众号阅读完全独立）。请先绑定本机账号 <span className="font-mono">sourceId</span> 并点击「沉淀聊天记录」。
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowVaultConfig(true)}
                    className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                  >
                    去绑定本机微信
                  </button>
                </div>
              )}

              {vaultMsg && (
                <div className="px-3.5 py-2 rounded-xl bg-[#fff3e6] border border-[#f2d0b1] text-xs text-[#d97630] font-medium shrink-0">
                  {vaultMsg}
                </div>
              )}

              {lastRunResult &&
                (lastRunResult.succeeded.length > 0 ||
                  lastRunResult.failed.length > 0 ||
                  lastRunResult.skipped.length > 0) && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 ${
                      lastRunResult.failed.length > 0
                        ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                        : 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
                    }`}
                  >
                    <div className="leading-relaxed min-w-0">
                      <span className="font-semibold">本次日报：</span>
                      成功 {lastRunResult.succeeded.length} 个群
                      {lastRunResult.succeeded.length > 0 && (
                        <>
                          （
                          {lastRunResult.succeeded
                            .map((s) => `${s.chatName}${s.syncedToLbm === false ? '·未入LBM' : ''}`)
                            .join('、')}
                          ）
                        </>
                      )}
                      {lastRunResult.failed.length > 0 && (
                        <>
                          {' · '}
                          <span className="font-semibold text-rose-700">
                            失败 {lastRunResult.failed.length} 个
                          </span>
                          ：{lastRunResult.failed.map((f) => `${f.chatName}（${f.error}）`).join('、')}
                        </>
                      )}
                      {lastRunResult.skipped.length > 0 && (
                        <>
                          {' · '}跳过 {lastRunResult.skipped.length} 个：
                          {lastRunResult.skipped.join('、')}
                        </>
                      )}
                    </div>
                    {lastRunResult.failed.length > 0 && (
                      <button
                        type="button"
                        disabled={generatingReport}
                        onClick={() => void handleGenerateReport(lastRunResult.failed.map((f) => f.target))}
                        className="px-3 py-1 rounded-lg bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        {generatingReport ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        重试失败群 ({lastRunResult.failed.length})
                      </button>
                    )}
                  </div>
                )}

              {/* Visual Allowlist & Strategy A Config Drawer */}
              {showVaultConfig && (
                <div className="sync-config rounded-xl border border-[#f2d0b1] bg-[#fffaf2] p-4 space-y-3 text-xs shrink-0 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#d97630]">微信同步白名单 &amp; 方案 A 图片防膨胀配置</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={discovering}
                        onClick={() => void handleDiscover()}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#f2d0b1] text-[#d97630] font-medium cursor-pointer"
                      >
                        {discovering ? '扫描中…' : '发现本机微信 sourceId'}
                      </button>
                      <button
                        type="button"
                        disabled={loadingSessions}
                        onClick={() => void handleLoadSessions()}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#e8e3d8] text-[#6f685c] hover:text-[#302c25] font-medium cursor-pointer"
                      >
                        {loadingSessions ? '读取群聊中…' : '读取本机群聊列表'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenExternalSafe(mediaDirDraft || vault.config?.images?.mediaDir || '', '图片目录')}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#eee8dc] text-[#6f685c] flex items-center gap-1 cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" />
                        打开图片目录
                      </button>
                    </div>
                  </div>

                  {(discoverOut || discoveredAccounts.length > 0) && (
                    <div className="p-2.5 rounded-xl bg-white border border-[#eee8dc] space-y-2">
                      {discoverOut && (
                        <div className="text-[11px] text-[#302c25] whitespace-pre-wrap leading-relaxed">
                          {discoverOut}
                        </div>
                      )}
                      {discoveredAccounts.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {discoveredAccounts.map((acc) => {
                            const active = sourceIdDraft === acc.source_id;
                            return (
                              <button
                                key={acc.source_id}
                                type="button"
                                onClick={() => {
                                  setSourceIdDraft(acc.source_id);
                                  if (acc.db_root) setDbRootDraft(acc.db_root);
                                }}
                                className={`px-2.5 py-1.5 rounded-lg border text-left text-[10.5px] cursor-pointer transition-colors ${
                                  active
                                    ? 'border-[#ff9955] bg-[#fff3e6] text-[#d97630] font-semibold'
                                    : 'border-[#eee8dc] bg-[#fffaf6] text-[#302c25] hover:border-[#e5dfd5]'
                                }`}
                              >
                                <div className="font-mono">
                                  {acc.account_dir || acc.source_id}
                                  <span className="ml-1.5 opacity-75">({acc.chat_databases ?? 0} 库)</span>
                                </div>
                                <div className="text-[9.5px] opacity-75">
                                  ID: {acc.source_id}
                                  {acc.last_active ? ` · 活跃 ${acc.last_active}` : ''}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {sessions.length > 0 && (
                    <div className="p-2.5 rounded-xl bg-white border border-[#e8e3d8] space-y-1.5">
                      <div className="text-[11px] font-semibold text-[#6f685c]">
                        点击选择要同步/总结的群聊或联系人（已过滤公众号与折叠项，共 {sessions.length} 个）：
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-[110px] overflow-y-auto">
                        {sessions.slice(0, 60).map((s) => {
                          const picked = allowChatsDraft
                            .split(/[,，\n]+/)
                            .map((x) => x.trim())
                            .includes(s.name);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => toggleChatInAllowlist(s.name)}
                              className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                                picked
                                  ? 'border-[#ff9955] bg-[#fff3e6] text-[#d97630] font-semibold'
                                  : 'border-[#eee8dc] bg-[#fffaf6] text-[#6f685c] hover:border-[#ff9955]/60'
                              }`}
                            >
                              {s.chatType === 'group' ? '群 · ' : ''}
                              {s.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 min-w-0">
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#6f685c] block mb-1">微信 4.x 数据目录 dbRoot（留空查默认文档）</label>
                      <input
                        type="text"
                        value={dbRootDraft}
                        onChange={(e) => setDbRootDraft(e.target.value)}
                        placeholder="如 D:\WeChat\xwechat_files（可在微信设置→文件管理看）"
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] outline-none focus:border-[#ff9955]"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#6f685c] block mb-1">本机账号 sourceId</label>
                      <input
                        type="text"
                        value={sourceIdDraft}
                        onChange={(e) => setSourceIdDraft(e.target.value)}
                        placeholder="点上方「发现本机微信」自动填入"
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] outline-none focus:border-[#ff9955]"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#6f685c] block mb-1">重点生成独立日报的指定群聊（逗号分隔）</label>
                      <input
                        type="text"
                        value={allowChatsDraft}
                        onChange={(e) => setAllowChatsDraft(e.target.value)}
                        placeholder="如：AI 效率交流群, 项目交付群"
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[11px] text-[#302c25] outline-none focus:border-[#ff9955]"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10.5px] text-[#6f685c] block mb-1">方案 A 独立 WebP 图片归档目录</label>
                      <input
                        type="text"
                        value={mediaDirDraft}
                        onChange={(e) => setMediaDirDraft(e.target.value)}
                        placeholder="留空使用默认目录"
                        className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] outline-none focus:border-[#ff9955]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <div className="flex items-center gap-4 flex-wrap text-[11.5px] text-[#6f685c]">
                      <label className="flex items-center gap-1.5 cursor-pointer font-medium text-[#302c25]">
                        <input type="checkbox" checked={allowAllDraft} onChange={(e) => setAllowAllDraft(e.target.checked)} className="accent-[#ff9955]" />
                        全量沉淀今日所有真人会话（单聊+群聊，自动过滤公众号）
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={imgEnabledDraft} onChange={(e) => setImgEnabledDraft(e.target.checked)} className="accent-[#ff9955]" />
                        启用截图 OCR + WebP 压缩（过滤表情包）
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={syncFavDraft} onChange={(e) => setSyncFavDraft(e.target.checked)} className="accent-[#ff9955]" />
                        同步微信收藏
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={syncPendingDraft} onChange={(e) => setSyncPendingDraft(e.target.checked)} className="accent-[#ff9955]" />
                        漏看待回复雷达
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={redactDraft} onChange={(e) => setRedactDraft(e.target.checked)} className="accent-[#ff9955]" />
                        手机号/证件脱敏
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={cleanupDraft} onChange={(e) => setCleanupDraft(e.target.checked)} className="accent-[#ff9955]" />
                        用完自动清理旧大快照
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={savingConfig}
                      onClick={() => void handleSaveVaultConfig()}
                      className="px-4 py-1.5 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-60 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      {savingConfig && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {savingConfig ? '保存中…' : '保存配置'}
                    </button>
                  </div>
                </div>
              )}

              <div className="tool-actions flex justify-end shrink-0">
                {vaultView === 'tools' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={refreshingTools}
                      onClick={() => void handleRefreshTools(false)}
                      className="px-2.5 py-1 rounded-lg border border-[#e5dfd5] bg-white hover:bg-[#fffaf6] text-[11.5px] text-[#302c25] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingTools ? 'animate-spin' : ''}`} />
                      重新统计频次
                    </button>
                    <button
                      type="button"
                      disabled={refreshingTools}
                      onClick={() => void handleRefreshTools(true)}
                      className="px-3 py-1 rounded-lg bg-[#ff9955] hover:bg-[#eb7f33] text-white text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="w-3 h-3" />
                      AI 提炼评语
                    </button>
                  </div>
                )}
              </div>

              {vaultView === 'tools' ? (
                /* ── Tool & Platform Radar (qianshuixia.org/tools style) ── */
                (() => {
                  const allTools = vault.tools?.items ?? [];
                  const cats = ['全部', ...Array.from(new Set(allTools.map((t) => t.category)))];
                  const shownTools =
                    toolCatFilter === '全部'
                      ? allTools
                      : allTools.filter((t) => t.category === toolCatFilter);
                  return (
                    <div className="flex-1 flex flex-col gap-3 min-h-0 overflow-hidden">
                      <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {cats.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setToolCatFilter(c)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer transition-colors ${
                                toolCatFilter === c
                                  ? 'bg-[#302c25] text-white border-[#302c25]'
                                  : 'bg-white text-[#6f685c] border-[#e8e3d8] hover:border-[#ff9955]'
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                        <span className="text-[11px] text-[#969081] font-mono tnum">
                          已扫描 {vault.tools?.totalEventsScanned ?? 0} 条沉淀记录 · {vault.tools?.totalDaysScanned ?? 0} 天
                        </span>
                      </div>

                      <div className="flex-1 overflow-y-auto pr-0.5">
                        {shownTools.length === 0 ? (
                          <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-xs text-[#969081] py-12">
                            <Wrench className="w-8 h-8 text-[#ff9955]/50" />
                            <div className="text-sm font-semibold text-[#6f685c]">还没有统计到高频工具或平台</div>
                            <div>先点击上方「沉淀聊天记录」，再点击「重新统计频次」或「AI 提炼评语」即可自动沉淀群友高频工具榜。</div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pb-2">
                            {shownTools.map((tool, idx) => (
                              <div
                                key={tool.id}
                                className="rounded-[16px] border border-[#e8e3d8] bg-white p-3.5 space-y-2 shadow-[0_4px_14px_rgba(48,44,37,0.03)]"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-[10.5px] font-mono font-bold text-[#d97630]">
                                        #{idx + 1}
                                      </span>
                                      <span className="text-[14px] font-bold text-[#302c25] truncate">
                                        {tool.name}
                                      </span>
                                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#fff3e6] text-[#d97630] font-medium">
                                        {tool.category}
                                      </span>
                                    </div>
                                    <div className="text-[11.5px] text-[#6f685c] mt-1">{tool.summary}</div>
                                  </div>
                                  <div className="shrink-0 text-right">
                                    <span className="inline-block px-2 py-0.5 rounded-lg bg-[#302c25] text-white text-[11px] font-mono font-semibold tnum">
                                      提及 {tool.mentions} 次
                                    </span>
                                    <div className="text-[10px] text-[#969081] mt-0.5 font-mono tnum">
                                      {tool.uniqueSenders} 人 · {tool.lastSeen}
                                    </div>
                                  </div>
                                </div>

                                <div className="rounded-xl bg-[#fffaf6] border border-[#eee8dc] px-3 py-2 text-[11.5px] text-[#453f35] leading-relaxed">
                                  <span className="text-[10.5px] font-semibold text-[#d97630] mr-1.5">群友怎么说</span>
                                  {tool.communityVerdict}
                                </div>

                                <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#8c8578] flex-wrap">
                                  <span className="truncate">来源：{tool.chats.slice(0, 3).join(' · ')}</span>
                                  {tool.urls[0] && (
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenExternalSafe(tool.urls[0]!, tool.name)}
                                      className="text-[#d97630] hover:underline inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                                    >
                                      访问链接 <ExternalLink className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()
              ) : (
              /* Master-Detail: Left (Per-Group Reports + Full Today Sessions) | Right (Single-Group Report Viewer) */
              <div className="reading-split">
                <div className="reading-index md:col-span-4 min-w-0 rounded-xl border border-[#eee8dc] bg-white p-3 flex flex-col gap-3 min-h-0 overflow-y-auto shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-bold text-[#6f685c]">
                        日报归档 · {vault.reports.length}
                      </div>
                    </div>
                    {(() => {
                      const chatNameToId = new Map<string, string>();
                      const ambiguousNames = new Set<string>();
                      for (const r of vault.reports) {
                        const name = (r.chatName || '').trim();
                        const id = (r.chatId || '').trim();
                        if (!name || !id) continue;
                        const prev = chatNameToId.get(name);
                        if (prev && prev !== id) ambiguousNames.add(name);
                        else chatNameToId.set(name, id);
                      }
                      for (const name of ambiguousNames) chatNameToId.delete(name);

                      const reportGroupKey = (r: WechatDailyReport): string => {
                        const id = (r.chatId || '').trim();
                        const name = (r.chatName || '').trim();
                        if (id) return `id:${id}`;
                        if (name && chatNameToId.has(name)) return `id:${chatNameToId.get(name)}`;
                        if (name) return `name:${name}`;
                        return `title:${r.title}`;
                      };
                      const groupMap = new Map<string, { label: string; id?: string }>();
                      for (const r of vault.reports) {
                        const key = reportGroupKey(r);
                        if (groupMap.has(key)) continue;
                        const id = (r.chatId || '').trim() || chatNameToId.get((r.chatName || '').trim());
                        groupMap.set(key, {
                          label: (r.chatName || '').trim() || r.title,
                          ...(id ? { id } : {}),
                        });
                      }
                      const labelCounts = new Map<string, number>();
                      for (const entry of groupMap.values()) {
                        labelCounts.set(entry.label, (labelCounts.get(entry.label) ?? 0) + 1);
                      }
                      const groupEntries = Array.from(groupMap.entries()).map(([key, entry]) => {
                        const base = entry.label.length > 10 ? `${entry.label.slice(0, 10)}…` : entry.label;
                        const label =
                          (labelCounts.get(entry.label) ?? 0) > 1 && entry.id
                            ? `${base}·${entry.id.slice(-6)}`
                            : base;
                        return [key, label] as [string, string];
                      });
                      const activeFilter =
                        reportGroupFilter === '全部' ||
                        groupEntries.some(([key]) => key === reportGroupFilter)
                          ? reportGroupFilter
                          : '全部';
                      const shownReports =
                        activeFilter === '全部'
                          ? vault.reports
                          : vault.reports.filter((r) => reportGroupKey(r) === activeFilter);
                      return (
                        <>
                          {groupEntries.length > 1 && (
                            <div className="group-filter flex items-center gap-1 flex-wrap pb-1">
                              {([['全部', '全部'], ...groupEntries] as Array<[string, string]>).map(([key, label]) => (
                                <button
                                  key={key}
                                  type="button"
                                  onClick={() => setReportGroupFilter(key)}
                                  className={`px-2 py-0.5 rounded-full text-[10px] border cursor-pointer transition-colors ${
                                    activeFilter === key
                                      ? 'bg-[#ff9955] text-white border-[#ff9955] font-semibold'
                                      : 'bg-[#fffaf6] text-[#6f685c] border-[#eee8dc] hover:border-[#e5dfd5]'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          )}
                          {shownReports.length === 0 ? (
                            <div className="text-[11px] text-[#969081] py-2">还没有生成过群聊日报，点右上角按群生成</div>
                          ) : (
                            shownReports.map((rep) => (
                              <div
                                key={rep.id}
                                data-current={activeReport?.id === rep.id} role="button" tabIndex={0}
                                onKeyDown={e => { if(e.key === 'Enter' && e.target === e.currentTarget) setActiveReport(rep); }}
                                onClick={() => setActiveReport(rep)}
                                className={`rounded-xl border px-3 py-2 cursor-pointer flex items-center justify-between gap-2 text-xs ${
                                  activeReport?.id === rep.id
                                    ? 'border-[#f2d0b1] bg-[#fffaf2] font-semibold text-[#d97630]'
                                    : 'border-[#eee8dc] bg-[#fffaf6]/70 hover:border-[#e5dfd5] hover:bg-white'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[#fff3e6] text-[#d97630] font-semibold shrink-0">
                                      {rep.date.slice(5)}
                                    </span>
                                    <span className="truncate">{rep.chatName || rep.title}</span>
                                  </div>
                                  <div
                                    className="text-[10px] text-[#969081] mt-0.5 truncate"
                                    title={rep.lbmArchiveError}
                                  >
                                    {`${rep.eventsCount} 条消息`}{' '}
                                    {reportArchiveSuffix(rep, 'list')}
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
                                  className="p-1 text-[#969081] hover:text-red-600 cursor-pointer shrink-0"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            ))
                          )}
                        </>
                      );
                    })()}
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-[#eee8dc]">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-[11px] font-bold text-[#6f685c]">
                        今日全量沉淀会话（{vault.structuredDay?.chats?.length ?? 0} 会话 · {vault.structuredDay?.totalEvents ?? vault.todayEventsCount ?? 0} 条）
                      </div>
                      {selectedTargetChats.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedTargetChats([])}
                          className="text-[10.5px] text-[#d97630] hover:underline cursor-pointer"
                        >
                          清空已选 ({selectedTargetChats.length})
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {([
                        ['all', '全部'],
                        ['group', '群聊'],
                        ['private', '单聊'],
                      ] as const).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setChatFilterType(key)}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] cursor-pointer transition-colors ${
                            chatFilterType === key
                              ? 'bg-[#302c25] text-white font-semibold'
                              : 'bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {(() => {
                      const allDayChats = (vault.structuredDay?.chats ?? []).filter((c) => c.chatType !== 'pending');
                      const shownChats =
                        chatFilterType === 'all'
                          ? allDayChats
                          : allDayChats.filter((c) => c.chatType === chatFilterType);
                      if (shownChats.length === 0) {
                        return (
                          <div className="text-[11px] text-[#969081]">
                            今日暂无该类型沉淀（点上方「沉淀聊天记录」自动沉淀全部今日单聊+群聊进 LBM）
                          </div>
                        );
                      }
                      return shownChats.map((ch) => {
                        const tb = CHAT_TYPE_BADGE[ch.chatType] ?? CHAT_TYPE_BADGE.private!;
                        const chatKey = ch.chatId || ch.chat;
                        const isPrivate = ch.chatType === 'private';
                        const checked = selectedTargetChats.includes(chatKey);
                        return (
                          <div
                            key={chatKey}
                            className={`rounded-xl border p-2.5 space-y-1.5 text-[11px] transition-colors ${
                              checked
                                ? 'border-[#ff9955] bg-[#fff3e6]/70'
                                : 'border-[#eee8dc] bg-[#fffaf6] hover:border-[#e5dfd5]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <label className="flex items-center gap-1.5 min-w-0 cursor-pointer flex-1">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSelectedTargetChat(chatKey)}
                                  className="accent-[#eb7f33] shrink-0"
                                />
                                <span className={`text-[9.5px] px-1.5 py-0.5 rounded font-semibold shrink-0 ${tb.cls}`}>
                                  {tb.label}
                                </span>
                                <span className="font-semibold text-[#302c25] truncate">{ch.chat}</span>
                              </label>
                              <span className="text-[10px] text-[#969081] font-mono tnum shrink-0">
                                {ch.count} 条 · {ch.lastTime}
                              </span>
                            </div>

                            {ch.topSenders.length > 0 && (
                              <div className="text-[10px] text-[#8c8578] truncate">
                                活跃：{ch.topSenders.slice(0, 3).map((s) => `${s.name}(${s.count})`).join('、')}
                              </div>
                            )}

                            <div className="text-[#6f685c] line-clamp-2 leading-snug">{ch.preview}</div>

                            <div className="flex items-center justify-between gap-2 pt-0.5">
                              <div className="flex items-center gap-1 flex-wrap">
                                {Object.entries(ch.kinds).map(([k, cnt]) => {
                                  const kb = KIND_BADGE[k];
                                  if (!kb) return null;
                                  return (
                                    <span key={k} className={`text-[9.5px] px-1.5 py-0.2 rounded ${kb.cls}`}>
                                      {kb.label} {cnt}
                                    </span>
                                  );
                                })}
                              </div>
                              <button
                                type="button"
                                disabled={generatingReport}
                                onClick={() => void handleGenerateReport([chatKey])}
                                className="text-[10.5px] text-[#d97630] hover:text-[#b85d1e] font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                              >
                                {isPrivate ? '生成此会话日报 →' : '生成此群日报 →'}
                              </button>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>

                <div className="reading-sheet md:col-span-8 min-w-0 rounded-xl border border-[#eee8dc] bg-white p-4 flex flex-col min-h-0 overflow-hidden shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                  {!activeReport ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 text-xs text-[#969081]">
                      <FileText className="w-9 h-9 text-[#ff9955]/60" />
                      <div className="text-sm font-semibold text-[#6f685c]">{vault.reports.length ? '选择一份日报' : '生成第一份群聊日报'}</div>
                      <div className="max-w-md leading-relaxed">
                        同步聊天后，勾选左侧的群聊。每个群会单独生成一份日报。
                      </div>
                    </div>
                  ) : (
                    <div key={activeReport.id} className="reader-page">
                      <div className="reader-heading flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-[#eee8dc] shrink-0 min-w-0">
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2>{activeReport.chatName || activeReport.title}</h2>
                          <div className="text-[11px] text-[#6f685c]" title={activeReport.lbmArchiveError}>
                            {activeReport.date}　{!activeReport.stats && (activeReport.sourceSummary || `${activeReport.eventsCount} 条消息`)}{' '}
                            {reportArchiveSuffix(activeReport, 'detail')}
                          </div>
                          {activeReport.stats && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <span className="text-[10.5px] px-2 py-0.5 rounded-md bg-[#fffaf2] border border-[#f2d0b1] text-[#d97630] font-mono tnum">
                                {activeReport.stats.messageCount} 条 · {activeReport.stats.uniqueSenders} 人
                              </span>
                              {activeReport.stats.peakHour && (
                                <span className="text-[10.5px] px-2 py-0.5 rounded-md bg-[#f6f1e7] text-[#6f685c] font-mono tnum">
                                  高峰 {activeReport.stats.peakHour}
                                </span>
                              )}
                              {activeReport.stats.hotWords.slice(0, 5).map((hw) => (
                                <span
                                  key={hw}
                                  className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#fff3e6] text-[#d97630] font-medium"
                                >
                                  #{hw}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handlePopReportCard(activeReport)}
                            className="px-2.5 py-1 rounded-lg bg-[#fffaf6] hover:bg-[#f6f1e7] border border-[#eee8dc] text-[#302c25] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            甩出活卡片
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTurnToNote(activeReport.title, activeReport.markdown)}
                            className="px-2.5 py-1 rounded-lg bg-[#fff3e6] hover:bg-[#ffe8cf] border border-[#f2d0b1] text-[#d97630] text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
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
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
