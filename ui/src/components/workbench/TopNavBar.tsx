import { Plus, Settings, BookOpen, MessageCircle, MessagesSquare, NotebookPen, MapPin } from 'lucide-react';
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
    { id: 'ask', label: '自由问' },
    { id: 'wechat', label: '微信日报', badge: wechatReportCount > 0 ? wechatReportCount : undefined },
    { id: 'articles', label: '公众号' },
    { id: 'files', label: '便签与记忆', badge: notesCount > 0 ? notesCount : undefined },
    { id: 'travel', label: '旅行地图', badge: tripsCount > 0 ? tripsCount : undefined },
  ];

  const hasActiveServices = connectedMcpCount > 0 || activeSchedulesCount > 0;
  const modelLabel = status?.llmConfigured
    ? status.llmModel || status.llmLabel || '模型在线'
    : '未配置模型';

  const icons = {ask:MessageCircle, wechat:MessagesSquare, articles:BookOpen, files:NotebookPen, travel:MapPin};
  return (
    <header className="desk-nav">
      <button className="brand" onClick={() => onSceneChange('ask')} title="回到自由问">
        <GourdIcon className="w-8 h-8"/><span>小葫芦</span>
      </button>
      <nav aria-label="核心场景">
        {scenes.map(({id, label, badge}) => {
          const Icon = icons[id];
          return <button key={id} data-scene={id} aria-pressed={id === activeScene}
            onClick={() => onSceneChange(id)} title={badge ? label + ' · ' + badge : label}>
            <Icon size={16}/>{label}
          </button>;
        })}
      </nav>
      <div className="nav-tools">
        <button title="新建桌面便签" onClick={() => void onCreateNote()}><Plus size={17}/><span>便签</span></button>
        <button title={`设置 · ${modelLabel} · ${connectedMcpCount} 个 MCP · ${activeSchedulesCount} 个定时任务`}
          onClick={() => onOpenSettings('models')}><Settings size={18}/>{hasActiveServices && <i/>}</button>
      </div>
    </header>
  );
}
