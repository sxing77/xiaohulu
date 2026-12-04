import type { AskIntent, KernelResponse } from '../../lib/api';

export type Scene = 'ask' | 'wechat' | 'files' | 'travel';

export type SettingsTab = 'models' | 'mcp' | 'skills' | 'cron';

export interface ChatTurn {
  id: string;
  digestId?: string;
  time: string;
  question: string;
  shortSummary?: string;
  answer: string;
  streaming: boolean;
  statusText?: string;
  structuredData?: unknown;
  reportPath?: string;
  response?: KernelResponse;
  images?: Array<{ name: string; dataUrl?: string }>;
  intent?: AskIntent;
}

export interface SettingsDrawerProps {
  open: boolean;
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  onDataChanged: () => void | Promise<void>;
}

export const INTENT_META: Record<
  AskIntent,
  { label: string; shortLabel: string; placeholder: string }
> = {
  free: {
    label: '自由问',
    shortLabel: '自由问',
    placeholder: '问点什么… 输入 @ 或 / 唤起命令，支持 Ctrl+V 粘贴截图',
  },
  oa: {
    label: '搜公众号',
    shortLabel: '搜公众号',
    placeholder: '输入关键词或粘贴公众号文章链接，优先检索并全文抓取…',
  },
  mem: {
    label: '查记忆/微信',
    shortLabel: '查记忆/微信',
    placeholder: '检索个人 LBM 记忆、历史便签或微信聊天沉淀…',
  },
  trip: {
    label: '做行程/地图',
    shortLabel: '做行程/地图',
    placeholder: '规划多日行程、查询高德周边 POI 或两地通勤路线…',
  },
  files: {
    label: '整理目录',
    shortLabel: '整理目录',
    placeholder: '描述需要检索或整理归档的本地目录与文件类型…',
  },
};

export const INTENT_ORDER: AskIntent[] = ['free', 'oa', 'mem', 'trip', 'files'];

export function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function makeOneLineSummary(answer: string, fallbackQuestion: string): string {
  const first = answer
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^#+\s*/, '')
        .replace(/^[-*>•]\s*/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim(),
    )
    .find((l) => l.length >= 6 && !l.startsWith('|'));
  const raw = first || fallbackQuestion;
  const sent = raw.split(/[。！？]/)[0]?.trim() || raw;
  return sent.length > 52 ? `${sent.slice(0, 50)}…` : sent;
}
