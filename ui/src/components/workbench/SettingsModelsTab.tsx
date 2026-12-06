import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Database,
  Eye,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api, type HarnessConfig, type ProviderConfig } from '../../lib/api';

const PROVIDER_PRESETS: Array<{ label: string; name: string; baseURL: string; model: string }> = [
  {
    label: 'DeepSeek',
    name: 'DeepSeek 官方',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    label: '通义千问',
    name: '阿里云百炼（通义）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  {
    label: '智谱 GLM',
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
  },
  {
    label: 'Kimi',
    name: '月之暗面 Kimi',
    baseURL: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
  },
  {
    label: '本机 Ollama',
    name: 'Ollama（本机）',
    baseURL: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
];

export interface SettingsModelsTabProps {
  providers: ProviderConfig[];
  onProvidersChange: (next: ProviderConfig[]) => void;
  onRefreshConfig: () => Promise<void>;
  onDataChanged: () => void | Promise<void>;
}

export function SettingsModelsTab({
  providers,
  onProvidersChange,
  onRefreshConfig,
  onDataChanged,
}: SettingsModelsTabProps) {
  const [savingConfig, setSavingConfig] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [configMsg, setConfigMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; pending?: boolean; text: string }>>({});
  const [harness, setHarness] = useState<HarnessConfig | null>(null);
  const [harnessLbmOk, setHarnessLbmOk] = useState(false);
  const [savingHarness, setSavingHarness] = useState(false);

  useEffect(() => {
    void api
      .getHarnessConfig()
      .then((res) => {
        setHarness(res.config);
        setHarnessLbmOk(Boolean(res.lbm?.available));
      })
      .catch(() => {
        /* ignore */
      });
  }, []);

  const patchHarness = async (patch: Partial<HarnessConfig>) => {
    if (savingHarness) return;
    setSavingHarness(true);
    try {
      const res = await api.saveHarnessConfig(patch);
      setHarness(res.config);
      flashMsg(true, 'LBM 原生管线设置已生效', 2200);
    } catch (err) {
      flashMsg(false, `保存管线设置失败：${(err as Error).message}`);
    } finally {
      setSavingHarness(false);
    }
  };

  const flashMsg = (ok: boolean, text: string, ms = 3000) => {
    setConfigMsg({ ok, text });
    window.setTimeout(() => {
      setConfigMsg((cur) => (cur?.text === text ? null : cur));
    }, ms);
  };

  const addPreset = (preset?: (typeof PROVIDER_PRESETS)[number]) => {
    onProvidersChange([
      ...providers,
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
    onProvidersChange(providers.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const moveProvider = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= providers.length) return;
    const copy = [...providers];
    const item = copy[idx]!;
    copy[idx] = copy[target]!;
    copy[target] = item;
    onProvidersChange(copy);
    setTestResults({});
  };

  const removeProvider = (idx: number) => {
    onProvidersChange(providers.filter((_, i) => i !== idx));
    setTestResults({});
  };

  const saveProviders = async () => {
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      await api.saveConfig(providers);
      await onRefreshConfig();
      await onDataChanged();
      flashMsg(true, '已保存并热重载大脑配置', 2800);
    } catch (err) {
      flashMsg(false, `保存失败：${(err as Error).message}`, 4000);
    } finally {
      setSavingConfig(false);
    }
  };

  const testProvider = async (idx: number) => {
    const p = providers[idx];
    if (!p) return;
    setTestResults((prev) => ({ ...prev, [idx]: { ok: true, pending: true, text: '测速中…' } }));
    try {
      const res = await api.testProvider({
        baseURL: p.baseURL,
        model: p.model,
        apiKey: p.apiKey || undefined,
        name: p.name,
        useSavedForBaseURL: Boolean(p.keepExistingKey && !p.apiKey),
      });
      setTestResults((prev) => ({
        ...prev,
        [idx]: {
          ok: res.ok,
          text: res.ok ? `通畅 (${res.latencyMs ?? 0}ms)` : res.detail,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [idx]: { ok: false, text: (err as Error).message },
      }));
    }
  };

  const discoverLocal = async () => {
    setDiscovering(true);
    setConfigMsg(null);
    try {
      const { discovered } = await api.discoverProviders();
      if (discovered.length === 0) {
        flashMsg(false, '未发现运行中的本机模型服务（Ollama / LM Studio / llama.cpp）', 3500);
      } else {
        const existingUrls = new Set(providers.map((x) => x.baseURL));
        const added = discovered
          .filter((d) => !existingUrls.has(d.baseURL))
          .map((d) => ({ ...d, apiKey: '', keepExistingKey: false }));
        if (added.length > 0) {
          onProvidersChange([...providers, ...added]);
        }
        flashMsg(
          true,
          added.length > 0
            ? `发现 ${added.length} 个本机端点，点击「保存配置」即可生效`
            : `已探测到 ${discovered.length} 个本机端点（均已在列表中）`,
          3500,
        );
      }
    } catch (err) {
      flashMsg(false, `探测失败：${(err as Error).message}`, 3500);
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* LBM-Native In-Process Harness Card */}
      {harness && (
        <div className="rounded-[14px] border border-[#f2d0b1] bg-[#fffaf2] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#fff3e6] text-[#d97630] inline-flex items-center justify-center">
                <Database className="w-3.5 h-3.5" />
              </span>
              <div>
                <div className="text-[13px] font-semibold text-[#302c25]">
                  LBM 原生无损管线（零压缩 · 跨端共享记忆）
                </div>
                <div className="text-[11px] text-[#6f685c]">
                  内置原生函数调用，无外部 Hook 注入/脚本劫持，工作机终端安全软件零拦截
                </div>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
              <ShieldCheck className="w-3 h-3" />
              {harnessLbmOk ? 'LBM 总线已接通' : 'LBM 未检测到（自动降级）'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11.5px]">
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[10px] bg-white border border-[#eee8dc]">
              <div>
                <div className="font-medium text-[#302c25]">微热窗（不压缩原文）</div>
                <div className="text-[10.5px] text-[#969081]">0 轮纯 LBM · 2 轮承接“刚才那个”</div>
              </div>
              <div className="inline-flex rounded-[8px] border border-[#e8e3d8] bg-[#fffaf6] p-0.5 shrink-0">
                {([0, 2] as const).map((turns) => (
                  <button
                    key={turns}
                    type="button"
                    disabled={savingHarness}
                    onClick={() => void patchHarness({ hotWindowTurns: turns })}
                    className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium cursor-pointer transition-colors ${
                      harness.hotWindowTurns === turns
                        ? 'bg-[#ff9955] text-white'
                        : 'text-[#6f685c] hover:text-[#302c25]'
                    }`}
                  >
                    {turns === 0 ? '0 轮' : '2 轮'}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[10px] bg-white border border-[#eee8dc] cursor-pointer">
              <div>
                <div className="font-medium text-[#302c25]">发问前 LBM 自动召回指针</div>
                <div className="text-[10.5px] text-[#969081]">0 Token 本地检索，按需无损展开</div>
              </div>
              <input
                type="checkbox"
                checked={harness.autoRecall}
                disabled={savingHarness}
                onChange={(e) => void patchHarness({ autoRecall: e.target.checked })}
                className="accent-[#ff9955]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[10px] bg-white border border-[#eee8dc] cursor-pointer">
              <div>
                <div className="font-medium text-[#302c25]">大输出自动 LBM 卸载</div>
                <div className="text-[10.5px] text-[#969081]">&gt;3KB 工具结果存 stash 省 Token</div>
              </div>
              <input
                type="checkbox"
                checked={harness.autoStash}
                disabled={savingHarness}
                onChange={(e) => void patchHarness({ autoStash: e.target.checked })}
                className="accent-[#ff9955]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[10px] bg-white border border-[#eee8dc] cursor-pointer">
              <div>
                <div className="font-medium text-[#302c25]">问答后无损归档进 LBM</div>
                <div className="text-[10.5px] text-[#969081]">自动脱敏入库，与 Codex/AGY 互通</div>
              </div>
              <input
                type="checkbox"
                checked={harness.autoArchive}
                disabled={savingHarness}
                onChange={(e) => void patchHarness({ autoArchive: e.target.checked })}
                className="accent-[#ff9955]"
              />
            </label>
          </div>
        </div>
      )}

      {/* Header Toolbar */}
      <div className="flex items-start justify-between gap-3 flex-wrap pb-3 border-b border-[#eee8dc]">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-[#302c25]">大模型故障转移序列</div>
          <p className="text-[11.5px] text-[#6f685c] mt-0.5">
            按从上到下优先级自动故障转移 · 配置仅存于{' '}
            <span className="font-mono text-[#302c25]">~/.xiaohulu/config.json</span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            disabled={discovering}
            onClick={() => void discoverLocal()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[7px] border border-[#eee8dc] hover:border-[#e5dfd5] bg-white hover:bg-[#f6f1e7] text-[12px] font-medium text-[#302c25] transition-colors cursor-pointer disabled:opacity-50"
          >
            {discovering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#6f685c]" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-[#ff9955]" />
            )}
            <span>探测 Ollama</span>
          </button>

          <button
            type="button"
            disabled={savingConfig}
            onClick={() => void saveProviders()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-[#ff9955] hover:bg-[#c54f2d] text-white text-[12px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            {savingConfig ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            <span>保存配置</span>
          </button>
        </div>
      </div>

      {configMsg && (
        <div
          className={`px-3 py-2 rounded-[8px] border text-[12px] font-medium ${
            configMsg.ok
              ? 'bg-[#d97630]/10 border-[#d97630]/25 text-[#d97630]'
              : 'bg-[#b4690e]/10 border-[#b4690e]/25 text-[#b4690e]'
          }`}
        >
          {configMsg.text}
        </div>
      )}

      {/* Provider Presets */}
      <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
        <span className="text-[#6f685c] font-medium mr-0.5">快速添加：</span>
        {PROVIDER_PRESETS.map((pr) => (
          <button
            key={pr.label}
            type="button"
            onClick={() => addPreset(pr)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bg-[#fffaf6] hover:bg-[#f6f1e7] border border-[#eee8dc] hover:border-[#e5dfd5] text-[#302c25] font-medium transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3 text-[#6f685c]" />
            <span>{pr.label}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={() => addPreset()}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#fffaf6] border border-dashed border-[#e5dfd5] text-[#6f685c] hover:text-[#302c25] font-medium transition-colors cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>自定义</span>
        </button>
      </div>

      {/* Providers Priority List */}
      {providers.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[#e5dfd5] bg-[#fffaf6] p-6 text-center space-y-1.5">
          <div className="text-[13px] font-medium text-[#302c25]">暂未配置任何模型供应商</div>
          <p className="text-[11.5px] text-[#6f685c]">
            可点击上方预设快速添加，或点击「探测 Ollama」扫描本机推理服务。
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {providers.map((p, idx) => {
            const visionChecked =
              typeof p.vision === 'boolean' ? p.vision : Boolean(p.visionEffective);
            const testState = testResults[idx];
            return (
              <div
                key={idx}
                className="rounded-[10px] border border-[#eee8dc] bg-[#fffaf6] p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded-[5px] bg-[#302c25] text-white shrink-0 tnum">
                      #{idx + 1}
                    </span>
                    <input
                      type="text"
                      value={p.name}
                      onChange={(e) => updateProvider(idx, { name: e.target.value })}
                      aria-label={`供应商 ${idx + 1} 名称`}
                      className="min-w-0 flex-1 max-w-[240px] text-[13px] font-semibold text-[#302c25] bg-transparent outline-none border-b border-transparent focus:border-[#ff9955] px-0.5 py-0.5"
                    />
                    {visionChecked && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] bg-[#d97630]/10 text-[#d97630] text-[10px] font-medium shrink-0">
                        <Eye className="w-3 h-3" />
                        识图
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {testState && (
                      <span
                        className={`text-[11px] font-medium max-w-[200px] truncate ${
                          testState.pending
                            ? 'text-[#6f685c]'
                            : testState.ok
                              ? 'text-[#d97630]'
                              : 'text-[#b4690e]'
                        }`}
                        title={testState.text}
                      >
                        {testState.text}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void testProvider(idx)}
                      className="px-2.5 py-1 rounded-[6px] border border-[#eee8dc] hover:border-[#e5dfd5] bg-white hover:bg-[#f6f1e7] text-[11px] font-medium text-[#302c25] transition-colors cursor-pointer"
                    >
                      测速
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveProvider(idx, -1)}
                      className="p-1 rounded-[6px] hover:bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25] disabled:opacity-35 cursor-pointer disabled:cursor-default"
                      title="上移优先级"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === providers.length - 1}
                      onClick={() => moveProvider(idx, 1)}
                      className="p-1 rounded-[6px] hover:bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25] disabled:opacity-35 cursor-pointer disabled:cursor-default"
                      title="下移优先级"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeProvider(idx)}
                      className="p-1 rounded-[6px] hover:bg-[#ff9955]/10 text-[#969081] hover:text-[#d97630] cursor-pointer"
                      title="删除供应商"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[12px]">
                  <div className="min-w-0">
                    <label className="text-[10.5px] text-[#6f685c] block mb-1">
                      Base URL (OpenAI 兼容)
                    </label>
                    <input
                      type="text"
                      value={p.baseURL}
                      onChange={(e) => updateProvider(idx, { baseURL: e.target.value })}
                      placeholder="https://api.deepseek.com/v1"
                      className="w-full rounded-[7px] border border-[#eee8dc] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] placeholder:text-[#969081] outline-none focus:border-[#ff9955]"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="text-[10.5px] text-[#6f685c] block mb-1">模型名</label>
                    <input
                      type="text"
                      value={p.model}
                      onChange={(e) => updateProvider(idx, { model: e.target.value })}
                      placeholder="deepseek-chat"
                      className="w-full rounded-[7px] border border-[#eee8dc] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] placeholder:text-[#969081] outline-none focus:border-[#ff9955]"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="text-[10.5px] text-[#6f685c] block mb-1 truncate">
                      API Key {p.hasKey ? `（已存 ${p.apiKeyMasked}）` : '（本机可留空）'}
                    </label>
                    <input
                      type="password"
                      value={p.apiKey ?? ''}
                      onChange={(e) =>
                        updateProvider(idx, {
                          apiKey: e.target.value,
                          keepExistingKey: !e.target.value && Boolean(p.hasKey),
                        })
                      }
                      placeholder={p.hasKey ? '留空保持原 Key' : 'sk-...'}
                      className="w-full rounded-[7px] border border-[#eee8dc] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#302c25] placeholder:text-[#969081] outline-none focus:border-[#ff9955]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#eee8dc]/80 flex-wrap">
                  <label className="inline-flex items-center gap-2 text-[11.5px] text-[#302c25] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={visionChecked}
                      onChange={(e) => updateProvider(idx, { vision: e.target.checked })}
                      className="w-3.5 h-3.5 accent-[#ff9955] rounded cursor-pointer"
                    />
                    <span className="font-medium">支持识图</span>
                    <span className="text-[10.5px] text-[#969081]">
                      {typeof p.vision === 'boolean'
                        ? p.vision
                          ? '已手动开启多模态图片输入'
                          : '已手动关闭多模态识图'
                        : p.visionEffective
                          ? '按模型名自动识别为多模态'
                          : '默认文本对话，可手动勾选'}
                    </span>
                  </label>
                  {p.note && <span className="text-[10.5px] text-[#969081] truncate">{p.note}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
