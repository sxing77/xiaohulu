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
  type RecallItem,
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
  onDismissRecall: (turnId: string, refId: string) => void;
  onSelectScene: (scene: Scene) => void;
  onPickPrompt: (prompt: string, intent?: AskIntent) => void;
  railHidden: boolean;
  onToggleRail: () => void;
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

function BotAvatar() {
  return (
    <span className="w-[30px] h-[30px] rounded-full bg-[var(--bg-panel)] shadow-[var(--sh-ctl)] inline-flex items-center justify-center shrink-0 mt-0.5">
      <GourdIcon className="w-[18px] h-[18px]" />
    </span>
  );
}

function relativeDayLabel(date: string): string {
  const t = Date.parse(`${date}T00:00:00`);
  if (!Number.isFinite(t)) return '';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.max(0, Math.round((today.getTime() - t) / 86_400_000));
  if (days === 0) return '今天';
  if (days === 1) return '昨天';
  return `${days} 天前`;
}

function splitArchivedQA(raw: string): { q: string; a: string } | null {
  const clean = raw
    .replace(/^=== Segment[^\n]*\n?/gm, '')
    .replace(/\[ref:[^\]]*\]\s*/g, '')
    .replace(/^\[?小葫芦问答\]?[：:]?\s*/m, '')
    .trim();
  const m = clean.match(/问[：:]([\s\S]*?)\n\s*答[：:]([\s\S]*)$/);
  if (!m) return null;
  return { q: m[1]!.trim(), a: m[2]!.trim() };
}

/** 记忆复现：把「你之前问过」的一条旧问答摆在新答案上方，默认折叠成一行。 */
function RecallStrip({ items, onDismiss }: { items: RecallItem[]; onDismiss: (refId: string) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, string>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

  if (items.length === 0) return null;

  const toggle = async (refId: string) => {
    if (openId === refId) {
      setOpenId(null);
      return;
    }
    setOpenId(refId);
    if (details[refId] !== undefined) return;
    setLoadingId(refId);
    try {
      const out = await api.recallDetail(refId);
      setDetails((prev) => ({ ...prev, [refId]: out.ok ? out.text : '' }));
    } catch {
      setDetails((prev) => ({ ...prev, [refId]: '' }));
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div className="space-y-2">
      {items.map((item) => {
        const open = openId === item.refId;
        const shortDate = item.date ? item.date.slice(5) : '';

        if (!open) {
          return (
            <div
              key={item.refId}
              className="rounded-[var(--r-card)] bg-[var(--bg-sunken)] px-3.5 py-2.5 flex items-center gap-2.5"
            >
              <span className="px-2 py-0.5 rounded-full bg-[var(--bg-panel)] text-[11px] font-medium text-[var(--ink-3)] shrink-0">
                记忆
              </span>
              {shortDate && (
                <span className="font-mono text-[11px] text-[var(--ink-3)] tnum shrink-0">{shortDate}</span>
              )}
              <span className="text-[13px] text-[var(--ink-2)] truncate flex-1">你问过：{item.question}</span>
              <button
                type="button"
                onClick={() => void toggle(item.refId)}
                className="text-[12px] font-semibold text-[var(--accent-ink)] shrink-0 cursor-pointer"
              >
                展开
              </button>
              <button
                type="button"
                onClick={() => onDismiss(item.refId)}
                className="text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0 cursor-pointer transition-colors"
              >
                别再提
              </button>
            </div>
          );
        }

        const detail = details[item.refId];
        const qa = detail ? splitArchivedQA(detail) : null;

        return (
          <div key={item.refId} className="rounded-[var(--r-card)] bg-[var(--bg-sunken)] px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full bg-[var(--bg-panel)] text-[11px] font-medium text-[var(--ink-3)]">
                记忆
              </span>
              <span className="font-mono text-[11px] text-[var(--ink-3)] tnum">
                {item.date}
                {relativeDayLabel(item.date) ? ` · ${relativeDayLabel(item.date)}` : ''}
              </span>
              {item.stale && (
                <span className="px-2 py-0.5 rounded-full bg-[#f6efe2] text-[11px] text-[var(--ink-3)]">可能已过期</span>
              )}
              <span className="ml-auto flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void toggle(item.refId)}
                  className="text-[12px] font-semibold text-[var(--accent-ink)] cursor-pointer"
                >
                  收起
                </button>
                <button
                  type="button"
                  onClick={() => onDismiss(item.refId)}
                  className="text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] cursor-pointer transition-colors"
                >
                  别再提这条
                </button>
              </span>
            </div>

            {loadingId === item.refId && detail === undefined ? (
              <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-3)]">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>正在读取原文…</span>
              </div>
            ) : qa ? (
              <>
                <div className="text-[13.5px] leading-[1.7] text-[var(--ink-2)]">
                  <span className="text-[var(--ink-3)]">问：</span>
                  {qa.q}
                </div>
                <div className="text-[13.5px] leading-[1.7] text-[var(--ink-2)] max-h-[260px] overflow-y-auto whitespace-pre-wrap">
                  <span className="text-[var(--ink-3)]">答：</span>
                  {qa.a}
                </div>
              </>
            ) : (
              <div className="text-[13.5px] leading-[1.7] text-[var(--ink-2)] max-h-[260px] overflow-y-auto whitespace-pre-wrap">
                {detail || '原文读取失败，这条记忆可能已被归档清理。'}
              </div>
            )}
          </div>
        );
      })}
    </div>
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
  onDismissRecall,
  onPickPrompt,
  railHidden,
  onToggleRail,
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
      {/* Stage Header */}
      <div className="shrink-0 px-6 pt-5 pb-3 flex items-end justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink)] leading-tight">
            {timeGreeting()}
          </h1>
          <p className="text-[13px] text-[var(--ink-3)] mt-1">
            {todayDateStr} · 随手贴图、追问微信沉淀、找 LBM 记忆或管理桌面便签
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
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
                全部折叠
              </button>
              <button
                type="button"
                onClick={onExpandAll}
                className="px-2.5 py-1 rounded-[var(--r-ctl)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] transition-colors cursor-pointer"
              >
                全部展开
              </button>
              <button
                type="button"
                onClick={() => void onArchiveClear()}
                className="px-2.5 py-1 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] hover:bg-[#fbe6d5] text-[12px] text-[var(--accent-ink)] font-medium transition-colors cursor-pointer"
              >
                归档清空
              </button>
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--r-ctl)] bg-[var(--bg-panel)] shadow-[var(--sh-ctl)] text-[12px] text-[var(--ink-3)] tnum">
            <span>LBM 记忆库</span>
            <strong className="text-[var(--ink)] font-semibold">
              {status?.lbm.available ? '就绪' : '待连'}
            </strong>
          </div>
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

      {/* Scrollable Companion Stream */}
      <div
        ref={chatScrollRef}
        onScroll={onChatScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-6 pb-4"
      >
        <div className="w-full space-y-5">
          {turns.length === 0 ? (
            <div className="flex items-start gap-3 py-4">
              <BotAvatar />
              <div className="min-w-0 space-y-3">
                <div className="text-[15px] leading-[1.72] text-[var(--ink-2)] max-w-[640px] [word-break:keep-all]">
                  随时问我任何事，或者直接 <span className="font-mono text-[var(--accent-ink)] font-medium">Ctrl+V</span> 粘贴截图让我识别。右边的案头已经同步好你的<strong className="font-semibold text-[var(--ink)]">本机微信日报</strong>、<strong className="font-semibold text-[var(--ink)]">桌面便签待办</strong>和<strong className="font-semibold text-[var(--ink)]">主动定时记录</strong>，点一下就能接着聊。
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.text}
                      type="button"
                      onClick={() => onPickPrompt(item.text, item.intent)}
                      className="px-3 py-1.5 rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] text-[12px] text-[var(--ink-2)] hover:text-[var(--accent-ink)] transition-colors cursor-pointer text-left"
                    >
                      {item.text}
                    </button>
                  ))}
                </div>
              </div>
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
                        <span className="text-[13px] font-semibold text-[var(--ink)] truncate max-w-[230px] shrink-0">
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
                  <article key={t.id} className="space-y-4">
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
                          <RecallStrip items={t.recalls} onDismiss={(refId) => onDismissRecall(t.id, refId)} />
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
