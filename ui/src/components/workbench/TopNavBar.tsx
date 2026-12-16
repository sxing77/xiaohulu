import { Plus, Settings } from 'lucide-react';
import { GourdIcon } from '../GourdIcon';
import type { StatusResponse } from '../../lib/api';
import type { Scene, SettingsTab } from './types';

export interface TopNavBarProps {
  activeScene: Scene;
  onSceneChange: (scene: Scene) => void;
  status: StatusResponse | null;
  wechatReportCount: number;
  notesCount: number;
  tripsCount: number;
  activeSchedulesCount: number;
  connectedMcpCount: number;
  onCreateNote: () => void | Promise<void>;
  onOpenSettings: (tab?: SettingsTab) => void;
}

export function TopNavBar({
  activeScene,
  onSceneChange,
  status,
  wechatReportCount,
  notesCount,
  tripsCount,
  activeSchedulesCount,
  connectedMcpCount,
  onCreateNote,
  onOpenSettings,
}: TopNavBarProps) {
  const scenes: Array<{
    id: Scene;
    label: string;
    badge?: number;
  }> = [
    { id: 'ask', label: '今日陪伴' },
    { id: 'wechat', label: '微信日报', badge: wechatReportCount > 0 ? wechatReportCount : undefined },
    { id: 'files', label: '便签与记忆', badge: notesCount > 0 ? notesCount : undefined },
    { id: 'travel', label: '旅行地图', badge: tripsCount > 0 ? tripsCount : undefined },
  ];

  const hasActiveServices = connectedMcpCount > 0 || activeSchedulesCount > 0;
  const modelLabel = status?.llmConfigured
    ? status.llmModel || status.llmLabel || '模型在线'
    : '未配置模型';

  return (
    <header className="min-h-[56px] shrink-0 flex items-center justify-between gap-3 px-5 py-2 flex-wrap select-none z-20">
      {/* Left: Brand Lockup + Live LBM Pill */}
      <div className="flex items-center gap-3 min-w-0 flex-wrap">
        <button
          type="button"
          onClick={() => onSceneChange('ask')}
          className="inline-flex items-center gap-2.5 text-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
          title={`小葫芦 · 当前模型：${modelLabel}`}
        >
          <span className="w-[32px] h-[32px] rounded-[var(--r-ctl)] bg-[var(--bg-panel)] shadow-[var(--sh-ctl)] inline-flex items-center justify-center shrink-0">
            <GourdIcon className="w-[20px] h-[20px] shrink-0" />
          </span>
          <span className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--ink)]">小葫芦</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenSettings('models')}
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-sunken)] hover:bg-[var(--bg-panel)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          title={`当前模型：${modelLabel} · ${status?.lbm.available ? 'LBM 记忆库已同步' : 'LBM 未连接'}`}
        >
          <span
            className={`w-[7px] h-[7px] rounded-full shrink-0 ${
              status?.lbm.available
                ? 'bg-[var(--accent)] shadow-[0_0_0_3px_rgba(233,121,58,0.22)]'
                : 'bg-[#c5bdb0]'
            }`}
          />
          <span className="truncate max-w-[170px]">
            {status?.lbm.available ? '记忆库已同步' : modelLabel}
          </span>
        </button>
      </div>

      {/* Center: Warm Cream Segmented Navigation Pill */}
      <nav
        aria-label="核心场景"
        className="flex items-center bg-[var(--bg-sunken)] p-1 rounded-[var(--r-card)] gap-0.5 flex-wrap"
      >
        {scenes.map((sc) => {
          const active = activeScene === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSceneChange(sc.id)}
              data-scene={sc.id}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--r-ctl)] text-[13px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                active
                  ? 'bg-[var(--bg-panel)] text-[var(--ink)] shadow-[var(--sh-ctl)] font-semibold'
                  : 'text-[var(--ink-3)] hover:text-[var(--ink)]'
              }`}
            >
              <span>{sc.label}</span>
              {sc.badge !== undefined && (
                <span
                  className={`text-[11px] px-1.5 rounded-full leading-[1.45] tnum ${
                    active ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]' : 'bg-[var(--line)] text-[var(--ink-2)]'
                  }`}
                >
                  {sc.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right: Warm Quick Note + Circular Settings Disc */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => void onCreateNote()}
          className="inline-flex items-center gap-1 h-[34px] px-3 rounded-full bg-[var(--bg-sunken)] hover:bg-[var(--bg-panel)] text-[var(--ink-2)] hover:text-[var(--ink)] text-[12.5px] font-medium whitespace-nowrap transition-all cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>贴便签</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenSettings('models')}
          className="relative inline-flex items-center gap-1.5 h-[34px] px-3 rounded-full bg-[var(--bg-sunken)] hover:bg-[var(--bg-panel)] text-[var(--ink-2)] hover:text-[var(--ink)] text-[12.5px] font-medium whitespace-nowrap transition-all cursor-pointer"
          title={`设置 · 模型：${modelLabel} · ${connectedMcpCount} 个 MCP · ${activeSchedulesCount} 个定时任务`}
        >
          <Settings className="w-3.5 h-3.5 shrink-0" />
          <span>设置</span>
          {hasActiveServices && (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
          )}
        </button>
      </div>
    </header>
  );
}
