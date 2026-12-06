import { useState } from 'react';
import {
  ArrowRight,
  Check,
  Clock,
  Compass,
  Loader2,
  Play,
  Plus,
  RefreshCw,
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
  runningScheduleId: string | null;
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
  runningScheduleId,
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
  const totalTools = vault?.tools?.items?.length ?? 0;
  const activeTrip = trips[0];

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
    <aside className="flex flex-col gap-4 overflow-y-auto pr-0.5 min-h-0">
      {/* ── Card 1: 本机微信日报 & 群聊沉淀（无待回复，只留群聊与日报状态） ── */}
      <section className="rounded-[20px] bg-white border border-[#e8e3d8] p-4 shadow-[0_8px_24px_rgba(48,44,37,0.04)] space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-[26px] h-[26px] rounded-full bg-[#4a8cff] text-white text-[12.5px] font-semibold inline-flex items-center justify-center shrink-0">
              微
            </span>
            <h2 className="text-[14.5px] font-semibold text-[#302c25] truncate">本机微信日报</h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {todayReports.length > 0 ? (
              <span className="px-2 py-0.5 rounded-[7px] text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                今日已总结 {todayReports.length} 群
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-[7px] text-[11px] font-medium bg-[#fff3e6] text-[#d97630]">
                今日未总结
              </span>
            )}
            <span className="px-2 py-0.5 rounded-[7px] text-[11px] font-medium bg-[#f6f0e6] text-[#6f685c] font-mono tnum">
              群聊 {groupChats.length}
            </span>
          </div>
        </div>

        {todayReports.length > 0 ? (
          <div className="space-y-2">
            {todayReports.slice(0, 3).map((rep) => (
              <button
                key={rep.id}
                type="button"
                onClick={() => onSelectScene('wechat')}
                className="w-full text-left rounded-[12px] bg-[#fffaf6] hover:bg-[#fff3e6] border border-[#eee8dc] px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#302c25] truncate">
                    {rep.chatName || rep.title}
                  </div>
                  <div className="text-[11px] text-[#8c8578] truncate mt-0.5">
                    {rep.sourceSummary || `${rep.eventsCount} 条消息`}
                  </div>
                </div>
                <span className="text-[10.5px] text-[#d97630] font-medium shrink-0">看日报 →</span>
              </button>
            ))}
          </div>
        ) : groupChats.length > 0 ? (
          <div className="space-y-2">
            {groupChats.slice(0, 3).map((ch) => (
              <button
                key={ch.chat}
                type="button"
                onClick={() => onSelectScene('wechat')}
                className="w-full text-left rounded-[12px] bg-[#fffaf6] hover:bg-[#fff3e6] border border-[#eee8dc] px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#302c25] truncate">{ch.chat}</div>
                  <div className="text-[11px] text-[#8c8578] truncate mt-0.5">
                    今日沉淀 {ch.count} 条 · {ch.preview || '已入库 LBM'}
                  </div>
                </div>
                <span className="text-[10.5px] text-[#969081] font-mono tnum shrink-0">{ch.lastTime || '今日'}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="rounded-[12px] bg-[#fffaf6] border border-[#eee8dc] px-3 py-2.5 text-[12px] text-[#8c8578] flex items-center justify-between gap-2">
            <span className="leading-relaxed">
              {vault?.config?.sourceId
                ? '今日尚未沉淀微信记录，进入后一键沉淀全量会话并按群生成日报'
                : '尚未绑定本机微信账号，去微信日报页一键扫描绑定'}
            </span>
            <button
              type="button"
              onClick={() => onSelectScene('wechat')}
              className="shrink-0 px-2.5 py-1 rounded-[8px] bg-[#ff9955] hover:bg-[#eb7f33] text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              进入
            </button>
          </div>
        )}

        <div className="flex items-center justify-between pt-1 border-t border-[#f2ece1] text-[11.5px]">
          <span className="text-[#969081] tnum truncate">
            全量沉淀 {structuredChats.length} 会话 · {vault?.structuredDay?.totalEvents ?? vault?.todayEventsCount ?? 0} 条{totalTools > 0 ? ` · 工具榜 ${totalTools}` : ''}
          </span>
          <button
            type="button"
            onClick={() => onSelectScene('wechat')}
            className="text-[#d97630] hover:text-[#b85d1e] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            群聊日报
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </section>

      {/* ── Card 2: Signature Tilted Layered 「今日待办 & 桌面便签」 ── */}
      <section className="relative pt-1.5 px-1 pb-1 shrink-0">
        <div
          aria-hidden="true"
          className="absolute inset-x-2 top-2.5 bottom-0.5 bg-[#f6f1df] border border-[#eee8dc] rounded-[16px] rotate-[2deg] z-0"
        />
        <div className="relative z-1 rounded-[18px] bg-white border border-[#e8e3d8] p-4 -rotate-[0.6deg] hover:rotate-0 transition-transform duration-200 shadow-[0_12px_28px_rgba(48,44,37,0.06)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#4a8cff] text-white text-[12px] font-semibold inline-flex items-center justify-center tnum">
                {notes.length}
              </span>
              <h2 className="text-[14.5px] font-semibold text-[#302c25]">今日待办 &amp; 桌面便签</h2>
            </div>
            <button
              type="button"
              onClick={() => onSelectScene('files')}
              className="text-[12px] text-[#969081] hover:text-[#302c25] cursor-pointer"
            >
              全部 →
            </button>
          </div>

          <div className="space-y-2 max-h-[136px] overflow-y-auto pr-0.5">
            {notes.length === 0 ? (
              <div className="text-[12.5px] text-[#969081] py-1">
                暂无待办便签，在下方随手记一条会直接贴到桌面并沉淀进 LBM
              </div>
            ) : (
              notes.slice(0, 4).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => void onToggleNote(n)}
                  className="w-full flex items-start gap-2.5 text-left group cursor-pointer"
                  title={n.visible ? '当前已贴在桌面，点击收起' : '点击重新贴到桌面'}
                >
                  <span
                    className={`w-[17px] h-[17px] rounded-full border-[1.5px] mt-0.5 inline-flex items-center justify-center shrink-0 transition-colors ${
                      !n.visible
                        ? 'bg-[#eb7f33] border-[#eb7f33] text-white'
                        : 'border-[#d6cfc2] group-hover:border-[#ff9955]'
                    }`}
                  >
                    {!n.visible && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                  </span>
                  <span
                    className={`text-[13px] leading-[1.45] line-clamp-1 ${
                      !n.visible ? 'line-through text-[#999999]' : 'text-[#302c25]'
                    }`}
                  >
                    {n.title && n.title !== '新便签'
                      ? `${n.title}${n.content ? `：${n.content.replace(/\s+/g, ' ')}` : ''}`
                      : n.content.replace(/\s+/g, ' ') || '空白便签'}
                  </span>
                </button>
              ))
            )}
          </div>

          {/* Inline Quick Add Todo / Note */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddInline();
            }}
            className="flex items-center gap-2 bg-[#f5f0e9] rounded-[10px] pl-3 pr-1.5 py-1.5"
          >
            <input
              type="text"
              value={quickTodo}
              onChange={(e) => setQuickTodo(e.target.value)}
              placeholder="贴一张新待办或桌面便签…"
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12.5px] text-[#302c25] placeholder:text-[#999999]"
            />
            <button
              type="submit"
              disabled={addingNote || !quickTodo.trim()}
              className="w-6 h-6 rounded-full bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-45 text-white inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              title="立即创建并贴到桌面"
            >
              {addingNote ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            </button>
          </form>
        </div>
      </section>

      {/* ── Card 3: 定时任务执行记录 & 主动提醒 ────────────────────── */}
      <section className="rounded-[20px] bg-white border border-[#e8e3d8] p-4 shadow-[0_8px_24px_rgba(48,44,37,0.04)] space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-full bg-[#fff3e6] text-[#d97630] inline-flex items-center justify-center shrink-0">
              <Clock className="w-3.5 h-3.5" />
            </span>
            <h2 className="text-[14px] font-semibold text-[#302c25] truncate">主动提醒 &amp; 定时记录</h2>
          </div>
          <button
            type="button"
            onClick={() => onOpenSettings('cron')}
            className="text-[11.5px] text-[#d97630] hover:text-[#b85d1e] font-medium cursor-pointer shrink-0"
          >
            管理定时 →
          </button>
        </div>

        {scheduleRuns.length > 0 ? (
          <div className="space-y-2">
            {scheduleRuns.slice(0, 3).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onPickPrompt(`请展开并帮我跟进刚才定时任务「${r.name}」的结果：${r.summary}`)}
                className="w-full text-left rounded-[11px] bg-[#fffaf6] hover:bg-[#fff3e6] border border-[#eee8dc] px-3 py-2 transition-colors cursor-pointer space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-semibold text-[#302c25] flex items-center gap-1.5 truncate">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        r.status === 'ok' ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                    />
                    {r.name}
                  </span>
                  <span className="font-mono text-[10.5px] text-[#999999] tnum shrink-0">
                    {r.ranAt.slice(5, 16).replace('T', ' ')}
                  </span>
                </div>
                <div className="text-[12px] text-[#6f685c] line-clamp-1">{r.summary}</div>
              </button>
            ))}
          </div>
        ) : schedules.length > 0 ? (
          <div className="space-y-1.5">
            {schedules.slice(0, 2).map((s) => (
              <div
                key={s.id}
                className="rounded-[11px] bg-[#fffaf6] border border-[#eee8dc] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#302c25] truncate flex items-center gap-1.5">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        s.enabled ? 'bg-[#ff9955]' : 'bg-[#d0c9bc]'
                      }`}
                    />
                    {s.name}
                  </div>
                  <div className="text-[11px] text-[#969081] font-mono tnum">
                    {s.cron} · {s.enabled ? '已开启自动提醒' : '暂未开启'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={runningScheduleId === s.id}
                  onClick={() => void onRunSchedule(s.id)}
                  className="shrink-0 px-2.5 py-1 rounded-[8px] bg-[#f6f1e7] hover:bg-[#ff9955] text-[#6f685c] hover:text-white text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {runningScheduleId === s.id ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Play className="w-2.5 h-2.5 fill-current" />
                  )}
                  立即跑
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-[12px] text-[#969081] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#ff9955]" />
            暂无定时任务，点右上角配置每日晨报或待办提醒
          </div>
        )}
      </section>

      {/* ── Card 4: Compact Warm Travel Card (when trips exist) ───── */}
      {activeTrip && (
        <button
          type="button"
          onClick={() => onSelectScene('travel')}
          className="rounded-[18px] bg-[#fffaf9] hover:bg-white border border-[#e2ddd3] px-4 py-3 text-left flex items-center justify-between gap-3 shadow-[0_6px_18px_rgba(48,44,37,0.03)] transition-colors cursor-pointer shrink-0"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#302c25]">
              <span className="w-[7px] h-[7px] rounded-full bg-[#ff954e]" />
              <span className="truncate">旅行助手 · {activeTrip.destination}</span>
            </div>
            <div className="text-[11.5px] text-[#8c8578] truncate">
              {activeTrip.daysCount} 日行程 · 预算 ¥{activeTrip.budget}
            </div>
          </div>
          <span className="w-9 h-9 rounded-[11px] bg-[#fff3e6] text-[#d97630] inline-flex items-center justify-center shrink-0">
            <Compass className="w-4 h-4" />
          </span>
        </button>
      )}
    </aside>
  );
}
