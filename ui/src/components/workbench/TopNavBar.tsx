import {
  Compass,
  FolderKanban,
  MessageCircle,
  MessageSquare,
  Plus,
  Settings,
} from 'lucide-react';
import { GourdIcon } from '../GourdIcon';
import type { StatusResponse } from '../../lib/api';
import type { Scene, SettingsTab } from './types';

export interface TopNavBarProps {
  activeScene: Scene;
  onSceneChange: (scene: Scene) => void;
  status: StatusResponse | null;
  wechatCount: number;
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
  wechatCount,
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
    icon: typeof MessageSquare;
    badge?: number;
  }> = [
    { id: 'ask', label: '对话', icon: MessageSquare },
    { id: 'wechat', label: '微信', icon: MessageCircle, badge: wechatCount > 0 ? wechatCount : undefined },
    { id: 'files', label: '文件与便签', icon: FolderKanban, badge: notesCount > 0 ? notesCount : undefined },
    { id: 'travel', label: '旅行地图', icon: Compass, badge: tripsCount > 0 ? tripsCount : undefined },
  ];

  const modelLabel = status?.llmConfigured
    ? status.llmModel || status.llmLabel || '模型在线'
    : '未配置模型';
  const hasActiveServices = connectedMcpCount > 0 || activeSchedulesCount > 0;

  return (
    <header className="min-h-[46px] shrink-0 flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[#e2e5ec] bg-white flex-wrap select-none z-15">
      {/* Left: Brand + Live Model / Vision / LBM Status Pill */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="inline-flex items-center gap-2 font-semibold text-[13px] tracking-[-0.01em] text-[#161922] whitespace-nowrap shrink-0">
          <span className="w-6 h-6 rounded-[7px] inline-flex items-center justify-center bg-[#d95d39]/10 border border-[#d95d39]/22">
            <GourdIcon className="w-4 h-4 shrink-0" />
          </span>
          <span>小葫芦</span>
        </div>

        <button
          type="button"
          onClick={() => onOpenSettings('models')}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[6px] bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] hover:border-[#cfd4df] text-[11px] text-[#545b6b] transition-colors min-w-0 max-w-[210px] cursor-pointer"
          title={
            [
              `当前模型：${modelLabel}`,
              status?.visionSupported ? `识图模型：${status.visionModel || '已就绪'}` : '未配置识图模型',
              status?.lbm.available ? `LBM：${status.lbm.summary || '就绪'}` : 'LBM 未连接',
            ].join(' · ')
          }
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              status?.llmConfigured ? 'bg-[#1f7a53]' : 'bg-[#b4690e]'
            }`}
          />
          <span className="truncate font-medium text-[#161922]">{modelLabel}</span>
          {status?.visionSupported && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[#1f7a53] font-medium shrink-0">
              <span className="w-1 h-1 rounded-full bg-[#1f7a53]" />
              识图就绪
            </span>
          )}
        </button>
      </div>

      {/* Center: 4 Core Scene Switcher Pills ONLY */}
      <nav
        aria-label="核心场景"
        className="flex items-center gap-0.5 p-[3px] rounded-[9px] bg-[#f7f8fa] border border-[#e2e5ec] flex-wrap"
      >
        {scenes.map((sc) => {
          const Icon = sc.icon;
          const active = activeScene === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSceneChange(sc.id)}
              data-scene={sc.id}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                active
                  ? 'bg-[#181c26] text-white shadow-[0_1px_2px_rgba(0,0,0,0.10)]'
                  : 'text-[#545b6b] hover:text-[#161922] hover:bg-[#eff1f5]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{sc.label}</span>
              {sc.badge !== undefined && (
                <span
                  className={`text-[10px] px-1.5 rounded-full leading-[1.5] tnum ${
                    active ? 'bg-white/20 text-white' : 'bg-[#161922]/10 text-[#545b6b]'
                  }`}
                >
                  {sc.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right: Quick Sticky Note + Settings Drawer Trigger */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void onCreateNote()}
          className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[7px] border border-[#d95d39]/28 bg-[#d95d39]/10 hover:bg-[#d95d39]/15 text-[#b84523] text-[11.5px] font-medium whitespace-nowrap transition-colors cursor-pointer"
        >
          <Plus className="w-3 h-3 shrink-0" />
          <span>贴便签</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenSettings('models')}
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[7px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-white hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922] text-[11.5px] font-medium whitespace-nowrap transition-colors cursor-pointer"
          title={`已连 ${connectedMcpCount} 个 MCP · ${activeSchedulesCount} 个定时任务运行中`}
        >
          <Settings className="w-3.5 h-3.5 shrink-0" />
          <span>设置</span>
          {hasActiveServices && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[#1f7a53] font-mono tnum">
              <span className="w-1.5 h-1.5 rounded-full bg-[#1f7a53]" />
              {connectedMcpCount + activeSchedulesCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
