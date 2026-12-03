import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Bot,
  Check,
  Clock,
  CloudSun,
  Compass,
  ExternalLink,
  FolderKanban,
  FolderOpen,
  KeyRound,
  Loader2,
  MessageSquare,
  Newspaper,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  StickyNote as StickyNoteIcon,
  Trash2,
  UserRound,
} from 'lucide-react';
import { GourdIcon } from '../components/GourdIcon';
import { RichResultView } from '../components/RichResultView';
import { ProfilePanel } from '../components/ProfilePanel';
import { FilesPanel } from '../components/FilesPanel';
import { WechatPanel } from '../components/WechatPanel';
import { TravelPanel } from '../components/TravelPanel';
import {
  api,
  dedupeEvidence,
  extractStructuredData,
  tauriInvoke,
  type DailyDigestItem,
  type DshSearchConfigView,
  type ExtrasConfigView,
  type KernelResponse,
  type LiveCardPayload,
  type McpServerStatus,
  type ProviderConfig,
  type ScheduleItem,
  type SkillItem,
  type StatusResponse,
  type StickyNote,
} from '../lib/api';

type Section = 'ask' | 'cron' | 'files' | 'wechat' | 'travel' | 'ai' | 'profile';

interface ChatTurn {
  id: string;
  question: string;
  answer: string;
  streaming: boolean;
  statusText?: string;
  structuredData?: unknown;
  reportPath?: string;
  response?: KernelResponse;
}

const PROVIDER_PRESETS: Array<{ label: string; name: string; baseURL: string; model: string }> = [
  { label: 'DeepSeek', name: 'DeepSeek 官方', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  {
    label: '通义千问',
    name: '阿里云百炼（通义）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  { label: '智谱 GLM', name: '智谱 GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: 'Kimi', name: '月之暗面 Kimi', baseURL: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: '本机 Ollama', name: 'Ollama（本机）', baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

export function WorkbenchView() {
  const [section, setSection] = useState<Section>('ask');
  const [status, setStatus] = useState<StatusResponse | null>(null);

  // Ask tab
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [askInput, setAskInput] = useState('');
  const [asking, setAsking] = useState(false);

  // Sticky Notes shared state (rendered inside FilesPanel sub-tab & quick create)
  const [notes, setNotes] = useState<StickyNote[]>([]);
  const [aiSubTab, setAiSubTab] = useState<'models' | 'skills'>('models');

  // Schedules tab
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [newSchName, setNewSchName] = useState('');
  const [newSchCron, setNewSchCron] = useState('每天 08:30');
  const [newSchPrompt, setNewSchPrompt] = useState('');
  const [runningSchId, setRunningSchId] = useState<string | null>(null);

  // AI & MCP tab
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState('');
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; text: string }>>({});
  const [discovering, setDiscovering] = useState(false);

  // dsh-search Key & Order config
  const [dshConfig, setDshConfig] = useState<DshSearchConfigView | null>(null);
  const [dshKeyDrafts, setDshKeyDrafts] = useState<Record<string, string>>({});
  const [dshOrder, setDshOrder] = useState<string[]>([
    'exa',
    'anysearch',
    'tavily',
    'apify',
    'jina',
    'searxng',
    'direct',
  ]);
  const [wechatCount, setWechatCount] = useState(0);
  const [tripsCount, setTripsCount] = useState(0);
  const [todayDigests, setTodayDigests] = useState<DailyDigestItem[]>([]);
  const [expandedDigestId, setExpandedDigestId] = useState<string | null>(null);
  const [digestArchiveMsg, setDigestArchiveMsg] = useState('');
  const [savingDsh, setSavingDsh] = useState(false);
  const [dshMsg, setDshMsg] = useState('');

  // Optional QWeather, NewsNow & Amap extras
  const [extras, setExtras] = useState<ExtrasConfigView | null>(null);
  const [qwKeyDraft, setQwKeyDraft] = useState('');
  const [qwHostDraft, setQwHostDraft] = useState('devapi.qweather.com');
  const [newsnowDraft, setNewsnowDraft] = useState('');
  const [amapKeyDraft, setAmapKeyDraft] = useState('');
  const [savingExtras, setSavingExtras] = useState(false);
  const [extrasMsg, setExtrasMsg] = useState('');

  // Custom MCP add form
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpCmd, setNewMcpCmd] = useState('npx');
  const [newMcpArgs, setNewMcpArgs] = useState('');
  const [savingMcp, setSavingMcp] = useState(false);

  // Zero-code SKILL.md tab
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [skillsDir, setSkillsDir] = useState('');
  const [editingSkill, setEditingSkill] = useState<{
    id?: string;
    name: string;
    description: string;
    triggersText: string;
    enabled: boolean;
    body: string;
  } | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);
  const [skillMsg, setSkillMsg] = useState('');

  const refreshAll = async () => {
    try {
      const [st, cfg, nts, sch, sk, dsh, ext, dig] = await Promise.all([
        api.status(),
        api.getConfig(),
        api.listNotes(),
        api.getSchedules(),
        api.listSkills(),
        api.getDshSearchConfig(),
        api.getExtras(),
        api.getTodayDigests(),
      ]);
      setStatus(st);
      setMcpServers(st.mcpServers ?? []);
      setProviders(
        (cfg.providers ?? []).map((p) => ({
          ...p,
          keepExistingKey: p.hasKey,
          apiKey: '',
        })),
      );
      setNotes(nts.notes ?? []);
      setSchedules(sch.items ?? []);
      setSkills(sk.skills ?? []);
      setSkillsDir(sk.skillsDir ?? '');
      setDshConfig(dsh);
      setDshOrder(dsh.order ?? ['exa', 'anysearch', 'tavily', 'apify', 'jina', 'searxng', 'direct']);
      setWechatCount(st.wechatCount ?? 0);
      setTripsCount(st.tripsCount ?? 0);
      setTodayDigests(dig.items ?? []);
      setExtras(ext);
      setQwHostDraft(ext.qweatherHost || 'devapi.qweather.com');
      setNewsnowDraft(ext.newsnowBaseUrl || '');
    } catch {
      /* backend starting */
    }
  };

  useEffect(() => {
    void refreshAll();
  }, []);

  // ── Deep Ask Actions (True SSE Streaming + Rich Cards) ───────
  const handleAsk = async () => {
    const q = askInput.trim();
    if (!q || asking) return;
    setAskInput('');
    setAsking(true);

    const turnId = `t_${Date.now()}`;
    setTurns((prev) => [
      { id: turnId, question: q, answer: '', streaming: true, statusText: '正在理解你的问题…' },
      ...prev,
    ]);

    const patchTurn = (patch: Partial<ChatTurn>) => {
      setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, ...patch } : t)));
    };

    let accText = '';
    let structuredData: unknown = undefined;
    let reportPath: string | undefined = undefined;

    try {
      await api.askStream(q, undefined, (ev) => {
        if (ev.type === 'status' || ev.type === 'tool_start') {
          patchTurn({ statusText: ev.message });
        } else if (ev.type === 'tool_done') {
          const ext = extractStructuredData(ev.data);
          if (ext.data) structuredData = ext.data;
          if (ext.reportPath) reportPath = ext.reportPath;
          patchTurn({ structuredData, reportPath, statusText: '已获取实时数据，正在整理…' });
        } else if (ev.type === 'delta') {
          accText += ev.text;
          patchTurn({ answer: accText, streaming: true, statusText: '流式输出中…' });
        } else if (ev.type === 'done') {
          const r = ev.response;
          const ext = extractStructuredData(r.result.data);
          if (ext.data) structuredData = ext.data;
          if (ext.reportPath) reportPath = ext.reportPath;
          accText = r.result.answer || accText;
          patchTurn({
            answer: accText,
            streaming: false,
            statusText: undefined,
            structuredData,
            reportPath,
            response: r,
          });
        } else if (ev.type === 'error') {
          patchTurn({
            answer: `请求失败：${ev.message}`,
            streaming: false,
            statusText: undefined,
          });
        }
      });
    } catch (err) {
      patchTurn({
        answer: `请求失败：${(err as Error).message}`,
        streaming: false,
        statusText: undefined,
      });
    } finally {
      setAsking(false);
      // Refresh today's valuable search digest strip & WeChat auto-capture count cleanly
      setTimeout(() => {
        void api.getTodayDigests().then((d) => setTodayDigests(d.items ?? [])).catch(() => {});
        void api.status().then((st) => setWechatCount(st.wechatCount ?? 0)).catch(() => {});
      }, 900);
    }
  };

  const popToLiveCard = async (
    question: string,
    response?: KernelResponse,
    fallbackAnswer?: string,
    structuredData?: unknown,
    reportPath?: string,
  ) => {
    const ext = response ? extractStructuredData(response.result.data) : {};
    const payload: LiveCardPayload = {
      id: `card_${Date.now()}`,
      question,
      answer: response?.result.answer ?? fallbackAnswer ?? '',
      streaming: false,
      structuredData: structuredData ?? ext.data,
      reportPath: reportPath ?? ext.reportPath,
      route: response?.route ?? 'kernel',
      confidence: response?.result.confidence ?? 0.9,
      elapsedMs: response?.result.elapsedMs,
      evidence: response?.result.evidence ?? [],
      createdAt: Date.now(),
    };
    await tauriInvoke('show_live_card', { payload });
  };

  const turnToNote = async (title: string, content: string) => {
    const { note } = await api.createNote({ title: title.slice(0, 18), content, visible: true });
    setNotes((prev) => [note, ...prev]);
    await tauriInvoke('open_note_window', { note });
  };

  // ── Notes & LBM Actions ──────────────────────────────────────
  const createDesktopNote = async () => {
    const { note } = await api.createNote({ title: '新便签', content: '', visible: true });
    setNotes((prev) => [note, ...prev]);
    await tauriInvoke('open_note_window', { note });
  };

  const toggleNoteVisible = async (n: StickyNote) => {
    const next = !n.visible;
    const { note: updated } = await api.updateNote(n.id, { visible: next });
    setNotes((prev) => prev.map((x) => (x.id === n.id ? updated : x)));
    if (next) {
      await tauriInvoke('open_note_window', { note: updated });
    } else {
      await tauriInvoke('close_note_window', { id: n.id });
    }
  };

  const deleteNote = async (id: string) => {
    await api.deleteNote(id);
    setNotes((prev) => prev.filter((x) => x.id !== id));
    await tauriInvoke('close_note_window', { id });
  };

  // ── Schedules Actions ────────────────────────────────────────
  const addSchedule = async () => {
    if (!newSchName.trim() || !newSchPrompt.trim()) return;
    const next: ScheduleItem[] = [
      ...schedules,
      {
        id: `sch_${Date.now()}`,
        name: newSchName.trim(),
        cron: newSchCron.trim() || '每天 08:30',
        prompt: newSchPrompt.trim(),
        enabled: true,
      },
    ];
    setSchedules(next);
    setNewSchName('');
    setNewSchPrompt('');
    await api.saveSchedules(next);
  };

  const toggleSchedule = async (id: string) => {
    const next = schedules.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
    setSchedules(next);
    await api.saveSchedules(next);
  };

  const deleteSchedule = async (id: string) => {
    const next = schedules.filter((s) => s.id !== id);
    setSchedules(next);
    await api.saveSchedules(next);
  };

  const testRunSchedule = async (item: ScheduleItem) => {
    setRunningSchId(item.id);
    try {
      const response = await api.ask(item.prompt);
      await popToLiveCard(`[定时任务] ${item.name}`, response);
    } finally {
      setRunningSchId(null);
    }
  };

  // ── AI Config Actions ────────────────────────────────────────
  const addPreset = (preset?: (typeof PROVIDER_PRESETS)[number]) => {
    setProviders((prev) => [
      ...prev,
      {
        name: preset?.name ?? '自定义供应商',
        baseURL: preset?.baseURL ?? 'https://api.deepseek.com/v1',
        model: preset?.model ?? 'deepseek-chat',
        apiKey: '',
        keepExistingKey: false,
      },
    ]);
  };

  const updateProvider = (idx: number, patch: Partial<ProviderConfig>) => {
    setProviders((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const moveProvider = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= providers.length) return;
    setProviders((prev) => {
      const copy = [...prev];
      const item = copy[idx]!;
      copy[idx] = copy[target]!;
      copy[target] = item;
      return copy;
    });
  };

  const removeProvider = (idx: number) => {
    setProviders((prev) => prev.filter((_, i) => i !== idx));
  };

  const saveProviders = async () => {
    setSavingConfig(true);
    setConfigMsg('');
    try {
      await api.saveConfig(providers);
      setConfigMsg('已保存并热重载大脑配置');
      await refreshAll();
      setTimeout(() => setConfigMsg(''), 2600);
    } catch (err) {
      setConfigMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingConfig(false);
    }
  };

  const testProvider = async (idx: number) => {
    const p = providers[idx];
    if (!p) return;
    setTestResults((prev) => ({ ...prev, [idx]: { ok: true, text: '测速中…' } }));
    try {
      const res = await api.testProvider({
        baseURL: p.baseURL,
        model: p.model,
        apiKey: p.apiKey || undefined,
        name: p.name,
        useSavedForBaseURL: p.keepExistingKey && !p.apiKey,
      });
      setTestResults((prev) => ({
        ...prev,
        [idx]: {
          ok: res.ok,
          text: res.ok ? `✓ 通畅 (${res.latencyMs ?? 0}ms)` : `✗ ${res.detail}`,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [idx]: { ok: false, text: `✗ ${(err as Error).message}` },
      }));
    }
  };

  const discoverLocal = async () => {
    setDiscovering(true);
    try {
      const { discovered } = await api.discoverProviders();
      if (discovered.length === 0) {
        setConfigMsg('未发现运行中的本机模型服务（Ollama / LM Studio / llama.cpp）');
      } else {
        setProviders((prev) => {
          const existingUrls = new Set(prev.map((x) => x.baseURL));
          const added = discovered.filter((d) => !existingUrls.has(d.baseURL));
          return [...prev, ...added];
        });
        setConfigMsg(`发现 ${discovered.length} 个本机端点，点「保存配置」即可生效`);
      }
      setTimeout(() => setConfigMsg(''), 3500);
    } finally {
      setDiscovering(false);
    }
  };

  // ── dsh-search, Extras, MCP & Skills Actions ────────────────
  const moveDshEngine = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= dshOrder.length) return;
    setDshOrder((prev) => {
      const copy = [...prev];
      const item = copy[idx]!;
      copy[idx] = copy[target]!;
      copy[target] = item;
      return copy;
    });
  };

  const saveDshSearch = async (clearKey?: string) => {
    setSavingDsh(true);
    setDshMsg('');
    try {
      const keysPayload: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(dshKeyDrafts)) {
        if (v.trim()) keysPayload[k] = v.trim();
      }
      if (clearKey) {
        keysPayload[clearKey] = null;
      }
      const res = await api.saveDshSearchConfig({ keys: keysPayload, order: dshOrder });
      setDshConfig(res.config);
      setDshOrder(res.config.order);
      setMcpServers(res.mcpServers);
      setDshKeyDrafts({});
      setDshMsg(clearKey ? '已清除该密钥并热重载 dsh-search' : '已保存到 ~/.dsh-search/config.json 并热重载');
      setTimeout(() => setDshMsg(''), 3000);
    } catch (err) {
      setDshMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingDsh(false);
    }
  };

  const saveExtrasConfig = async (clearTarget?: 'qw' | 'amap') => {
    setSavingExtras(true);
    setExtrasMsg('');
    try {
      const res = await api.saveExtras({
        qweatherApiKey: clearTarget === 'qw' ? null : qwKeyDraft.trim() || undefined,
        keepQweatherKey: clearTarget !== 'qw',
        qweatherHost: qwHostDraft.trim() || 'devapi.qweather.com',
        newsnowBaseUrl: newsnowDraft.trim(),
        amapApiKey: clearTarget === 'amap' ? null : amapKeyDraft.trim() || undefined,
        keepAmapKey: clearTarget !== 'amap',
      });
      setExtras(res.extras);
      setQwKeyDraft('');
      setAmapKeyDraft('');
      setExtrasMsg('已保存天气/新闻/高德地图增强源配置，下次查询即生效');
      setTimeout(() => setExtrasMsg(''), 3000);
    } catch (err) {
      setExtrasMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingExtras(false);
    }
  };

  const addMcpServer = async (preset?: { id: string; name: string; command: string; args: string[] }) => {
    setSavingMcp(true);
    try {
      const current = await api.getMcp();
      const existing = Array.isArray(current.config?.servers) ? current.config.servers : [];
      const entry = preset
        ? { ...preset, enabled: true }
        : {
            id: (newMcpName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || `mcp-${Date.now()}`).slice(0, 32),
            name: newMcpName.trim() || '自定义 MCP',
            command: newMcpCmd.trim() || 'npx',
            args: newMcpArgs
              .trim()
              .split(/\s+/)
              .filter(Boolean),
            enabled: true,
          };
      const filtered = existing.filter((s: any) => s?.id !== entry.id);
      const res = await api.saveMcp([...filtered, entry]);
      setMcpServers(res.servers);
      setShowAddMcp(false);
      setNewMcpName('');
      setNewMcpArgs('');
      setConfigMsg(`已挂载 MCP：${entry.name}`);
      setTimeout(() => setConfigMsg(''), 3000);
    } catch (err) {
      setConfigMsg(`挂载失败：${(err as Error).message}`);
    } finally {
      setSavingMcp(false);
    }
  };

  const toggleSkillEnabled = async (sk: SkillItem) => {
    const res = await api.saveSkill({
      id: sk.id,
      name: sk.name,
      description: sk.description,
      triggers: sk.triggers,
      enabled: !sk.enabled,
      body: sk.body,
    });
    setSkills(res.skills);
  };

  const saveSkillDraft = async () => {
    if (!editingSkill || !editingSkill.name.trim()) return;
    setSavingSkill(true);
    try {
      const triggers = editingSkill.triggersText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.saveSkill({
        id: editingSkill.id,
        name: editingSkill.name.trim(),
        description: editingSkill.description.trim(),
        triggers,
        enabled: editingSkill.enabled,
        body: editingSkill.body.trim(),
      });
      setSkills(res.skills);
      setEditingSkill(null);
      setSkillMsg(`已保存技能「${res.skill.name}」并立即生效`);
      setTimeout(() => setSkillMsg(''), 2600);
    } catch (err) {
      setSkillMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingSkill(false);
    }
  };

  const deleteSkillItem = async (id: string) => {
    const res = await api.deleteSkill(id);
    setSkills(res.skills);
    if (editingSkill?.id === id) setEditingSkill(null);
  };

  const navItems: Array<{ id: Section; label: string; icon: typeof MessageSquare; badge?: string }> = [
    { id: 'ask', label: '深度提问', icon: MessageSquare },
    { id: 'cron', label: '定时任务', icon: Clock, badge: String(schedules.filter((s) => s.enabled).length) },
    {
      id: 'files',
      label: '空间与文件整理',
      icon: FolderKanban,
      badge: notes.length > 0 ? String(notes.length) : undefined,
    },
    { id: 'wechat', label: '微信中心', icon: Newspaper, badge: String(wechatCount) },
    { id: 'travel', label: '旅行与地图', icon: Compass, badge: String(tripsCount) },
    { id: 'ai', label: 'AI 模型与 MCP', icon: Bot, badge: String(mcpServers.filter((m) => m.connected).length) },
    {
      id: 'profile',
      label: '主人画像',
      icon: UserRound,
      badge: `Lv.${status?.profileLevel ?? 1}`,
    },
  ];

  return (
    <div className="w-full h-full bg-white text-[#141416] flex overflow-hidden">
      {/* Crisp Light-Gray Sidebar (#F7F8FA) */}
      <aside className="w-[218px] bg-[#f7f8fa] border-r border-[#e8eaef] p-3.5 flex flex-col justify-between gap-3 shrink-0 select-none">
        <div className="flex flex-col gap-4 min-h-0 flex-1">
          <div className="flex items-center gap-2.5 px-1 shrink-0">
            <GourdIcon className="w-7 h-7 shrink-0" />
            <div>
              <div className="text-[14px] font-bold tracking-tight text-[#141416]">小葫芦</div>
              <div className="text-[10.5px] text-[#6b7280]">常驻生活个人助理</div>
            </div>
          </div>

          <nav className="space-y-0.5 overflow-y-auto pr-0.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              const isProfile = item.id === 'profile';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`w-full px-2.5 py-1.5 rounded-xl text-[12.5px] flex items-center justify-between cursor-pointer transition-all ${
                    active
                      ? 'bg-white text-[#141416] font-semibold shadow-[0_1px_4px_rgba(0,0,0,0.06)] border border-[#e8eaef]'
                      : 'text-[#525866] hover:bg-black/[0.03] hover:text-[#141416] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#d95d39]' : 'text-[#6b7280]'}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md shrink-0 ${
                        isProfile
                          ? 'bg-[#fff5eb] text-[#c2410c] font-semibold'
                          : 'bg-[#f1f3f6] text-[#525866]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Status Card */}
        <div className="rounded-xl bg-white border border-[#e6e8ed] p-2.5 space-y-1.5 text-[11px] shrink-0">
          <div className="flex items-center justify-between">
            <span className="text-[#6b7280]">大脑状态</span>
            <span className={`font-semibold ${status?.llmConfigured ? 'text-emerald-600' : 'text-amber-600'}`}>
              {status?.llmConfigured ? '● 在线' : '○ 未配置'}
            </span>
          </div>
          <div className="text-[10.5px] text-[#374151] font-mono truncate" title={status?.llmModel ?? ''}>
            {status?.llmModel || '请前往配置模型'}
          </div>
          <div className="pt-1.5 border-t border-[#f1f3f5] flex items-center justify-between text-[10.5px]">
            <span className="text-[#6b7280]">LBM 外挂记忆</span>
            <span className={status?.lbm.available ? 'text-emerald-600 font-medium' : 'text-gray-400'}>
              {status?.lbm.available ? '全库就绪' : '未连接'}
            </span>
          </div>
          <div className="flex items-center justify-between text-[10.5px]">
            <span className="text-[#6b7280]">唤起灵动岛</span>
            <span className="font-mono px-1.5 py-0.5 rounded bg-[#f3f4f6] text-[#141416]">Alt+Q</span>
          </div>
        </div>
      </aside>

      {/* Pure White Main Canvas (#FFFFFF) */}
      <main className="flex-1 bg-white flex flex-col min-w-0 overflow-hidden">
        {/* ── TAB 1: 深度提问 ─────────────────────────────────── */}
        {section === 'ask' && (
          <div className="flex-1 flex flex-col min-h-0 p-6 gap-4">
            <header className="flex items-center justify-between pb-3 border-b border-[#eceef2]">
              <div>
                <h1 className="text-[17px] font-bold text-[#141416]">深度提问</h1>
                <p className="text-[12px] text-[#6b7280] mt-0.5">
                  已挂载 <span className="font-mono text-[#141416]">dsh-search</span> 多引擎搜索与全盘索引，回答可一键甩出桌面活卡片
                </p>
              </div>
              <button
                type="button"
                onClick={() => void createDesktopNote()}
                className="px-3 py-1.5 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                贴一张桌面便签
              </button>
            </header>

            {/* Today's Valuable Search Digest Strip (auto-archives to LBM daily & clears) */}
            {(todayDigests.length > 0 || digestArchiveMsg) && (
              <div className="rounded-2xl border border-[#eceef2] bg-[#fafbfc] p-3 space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-[#141416] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#d95d39]" />
                    今日有价值搜索（{todayDigests.length} 条 · 每日自动归档 LBM 后清空）
                  </span>
                  <div className="flex items-center gap-2">
                    {digestArchiveMsg && <span className="text-emerald-700 font-medium">{digestArchiveMsg}</span>}
                    {todayDigests.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const out = await api.archiveClearDigests();
                          if (out.ok) {
                            setTodayDigests([]);
                            setDigestArchiveMsg(`已将 ${out.count} 条精华归档进 LBM 并清空`);
                            setTimeout(() => setDigestArchiveMsg(''), 3000);
                          }
                        }}
                        className="text-[10.5px] px-2 py-0.5 rounded-md bg-white hover:bg-[#fff5eb] border border-[#e5e7eb] text-[#525866] hover:text-[#c2410c] cursor-pointer"
                      >
                        归档 LBM 并清空
                      </button>
                    )}
                  </div>
                </div>

                {todayDigests.length > 0 && (
                  <div className="space-y-1 max-h-[156px] overflow-y-auto pr-0.5">
                    {todayDigests.map((dg) => {
                      const open = expandedDigestId === dg.id;
                      return (
                        <div
                          key={dg.id}
                          className="rounded-xl bg-white border border-[#eceef2] px-2.5 py-1.5 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setExpandedDigestId(open ? null : dg.id)}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                            >
                              <span className="font-mono text-[10px] text-[#9ca3af] shrink-0">{dg.time}</span>
                              <span className="font-medium text-[#141416] group-hover:text-[#d95d39] truncate">
                                {dg.shortSummary}
                              </span>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => void turnToNote(dg.question, dg.answer)}
                                className="px-1.5 py-0.5 rounded bg-[#fff5eb] text-[#c2410c] text-[10px] font-medium cursor-pointer"
                              >
                                转便签
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await api.deleteDigest(dg.id);
                                  setTodayDigests(res.items);
                                }}
                                className="p-0.5 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                                title="移除"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          {open && (
                            <div className="pt-1.5 border-t border-[#f3f4f6] space-y-1">
                              <div className="text-[11px] text-[#6b7280]">原问：{dg.question}</div>
                              <RichResultView answer={dg.answer} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {turns.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center gap-4 py-12">
                  <GourdIcon className="w-12 h-12 opacity-90" />
                  <div className="space-y-1">
                    <div className="text-[15px] font-semibold text-[#141416]">随时问点什么</div>
                    <div className="text-[12.5px] text-[#6b7280]">
                      黄金为什么涨跌 · 挑一款拍照好的手机 · 今日要闻 · 查之前记在 LBM 里的内容
                    </div>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 max-w-lg">
                    {[
                      '用 dsh_search 查一下今天黄金价格涨跌原因',
                      '今天有什么值得关注的科技和财经新闻',
                      '杭州今天天气怎么样',
                    ].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setAskInput(s)}
                        className="px-3 py-1.5 rounded-full bg-[#f7f8fa] hover:bg-[#eceef2] border border-[#e8eaef] text-xs text-[#374151] cursor-pointer transition-colors"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                turns.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3 shadow-[0_2px_10px_rgba(0,0,0,0.03)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="text-[13.5px] font-bold text-[#141416]">{t.question}</div>
                        {t.streaming && t.statusText && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#fff5eb] text-[#c2410c] font-medium flex items-center gap-1 shrink-0">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {t.statusText}
                          </span>
                        )}
                      </div>
                      {!t.streaming && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {t.reportPath && (
                            <button
                              type="button"
                              onClick={() => void api.openExternal(t.reportPath!)}
                              className="px-2.5 py-1 rounded-lg bg-[#eef2ff] hover:bg-[#e0e7ff] text-[#3730a3] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <BarChart3 className="w-3 h-3" />
                              查看详报
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void popToLiveCard(
                                t.question,
                                t.response,
                                t.answer,
                                t.structuredData,
                                t.reportPath,
                              )
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eceef2] text-[#374151] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            甩出活卡片
                          </button>
                          <button
                            type="button"
                            onClick={() => void turnToNote(t.question, t.answer)}
                            className="px-2.5 py-1 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          >
                            <StickyNoteIcon className="w-3 h-3" />
                            转便签
                          </button>
                        </div>
                      )}
                    </div>

                    <RichResultView
                      answer={t.answer}
                      structuredData={t.structuredData}
                      streaming={t.streaming}
                      statusText={t.statusText}
                    />

                    {!t.streaming && t.response && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#f3f4f6] text-[10.5px] text-[#6b7280]">
                        {dedupeEvidence(t.response.result.evidence)
                          .slice(0, 5)
                          .map((ev, i) =>
                            ev.ref && /^https?:\/\//i.test(ev.ref) ? (
                              <button
                                key={i}
                                type="button"
                                onClick={() => void api.openExternal(ev.ref!)}
                                className="px-2 py-0.5 rounded-full bg-[#f7f8fa] hover:bg-[#fff5eb] border border-[#eceef2] hover:border-[#fed7aa] hover:text-[#c2410c] cursor-pointer transition-colors"
                              >
                                {ev.label}
                                {ev.count > 1 ? ` ×${ev.count}` : ''}
                              </button>
                            ) : (
                              <span
                                key={i}
                                className="px-2 py-0.5 rounded-full bg-[#f7f8fa] border border-[#eceef2]"
                              >
                                {ev.label}
                                {ev.count > 1 ? ` ×${ev.count}` : ''}
                              </span>
                            ),
                          )}
                        {t.response.result.elapsedMs && (
                          <span className="ml-auto font-mono tnum">
                            {(t.response.result.elapsedMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="rounded-2xl border border-[#d6dae1] focus-within:border-[#d95d39] bg-[#fafbfc] px-3.5 py-2.5 flex items-center gap-2.5 transition-colors"
            >
              <input
                type="text"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                placeholder="输入问题，按 Enter 发送…"
                className="flex-1 bg-transparent text-[13.5px] text-[#141416] placeholder:text-[#9ca3af] outline-none"
              />
              <button
                type="submit"
                disabled={asking}
                className="h-8 px-4 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                {asking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                {asking ? '思考中' : '发送'}
              </button>
            </form>
          </div>
        )}

        {/* ── TAB 2: 定时任务 ──────────────────────────────────── */}
        {section === 'cron' && (
          <div className="flex-1 flex flex-col min-h-0 p-6 gap-5 overflow-y-auto">
            <header className="pb-3 border-b border-[#eceef2]">
              <h1 className="text-[17px] font-bold">定时任务 &amp; 主动提醒</h1>
              <p className="text-[12px] text-[#6b7280] mt-0.5">
                到点自动调用大脑与 <span className="font-mono">dsh-search</span>，结果以 60 秒活卡片吐到桌面（现在就可点「试跑」体验）
              </p>
            </header>

            <div className="space-y-2.5">
              {schedules.map((s) => (
                <div
                  key={s.id}
                  className="rounded-2xl border border-[#e6e8ed] bg-white p-4 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-bold text-[#141416]">{s.name}</span>
                      <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f3f4f6] text-[#525866] font-mono">
                        {s.cron}
                      </span>
                    </div>
                    <div className="text-[12px] text-[#6b7280] truncate">{s.prompt}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={runningSchId === s.id}
                      onClick={() => void testRunSchedule(s)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      {runningSchId === s.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      试跑吐活卡
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleSchedule(s.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                        s.enabled
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-[#f3f4f6] text-[#6b7280]'
                      }`}
                    >
                      {s.enabled ? '已启用' : '已暂停'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteSchedule(s.id)}
                      className="p-1.5 rounded-lg hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-[#e6e8ed] bg-[#fafbfc] p-4 space-y-3">
              <div className="text-xs font-bold text-[#141416]">新建定时任务</div>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={newSchName}
                  onChange={(e) => setNewSchName(e.target.value)}
                  placeholder="任务名（如：午间财经速览）"
                  className="rounded-xl border border-[#d6dae1] bg-white px-3 py-2 text-xs outline-none focus:border-[#d95d39]"
                />
                <input
                  type="text"
                  value={newSchCron}
                  onChange={(e) => setNewSchCron(e.target.value)}
                  placeholder="时间规则（如：每天 12:30）"
                  className="rounded-xl border border-[#d6dae1] bg-white px-3 py-2 text-xs outline-none focus:border-[#d95d39]"
                />
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newSchPrompt}
                  onChange={(e) => setNewSchPrompt(e.target.value)}
                  placeholder="到点要让小葫芦做什么？（如：查今天黄金走势和科技要闻）"
                  className="flex-1 rounded-xl border border-[#d6dae1] bg-white px-3 py-2 text-xs outline-none focus:border-[#d95d39]"
                />
                <button
                  type="button"
                  onClick={() => void addSchedule()}
                  className="px-4 py-2 rounded-xl bg-[#1f1b18] text-white text-xs font-semibold cursor-pointer"
                >
                  添加
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── TAB 3: 空间与文件整理 (目录整理 + 桌面便签与LBM检索) ── */}
        {section === 'files' && (
          <FilesPanel
            notes={notes}
            lbmSummary={status?.lbm.summary}
            onCreateNote={createDesktopNote}
            onToggleNoteVisible={toggleNoteVisible}
            onDeleteNote={deleteNote}
          />
        )}

        {/* ── TAB 4: 微信中心 (公众号阅读 + 聊天沉淀日报) ──────────── */}
        {section === 'wechat' && <WechatPanel onCountChange={setWechatCount} />}

        {/* ── TAB 5: 旅行看板 & 免费高德地图 ─────────────────────── */}
        {section === 'travel' && <TravelPanel onCountChange={setTripsCount} />}

        {/* ── TAB 7: 主人画像与成长数字分身（最底部入口） ───────── */}
        {section === 'profile' && <ProfilePanel onProfileUpdated={() => void refreshAll()} />}

        {/* ── TAB 6: AI 模型、MCP 与生活技能包 ───────────────────── */}
        {section === 'ai' && (
          <div className="flex-1 flex flex-col min-h-0 p-6 gap-5 overflow-y-auto">
            <header className="flex items-center justify-between pb-3 border-b border-[#eceef2] gap-3">
              <div className="min-w-0">
                <h1 className="text-[17px] font-bold">AI 模型、MCP 能力 &amp; 生活技能包</h1>
                <p className="text-[12px] text-[#6b7280] mt-0.5 truncate">
                  {aiSubTab === 'models' ? (
                    <>
                      按从上到下顺序自动故障转移 · 配置仅存于{' '}
                      <span className="font-mono text-[#141416]">~/.xiaohulu/config.json</span>
                    </>
                  ) : (
                    <>
                      命中关键词自动注入工作流规范 · 放进{' '}
                      <span className="font-mono text-[#141416]">{skillsDir || '~/.xiaohulu/skills'}</span> 即可生效
                    </>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="flex items-center gap-1 bg-[#f3f4f6] p-1 rounded-xl text-xs">
                  <button
                    type="button"
                    onClick={() => setAiSubTab('models')}
                    className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors ${
                      aiSubTab === 'models' ? 'bg-white text-[#141416] shadow-xs font-semibold' : 'text-[#525866]'
                    }`}
                  >
                    模型与 MCP 配置
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab('skills')}
                    className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors ${
                      aiSubTab === 'skills' ? 'bg-white text-[#141416] shadow-xs font-semibold' : 'text-[#525866]'
                    }`}
                  >
                    生活技能包 ({skills.filter((s) => s.enabled).length})
                  </button>
                </div>

                {aiSubTab === 'models' ? (
                  <>
                    <button
                      type="button"
                      disabled={discovering}
                      onClick={() => void discoverLocal()}
                      className="px-3 py-1.5 rounded-xl border border-[#d6dae1] bg-white hover:bg-[#f7f8fa] text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      {discovering ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-[#d95d39]" />
                      )}
                      探测 Ollama
                    </button>
                    <button
                      type="button"
                      disabled={savingConfig}
                      onClick={() => void saveProviders()}
                      className="px-4 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      {savingConfig ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      保存配置
                    </button>
                  </>
                ) : (
                  <>
                    {skillsDir && (
                      <button
                        type="button"
                        onClick={() => void api.openExternal(skillsDir)}
                        className="px-3 py-1.5 rounded-xl border border-[#d6dae1] bg-white hover:bg-[#f7f8fa] text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-[#6b7280]" />
                        打开目录
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setEditingSkill({
                          name: '',
                          description: '',
                          triggersText: '',
                          enabled: true,
                          body: '当用户提到相关问题时：\n1. 先调用必要工具查实时数据。\n2. 用清晰的要点或对比表格输出结论。',
                        })
                      }
                      className="px-3.5 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新建技能
                    </button>
                  </>
                )}
              </div>
            </header>

            {aiSubTab === 'skills' ? (
              <div className="space-y-4">
                {skillMsg && (
                  <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
                    {skillMsg}
                  </div>
                )}

                {editingSkill && (
                  <div className="rounded-2xl border border-[#fed7aa] bg-[#fffaf5] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-bold text-[#9a3412]">
                        {editingSkill.id ? `编辑技能：${editingSkill.name}` : '新建零代码技能（自动生成 SKILL.md）'}
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditingSkill(null)}
                        className="text-xs text-[#6b7280] hover:text-[#141416] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div>
                        <label className="text-[10.5px] text-[#6b7280] block mb-1">技能名称</label>
                        <input
                          type="text"
                          value={editingSkill.name}
                          onChange={(e) => setEditingSkill({ ...editingSkill, name: e.target.value })}
                          placeholder="例如：租房避坑清单 / 旅行行程规划"
                          className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                        />
                      </div>
                      <div>
                        <label className="text-[10.5px] text-[#6b7280] block mb-1">触发关键词（逗号分隔）</label>
                        <input
                          type="text"
                          value={editingSkill.triggersText}
                          onChange={(e) => setEditingSkill({ ...editingSkill, triggersText: e.target.value })}
                          placeholder="例如：租房, 看房, 搬家, 押金"
                          className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                        />
                      </div>
                    </div>
                    <div className="text-xs">
                      <label className="text-[10.5px] text-[#6b7280] block mb-1">一句话简介</label>
                      <input
                        type="text"
                        value={editingSkill.description}
                        onChange={(e) => setEditingSkill({ ...editingSkill, description: e.target.value })}
                        placeholder="这个技能在什么时候派上用场、会输出什么结构？"
                        className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div className="text-xs">
                      <label className="text-[10.5px] text-[#6b7280] block mb-1">执行步骤与输出规范（Markdown）</label>
                      <textarea
                        rows={6}
                        value={editingSkill.body}
                        onChange={(e) => setEditingSkill({ ...editingSkill, body: e.target.value })}
                        className="w-full rounded-xl border border-[#d6dae1] bg-white px-3 py-2 font-mono text-[11.5px] leading-relaxed outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={savingSkill}
                        onClick={() => void saveSkillDraft()}
                        className="px-4 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        {savingSkill ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        保存 SKILL.md
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  {skills.map((sk) => (
                    <div
                      key={sk.id}
                      className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 transition-colors ${
                        sk.enabled ? 'border-[#e6e8ed] bg-white' : 'border-[#eceef2] bg-[#fafbfc] opacity-75'
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[13.5px] font-bold text-[#141416] truncate">{sk.name}</span>
                              {sk.builtIn && (
                                <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[#fff5eb] text-[#c2410c] font-medium shrink-0">
                                  预装
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px] font-mono text-[#9ca3af]">{sk.id}/SKILL.md</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void toggleSkillEnabled(sk)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer ${
                              sk.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-[#f3f4f6] text-[#6b7280]'
                            }`}
                          >
                            {sk.enabled ? '已启用' : '已暂停'}
                          </button>
                        </div>

                        <p className="text-[12px] text-[#4b5563] leading-relaxed">{sk.description}</p>

                        {sk.triggers.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {sk.triggers.slice(0, 7).map((tr) => (
                              <span
                                key={tr}
                                className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#f3f4f6] text-[#525866]"
                              >
                                #{tr}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-[#f3f4f6]">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingSkill({
                              id: sk.id,
                              name: sk.name,
                              description: sk.description,
                              triggersText: sk.triggers.join(', '),
                              enabled: sk.enabled,
                              body: sk.body,
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eceef2] text-[#374151] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          查看 / 编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteSkillItem(sk.id)}
                          className="p-1.5 rounded-lg hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                          title="删除技能"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>

            {configMsg && (
              <div className="px-3.5 py-2 rounded-xl bg-[#fff5eb] border border-[#fed7aa] text-xs text-[#9a3412] font-medium">
                {configMsg}
              </div>
            )}

            {/* Quick Add Presets */}
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              <span className="text-[#6b7280] mr-1">快速添加供应商：</span>
              {PROVIDER_PRESETS.map((pr) => (
                <button
                  key={pr.label}
                  type="button"
                  onClick={() => addPreset(pr)}
                  className="px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eceef2] border border-[#e5e7eb] text-[#374151] font-medium cursor-pointer"
                >
                  + {pr.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => addPreset()}
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#f7f8fa] border border-dashed border-[#cbd5e1] text-[#525866] cursor-pointer"
              >
                + 自定义
              </button>
            </div>

            {/* Providers List */}
            <div className="space-y-3">
              {providers.map((p, idx) => (
                <div
                  key={`${p.name}-${idx}`}
                  className="rounded-2xl border border-[#e5e7eb] bg-[#fcfcfd] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#1f1b18] text-white">
                        #{idx + 1}
                      </span>
                      <input
                        type="text"
                        value={p.name}
                        onChange={(e) => updateProvider(idx, { name: e.target.value })}
                        className="text-[13px] font-bold bg-transparent outline-none border-b border-transparent focus:border-[#d95d39]"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      {testResults[idx] && (
                        <span
                          className={`text-[11px] font-medium ${
                            testResults[idx].ok ? 'text-emerald-600' : 'text-red-600'
                          }`}
                        >
                          {testResults[idx].text}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void testProvider(idx)}
                        className="px-2.5 py-1 rounded-lg border border-[#d6dae1] bg-white hover:bg-[#f7f8fa] text-[11px] font-medium cursor-pointer"
                      >
                        测速
                      </button>
                      <button
                        type="button"
                        onClick={() => moveProvider(idx, -1)}
                        className="p-1 rounded hover:bg-[#eceef2] text-[#6b7280] cursor-pointer"
                        title="上移优先级"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveProvider(idx, 1)}
                        className="p-1 rounded hover:bg-[#eceef2] text-[#6b7280] cursor-pointer"
                        title="下移优先级"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeProvider(idx)}
                        className="p-1 rounded hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                        title="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5 text-xs">
                    <div>
                      <label className="text-[10.5px] text-[#6b7280] block mb-1">Base URL (OpenAI 兼容)</label>
                      <input
                        type="text"
                        value={p.baseURL}
                        onChange={(e) => updateProvider(idx, { baseURL: e.target.value })}
                        className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div>
                      <label className="text-[10.5px] text-[#6b7280] block mb-1">模型名</label>
                      <input
                        type="text"
                        value={p.model}
                        onChange={(e) => updateProvider(idx, { model: e.target.value })}
                        className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                    <div>
                      <label className="text-[10.5px] text-[#6b7280] block mb-1">
                        API Key {p.hasKey ? `（已存 ${p.apiKeyMasked}）` : '（本机可留空）'}
                      </label>
                      <input
                        type="password"
                        value={p.apiKey ?? ''}
                        onChange={(e) => updateProvider(idx, { apiKey: e.target.value, keepExistingKey: !e.target.value })}
                        placeholder={p.hasKey ? '留空保持原 Key' : 'sk-...'}
                        className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-[#d95d39]"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* MCP Mounted Servers Section */}
            <section className="space-y-3 pt-3 border-t border-[#eceef2]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold text-[#141416]">
                  <Plug className="w-4 h-4 text-[#d95d39]" />
                  已挂载的 MCP 能力（告别手写堆积木）
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingMcp}
                    onClick={() =>
                      void addMcpServer({
                        id: 'trend-radar',
                        name: 'TrendRadar 全网舆情 MCP',
                        command: 'uvx',
                        args: ['trend-radar-mcp'],
                      })
                    }
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-[#f7f8fa] hover:bg-[#eceef2] border border-[#e5e7eb] text-[#374151] font-medium cursor-pointer"
                    title="需本机已装 uvx，挂载后支持全网热榜趋势/跨平台舆情"
                  >
                    + 一键挂载 TrendRadar
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddMcp((v) => !v)}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-white hover:bg-[#f7f8fa] border border-dashed border-[#cbd5e1] text-[#525866] cursor-pointer"
                  >
                    + 自定义 MCP
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshAll()}
                    className="text-[11px] text-[#525866] hover:text-[#141416] flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    刷新
                  </button>
                </div>
              </div>

              {showAddMcp && (
                <div className="rounded-2xl border border-[#e5e7eb] bg-[#fafbfc] p-3.5 space-y-2.5 text-xs">
                  <div className="font-semibold text-[#141416]">添加自定义 Stdio MCP Server</div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={newMcpName}
                      onChange={(e) => setNewMcpName(e.target.value)}
                      placeholder="名称（如：日历 MCP）"
                      className="rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                    />
                    <input
                      type="text"
                      value={newMcpCmd}
                      onChange={(e) => setNewMcpCmd(e.target.value)}
                      placeholder="命令（node / npx / uvx）"
                      className="rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono outline-none focus:border-[#d95d39]"
                    />
                    <input
                      type="text"
                      value={newMcpArgs}
                      onChange={(e) => setNewMcpArgs(e.target.value)}
                      placeholder="参数（空格分隔）"
                      className="rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono outline-none focus:border-[#d95d39]"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddMcp(false)}
                      className="px-3 py-1 rounded-lg text-[#6b7280] hover:bg-[#eceef2] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={savingMcp || !newMcpName.trim()}
                      onClick={() => void addMcpServer()}
                      className="px-3.5 py-1 rounded-lg bg-[#1f1b18] text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      保存并挂载
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {mcpServers.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-2xl border border-[#fed7aa] bg-[#fffaf5] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-bold text-[#141416]">{m.name}</span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            m.connected
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-red-50 text-red-700 border border-red-200'
                          }`}
                        >
                          {m.connected ? `● 已连接 · ${m.tools.length} 个工具` : `✗ 离线 ${m.error ?? ''}`}
                        </span>
                      </div>
                      <span className="text-[10.5px] font-mono text-[#6b7280]">{m.id}</span>
                    </div>
                    <div className="text-[11px] font-mono text-[#6b7280] truncate">
                      {m.command} {m.args.join(' ')}
                    </div>
                    {m.tools.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {m.tools.map((t) => (
                          <span
                            key={t.name}
                            className="text-[10.5px] font-mono px-2 py-0.5 rounded-md bg-white border border-[#f5d0a9] text-[#9a3412]"
                            title={t.description}
                          >
                            {t.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* dsh-search API Key & Engine Priority Config */}
              {dshConfig && (
                <div className="rounded-2xl border border-[#e5e7eb] bg-[#fcfcfd] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-[#d95d39]" />
                      <div>
                        <div className="text-[13px] font-bold text-[#141416]">
                          dsh-search 搜索引擎 API Key（选填增强）
                        </div>
                        <div className="text-[11px] text-[#6b7280]">
                          Exa 免 Key 默认可用，填入 Tavily / AnySearch / Apify Key 可解锁更高配额与中文兜底 · 存至{' '}
                          <span className="font-mono text-[#374151]">~/.dsh-search/config.json</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={savingDsh}
                      onClick={() => void saveDshSearch()}
                      className="px-3.5 py-1.5 rounded-xl bg-[#1f1b18] hover:bg-[#322c27] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {savingDsh ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      保存并热重载
                    </button>
                  </div>

                  {dshMsg && (
                    <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11.5px] text-emerald-800 font-medium">
                      {dshMsg}
                    </div>
                  )}

                  {/* Engine Priority Order */}
                  <div className="flex items-center gap-2 flex-wrap text-[11px]">
                    <span className="text-[#6b7280] font-medium">引擎回退顺序：</span>
                    {dshOrder.map((eng, idx) => (
                      <div
                        key={eng}
                        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#e5e7eb] font-mono text-[#141416]"
                      >
                        <span className="text-[10px] text-[#d95d39] font-bold">{idx + 1}</span>
                        <span>{eng}</span>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => moveDshEngine(idx, -1)}
                            className="p-0.5 hover:bg-[#f3f4f6] rounded text-[#6b7280] cursor-pointer"
                            title="前移优先级"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                        )}
                        {idx < dshOrder.length - 1 && (
                          <button
                            type="button"
                            onClick={() => moveDshEngine(idx, 1)}
                            className="p-0.5 hover:bg-[#f3f4f6] rounded text-[#6b7280] cursor-pointer"
                            title="后移优先级"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Selective Key Inputs */}
                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    {dshConfig.keys.map((item) => (
                      <div
                        key={item.key}
                        className="rounded-xl border border-[#eceef2] bg-white p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-semibold text-[#141416] text-[11.5px]">{item.label}</span>
                          {item.hasKey ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">
                                已存 {item.masked}
                              </span>
                              <button
                                type="button"
                                onClick={() => void saveDshSearch(item.key)}
                                className="text-[10px] text-[#9ca3af] hover:text-red-600 cursor-pointer"
                                title="清除该 Key"
                              >
                                清除
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] text-[#9ca3af]">
                              {item.keyless ? '免 Key 运行中' : '未填·可选'}
                            </span>
                          )}
                        </div>
                        <input
                          type={item.key === 'SEARXNG_URL' ? 'text' : 'password'}
                          value={dshKeyDrafts[item.key] ?? ''}
                          onChange={(e) =>
                            setDshKeyDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                          }
                          placeholder={item.hasKey ? '留空保持原 Key，输入新值即覆盖' : `填写 ${item.key}…`}
                          className="w-full rounded-lg border border-[#d6dae1] bg-[#fafbfc] px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#d95d39] focus:bg-white"
                        />
                        <div className="text-[10px] text-[#6b7280]">{item.note}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Optional Enhanced Weather (QWeather), News (NewsNow) & Map (Amap) Sources */}
              <div className="rounded-2xl border border-[#e5e7eb] bg-[#fcfcfd] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CloudSun className="w-4 h-4 text-[#d95d39]" />
                    <div>
                      <div className="text-[13px] font-bold text-[#141416]">
                        天气、新闻与高德地图增强源（完全可选 · 个人免费）
                      </div>
                      <div className="text-[11px] text-[#6b7280]">
                        选填和风天气解锁气象预警；选填 NewsNow 解锁财联社/华尔街见闻；选填高德免费 Web Key 解锁 15万次/月路线耗时与 5千次/月地点坐标
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={savingExtras}
                    onClick={() => void saveExtrasConfig()}
                    className="px-3.5 py-1.5 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    {savingExtras ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    保存增强源
                  </button>
                </div>

                {extrasMsg && (
                  <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11.5px] text-emerald-800 font-medium">
                    {extrasMsg}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10.5px] text-[#6b7280]">高德地图 Web 服务 API Key（个人实名免费）</label>
                      {extras?.amapHasKey && (
                        <button
                          type="button"
                          onClick={() => void saveExtrasConfig('amap')}
                          className="text-[10px] text-[#9ca3af] hover:text-red-600 cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      value={amapKeyDraft}
                      onChange={(e) => setAmapKeyDraft(e.target.value)}
                      placeholder={
                        extras?.amapHasKey ? `已存 ${extras.amapKeyMasked}（留空保持）` : '去 lbs.amap.com 申请 Web 服务 Key'
                      }
                      className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#d95d39]"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-[#6b7280] block mb-1">NewsNow 实例地址（选填）</label>
                    <input
                      type="text"
                      value={newsnowDraft}
                      onChange={(e) => setNewsnowDraft(e.target.value)}
                      placeholder="如 https://newsnow.busiyi.world"
                      className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#d95d39]"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10.5px] text-[#6b7280]">和风天气 QWeather API Key</label>
                      {extras?.qweatherHasKey && (
                        <button
                          type="button"
                          onClick={() => void saveExtrasConfig('qw')}
                          className="text-[10px] text-[#9ca3af] hover:text-red-600 cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      value={qwKeyDraft}
                      onChange={(e) => setQwKeyDraft(e.target.value)}
                      placeholder={
                        extras?.qweatherHasKey ? `已存 ${extras.qweatherKeyMasked}（留空保持）` : '选填（个人开发者免费）'
                      }
                      className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#d95d39]"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] text-[#6b7280] block mb-1">和风天气 API Host</label>
                    <input
                      type="text"
                      value={qwHostDraft}
                      onChange={(e) => setQwHostDraft(e.target.value)}
                      placeholder="devapi.qweather.com 或专属域名"
                      className="w-full rounded-lg border border-[#d6dae1] bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#d95d39]"
                    />
                  </div>
                </div>
              </div>
            </section>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
