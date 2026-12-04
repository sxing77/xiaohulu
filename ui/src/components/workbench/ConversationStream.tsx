import { useState } from 'react';
import {
  ArrowDown,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  FolderOpen,
  Loader2,
  MessageCircle,
  StickyNote as StickyNoteIcon,
  Trash2,
} from 'lucide-react';
import { GourdIcon } from '../GourdIcon';
import { RichResultView } from '../RichResultView';
import { api, dedupeEvidence, type AskIntent, type StatusResponse } from '../../lib/api';
import { INTENT_META, makeOneLineSummary, type ChatTurn, type Scene } from './types';

export interface ConversationStreamProps {
  turns: ChatTurn[];
  collapsedIds: Set<string>;
  showJumpBottom: boolean;
  digestArchiveMsg: string;
  status: StatusResponse | null;
  wechatCount: number;
  notesCount: number;
  tripsCount: number;
  activeSchedulesCount: number;
  chatScrollRef: React.RefObject<HTMLDivElement | null>;
  onChatScroll: () => void;
  onJumpBottom: () => void;
  onToggleCollapse: (id: string) => void;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onArchiveClear: () => Promise<void>;
  onDeleteTurn: (turn: ChatTurn) => Promise<void>;
  onPopToLiveCard: (turn: ChatTurn) => Promise<void>;
  onTurnToNote: (title: string, content: string) => Promise<void>;
  onSelectScene: (scene: Scene) => void;
  onPickPrompt: (prompt: string, intent?: AskIntent) => void;
}

const STARTER_PROMPTS: Array<{ text: string; intent: AskIntent }> = [
  { text: '用 dsh_search 查一下今天值得关注的科技与财经要闻', intent: 'free' },
  { text: '检索近期公众号关于本地知识库沉淀的深度文章', intent: 'oa' },
  { text: '查一下 LBM 记忆和微信聊天里最近的待办事项', intent: 'mem' },
  { text: '规划一个周末 2 日慢节奏城市漫步行程', intent: 'trip' },
];

export function ConversationStream({
  turns,
  collapsedIds,
  showJumpBottom,
  digestArchiveMsg,
  status,
  wechatCount,
  notesCount,
  tripsCount,
  activeSchedulesCount,
  chatScrollRef,
  onChatScroll,
  onJumpBottom,
  onToggleCollapse,
  onCollapseAll,
  onExpandAll,
  onArchiveClear,
  onDeleteTurn,
  onPopToLiveCard,
  onTurnToNote,
  onSelectScene,
  onPickPrompt,
}: ConversationStreamProps) {
  const [showGlance, setShowGlance] = useState(true);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={chatScrollRef}
        onScroll={onChatScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-3.5"
      >
        <div className="max-w-[860px] mx-auto w-full space-y-3">
          {/* Stream Toolbar */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className="text-[11.5px] font-semibold text-[#545b6b]">
                今日对话流 · 按时间正序
              </span>
              {turns.length > 0 && (
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b] font-medium tnum">
                  今日 {turns.length} 条 · 次日自动归档 LBM
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowGlance((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border text-[11px] font-medium transition-colors cursor-pointer ${
                  showGlance
                    ? 'bg-[#d95d39]/10 text-[#b84523] border-[#d95d39]/30'
                    : 'bg-white text-[#545b6b] border-[#e2e5ec] hover:border-[#cfd4df] hover:text-[#161922]'
                }`}
              >
                今日速览
              </button>
              {digestArchiveMsg && (
                <span className="text-[11px] text-[#1f7a53] font-medium">{digestArchiveMsg}</span>
              )}
            </div>

            {turns.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <button
                  type="button"
                  onClick={onCollapseAll}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] hover:border-[#cfd4df] text-[#545b6b] hover:text-[#161922] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  全部折叠
                </button>
                <button
                  type="button"
                  onClick={onExpandAll}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] hover:border-[#cfd4df] text-[#545b6b] hover:text-[#161922] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  全部展开
                </button>
                <button
                  type="button"
                  onClick={() => void onArchiveClear()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#d95d39]/30 bg-[#d95d39]/10 hover:bg-[#d95d39]/15 text-[#b84523] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  归档清空
                </button>
              </div>
            )}
          </div>

          {/* Optional Compact Glance Strip */}
          {showGlance && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onSelectScene('wechat')}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] bg-white border border-[#e2e5ec] hover:border-[#cfd4df] shadow-[0_1px_2px_rgba(16,20,30,0.04)] text-left transition-colors cursor-pointer min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[10.5px] text-[#838b9c] font-semibold">
                    <MessageCircle className="w-3 h-3 shrink-0" />
                    <span>微信中心</span>
                  </div>
                  <div className="text-[12px] font-semibold text-[#161922] truncate mt-0.5 tnum">
                    {wechatCount} 篇公众号 · 聊天沉淀
                  </div>
                </div>
                <span className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded-[5px] bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b]">
                  进入
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSelectScene('files')}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] bg-white border border-[#e2e5ec] hover:border-[#cfd4df] shadow-[0_1px_2px_rgba(16,20,30,0.04)] text-left transition-colors cursor-pointer min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[10.5px] text-[#838b9c] font-semibold">
                    <FolderOpen className="w-3 h-3 shrink-0" />
                    <span>文件与便签</span>
                  </div>
                  <div className="text-[12px] font-semibold text-[#161922] truncate mt-0.5 tnum">
                    {notesCount} 条便签 · {status?.lbm.available ? 'LBM 全库就绪' : 'LBM 待连接'}
                  </div>
                </div>
                <span className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded-[5px] bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b]">
                  整理
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSelectScene('travel')}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] bg-white border border-[#e2e5ec] hover:border-[#cfd4df] shadow-[0_1px_2px_rgba(16,20,30,0.04)] text-left transition-colors cursor-pointer min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[10.5px] text-[#838b9c] font-semibold">
                    <Compass className="w-3 h-3 shrink-0" />
                    <span>旅行与主动任务</span>
                  </div>
                  <div className="text-[12px] font-semibold text-[#161922] truncate mt-0.5 tnum">
                    {tripsCount} 个行程 · {activeSchedulesCount} 个定时运行
                  </div>
                </div>
                <span className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded-[5px] bg-[#f7f8fa] border border-[#e2e5ec] text-[#545b6b]">
                  查看
                </span>
              </button>
            </div>
          )}

          {/* Chronological Turns or Empty State */}
          {turns.length === 0 ? (
            <div className="flex flex-col items-center justify-center text-center gap-4 py-10 px-4">
              <div className="w-11 h-11 rounded-[12px] bg-[#f7f8fa] border border-[#e2e5ec] flex items-center justify-center">
                <GourdIcon className="w-7 h-7" />
              </div>
              <div className="space-y-1 max-w-md">
                <div className="text-[14.5px] font-semibold text-[#161922]">
                  随时提问、切换意图，或直接粘贴截图识图
                </div>
                <div className="text-[12px] text-[#545b6b]">
                  支持下方显式意图胶囊或 <span className="font-mono text-[#161922]">@</span> /{' '}
                  <span className="font-mono text-[#161922]">/</span> 快捷命令，按时间正序沉淀今日摘要
                </div>
              </div>
              <div className="flex flex-wrap justify-center gap-1.5 max-w-xl">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.text}
                    type="button"
                    onClick={() => onPickPrompt(item.text, item.intent)}
                    className="px-2.5 py-1.5 rounded-full bg-[#f7f8fa] hover:bg-[#eff1f5] border border-[#e2e5ec] hover:border-[#cfd4df] text-[11.5px] text-[#545b6b] hover:text-[#161922] transition-colors cursor-pointer"
                  >
                    {item.text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 pb-2">
              {turns.map((t, idx) => {
                const isCollapsed = !t.streaming && collapsedIds.has(t.id);
                const intentLabel =
                  t.intent && t.intent !== 'free' ? INTENT_META[t.intent]?.label : undefined;

                if (isCollapsed) {
                  const brief = t.shortSummary || makeOneLineSummary(t.answer, t.question);
                  return (
                    <div
                      key={t.id}
                      className="rounded-[9px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-white hover:bg-[#f7f8fa] px-3 py-2 flex items-center justify-between gap-2.5 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleCollapse(t.id)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                      >
                        <span className="font-mono text-[11px] text-[#838b9c] shrink-0 tnum">
                          #{idx + 1} · {t.time}
                        </span>
                        {intentLabel && (
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded-[5px] bg-[#d95d39]/10 text-[#b84523] border border-[#d95d39]/22 font-semibold shrink-0">
                            {intentLabel}
                          </span>
                        )}
                        {t.images && t.images.length > 0 && (
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded-[5px] bg-[#1f7a53]/11 text-[#1f7a53] font-medium shrink-0">
                            识图
                          </span>
                        )}
                        <span className="text-[12.5px] font-medium text-[#161922] group-hover:text-[#b84523] truncate max-w-[260px] shrink-0">
                          {t.question}
                        </span>
                        <span className="text-[12px] text-[#838b9c] truncate">
                          — {brief}
                        </span>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleCollapse(t.id)}
                          className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-[6px] border border-[#e2e5ec] bg-white hover:border-[#cfd4df] text-[11px] text-[#545b6b] hover:text-[#161922] font-medium cursor-pointer"
                        >
                          展开
                          <ChevronDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteTurn(t)}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[6px] text-[11px] text-[#838b9c] hover:text-red-600 hover:bg-red-50 cursor-pointer"
                          title="移除本条"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span className="sr-only">移除</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                const evidence = t.response ? dedupeEvidence(t.response.result.evidence) : [];

                return (
                  <article
                    key={t.id}
                    className="rounded-[11px] border border-[#e2e5ec] bg-white shadow-[0_1px_3px_rgba(16,20,30,0.05)] overflow-hidden"
                  >
                    {/* Turn Header */}
                    <div className="px-3.5 py-2.5 border-b border-[#e2e5ec] bg-[#f7f8fa] flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] text-[#838b9c] shrink-0 tnum">
                            #{idx + 1} · {t.time}
                          </span>
                          {intentLabel && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-semibold bg-[#d95d39]/10 text-[#b84523] border border-[#d95d39]/22">
                              {intentLabel}
                            </span>
                          )}
                          {t.images && t.images.length > 0 && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium bg-[#1f7a53]/11 text-[#1f7a53]">
                              多模态识图 · {t.images.length} 张
                            </span>
                          )}
                          {t.streaming && t.statusText && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#d95d39]/10 text-[#b84523] text-[10.5px] font-medium">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              {t.statusText}
                            </span>
                          )}
                          {!t.streaming && t.response?.result.elapsedMs && (
                            <span className="font-mono text-[11px] text-[#838b9c] tnum">
                              耗时 {(t.response.result.elapsedMs / 1000).toFixed(1)}s
                            </span>
                          )}
                        </div>

                        <div className="text-[13.5px] font-semibold text-[#161922] break-words leading-snug">
                          {t.question}
                        </div>

                        {t.images && t.images.some((im) => im.dataUrl) && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {t.images.map((im, i) =>
                              im.dataUrl ? (
                                <img
                                  key={i}
                                  src={im.dataUrl}
                                  alt={im.name}
                                  className="max-h-36 rounded-lg border border-[#e2e5ec] object-contain bg-white"
                                />
                              ) : null,
                            )}
                          </div>
                        )}
                      </div>

                      {!t.streaming && (
                        <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                          {t.reportPath && (
                            <button
                              type="button"
                              onClick={() => void api.openExternal(t.reportPath!)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] text-[#161922] text-[11px] font-medium cursor-pointer"
                            >
                              <BarChart3 className="w-3 h-3" />
                              详报
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onPopToLiveCard(t)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922] text-[11px] font-medium cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            活卡片
                          </button>
                          <button
                            type="button"
                            onClick={() => void onTurnToNote(t.question, t.answer)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] border border-[#d95d39]/25 bg-[#d95d39]/10 hover:bg-[#d95d39]/15 text-[#b84523] text-[11px] font-medium cursor-pointer"
                          >
                            <StickyNoteIcon className="w-3 h-3" />
                            转便签
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleCollapse(t.id)}
                            className="inline-flex items-center gap-0.5 px-2 py-1 rounded-[6px] border border-[#e2e5ec] bg-white hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922] text-[11px] font-medium cursor-pointer"
                            title="收起为单行摘要"
                          >
                            收起
                            <ChevronUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteTurn(t)}
                            className="p-1 rounded-[6px] text-[#838b9c] hover:text-red-600 hover:bg-red-50 cursor-pointer"
                            title="移除本条"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Full Unclipped Answer Body */}
                    <div className="px-3.5 py-3 text-[13px] text-[#161922] leading-[1.6]">
                      <RichResultView
                        answer={t.answer}
                        structuredData={t.structuredData}
                        streaming={t.streaming}
                        statusText={t.statusText}
                      />
                    </div>

                    {/* Evidence Footer */}
                    {!t.streaming && (evidence.length > 0 || t.response?.result.elapsedMs) && (
                      <div className="px-3.5 py-2 border-t border-[#e2e5ec] bg-[#f7f8fa] flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {evidence.slice(0, 5).map((ev, i) =>
                            ev.ref && /^https?:\/\//i.test(ev.ref) ? (
                              <button
                                key={i}
                                type="button"
                                onClick={() => void api.openExternal(ev.ref!)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-white hover:bg-[#d95d39]/10 border border-[#e2e5ec] hover:border-[#d95d39]/30 text-[11px] text-[#545b6b] hover:text-[#b84523] cursor-pointer transition-colors"
                              >
                                {ev.label}
                                {ev.count > 1 ? ` ×${ev.count}` : ''}
                              </button>
                            ) : (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-white border border-[#e2e5ec] text-[11px] text-[#545b6b]"
                              >
                                {ev.label}
                                {ev.count > 1 ? ` ×${ev.count}` : ''}
                              </span>
                            ),
                          )}
                        </div>
                        {t.response?.result.elapsedMs && (
                          <span className="ml-auto font-mono text-[11px] text-[#838b9c] tnum">
                            {(t.response.result.elapsedMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {showJumpBottom && (
        <button
          type="button"
          onClick={onJumpBottom}
          className="absolute bottom-3 right-6 z-20 px-3 py-1.5 rounded-full bg-[#181c26] hover:bg-[#d95d39] text-white text-[11.5px] font-semibold shadow-md flex items-center gap-1 cursor-pointer transition-colors"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          回到最新回复
        </button>
      )}
    </div>
  );
}
