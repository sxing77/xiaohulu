import { useState } from 'react';
import {
  ArrowRight,
  Eye, EyeOff,
  Clock,
  Compass,
  Loader2,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import type {
  ScheduleItem,
  ScheduleRunRecord,
  StickyNote,
  TripPlan,
  WechatVaultStatusResponse,
} from '../../lib/api';
import type { Scene, SettingsTab } from './types';

export interface HomeDeskRailProps {
  vault: WechatVaultStatusResponse | null;
  notes: StickyNote[];
  schedules: ScheduleItem[];
  scheduleRuns: ScheduleRunRecord[];
  trips: TripPlan[];
  selectedTripId?: string;
  runningScheduleId: string | null;
  compact?: boolean;
  onQuickAddNote: (text: string) => Promise<void>;
  onToggleNote: (note: StickyNote) => Promise<void>;
  onRunSchedule: (id: string) => Promise<void>;
  onSelectScene: (scene: Scene) => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onPickPrompt: (prompt: string) => void;
}

export function HomeDeskRail({
  vault,
  notes,
  schedules,
  scheduleRuns,
  trips,
  selectedTripId,
  runningScheduleId,
  compact = false,
  onQuickAddNote,
  onToggleNote,
  onRunSchedule,
  onSelectScene,
  onOpenSettings,
  onPickPrompt,
}: HomeDeskRailProps) {
  const [quickTodo, setQuickTodo] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  const structuredChats = vault?.structuredDay?.chats ?? [];
  const groupChats = structuredChats.filter((c) => c.chatType === 'group');
  const todayKey = new Date().toLocaleDateString('sv-SE');
  const todayReports = (vault?.reports ?? []).filter((r) => r.date === todayKey);
  const activeTrip = trips.find(t=>t.id===selectedTripId) ?? trips[0];

  const pendingNotes = notes.filter((n) => n.visible);
  const totalEvents = vault?.structuredDay?.totalEvents ?? vault?.todayEventsCount ?? 0;

  const handleAddInline = async () => {
    const t = quickTodo.trim();
    if (!t || addingNote) return;
    setAddingNote(true);
    try {
      await onQuickAddNote(t);
      setQuickTodo('');
    } finally {
      setAddingNote(false);
    }
  };

  return (
    <aside className="desk-rail flex-1 min-h-0 w-full flex flex-col gap-3.5 overflow-y-auto pr-0.5">
      <div className="rail-title"><strong>我的案头</strong><button onClick={() => onSelectScene('files')}>全部便签 <ArrowRight size={14}/></button></div>
      <div className="daily-art">
        <div className="desk-illustration" role="img" aria-label="小葫芦撑伞散步"/>
        <div><b>{new Date().toLocaleDateString('zh-CN',{weekday:'long',month:'long',day:'numeric'})}</b>
        <span>{todayReports.length ? '已整理 ' + todayReports.length + ' 份微信日报' : '今天想记下什么？'}</span></div>
      </div>
      {/* ── Primary: 今日焦点 ─────────────────────────────────────── */}
      <section
        className={`rounded-[var(--r-panel)] bg-[var(--bg-panel)] shadow-[var(--sh-1)] ${
          compact ? 'p-4' : 'p-5'
        } space-y-4 shrink-0`}
      >
        <div className="space-y-1">
          <h2
            className={`${
              compact ? 'text-[19px]' : 'text-[22px]'
            } leading-[1.3] font-bold text-[var(--ink)]`}
          >
            {pendingNotes.length > 0 ? `桌面便签 · ${pendingNotes.length}` : '桌面便签'}
          </h2>
        </div>

        <div className="space-y-2 max-h-[168px] overflow-y-auto pr-0.5">
          {notes.length === 0 ? (
            <div className="text-[13px] leading-[1.6] text-[var(--ink-3)]">
              把接下来要做的事贴在桌面上。
            </div>
          ) : (
            notes.slice(0, 5).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => void onToggleNote(n)}
                className="w-full flex items-start gap-2.5 text-left group cursor-pointer"
                title={n.visible ? '当前已贴在桌面，点击收起' : '点击重新贴到桌面'}
              >
                {n.visible ? <Eye size={15} className="shrink-0 mt-0.5 text-[var(--ink-3)]"/> : <EyeOff size={15} className="shrink-0 mt-0.5 text-[var(--ink-3)]"/>}
                <span
                  className={`${
                    compact ? 'text-[13px]' : 'text-[15px]'
                  } leading-[1.5] line-clamp-1 min-w-0 ${
                    !n.visible ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]'
                  }`}
                >
                  {n.title && n.title !== '新便签'
                    ? `${n.title}${n.content && n.content !== n.title ? ` · ${n.content.replace(/\s+/g, ' ')}` : ''}`
                    : n.content.replace(/\s+/g, ' ') || '空白便签'}
                </span>
              </button>
            ))
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAddInline();
          }}
          className="flex items-center gap-2 bg-[var(--bg-sunken)] rounded-[var(--r-ctl)] pl-3 pr-1.5 py-1.5"
        >
          <input
            type="text"
            value={quickTodo}
            onChange={(e) => setQuickTodo(e.target.value)}
            placeholder="写一张新便签…"
            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)]"
          />
          <button
            type="submit"
            disabled={addingNote || !quickTodo.trim()}
            className="w-[26px] h-[26px] rounded-full bg-[var(--accent)] hover:bg-[var(--accent-ink)] disabled:opacity-45 text-white inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            title="立即创建并贴到桌面"
          >
            {addingNote ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          </button>
        </form>

        {/* WeChat strip */}
        <div className="pt-3.5 border-t border-[var(--line)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div
              className={`flex items-center gap-1.5 ${
                compact ? 'text-[12.5px]' : 'text-[13px]'
              } font-semibold text-[var(--ink)]`}
            >
              <span className="w-[7px] h-[7px] rounded-full bg-[var(--wx)] shrink-0" />
              <span className="truncate">本机微信</span>
              {todayReports.length > 0 ? (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--ok-soft)] text-[var(--ok)] shrink-0">
                  已总结 {todayReports.length} 群
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--accent-soft)] text-[var(--accent-ink)] shrink-0">
                  {compact ? '未总结' : '今日未总结'}
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--ink-3)] truncate mt-0.5 tnum">
              {compact
                ? `群聊 ${groupChats.length} · ${totalEvents} 条`
                : `群聊 ${groupChats.length} · 沉淀 ${structuredChats.length} 会话 · ${totalEvents} 条`}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelectScene('wechat')}
            className="shrink-0 h-[30px] px-3 rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] text-[var(--ink-2)] hover:text-[var(--accent-ink)] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>{vault?.config?.sourceId ? (todayReports.length > 0 ? '看日报' : '生成') : '绑定'}</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </section>

      {/* ── Secondary: 主动提醒 ───────────────────────────────────── */}
      <section
        className={`rounded-[var(--r-card)] bg-[var(--bg-panel)] shadow-[var(--sh-1)] ${
          compact ? 'p-3.5' : 'p-4'
        } space-y-2.5 shrink-0`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-[22px] h-[22px] rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] inline-flex items-center justify-center shrink-0">
              <Clock className="w-3 h-3" />
            </span>
            <h2 className="text-[13px] font-semibold text-[var(--ink)] truncate">定时任务</h2>
            <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-sunken)] text-[var(--ink-2)] tnum shrink-0">
              {schedules.filter(s => s.enabled).length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onOpenSettings('cron')}
            className="text-[11px] text-[var(--ink-3)] hover:text-[var(--ink)] cursor-pointer shrink-0 transition-colors"
          >
            管理 →
          </button>
        </div>

        {scheduleRuns.length > 0 ? (
          <div className="space-y-1.5">
            {scheduleRuns.slice(0, 2).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onPickPrompt(`请展开并帮我跟进刚才定时任务「${r.name}」的结果：${r.summary}`)}
                className="w-full text-left rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] px-3 py-2 transition-colors cursor-pointer space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-[var(--ink)] flex items-center gap-1.5 truncate">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        r.status === 'ok' ? 'bg-[var(--ok)]' : 'bg-rose-500'
                      }`}
                    />
                    {r.name}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-3)] tnum shrink-0">
                    {new Date(r.ranAt).toLocaleString('zh-CN',{month:'numeric', day:'numeric',hour:'2-digit',minute:'2-digit'})}
                  </span>
                </div>
                <div className="text-[12px] text-[var(--ink-2)] line-clamp-1">{r.summary}</div>
              </button>
            ))}
          </div>
        ) : schedules.length > 0 ? (
          <div className="space-y-1.5">
            {schedules.slice(0, 2).map((s) => (
              <div
                key={s.id}
                className="rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[var(--ink)] truncate flex items-center gap-1.5">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        s.enabled ? 'bg-[var(--accent)]' : 'bg-[#d0c9bc]'
                      }`}
                    />
                    {s.name}
                  </div>
                  <div className="text-[11px] text-[var(--ink-3)] font-mono tnum truncate">
                    {s.cron} · {s.enabled ? '已开启' : '未开启'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={runningScheduleId === s.id}
                  onClick={() => void onRunSchedule(s.id)}
                  title="立即运行一次"
                  className="shrink-0 h-[26px] px-2.5 rounded-[var(--r-ctl)] bg-[var(--bg-panel)] hover:bg-[var(--accent)] text-[var(--ink-2)] hover:text-white text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 shadow-[var(--sh-ctl)]"
                >
                  {runningScheduleId === s.id ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Play className="w-2.5 h-2.5 fill-current" />
                  )}
                  {!compact && '运行'}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-[12px] text-[var(--ink-3)] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="truncate">暂无定时任务，可配置每日晨报</span>
          </div>
        )}
      </section>

      {/* ── Secondary: 旅行（仅在有行程时） ─────────────────────────── */}
      {activeTrip && (
        <button
          type="button"
          onClick={() => onSelectScene('travel')}
          className="rounded-[var(--r-card)] bg-[var(--bg-panel)] hover:bg-[var(--accent-soft)] shadow-[var(--sh-1)] px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer shrink-0"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="text-[13px] font-semibold text-[var(--ink)] truncate">
              旅行 · {activeTrip.destination}
            </div>
            <div className="text-[11px] text-[var(--ink-3)] truncate tnum">
              {compact
                ? `${activeTrip.daysCount} 日 · ¥${activeTrip.budget}`
                : `${activeTrip.daysCount} 日行程 · 预算 ¥${activeTrip.budget}`}
            </div>
          </div>
          <span className="w-8 h-8 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] text-[var(--accent-ink)] inline-flex items-center justify-center shrink-0">
            <Compass className="w-4 h-4" />
          </span>
        </button>
      )}
    </aside>
  );
}
