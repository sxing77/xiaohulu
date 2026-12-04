import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CloudSun,
  KeyRound,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  api,
  type DshSearchConfigView,
  type ExtrasConfigView,
  type McpServerStatus,
} from '../../lib/api';

export interface SettingsMcpTabProps {
  mcpServers: McpServerStatus[];
  dshConfig: DshSearchConfigView | null;
  extras: ExtrasConfigView | null;
  onMcpServersChange: (servers: McpServerStatus[]) => void;
  onDshConfigChange: (cfg: DshSearchConfigView) => void;
  onExtrasChange: (ext: ExtrasConfigView) => void;
  onRefreshMcpAndSearch: () => Promise<void>;
  onDataChanged: () => void | Promise<void>;
}

const DEFAULT_DSH_ORDER = ['exa', 'anysearch', 'tavily', 'apify', 'jina', 'searxng', 'direct'];

export function SettingsMcpTab({
  mcpServers,
  dshConfig,
  extras,
  onMcpServersChange,
  onDshConfigChange,
  onExtrasChange,
  onRefreshMcpAndSearch,
  onDataChanged,
}: SettingsMcpTabProps) {
  // MCP Add Form
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpCmd, setNewMcpCmd] = useState('npx');
  const [newMcpArgs, setNewMcpArgs] = useState('');
  const [savingMcp, setSavingMcp] = useState(false);
  const [refreshingMcp, setRefreshingMcp] = useState(false);
  const [mcpMsg, setMcpMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // dsh-search drafts
  const [dshOrder, setDshOrder] = useState<string[]>(dshConfig?.order ?? DEFAULT_DSH_ORDER);
  const [dshKeyDrafts, setDshKeyDrafts] = useState<Record<string, string>>({});
  const [savingDsh, setSavingDsh] = useState(false);
  const [dshMsg, setDshMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Extras drafts
  const [amapKeyDraft, setAmapKeyDraft] = useState('');
  const [newsnowDraft, setNewsnowDraft] = useState(extras?.newsnowBaseUrl ?? '');
  const [qwKeyDraft, setQwKeyDraft] = useState('');
  const [qwHostDraft, setQwHostDraft] = useState(extras?.qweatherHost ?? 'devapi.qweather.com');
  const [savingExtras, setSavingExtras] = useState(false);
  const [extrasMsg, setExtrasMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (dshConfig?.order?.length) {
      setDshOrder(dshConfig.order);
    }
  }, [dshConfig]);

  useEffect(() => {
    if (extras) {
      setNewsnowDraft(extras.newsnowBaseUrl || '');
      setQwHostDraft(extras.qweatherHost || 'devapi.qweather.com');
    }
  }, [extras]);

  const flashMcp = (ok: boolean, text: string) => {
    setMcpMsg({ ok, text });
    window.setTimeout(() => setMcpMsg((c) => (c?.text === text ? null : c)), 3200);
  };

  const flashDsh = (ok: boolean, text: string) => {
    setDshMsg({ ok, text });
    window.setTimeout(() => setDshMsg((c) => (c?.text === text ? null : c)), 3200);
  };

  const flashExtras = (ok: boolean, text: string) => {
    setExtrasMsg({ ok, text });
    window.setTimeout(() => setExtrasMsg((c) => (c?.text === text ? null : c)), 3200);
  };

  const handleRefreshMcp = async () => {
    setRefreshingMcp(true);
    try {
      await onRefreshMcpAndSearch();
      await onDataChanged();
      flashMcp(true, '已刷新 MCP 服务与搜索配置状态');
    } catch (err) {
      flashMcp(false, `刷新失败：${(err as Error).message}`);
    } finally {
      setRefreshingMcp(false);
    }
  };

  const addMcpServer = async (preset?: {
    id: string;
    name: string;
    command: string;
    args: string[];
  }) => {
    setSavingMcp(true);
    try {
      const current = await api.getMcp();
      const existing = Array.isArray(current.config?.servers) ? current.config.servers : [];
      const entry = preset
        ? { ...preset, enabled: true }
        : {
            id: (
              newMcpName
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-') || `mcp-${Date.now()}`
            ).slice(0, 32),
            name: newMcpName.trim() || '自定义 MCP',
            command: newMcpCmd.trim() || 'npx',
            args: newMcpArgs
              .trim()
              .split(/\s+/)
              .filter(Boolean),
            enabled: true,
          };
      const filtered = existing.filter(
        (s) => !(s && typeof s === 'object' && 'id' in s && (s as { id?: string }).id === entry.id),
      );
      const res = await api.saveMcp([...filtered, entry]);
      onMcpServersChange(res.servers);
      setShowAddMcp(false);
      setNewMcpName('');
      setNewMcpArgs('');
      await onDataChanged();
      flashMcp(true, `已挂载 MCP：${entry.name}`);
    } catch (err) {
      flashMcp(false, `挂载失败：${(err as Error).message}`);
    } finally {
      setSavingMcp(false);
    }
  };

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
    setDshMsg(null);
    try {
      const keysPayload: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(dshKeyDrafts)) {
        if (v.trim()) keysPayload[k] = v.trim();
      }
      if (clearKey) {
        keysPayload[clearKey] = null;
      }
      const res = await api.saveDshSearchConfig({ keys: keysPayload, order: dshOrder });
      onDshConfigChange(res.config);
      setDshOrder(res.config.order);
      onMcpServersChange(res.mcpServers);
      setDshKeyDrafts({});
      await onDataChanged();
      flashDsh(
        true,
        clearKey ? '已清除该密钥并热重载 dsh-search' : '已保存搜索引擎配置并热重载 dsh-search',
      );
    } catch (err) {
      flashDsh(false, `保存失败：${(err as Error).message}`);
    } finally {
      setSavingDsh(false);
    }
  };

  const saveExtrasConfig = async (clearTarget?: 'qw' | 'amap') => {
    setSavingExtras(true);
    setExtrasMsg(null);
    try {
      const res = await api.saveExtras({
        qweatherApiKey: clearTarget === 'qw' ? null : qwKeyDraft.trim() || undefined,
        keepQweatherKey: clearTarget !== 'qw',
        qweatherHost: qwHostDraft.trim() || 'devapi.qweather.com',
        newsnowBaseUrl: newsnowDraft.trim(),
        amapApiKey: clearTarget === 'amap' ? null : amapKeyDraft.trim() || undefined,
        keepAmapKey: clearTarget !== 'amap',
      });
      onExtrasChange(res.extras);
      setQwKeyDraft('');
      setAmapKeyDraft('');
      await onDataChanged();
      flashExtras(
        true,
        clearTarget
          ? '已清除密钥并更新增强源配置'
          : '已保存天气、新闻与高德地图增强源配置，下次查询即生效',
      );
    } catch (err) {
      flashExtras(false, `保存失败：${(err as Error).message}`);
    } finally {
      setSavingExtras(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* ── Section 1: Mounted MCP Servers ──────────────────────────────── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#161922]">
            <Plug className="w-4 h-4 text-[#d95d39]" />
            <span>已挂载的 MCP 能力</span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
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
              title="需本机已装 uvx，挂载后支持全网热榜趋势/跨平台舆情"
              className="inline-flex items-center gap-1 text-[11.5px] px-2.5 py-1 rounded-[7px] bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] hover:border-[#cfd4df] text-[#161922] font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3 h-3 text-[#d95d39]" />
              <span>一键挂载 TrendRadar</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAddMcp((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#f7f8fa] border border-dashed border-[#cfd4df] text-[#545b6b] hover:text-[#161922] font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>自定义 MCP</span>
            </button>

            <button
              type="button"
              disabled={refreshingMcp}
              onClick={() => void handleRefreshMcp()}
              className="inline-flex items-center gap-1 text-[11.5px] px-2 py-1 rounded-[7px] text-[#545b6b] hover:text-[#161922] hover:bg-[#eff1f5] transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingMcp ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {mcpMsg && (
          <div
            className={`px-3 py-2 rounded-[8px] border text-[11.5px] font-medium ${
              mcpMsg.ok
                ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
                : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
            }`}
          >
            {mcpMsg.text}
          </div>
        )}

        {showAddMcp && (
          <div className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-3.5 space-y-2.5 text-[12px]">
            <div className="font-semibold text-[#161922]">添加自定义 Stdio MCP Server</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={newMcpName}
                onChange={(e) => setNewMcpName(e.target.value)}
                placeholder="名称（如：日历 MCP）"
                className="rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
              />
              <input
                type="text"
                value={newMcpCmd}
                onChange={(e) => setNewMcpCmd(e.target.value)}
                placeholder="命令（node / npx / uvx）"
                className="rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
              />
              <input
                type="text"
                value={newMcpArgs}
                onChange={(e) => setNewMcpArgs(e.target.value)}
                placeholder="参数（空格分隔）"
                className="rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddMcp(false)}
                className="px-3 py-1 rounded-[7px] text-[#545b6b] hover:bg-[#eff1f5] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingMcp || !newMcpName.trim()}
                onClick={() => void addMcpServer()}
                className="px-3.5 py-1 rounded-[7px] bg-[#181c26] hover:bg-[#252b38] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                保存并挂载
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          {mcpServers.length === 0 ? (
            <div className="rounded-[10px] border border-dashed border-[#cfd4df] bg-[#f7f8fa] p-4 text-[12px] text-[#545b6b] text-center">
              暂无已挂载的 MCP Server，可点击上方「一键挂载 TrendRadar」或添加自定义服务。
            </div>
          ) : (
            mcpServers.map((m) => (
              <div
                key={m.id}
                className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span className="text-[13px] font-semibold text-[#161922]">{m.name}</span>
                    <span
                      className={`inline-flex items-center gap-1.5 text-[10.5px] px-2 py-0.5 rounded-full font-medium ${
                        m.connected
                          ? 'bg-[#1f7a53]/10 text-[#1f7a53] border border-[#1f7a53]/25'
                          : 'bg-[#b4690e]/10 text-[#b4690e] border border-[#b4690e]/25'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          m.connected ? 'bg-[#1f7a53]' : 'bg-[#b4690e]'
                        }`}
                      />
                      {m.connected
                        ? `已连接 · ${m.tools.length} 个工具`
                        : `离线${m.error ? ` · ${m.error}` : ''}`}
                    </span>
                  </div>
                  <span className="text-[10.5px] font-mono text-[#838b9c]">{m.id}</span>
                </div>

                <div className="text-[11px] font-mono text-[#545b6b] truncate">
                  {m.command} {m.args.join(' ')}
                </div>

                {m.tools.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {m.tools.map((t) => (
                      <span
                        key={t.name}
                        className="text-[10.5px] font-mono px-2 py-0.5 rounded-[5px] bg-white border border-[#e2e5ec] text-[#161922]"
                        title={t.description}
                      >
                        {t.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* ── Section 2: dsh-search Fallback Order & API Keys ─────────────── */}
      {dshConfig && (
        <section className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div className="flex items-start gap-2 min-w-0">
              <KeyRound className="w-4 h-4 text-[#d95d39] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#161922]">
                  dsh-search 搜索引擎顺序与 API Key（选填增强）
                </div>
                <p className="text-[11px] text-[#545b6b] mt-0.5">
                  Exa 免 Key 默认可用，填入 Tavily / AnySearch / Apify Key 可解锁更高配额与中文兜底 · 存至{' '}
                  <span className="font-mono text-[#161922]">~/.dsh-search/config.json</span>
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={savingDsh}
              onClick={() => void saveDshSearch()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-[#181c26] hover:bg-[#252b38] text-white text-[11.5px] font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              {savingDsh ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>保存搜索引擎配置</span>
            </button>
          </div>

          {dshMsg && (
            <div
              className={`px-3 py-1.5 rounded-[8px] border text-[11.5px] font-medium ${
                dshMsg.ok
                  ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
                  : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
              }`}
            >
              {dshMsg.text}
            </div>
          )}

          {/* Fallback Order */}
          <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
            <span className="text-[#545b6b] font-medium">引擎回退顺序：</span>
            {dshOrder.map((eng, idx) => (
              <div
                key={eng}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bg-white border border-[#e2e5ec] font-mono text-[#161922]"
              >
                <span className="text-[10px] text-[#d95d39] font-bold tnum">{idx + 1}</span>
                <span>{eng}</span>
                {idx > 0 && (
                  <button
                    type="button"
                    onClick={() => moveDshEngine(idx, -1)}
                    className="p-0.5 hover:bg-[#eff1f5] rounded text-[#545b6b] hover:text-[#161922] cursor-pointer"
                    title="前移优先级"
                  >
                    <ArrowLeft className="w-3 h-3" />
                  </button>
                )}
                {idx < dshOrder.length - 1 && (
                  <button
                    type="button"
                    onClick={() => moveDshEngine(idx, 1)}
                    className="p-0.5 hover:bg-[#eff1f5] rounded text-[#545b6b] hover:text-[#161922] cursor-pointer"
                    title="后移优先级"
                  >
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Keys Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
            {dshConfig.keys.map((item) => (
              <div
                key={item.key}
                className="rounded-[8px] border border-[#e2e5ec] bg-white p-2.5 space-y-1.5 min-w-0"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[#161922] text-[11.5px] truncate">
                    {item.label}
                  </span>
                  {item.hasKey ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-[5px] bg-[#1f7a53]/10 text-[#1f7a53]">
                        已存 {item.masked}
                      </span>
                      <button
                        type="button"
                        onClick={() => void saveDshSearch(item.key)}
                        className="text-[10px] text-[#838b9c] hover:text-[#b84523] cursor-pointer"
                        title="清除该 Key"
                      >
                        清除
                      </button>
                    </div>
                  ) : (
                    <span className="text-[10px] text-[#838b9c] shrink-0">
                      {item.keyless ? '免 Key 运行中' : '未填 · 可选'}
                    </span>
                  )}
                </div>

                <input
                  type={item.key === 'SEARXNG_URL' ? 'text' : 'password'}
                  value={dshKeyDrafts[item.key] ?? ''}
                  onChange={(e) =>
                    setDshKeyDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                  }
                  placeholder={
                    item.hasKey ? '留空保持原 Key，输入新值即覆盖' : `填写 ${item.key}…`
                  }
                  className="w-full rounded-[6px] border border-[#e2e5ec] bg-[#f7f8fa] px-2.5 py-1.5 font-mono text-[11px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39] focus:bg-white"
                />
                <div className="text-[10.5px] text-[#545b6b]">{item.note}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Section 3: Optional Enhanced Sources (Extras) ───────────────── */}
      <section className="rounded-[10px] border border-[#e2e5ec] bg-[#f7f8fa] p-3.5 space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex items-start gap-2 min-w-0">
            <CloudSun className="w-4 h-4 text-[#d95d39] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[#161922]">
                天气、新闻与高德地图增强源（完全可选 · 个人免费）
              </div>
              <p className="text-[11px] text-[#545b6b] mt-0.5">
                选填和风天气解锁气象预警；选填 NewsNow 解锁实时财经热榜；选填高德免费 Web Key 解锁路线耗时与地点坐标
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={savingExtras}
            onClick={() => void saveExtrasConfig()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-[#d95d39] hover:bg-[#c54f2d] text-white text-[11.5px] font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            {savingExtras ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>保存增强源</span>
          </button>
        </div>

        {extrasMsg && (
          <div
            className={`px-3 py-1.5 rounded-[8px] border text-[11.5px] font-medium ${
              extrasMsg.ok
                ? 'bg-[#1f7a53]/10 border-[#1f7a53]/25 text-[#1f7a53]'
                : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
            }`}
          >
            {extrasMsg.text}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-1 mb-1">
              <label className="text-[10.5px] text-[#545b6b] truncate">
                高德地图 Web 服务 API Key（个人实名免费）
              </label>
              {extras?.amapHasKey && (
                <button
                  type="button"
                  onClick={() => void saveExtrasConfig('amap')}
                  className="text-[10px] text-[#838b9c] hover:text-[#b84523] cursor-pointer shrink-0"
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
                extras?.amapHasKey
                  ? `已存 ${extras.amapKeyMasked}（留空保持）`
                  : '去 lbs.amap.com 申请 Web 服务 Key'
              }
              className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
            />
          </div>

          <div className="min-w-0">
            <label className="text-[10.5px] text-[#545b6b] block mb-1">
              NewsNow 实例地址（选填）
            </label>
            <input
              type="text"
              value={newsnowDraft}
              onChange={(e) => setNewsnowDraft(e.target.value)}
              placeholder="如 https://newsnow.example.com"
              className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center justify-between gap-1 mb-1">
              <label className="text-[10.5px] text-[#545b6b] truncate">
                和风天气 QWeather API Key
              </label>
              {extras?.qweatherHasKey && (
                <button
                  type="button"
                  onClick={() => void saveExtrasConfig('qw')}
                  className="text-[10px] text-[#838b9c] hover:text-[#b84523] cursor-pointer shrink-0"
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
                extras?.qweatherHasKey
                  ? `已存 ${extras.qweatherKeyMasked}（留空保持）`
                  : '选填（个人开发者免费）'
              }
              className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
            />
          </div>

          <div className="min-w-0">
            <label className="text-[10.5px] text-[#545b6b] block mb-1">和风天气 API Host</label>
            <input
              type="text"
              value={qwHostDraft}
              onChange={(e) => setQwHostDraft(e.target.value)}
              placeholder="devapi.qweather.com 或专属域名"
              className="w-full rounded-[7px] border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#161922] placeholder:text-[#838b9c] outline-none focus:border-[#d95d39]"
            />
          </div>
        </div>
      </section>
    </div>
  );
}
