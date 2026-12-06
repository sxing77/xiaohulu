import { useState } from 'react';
import {
  ArrowDown,
  BarChart3,
  Check,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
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
  { text: '帮我梳理今天 LBM 记忆和微信聊天里的待办与重点', intent: 'mem' },
  { text: '查一下今天值得关注的科技与财经要闻', intent: 'free' },
  { text: '检索近期公众号关于本地知识库沉淀的好文', intent: 'oa' },
  { text: '查一下我之前在 LBM 里记过的想法与待跟进事项', intent: 'mem' },
];

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 11) return '早安，今天也要轻松一点';
  if (h < 14) return '午安，慢下来歇口气';
  if (h < 19) return '下午好，我在案头陪着你';
  return '晚上好，一起收个漂亮的尾';
}

export function ConversationStream({
  turns,
  collapsedIds,
  showJumpBottom,
  digestArchiveMsg,
  status,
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
  onPickPrompt,
}: ConversationStreamProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notedId, setNotedId] = useState<string | null>(null);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {
      /* ignore */
    }
  };

  const handleNote = async (turn: ChatTurn) => {
    await onTurnToNote(turn.question, turn.answer);
    setNotedId(turn.id);
    setTimeout(() => setNotedId((cur) => (cur === turn.id ? null : cur)), 1600);
  };

  const todayDateStr = new Date().toLocaleDateString('zh-CN', {
    weekday: 'short',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {/* Warm Stage Header (Juice-1 Direction 1 signature greeting + LBM badge) */}
      <div className="shrink-0 px-6 pt-5 pb-3 flex items-end justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[#302c25] leading-tight">
            {timeGreeting()}
          </h1>
          <p className="text-[13px] text-[#969081] mt-1">
            {todayDateStr} · 随手贴图、追问微信沉淀、找 LBM 记忆或管理桌面便签
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {digestArchiveMsg && (
            <span className="px-2.5 py-1 rounded-[9px] bg-[#e9f5ec] text-[#2f7d46] text-[11.5px] font-medium">
              {digestArchiveMsg}
            </span>
          )}
          {turns.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onCollapseAll}
                className="px-2.5 py-1 rounded-[8px] bg-white/85 hover:bg-white border border-[#eee8dc] text-[11.5px] text-[#8c8578] hover:text-[#302c25] transition-colors cursor-pointer"
              >
                全部折叠
              </button>
              <button
                type="button"
                onClick={onExpandAll}
                className="px-2.5 py-1 rounded-[8px] bg-white/85 hover:bg-white border border-[#eee8dc] text-[11.5px] text-[#8c8578] hover:text-[#302c25] transition-colors cursor-pointer"
              >
                全部展开
              </button>
              <button
                type="button"
                onClick={() => void onArchiveClear()}
                className="px-2.5 py-1 rounded-[8px] bg-[#fff3e6] hover:bg-[#ffe7cf] border border-[#f2dec9] text-[11.5px] text-[#d97630] font-medium transition-colors cursor-pointer"
              >
                归档清空
              </button>
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-white border border-[#eee8dc] text-[12px] text-[#8c8578] tnum">
            <span>LBM 记忆库</span>
            <strong className="text-[#302c25] font-semibold">
              {status?.lbm.available ? '就绪' : '待连'}
            </strong>
          </div>
        </div>
      </div>

      {/* Scrollable Companion Stream */}
      <div
        ref={chatScrollRef}
        onScroll={onChatScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-6 pb-4"
      >
        <div className="w-full space-y-4">
          {turns.length === 0 ? (
            <div className="py-6 space-y-5">
              {/* Warm Companion Welcome Bubble */}
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-full bg-white border border-[#ff9955]/35 shadow-[0_2px_8px_rgba(48,44,37,0.05)] inline-flex items-center justify-center shrink-0">
                  <GourdIcon className="w-[22px] h-[22px]" />
                </span>
                <div className="max-w-[580px] rounded-[16px] bg-[#fffaf6] border border-[#efe4d6] shadow-[0_8px_24px_rgba(48,44,37,0.04)] px-4 py-3.5 space-y-2.5">
                  <div className="text-[14px] leading-[1.65] text-[#333333]">
                    随时问我任何事，或者直接 <span className="font-mono text-[#d97630] font-medium">Ctrl+V</span> 粘贴截图让我识别。右边的案头已经同步好你的<strong>本机微信日报</strong>、<strong>桌面便签待办</strong>和<strong>主动定时记录</strong>，点一下就能接着聊。
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.text}
                        type="button"
                        onClick={() => onPickPrompt(item.text, item.intent)}
                        className="px-3 py-1.5 rounded-[9px] bg-white hover:bg-[#fff3e6] border border-[#eee8dc] hover:border-[#ff9955]/55 text-[12px] text-[#6f685c] hover:text-[#302c25] transition-colors cursor-pointer text-left"
                      >
                        {item.text}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4 pb-2">
              {turns.map((t, idx) => {
                const isCollapsed = !t.streaming && collapsedIds.has(t.id);
                const intentLabel =
                  t.intent && t.intent !== 'free' ? INTENT_META[t.intent]?.label : undefined;

                if (isCollapsed) {
                  const brief = t.shortSummary || makeOneLineSummary(t.answer, t.question);
                  return (
                    <div
                      key={t.id}
                      className="rounded-[12px] border border-[#eee8dc] bg-white/80 hover:bg-white px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleCollapse(t.id)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5 text-[#969081] shrink-0" />
                        <span className="font-mono text-[11px] text-[#999999] shrink-0 tnum">
                          #{idx + 1} · {t.time}
                        </span>
                        {intentLabel && (
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded-[6px] bg-[#fff3e6] text-[#d97630] font-medium shrink-0">
                            {intentLabel}
                          </span>
                        )}
                        <span className="text-[13px] font-semibold text-[#302c25] truncate max-w-[230px] shrink-0">
                          {t.question}
                        </span>
                        <span className="text-[12px] text-[#8c8578] truncate">— {brief}</span>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleCollapse(t.id)}
                          className="text-[12px] text-[#d97630] hover:text-[#b85d1e] font-medium cursor-pointer"
                        >
                          展开
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteTurn(t)}
                          className="p-1 rounded-[6px] text-[#999999] hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="移除本条"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                }

                const evidence = t.response ? dedupeEvidence(t.response.result.evidence) : [];

                return (
                  <article key={t.id} className="space-y-3">
                    {/* User Bubble (Juice-1 warm frosted white card) */}
                    <div className="flex items-start gap-3">
                      <span className="w-8 h-8 rounded-full bg-[#f1ecdf] border border-[#e5dfd5] text-[#302c25] text-[12px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                        我
                      </span>
                      <div className="flex-1 min-w-0 max-w-[90%] rounded-[16px] bg-white/95 border border-[#e5dfd5] shadow-[0_8px_24px_rgba(48,44,37,0.04)] px-4 py-3 space-y-2">
                        <div className="text-[14px] leading-[1.6] text-[#302c25] break-words">
                          {t.question}
                        </div>

                        {t.images && t.images.some((im) => im.dataUrl) && (
                          <div className="flex flex-wrap gap-2">
                            {t.images.map((im, i) =>
                              im.dataUrl ? (
                                <img
                                  key={i}
                                  src={im.dataUrl}
                                  alt={im.name}
                                  className="max-h-40 rounded-[10px] border border-[#eee8dc] object-contain bg-white"
                                />
                              ) : null,
                            )}
                          </div>
                        )}

                        <div className="flex items-center gap-2 text-[11.5px] text-[#999999] flex-wrap">
                          <span className="font-mono tnum">我 · {t.time}</span>
                          {intentLabel && (
                            <span className="px-1.5 py-0.5 rounded-[5px] bg-[#fff3e6] text-[#d97630] font-medium">
                              {intentLabel}
                            </span>
                          )}
                          {t.images && t.images.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded-[5px] bg-[#f6f0e6] text-[#6f685c]">
                              附带 {t.images.length} 张图
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Xiaohulu Companion Bubble */}
                    <div className="flex items-start gap-3">
                      <span className="w-8 h-8 rounded-full bg-white border border-[#ff9955]/35 shadow-[0_2px_6px_rgba(48,44,37,0.05)] inline-flex items-center justify-center shrink-0 mt-0.5">
                        <GourdIcon className="w-[20px] h-[20px]" />
                      </span>

                      <div className="flex-1 min-w-0 rounded-[16px] bg-[#fffaf6] border border-[#efe4d6] shadow-[0_8px_24px_rgba(48,44,37,0.04)] px-4 py-3.5 space-y-3">
                        {t.streaming && t.statusText && (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[#fff3e6] text-[#d97630] text-[12px] font-medium">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{t.statusText}</span>
                          </div>
                        )}

                        <div className="text-[14px] leading-[1.68] text-[#333333]">
                          <RichResultView
                            answer={t.answer}
                            structuredData={t.structuredData}
                            streaming={t.streaming}
                            statusText={t.statusText}
                          />
                        </div>

                        {/* Embedded Warm Evidence Recall Strip */}
                        {!t.streaming && evidence.length > 0 && (
                          <div className="rounded-[12px] bg-white border border-[#eee8dc] px-3 py-2 flex items-center gap-2 flex-wrap">
                            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#c97f42] shrink-0">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#ff9b57]" />
                              来源与记忆召回
                            </span>
                            {evidence.slice(0, 5).map((ev, i) =>
                              ev.ref && /^https?:\/\//i.test(ev.ref) ? (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => void api.openExternal(ev.ref!)}
                                  className="px-2 py-0.5 rounded-[6px] bg-[#fff8f1] hover:bg-[#fff0de] border border-[#eee8dc] text-[11.5px] text-[#6f685c] hover:text-[#302c25] cursor-pointer transition-colors"
                                >
                                  {ev.label}
                                  {ev.count > 1 ? ` ×${ev.count}` : ''}
                                </button>
                              ) : (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded-[6px] bg-[#fff8f1] border border-[#eee8dc] text-[11.5px] text-[#6f685c]"
                                >
                                  {ev.label}
                                  {ev.count > 1 ? ` ×${ev.count}` : ''}
                                </span>
                              ),
                            )}
                          </div>
                        )}

                        {/* Clean Action Bar */}
                        {!t.streaming && (
                          <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-[#f2e8dc]">
                            <button
                              type="button"
                              onClick={() => void handleNote(t)}
                              className={`inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[8px] border text-[11.5px] font-medium transition-colors cursor-pointer ${
                                notedId === t.id
                                  ? 'bg-[#e9f5ec] text-[#2f7d46] border-[#cbe6d2]'
                                  : 'bg-white hover:bg-[#fff3e6] border-[#eee8dc] text-[#6f685c] hover:text-[#d97630]'
                              }`}
                            >
                              {notedId === t.id ? <Check className="w-3 h-3" /> : <StickyNoteIcon className="w-3 h-3" />}
                              <span>{notedId === t.id ? '已转便签' : '转便签'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void onPopToLiveCard(t)}
                              className="inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[8px] border border-[#eee8dc] bg-white hover:bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25] text-[11.5px] font-medium transition-colors cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>活卡片</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleCopy(t.id, t.answer)}
                              className={`inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[8px] border text-[11.5px] font-medium transition-colors cursor-pointer ${
                                copiedId === t.id
                                  ? 'bg-[#e9f5ec] text-[#2f7d46] border-[#cbe6d2]'
                                  : 'bg-white hover:bg-[#f6f1e7] border-[#eee8dc] text-[#6f685c] hover:text-[#302c25]'
                              }`}
                            >
                              {copiedId === t.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedId === t.id ? '已复制' : '复制'}</span>
                            </button>

                            {t.reportPath && (
                              <button
                                type="button"
                                onClick={() => void api.openExternal(t.reportPath!)}
                                className="inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[8px] border border-[#eee8dc] bg-white hover:bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25] text-[11.5px] font-medium transition-colors cursor-pointer"
                              >
                                <BarChart3 className="w-3 h-3" />
                                <span>详报</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onToggleCollapse(t.id)}
                              className="inline-flex items-center gap-0.5 h-[27px] px-2.5 rounded-[8px] border border-[#eee8dc] bg-white hover:bg-[#f6f1e7] text-[#6f685c] hover:text-[#302c25] text-[11.5px] transition-colors cursor-pointer"
                            >
                              <ChevronUp className="w-3 h-3" />
                              <span>收起</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void onDeleteTurn(t)}
                              className="inline-flex items-center justify-center w-[27px] h-[27px] rounded-[8px] text-[#999999] hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              title="移除本条"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>

                            {t.response?.result.elapsedMs && (
                              <span className="ml-auto font-mono text-[11px] text-[#999999] tnum">
                                {(t.response.result.elapsedMs / 1000).toFixed(1)}s
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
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
          className="absolute bottom-3 right-6 z-20 px-3 py-1.5 rounded-full bg-[#302c25] hover:bg-[#ff9955] text-white text-[12px] font-medium shadow-md flex items-center gap-1.5 cursor-pointer transition-colors"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          回到最新回复
        </button>
      )}
    </div>
  );
}
