import { MemoryControl, MemoryNotice, MemorySources, useMemoryFilters } from './MemorySources';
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
  PanelRightClose,
  PanelRightOpen,
  StickyNote as StickyNoteIcon,
  Trash2,
} from 'lucide-react';
import { GourdIcon } from '../GourdIcon';
import { RichResultView } from '../RichResultView';
import {
  api,
  dedupeEvidence,
  type AskIntent,
  type PendingDigestArchiveSummary,
  type StatusResponse,
} from '../../lib/api';
import { INTENT_META, makeOneLineSummary, type ChatTurn, type Scene } from './types';

export interface ConversationStreamProps {
  turns: ChatTurn[];
  collapsedIds: Set<string>;
  showJumpBottom: boolean;
  digestArchiveMsg: string;
  digestArchiveTone: 'ok' | 'error' | 'info';
  pendingDigestArchives: PendingDigestArchiveSummary[];
  retryingPendingDigests: boolean;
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
  onRetryPendingDigests: () => Promise<void>;
  onDeleteTurn: (turn: ChatTurn) => Promise<void>;
  onPopToLiveCard: (turn: ChatTurn) => Promise<void>;
  onTurnToNote: (title: string, content: string) => Promise<void>;
  onSelectScene: (scene: Scene) => void;
  onPickPrompt: (prompt: string, intent?: AskIntent) => void;
  railHidden: boolean;
  onToggleRail: () => void;
}

const STARTER_PROMPTS: Array<{ text: string; intent: AskIntent }> = [
  { text: '从今天的微信里整理待办', intent: 'mem' },
  { text: '今天有哪些科技新闻？', intent: 'free' },
  { text: '搜一搜个人知识库的好文章', intent: 'oa' },
  { text: '我上次记下了哪些想法？', intent: 'mem' },
];

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 11) return '早安，今天也要轻松一点';
  if (h < 14) return '午安，慢下来歇口气';
  if (h < 19) return '下午好，我在案头陪着你';
  return '晚上好，一起收个漂亮的尾';
}

function BotAvatar() {
  return (
    <span className="w-[30px] h-[30px] rounded-full bg-[var(--bg-panel)] shadow-[var(--sh-ctl)] inline-flex items-center justify-center shrink-0 mt-0.5">
      <GourdIcon className="w-[18px] h-[18px]" />
    </span>
  );
}

export function ConversationStream({
  turns,
  collapsedIds,
  showJumpBottom,
  digestArchiveMsg,
  digestArchiveTone,
  pendingDigestArchives,
  retryingPendingDigests,
  status,
  chatScrollRef,
  onChatScroll,
  onJumpBottom,
  onToggleCollapse,
  onCollapseAll,
  onExpandAll,
  onArchiveClear,
  onRetryPendingDigests,
  onDeleteTurn,
  onPopToLiveCard,
  onTurnToNote,
  onPickPrompt,
  railHidden,
  onToggleRail,
}: ConversationStreamProps) {
  const memory = useMemoryFilters();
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
      {/* Stage Header */}
      <div className="thread-bar">
        <div className="thread-date"><strong>今天</strong><span>{todayDateStr}</span></div>
        <div className="flex items-center gap-1 flex-wrap">
          {pendingDigestArchives.length > 0 && (
            <span
              title={pendingDigestArchives
                .map(
                  (p) =>
                    `${p.date} · ${p.count} 条 · 已尝试 ${p.attempts} 次${p.lastError ? ` · ${p.lastError}` : ''}`,
                )
                .join('\n')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] border border-[#f2d0b1] text-[var(--accent-ink)] text-[12px] font-medium"
            >
              <span>
                {pendingDigestArchives.reduce((sum, p) => sum + p.count, 0)} 条往日精华待归档 LBM
                （{pendingDigestArchives.length} 批）
              </span>
              <button
                type="button"
                disabled={retryingPendingDigests}
                onClick={() => void onRetryPendingDigests()}
                className="px-1.5 py-0.5 rounded-[6px] bg-[var(--accent)] hover:bg-[#d96b2c] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer transition-colors"
              >
                {retryingPendingDigests ? '重试中…' : '重试归档'}
              </button>
            </span>
          )}
          {digestArchiveMsg && (
            <span
              className={`px-2.5 py-1 rounded-[var(--r-ctl)] text-[12px] font-medium ${
                digestArchiveTone === 'error'
                  ? 'bg-[#fdecea] text-[#b42318]'
                  : digestArchiveTone === 'info'
                    ? 'bg-[var(--bg-sunken)] text-[var(--ink-2)]'
                    : 'bg-[var(--ok-soft)] text-[var(--ok)]'
              }`}
            >
              {digestArchiveMsg}
            </span>
          )}
          {turns.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onCollapseAll}
                className="px-2.5 py-1 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
              >
                折叠
              </button>
              <button
                type="button"
                onClick={onExpandAll}
                className="px-2.5 py-1 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
              >
                展开
              </button>
              <button
                type="button"
                onClick={() => void onArchiveClear()}
                className="px-2.5 py-1 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] hover:bg-[#fbe6d5] text-[12px] text-[var(--accent-ink)] font-medium transition-colors cursor-pointer"
              >
                归档并清空
              </button>
            </div>
          )}
          <MemoryControl memory={memory} online={status?.lbm.available} />
          <button
            type="button"
            onClick={onToggleRail}
            aria-expanded={!railHidden}
            title={railHidden ? '展开右侧案头' : '收起右侧案头，让问答占满窗口'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] hover:bg-[#fbe6d5] text-[12px] font-semibold text-[var(--accent-ink)] transition-colors cursor-pointer"
          >
            {railHidden ? <PanelRightOpen className="w-3.5 h-3.5" /> : <PanelRightClose className="w-3.5 h-3.5" />}
            <span>{railHidden ? '展开案头' : '收起案头'}</span>
          </button>
        </div>
      </div>

      <MemoryNotice memory={memory} />
      {/* Scrollable Companion Stream */}
      <div
        ref={chatScrollRef}
        onScroll={onChatScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-6 pb-4"
      >
        <div className="thread-content w-full space-y-5">
          {turns.length === 0 ? (
            <div className="welcome">
              <GourdIcon className="w-14 h-14"/>
              <h1>{timeGreeting().split('，')[0]}，想聊点什么？</h1>
              <p>直接提问，或按 Ctrl + V 粘贴截图。</p>
              <div>{STARTER_PROMPTS.map(({text,intent}) =>
                <button key={text} onClick={() => onPickPrompt(text,intent)}>{text}<ChevronRight size={15}/></button>)}</div>
            </div>
          ) : (
            <div className="space-y-5 pb-2">
              {turns.map((t, idx) => {
                const isCollapsed = !t.streaming && collapsedIds.has(t.id);
                const intentLabel =
                  t.intent && t.intent !== 'free' ? INTENT_META[t.intent]?.label : undefined;

                if (isCollapsed) {
                  const brief = t.shortSummary || makeOneLineSummary(t.answer, t.question);
                  return (
                    <div
                      key={t.id}
                      className="rounded-[var(--r-card)] bg-[var(--bg-sunken)] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleCollapse(t.id)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-3)] shrink-0" />
                        <span className="font-mono text-[11px] text-[var(--ink-3)] shrink-0 tnum">
                          #{idx + 1} · {t.time}
                        </span>
                        {intentLabel && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-panel)] text-[var(--ink-2)] font-medium shrink-0">
                            {intentLabel}
                          </span>
                        )}
                        <span className="text-[13px] font-semibold text-[var(--ink)] truncate max-w-[min(230px,48%)]">
                          {t.question}
                        </span>
                        <span className="text-[12px] text-[var(--ink-3)] truncate">— {brief}</span>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleCollapse(t.id)}
                          className="text-[12px] text-[var(--accent-ink)] font-semibold cursor-pointer"
                        >
                          展开
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteTurn(t)}
                          className="p-1 rounded-[var(--r-ctl)] text-[var(--ink-3)] hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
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
                  <article key={t.id} className="chat-turn space-y-4">
                    {/* User Bubble — right aligned, tinted */}
                    <div className="flex justify-end">
                      <div className="max-w-[560px] min-w-0">
                        <div className="rounded-[var(--r-card)] rounded-br-[4px] bg-[var(--bubble-me)] px-4 py-3 space-y-2">
                          {t.images && t.images.some((im) => im.dataUrl) && (
                            <div className="flex flex-wrap gap-2">
                              {t.images.map((im, i) =>
                                im.dataUrl ? (
                                  <img
                                    key={i}
                                    src={im.dataUrl}
                                    alt={im.name}
                                    className="max-h-40 rounded-[var(--r-ctl)] object-contain bg-white"
                                  />
                                ) : null,
                              )}
                            </div>
                          )}
                          <div className="text-[15px] leading-[1.6] text-[var(--ink)] break-words">
                            {t.question}
                          </div>
                        </div>

                        <div className="mt-1.5 flex items-center justify-end gap-2 text-[11px] text-[var(--ink-3)]">
                          {t.images && t.images.length > 0 && (
                            <span>附带 {t.images.length} 张图</span>
                          )}
                          {intentLabel && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium">
                              {intentLabel}
                            </span>
                          )}
                          <span className="tnum">{t.time}</span>
                        </div>
                      </div>
                    </div>

                    {/* Xiaohulu Answer — no bubble, editorial column */}
                    <div className="flex items-start gap-3">
                      <BotAvatar />

                      <div className="flex-1 min-w-0 space-y-3">
                        {t.recalls && t.recalls.length > 0 && (
                          <MemorySources items={t.recalls} memory={memory} />
                        )}

                        {t.streaming && t.statusText && (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[12px] font-semibold">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{t.statusText}</span>
                          </div>
                        )}

                        <RichResultView
                          answer={t.answer}
                          structuredData={t.structuredData}
                          streaming={t.streaming}
                          statusText={t.statusText}
                          comfortable
                        />

                        {/* Source & Memory Recall Strip */}
                        {!t.streaming && evidence.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[11px] text-[var(--ink-3)]">来源</span>
                            {evidence.slice(0, 5).map((ev, i) =>
                              ev.ref && /^https?:\/\//i.test(ev.ref) ? (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => void api.openExternal(ev.ref!)}
                                  className="px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] text-[11px] text-[var(--ink-2)] hover:text-[var(--accent-ink)] cursor-pointer transition-colors"
                                >
                                  {ev.label}
                                  {ev.count > 1 ? ` ×${ev.count}` : ''}
                                </button>
                              ) : (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] text-[11px] text-[var(--ink-2)]"
                                >
                                  {ev.label}
                                  {ev.count > 1 ? ` ×${ev.count}` : ''}
                                </span>
                              ),
                            )}
                          </div>
                        )}

                        {/* Action Bar */}
                        {!t.streaming && (
                          <div className="flex items-center gap-1 flex-wrap">
                            <button
                              type="button"
                              onClick={() => void handleNote(t)}
                              className={`inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] font-semibold transition-colors cursor-pointer ${
                                notedId === t.id
                                  ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                  : 'bg-[var(--accent-soft)] hover:bg-[#fbe6d5] text-[var(--accent-ink)]'
                              }`}
                            >
                              {notedId === t.id ? <Check className="w-3 h-3" /> : <StickyNoteIcon className="w-3 h-3" />}
                              <span>{notedId === t.id ? '已转便签' : '转便签'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void onPopToLiveCard(t)}
                              className="inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>活卡片</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleCopy(t.id, t.answer)}
                              className="inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
                            >
                              {copiedId === t.id ? <Check className="w-3 h-3 text-[var(--ok)]" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedId === t.id ? '已复制' : '复制'}</span>
                            </button>

                            {t.reportPath && (
                              <button
                                type="button"
                                onClick={() => void api.openExternal(t.reportPath!)}
                                className="inline-flex items-center gap-1 h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
                              >
                                <BarChart3 className="w-3 h-3" />
                                <span>详报</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onToggleCollapse(t.id)}
                              className="inline-flex items-center gap-0.5 h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
                            >
                              <ChevronUp className="w-3 h-3" />
                              <span>收起</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void onDeleteTurn(t)}
                              className="inline-flex items-center justify-center w-[27px] h-[27px] rounded-[var(--r-ctl)] text-[var(--ink-3)] hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              title="移除本条"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>

                            {t.response?.result.elapsedMs && (
                              <span className="ml-auto font-mono text-[11px] text-[var(--ink-3)] tnum">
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
          className="absolute bottom-3 right-6 z-20 px-3 py-1.5 rounded-full bg-[var(--ink)] hover:bg-[var(--accent)] text-white text-[12px] font-medium shadow-md flex items-center gap-1.5 cursor-pointer transition-colors"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          回到最新回复
        </button>
      )}
    </div>
  );
}
