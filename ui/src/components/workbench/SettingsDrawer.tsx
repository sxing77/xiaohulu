import { useCallback, useEffect, useState } from 'react';
import { Bot, Clock, Loader2, Plug, Sparkles, X } from 'lucide-react';
import {
  api,
  type DshSearchConfigView,
  type ExtrasConfigView,
  type McpServerStatus,
  type ProviderConfig,
  type ScheduleItem,
  type SkillItem,
} from '../../lib/api';
import { SettingsCronTab } from './SettingsCronTab';
import { SettingsMcpTab } from './SettingsMcpTab';
import { SettingsModelsTab } from './SettingsModelsTab';
import { SettingsSkillsTab } from './SettingsSkillsTab';
import type { SettingsDrawerProps, SettingsTab } from './types';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: typeof Bot; desc: string }> = [
  { id: 'models', label: 'AI 模型', icon: Bot, desc: '配置主力大模型、多模态识图路由与本机 Ollama 探测' },
  { id: 'mcp', label: 'MCP 与搜索', icon: Plug, desc: '管理挂载 MCP 工具、dsh-search 引擎顺序与增强数据源' },
  { id: 'skills', label: '生活技能包', icon: Sparkles, desc: '编写与启停 SKILL.md 自动化工作流规范' },
  { id: 'cron', label: '定时任务', icon: Clock, desc: '管理定时触发任务与桌面活卡片试跑' },
];

function normalizeProviders(list: ProviderConfig[] | undefined): ProviderConfig[] {
  return (list ?? []).map((p) => ({
    ...p,
    keepExistingKey: p.hasKey,
    apiKey: '',
  }));
}

export function SettingsDrawer({
  open,
  activeTab,
  onTabChange,
  onClose,
  onDataChanged,
}: SettingsDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [dshConfig, setDshConfig] = useState<DshSearchConfigView | null>(null);
  const [extras, setExtras] = useState<ExtrasConfigView | null>(null);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [skillsDir, setSkillsDir] = useState('');
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);

  const loadConfig = useCallback(async () => {
    const cfg = await api.getConfig();
    setProviders(normalizeProviders(cfg.providers));
  }, []);

  const loadMcpAndSearch = useCallback(async () => {
    const [mcpRes, dshRes, extRes] = await Promise.allSettled([
      api.getMcp(),
      api.getDshSearchConfig(),
      api.getExtras(),
    ]);
    if (mcpRes.status === 'fulfilled') setMcpServers(mcpRes.value.servers ?? []);
    if (dshRes.status === 'fulfilled') setDshConfig(dshRes.value);
    if (extRes.status === 'fulfilled') setExtras(extRes.value);
  }, []);

  const loadAllSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, mcpRes, dshRes, extRes, skRes, schRes] = await Promise.allSettled([
        api.getConfig(),
        api.getMcp(),
        api.getDshSearchConfig(),
        api.getExtras(),
        api.listSkills(),
        api.getSchedules(),
      ]);
      if (cfgRes.status === 'fulfilled') {
        setProviders(normalizeProviders(cfgRes.value.providers));
      }
      if (mcpRes.status === 'fulfilled') {
        setMcpServers(mcpRes.value.servers ?? []);
      }
      if (dshRes.status === 'fulfilled') {
        setDshConfig(dshRes.value);
      }
      if (extRes.status === 'fulfilled') {
        setExtras(extRes.value);
      }
      if (skRes.status === 'fulfilled') {
        setSkills(skRes.value.skills ?? []);
        setSkillsDir(skRes.value.skillsDir ?? '');
      }
      if (schRes.status === 'fulfilled') {
        setSchedules(schRes.value.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadAllSettings();
  }, [open, loadAllSettings]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const currentMeta = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0]!;
  const tabBadges: Partial<Record<SettingsTab, number>> = {
    models: providers.length,
    mcp: mcpServers.filter((m) => m.connected).length,
    skills: skills.filter((s) => s.enabled).length,
    cron: schedules.filter((s) => s.enabled).length,
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#0c1018]/35 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="小葫芦设置"
        className="w-[min(740px,94vw)] h-full bg-white border-l border-[#cfd4df] shadow-[-14px_0_40px_rgba(16,20,30,0.18)] flex flex-col"
      >
        <div className="shrink-0 flex items-center justify-between gap-2.5 px-4 py-3 border-b border-[#e2e5ec]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold text-[#161922]">工作台设置</h2>
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#838b9c]" />}
            </div>
            <p className="text-[11.5px] text-[#545b6b] mt-0.5 truncate">{currentMeta.desc}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] text-[11px] font-medium text-[#545b6b] hover:text-[#161922] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
            <span>关闭 Esc</span>
          </button>
        </div>

        <div className="shrink-0 flex items-center gap-1 px-4 py-2 border-b border-[#e2e5ec] bg-[#f7f8fa] overflow-x-auto">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const badge = tabBadges[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                data-settings-tab={tab.id}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[7px] text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[#181c26] text-white'
                    : 'text-[#545b6b] hover:text-[#161922] hover:bg-[#eff1f5]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {badge !== undefined && badge > 0 && (
                  <span
                    className={`text-[10px] px-1.5 rounded-full leading-[1.45] tnum ${
                      active ? 'bg-white/20 text-white' : 'bg-[#161922]/10 text-[#545b6b]'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4">
          {activeTab === 'models' && (
            <SettingsModelsTab
              providers={providers}
              onProvidersChange={setProviders}
              onRefreshConfig={loadConfig}
              onDataChanged={onDataChanged}
            />
          )}

          {activeTab === 'mcp' && (
            <SettingsMcpTab
              mcpServers={mcpServers}
              dshConfig={dshConfig}
              extras={extras}
              onMcpServersChange={setMcpServers}
              onDshConfigChange={setDshConfig}
              onExtrasChange={setExtras}
              onRefreshMcpAndSearch={loadMcpAndSearch}
              onDataChanged={onDataChanged}
            />
          )}

          {activeTab === 'skills' && (
            <SettingsSkillsTab
              skills={skills}
              skillsDir={skillsDir}
              onSkillsChange={setSkills}
              onDataChanged={onDataChanged}
            />
          )}

          {activeTab === 'cron' && (
            <SettingsCronTab
              schedules={schedules}
              onSchedulesChange={setSchedules}
              onDataChanged={onDataChanged}
            />
          )}
        </div>
      </aside>
    </div>
  );
}
