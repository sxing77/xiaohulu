import { useCallback, useEffect, useRef, useState } from 'react';
import { FilesPanel } from '../components/FilesPanel';
import { TravelPanel } from '../components/TravelPanel';
import type { ReadingPosition } from '../components/travel/route';
import { WechatPanel } from '../components/WechatPanel';
import { ComposerBar } from '../components/workbench/ComposerBar';
import { ConversationStream } from '../components/workbench/ConversationStream';
import { HomeDeskRail } from '../components/workbench/HomeDeskRail';
import { SettingsDrawer } from '../components/workbench/SettingsDrawer';
import { TopNavBar } from '../components/workbench/TopNavBar';
import {
  makeOneLineSummary,
  nowHHMM,
  type ChatTurn,
  type Scene,
  type SettingsTab,
} from '../components/workbench/types';
import {
  api,
  extractStructuredData,
  tauriInvoke,
  type AskIntent,
  type LiveCardPayload,
  type McpServerStatus,
  type PendingDigestArchiveSummary,
  type ScheduleItem,
  type ScheduleRunRecord,
  type StatusResponse,
  type StickyNote,
  type TripPlan,
  type WechatVaultStatusResponse,
} from '../lib/api';
import { fileToAttachedImage, type AttachedImage } from '../lib/image';

const RAIL_WIDTH_KEY = 'xhl.rail.width';
const RAIL_COLLAPSED_KEY = 'xhl.rail.collapsed';
const RAIL_MIN = 300;
const RAIL_MAX = 560;
const RAIL_DEFAULT = 322;
const STAGE_MIN = 520;
const NARROW_QUERY = '(max-width: 979px)';

function readRailWidth(): number {
  const v = Number(localStorage.getItem(RAIL_WIDTH_KEY));
  return Number.isFinite(v) && v >= RAIL_MIN && v <= RAIL_MAX ? v : RAIL_DEFAULT;
}

export function WorkbenchView() {
  const [scene, setScene] = useState<Scene>('ask');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [scheduleRuns, setScheduleRuns] = useState<ScheduleRunRecord[]>([]);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<WechatVaultStatusResponse | null>(null);
  const [tripsList, setTripsList] = useState<TripPlan[]>([]);
  const travelPosition = useRef<ReadingPosition | null>(null);
  const [notes, setNotes] = useState<StickyNote[]>([]);
  const [wechatCount, setWechatCount] = useState(0);
  const [tripsCount, setTripsCount] = useState(0);

  // Settings slide-over drawer
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('models');

  // Ask scene: chronological stream + explicit multi-intent + image attachments
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [askInput, setAskInput] = useState('');
  const [askIntent, setAskIntent] = useState<AskIntent>('free');
  const [asking, setAsking] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const [imageHint, setImageHint] = useState('');
  const [dragOverAsk, setDragOverAsk] = useState(false);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [digestArchiveMsg, setDigestArchiveMsg] = useState('');
  const [digestArchiveTone, setDigestArchiveTone] = useState<'ok' | 'error' | 'info'>('ok');
  const [pendingDigestArchives, setPendingDigestArchives] = useState<PendingDigestArchiveSummary[]>([]);
  const [retryingPendingDigests, setRetryingPendingDigests] = useState(false);

  // Right rail: resizable + collapsible, remembered across launches
  const [railWidth, setRailWidth] = useState<number>(readRailWidth);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(
    () => localStorage.getItem(RAIL_COLLAPSED_KEY) === '1',
  );
  const [railDrawerOpen, setRailDrawerOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState<boolean>(() => window.matchMedia(NARROW_QUERY).matches);
  const [railDragging, setRailDragging] = useState(false);
  const askRowRef = useRef<HTMLDivElement>(null);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const knownDigestIdsRef = useRef<Set<string>>(new Set());
  const dismissedDigestIdsRef = useRef<Set<string>>(new Set());
  const digestDateRef = useRef<string>('');
  const turnsRef = useRef<ChatTurn[]>([]);
  const askAbortRef = useRef<AbortController | null>(null);
  const imageHintTimerRef = useRef<number | null>(null);

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  const flashImageHint = useCallback((text: string) => {
    setImageHint(text);
    if (imageHintTimerRef.current !== null) {
      window.clearTimeout(imageHintTimerRef.current);
    }
    if (text) {
      imageHintTimerRef.current = window.setTimeout(() => {
        setImageHint((cur) => (cur === text ? '' : cur));
      }, 4000);
    }
  }, []);

  const openSettings = useCallback((tab: SettingsTab = 'models') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [st, nts, sch, runsRes, vaultRes, tripsRes] = await Promise.all([
        api.status(),
        api.listNotes(),
        api.getSchedules(),
        api.getScheduleRuns().catch(() => ({ items: [] })),
        api.getWechatVaultStatus().catch(() => null),
        api.listTrips().catch(() => ({ items: [] })),
      ]);
      setStatus(st);
      setMcpServers(st.mcpServers ?? []);
      setNotes(nts.notes ?? []);
      setSchedules(sch.items ?? []);
      setScheduleRuns(runsRes.items ?? []);
      if (vaultRes) setVaultStatus(vaultRes);
      setTripsList(tripsRes.items ?? []);
      setWechatCount(st.wechatCount ?? 0);
      setTripsCount(tripsRes.items?.length ?? st.tripsCount ?? 0);
    } catch {
      /* backend starting */
    }
  }, []);

  /**
   * 今日精华是灵动岛与工作台共用的落点：灵动岛提问后卡片一关就没了，
   * 所以这里持续把后端新增的问答并进对话流（首屏折叠，之后新到的直接展开）。
   */
  const syncDigests = useCallback(async () => {
    try {
      const dig = await api.getTodayDigests();
      const items = dig.items ?? [];
      setPendingDigestArchives(dig.pendingArchives ?? []);

      const nextDate = dig.date ?? '';
      const prevDate = digestDateRef.current;
      if (prevDate && nextDate && prevDate !== nextDate) {
        const removedIds = turnsRef.current
          .filter((t) => Boolean(t.digestId) && !t.streaming)
          .map((t) => t.id);
        setTurns((prev) => {
          const next = prev.filter((t) => !(t.digestId && !t.streaming));
          return next.length === prev.length ? prev : next;
        });
        if (removedIds.length > 0) {
          setCollapsedIds((prev) => {
            const next = new Set(prev);
            for (const id of removedIds) next.delete(id);
            return next;
          });
        }
        knownDigestIdsRef.current.clear();
        dismissedDigestIdsRef.current.clear();
      }
      if (nextDate) digestDateRef.current = nextDate;

      if (items.length === 0) return;

      const bootstrap = knownDigestIdsRef.current.size === 0;
      const freshIds: string[] = [];
      for (const dg of items) {
        if (knownDigestIdsRef.current.has(dg.id)) continue;
        knownDigestIdsRef.current.add(dg.id);
        if (!dismissedDigestIdsRef.current.has(dg.id)) freshIds.push(dg.id);
      }

      setTurns((prev) => {
        const next = prev.map((t) => ({ ...t }));
        const claimed = new Set<string>();
        let changed = false;
        for (const dg of [...items].reverse()) {
          if (dismissedDigestIdsRef.current.has(dg.id)) continue;
          const linked = next.find((t) => t.digestId === dg.id);
          if (linked) {
            if (dg.shortSummary && linked.shortSummary !== dg.shortSummary) {
              linked.shortSummary = dg.shortSummary;
              changed = true;
            }
            continue;
          }
          const orphan = next.find(
            (t) => !t.digestId && !t.streaming && t.question === dg.question && !claimed.has(t.id),
          );
          if (orphan) {
            orphan.digestId = dg.id;
            orphan.createdAt = dg.createdAt;
            orphan.shortSummary = dg.shortSummary || orphan.shortSummary;
            claimed.add(orphan.id);
            changed = true;
            continue;
          }
          next.push({
            id: dg.id,
            digestId: dg.id,
            createdAt: dg.createdAt,
            time: dg.time,
            question: dg.question,
            shortSummary: dg.shortSummary,
            answer: dg.answer,
            streaming: false,
            images: dg.hasImage ? [{ name: dg.imageName || '已识图' }] : undefined,
          });
          claimed.add(dg.id);
          changed = true;
        }
        if (!changed) return prev;
        return next.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      });

      if (bootstrap && freshIds.length > 0) {
        setCollapsedIds((prev) => new Set([...prev, ...freshIds]));
      }
    } catch {
      /* backend starting */
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // 切回首页（如刚生成微信日报、修改旅行或编辑便签）或关闭设置抽屉（如刚手动执行定时任务）时立刻刷新首页数据
  const prevSceneRef = useRef(scene);
  const prevSettingsOpenRef = useRef(settingsOpen);
  useEffect(() => {
    const returnedHome = prevSceneRef.current !== 'ask' && scene === 'ask';
    const closedSettings = prevSettingsOpenRef.current && !settingsOpen;
    prevSceneRef.current = scene;
    prevSettingsOpenRef.current = settingsOpen;
    if (returnedHome || closedSettings) {
      void refreshAll();
      void syncDigests();
    }
  }, [scene, settingsOpen, refreshAll, syncDigests]);

  useEffect(() => {
    void syncDigests();
    let lastRefreshAt = 0;
    let refreshing = false;
    const pull = () => {
      void syncDigests();
      if (refreshing) return;
      const now = Date.now();
      if (now - lastRefreshAt < 3000) return;
      lastRefreshAt = now;
      refreshing = true;
      void refreshAll().finally(() => {
        refreshing = false;
      });
    };
    const onVisibility = () => {
      if (!document.hidden) pull();
    };
    window.addEventListener('focus', pull);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => {
      if (!document.hidden) pull();
    }, 15000);
    return () => {
      window.removeEventListener('focus', pull);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [refreshAll, syncDigests]);

  // ── Right rail: narrow detection, persistence, drag-to-resize ────────────
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const apply = () => setIsNarrow(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  useEffect(() => {
    localStorage.setItem(RAIL_WIDTH_KEY, String(railWidth));
  }, [railWidth]);

  useEffect(() => {
    localStorage.setItem(RAIL_COLLAPSED_KEY, railCollapsed ? '1' : '0');
  }, [railCollapsed]);

  const railHidden = isNarrow ? !railDrawerOpen : railCollapsed;

  const toggleRail = useCallback(() => {
    if (isNarrow) setRailDrawerOpen((v) => !v);
    else setRailCollapsed((v) => !v);
  }, [isNarrow]);

  const startRailDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setRailDragging(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };

  const moveRailDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!railDragging) return;
    const row = askRowRef.current;
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const room = rect.width - 40 - 16 - STAGE_MIN;
    const max = Math.min(RAIL_MAX, room);
    const next = Math.round(rect.right - 20 - e.clientX);
    setRailWidth(Math.min(Math.max(next, RAIL_MIN), Math.max(RAIL_MIN, max)));
  };

  const endRailDrag = () => {
    if (!railDragging) return;
    setRailDragging(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  };

  // ── Chronological Stream Scroll & Collapse ──────────────────────────────
  const scrollChatToBottom = (smooth = true) => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  const handleChatScroll = () => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom <= 100;
    autoFollowRef.current = nearBottom;
    setShowJumpBottom(!nearBottom && turns.length > 0);
  };

  const toggleTurnCollapsed = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAllTurns = () => {
    setCollapsedIds(new Set(turns.filter((t) => !t.streaming).map((t) => t.id)));
  };

  const expandAllTurns = () => {
    setCollapsedIds(new Set());
  };

  const handleArchiveClear = async () => {
    try {
      const out = await api.archiveClearDigests();
      if (!out.ok) {
        setDigestArchiveTone('error');
        setDigestArchiveMsg(
          out.count > 0
            ? `LBM 归档失败，已保留 ${out.count} 条精华，可稍后重试：${out.output || '请检查 LBM'}`
            : `LBM 归档失败：${out.output || '请检查 LBM'}`,
        );
        void syncDigests();
        setTimeout(() => setDigestArchiveMsg(''), 8000);
        return;
      }
      for (const t of turns) {
        if (t.digestId) dismissedDigestIdsRef.current.add(t.digestId);
      }
      setTurns([]);
      setCollapsedIds(new Set());
      setShowJumpBottom(false);
      setDigestArchiveTone('ok');
      setDigestArchiveMsg(
        out.count > 0 ? `已将 ${out.count} 条精华归档进 LBM 并清空` : '已清空当前对话',
      );
      void syncDigests();
      setTimeout(() => setDigestArchiveMsg(''), 3000);
    } catch (err) {
      setDigestArchiveTone('error');
      setDigestArchiveMsg(`LBM 归档失败，记录已保留：${(err as Error).message}`);
      setTimeout(() => setDigestArchiveMsg(''), 8000);
    }
  };

  const handleRetryPendingDigests = async () => {
    if (retryingPendingDigests) return;
    setRetryingPendingDigests(true);
    try {
      const out = await api.retryPendingDigests();
      setPendingDigestArchives(out.pendingArchives ?? []);
      if (out.archivedBatches > 0) {
        setDigestArchiveTone('ok');
        setDigestArchiveMsg(`已补归档 ${out.archivedBatches} 批 / ${out.archivedItems} 条精华`);
      } else if (!out.ok) {
        setDigestArchiveTone('error');
        setDigestArchiveMsg(
          `补归档失败：${out.error || 'LBM 暂不可用'}（仍有 ${out.remainingBatches} 批待归档）`,
        );
      } else {
        setDigestArchiveTone('ok');
        setDigestArchiveMsg('待归档精华已全部写入 LBM');
      }
      void syncDigests();
      setTimeout(() => setDigestArchiveMsg(''), 6000);
    } catch (err) {
      setDigestArchiveTone('error');
      setDigestArchiveMsg(`补归档失败：${(err as Error).message}`);
      setTimeout(() => setDigestArchiveMsg(''), 6000);
    } finally {
      setRetryingPendingDigests(false);
    }
  };

  const handleDeleteTurn = async (turn: ChatTurn) => {
    if (turn.digestId) {
      dismissedDigestIdsRef.current.add(turn.digestId);
      void api.deleteDigest(turn.digestId).catch(() => {});
    }
    setTurns((prev) => prev.filter((x) => x.id !== turn.id));
  };


  // ── Image Attachments ───────────────────────────────────────────────────
  const appendAttachedImages = async (files: FileList | File[]) => {
    const all = Array.from(files);
    if (all.length === 0) return;
    const list = all.filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) {
      flashImageHint('仅支持图片格式（PNG / JPG / WebP），已跳过非图片文件');
      return;
    }
    const skippedNonImage = all.length - list.length;
    setImageHint('');
    const added: AttachedImage[] = [];
    for (const f of list.slice(0, 4)) {
      try {
        added.push(await fileToAttachedImage(f));
      } catch (err) {
        flashImageHint(`图片读取失败：${(err as Error).message}`);
      }
    }
    if (added.length > 0) {
      let overflowed = list.length > 4;
      setAttachedImages((prev) => {
        if (prev.length + added.length > 4) overflowed = true;
        return [...prev, ...added].slice(0, 4);
      });
      if (overflowed) {
        flashImageHint('单次提问最多附带 4 张图片，超出部分已自动忽略');
      } else if (skippedNonImage > 0) {
        flashImageHint(`已跳过 ${skippedNonImage} 个非图片文件（仅支持图片识图）`);
      }
    }
  };

  const appendClipboardImages = (imgs: AttachedImage[]) => {
    if (imgs.length === 0) return;
    setImageHint('');
    let overflowed = false;
    setAttachedImages((prev) => {
      if (prev.length + imgs.length > 4) overflowed = true;
      return [...prev, ...imgs].slice(0, 4);
    });
    if (overflowed) {
      flashImageHint('单次提问最多附带 4 张图片，超出部分已自动忽略');
    }
  };

  const removeAttachedImage = (id: string) => {
    setAttachedImages((prev) => prev.filter((x) => x.id !== id));
  };

  const handleStopAsk = () => {
    askAbortRef.current?.abort();
  };

  // ── Submit Streaming Ask ────────────────────────────────────────────────
  const handleAsk = async () => {
    const q = askInput.trim();
    const imgs = [...attachedImages];
    const currentIntent = askIntent;
    if ((!q && imgs.length === 0) || asking) return;
    const displayQ = q || '请识别并详细解读这张图片的内容';

    setAskInput('');
    setAttachedImages([]);
    setImageHint('');
    setAsking(true);

    const turnId = `t_${Date.now()}`;
    const newTurn: ChatTurn = {
      id: turnId,
      createdAt: Date.now(),
      time: nowHHMM(),
      question: displayQ,
      answer: '',
      streaming: true,
      statusText: imgs.length > 0 ? '正在准备多模态识图…' : '正在理解你的问题…',
      images: imgs.length > 0 ? imgs.map((im) => ({ name: im.name, dataUrl: im.dataUrl })) : undefined,
      intent: currentIntent,
    };

    autoFollowRef.current = true;
    setShowJumpBottom(false);
    setTurns((prev) => [...prev, newTurn]);
    requestAnimationFrame(() => scrollChatToBottom(true));

    const patchTurn = (patch: Partial<ChatTurn>) => {
      setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, ...patch } : t)));
      if (autoFollowRef.current) {
        requestAnimationFrame(() => scrollChatToBottom(false));
      }
    };

    let accText = '';
    let structuredData: unknown = undefined;
    let reportPath: string | undefined = undefined;

    const abortController = new AbortController();
    askAbortRef.current = abortController;

    try {
      await api.askStream(
        displayQ,
        undefined,
        (ev) => {
          if (ev.type === 'status' || ev.type === 'tool_start') {
            patchTurn({ statusText: ev.message });
          } else if (ev.type === 'recall') {
            patchTurn({ recalls: ev.items });
          } else if (ev.type === 'tool_done') {
            const ext = extractStructuredData(ev.data);
            if (ext.data) structuredData = ext.data;
            if (ext.reportPath) reportPath = ext.reportPath;
            patchTurn({ structuredData, reportPath, statusText: '已获取实时数据，正在整理…' });
          } else if (ev.type === 'delta') {
            accText += ev.text;
            patchTurn({ answer: accText, streaming: true, statusText: '流式输出中…' });
          } else if (ev.type === 'done') {
            const r = ev.response;
            const ext = extractStructuredData(r.result.data);
            if (ext.data) structuredData = ext.data;
            if (ext.reportPath) reportPath = ext.reportPath;
            accText = r.result.answer || accText;
            patchTurn({
              answer: accText,
              shortSummary: makeOneLineSummary(accText, displayQ),
              streaming: false,
              statusText: undefined,
              structuredData,
              reportPath,
              response: r,
            });
          } else if (ev.type === 'error') {
            patchTurn({
              answer: `请求失败：${ev.message}`,
              streaming: false,
              statusText: undefined,
            });
          }
        },
        {
          images: imgs.length > 0 ? imgs.map((im) => im.dataUrl) : undefined,
          imageName: imgs[0]?.name,
          intent: currentIntent,
          signal: abortController.signal,
        },
      );
    } catch (err) {
      const isAbort =
        abortController.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err as Error)?.name === 'AbortError';
      patchTurn({
        answer: isAbort
          ? accText
            ? `${accText}\n\n*(已手动停止生成)*`
            : '已停止本次提问。'
          : `请求失败：${(err as Error).message}`,
        shortSummary: makeOneLineSummary(accText || displayQ, displayQ),
        streaming: false,
        statusText: undefined,
      });
    } finally {
      if (askAbortRef.current === abortController) {
        askAbortRef.current = null;
      }
      setAsking(false);
      setTimeout(() => {
        void api
          .getTodayDigests()
          .then((d) => {
            const latest = d.items?.[0];
            if (latest && latest.question === displayQ) {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === turnId
                    ? { ...t, digestId: latest.id, shortSummary: latest.shortSummary || t.shortSummary }
                    : t,
                ),
              );
            }
          })
          .catch(() => {});
        void api
          .status()
          .then((st) => setWechatCount(st.wechatCount ?? 0))
          .catch(() => {});
      }, 1100);
    }
  };

  // ── Live Card & Sticky Notes Actions ────────────────────────────────────
  const popToLiveCard = async (turn: ChatTurn) => {
    const ext = turn.response ? extractStructuredData(turn.response.result.data) : {};
    const payload: LiveCardPayload = {
      id: `card_${Date.now()}`,
      question: turn.question,
      answer: turn.response?.result.answer ?? turn.answer ?? '',
      streaming: false,
      structuredData: turn.structuredData ?? ext.data,
      reportPath: turn.reportPath ?? ext.reportPath,
      route: turn.response?.route ?? 'kernel',
      confidence: turn.response?.result.confidence ?? 0.9,
      elapsedMs: turn.response?.result.elapsedMs,
      evidence: turn.response?.result.evidence ?? [],
      createdAt: Date.now(),
    };
    await tauriInvoke('show_live_card', { payload });
  };

  const turnToNote = async (title: string, content: string) => {
    const { note } = await api.createNote({ title: title.slice(0, 18), content, visible: true });
    setNotes((prev) => [note, ...prev]);
    await tauriInvoke('open_note_window', { note });
  };

  const createDesktopNote = async () => {
    const { note } = await api.createNote({ title: '新便签', content: '', visible: true });
    setNotes((prev) => [note, ...prev]);
    await tauriInvoke('open_note_window', { note });
  };

  const quickAddHomeNote = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const { note } = await api.createNote({
      title: clean.slice(0, 16),
      content: clean,
      visible: true,
    });
    setNotes((prev) => [note, ...prev]);
    await tauriInvoke('open_note_window', { note });
  };

  const handleRunScheduleFromHome = async (id: string) => {
    if (runningScheduleId) return;
    setRunningScheduleId(id);
    try {
      const res = await api.runScheduleNow(id);
      if (res.items) setScheduleRuns(res.items);
    } finally {
      setRunningScheduleId(null);
    }
  };

  const toggleNoteVisible = async (n: StickyNote) => {
    const next = !n.visible;
    const { note: updated } = await api.updateNote(n.id, { visible: next });
    setNotes((prev) => prev.map((x) => (x.id === n.id ? updated : x)));
    if (next) {
      await tauriInvoke('open_note_window', { note: updated });
    } else {
      await tauriInvoke('close_note_window', { id: n.id });
    }
  };

  const deleteNote = async (id: string) => {
    await api.deleteNote(id);
    setNotes((prev) => prev.filter((x) => x.id !== id));
    await tauriInvoke('close_note_window', { id });
  };

  const activeSchedulesCount = schedules.filter((s) => s.enabled).length;
  const connectedMcpCount = mcpServers.filter((m) => m.connected).length;
  const wechatReportCount = vaultStatus?.reports?.length ?? status?.wechatReportCount ?? 0;

  return (
    <div className="w-full h-full warm-desk-bg text-[var(--ink)] flex flex-col overflow-hidden">
      {/* Juice-1 Direction 1 — 「晨光暖伴」 Native Desktop Shell */}
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
        <TopNavBar
          activeScene={scene}
          onSceneChange={setScene}
          status={status}
          wechatReportCount={wechatReportCount}
          notesCount={notes.length}
          tripsCount={tripsCount}
          activeSchedulesCount={activeSchedulesCount}
          connectedMcpCount={connectedMcpCount}
          onCreateNote={createDesktopNote}
          onOpenSettings={openSettings}
        />

        <main className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
          {scene === 'ask' && (
            <div
              ref={askRowRef}
              className="ask-desk flex-1 min-h-0 min-w-0 flex overflow-hidden relative"
            >
              {/* Left: Warm Companion Stage */}
              <div
                className={`flex-1 min-h-0 min-w-0 rounded-[var(--r-panel)] bg-white shadow-[var(--sh-1)] flex flex-col relative overflow-hidden transition-shadow ${
                  dragOverAsk ? 'ring-2 ring-[var(--accent)]/50' : ''
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!dragOverAsk) setDragOverAsk(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setDragOverAsk(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverAsk(false);
                  if (e.dataTransfer?.files?.length) {
                    void appendAttachedImages(e.dataTransfer.files);
                  }
                }}
              >
                <ConversationStream
                  turns={turns}
                  collapsedIds={collapsedIds}
                  showJumpBottom={showJumpBottom}
                  digestArchiveMsg={digestArchiveMsg}
                  digestArchiveTone={digestArchiveTone}
                  pendingDigestArchives={pendingDigestArchives}
                  retryingPendingDigests={retryingPendingDigests}
                  status={status}
                  wechatCount={wechatCount}
                  notesCount={notes.length}
                  tripsCount={tripsCount}
                  activeSchedulesCount={activeSchedulesCount}
                  chatScrollRef={chatScrollRef}
                  onChatScroll={handleChatScroll}
                  onJumpBottom={() => {
                    autoFollowRef.current = true;
                    setShowJumpBottom(false);
                    scrollChatToBottom(true);
                  }}
                  onToggleCollapse={toggleTurnCollapsed}
                  onCollapseAll={collapseAllTurns}
                  onExpandAll={expandAllTurns}
                  onArchiveClear={handleArchiveClear}
                  onRetryPendingDigests={handleRetryPendingDigests}
                  onDeleteTurn={handleDeleteTurn}
                  onPopToLiveCard={popToLiveCard}
                  onTurnToNote={turnToNote}
                  onSelectScene={setScene}
                  onPickPrompt={(prompt, intent) => {
                    setAskInput(prompt);
                    if (intent) setAskIntent(intent);
                  }}
                  railHidden={railHidden}
                  onToggleRail={toggleRail}
                />

                <ComposerBar
                  value={askInput}
                  onChange={setAskInput}
                  intent={askIntent}
                  onIntentChange={setAskIntent}
                  asking={asking}
                  attachedImages={attachedImages}
                  imageHint={imageHint}
                  status={status}
                  onAppendImages={appendAttachedImages}
                  onAppendClipboardImages={appendClipboardImages}
                  onRemoveImage={removeAttachedImage}
                  onOpenSettings={openSettings}
                  onSwitchModel={async (baseURL, model) => {
                    const res = await api.switchActiveModel(baseURL, model);
                    if (res.ok && res.status) setStatus(res.status);
                  }}
                  onOpenWechat={() => setScene('articles')}
                  onCreateNote={createDesktopNote}
                  onSubmit={handleAsk}
                  onStop={handleStopAsk}
                />
              </div>

              {/* Right: Live Personal Desk Rail (WeChat + Tilted Todos + Schedule Runs + Travel) */}
              {!isNarrow && !railCollapsed && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="拖动调整右侧案头宽度（双击恢复默认）"
                    onPointerDown={startRailDrag}
                    onPointerMove={moveRailDrag}
                    onPointerUp={endRailDrag}
                    onPointerCancel={endRailDrag}
                    onDoubleClick={() => setRailWidth(RAIL_DEFAULT)}
                    className="group relative w-4 shrink-0 cursor-col-resize flex items-center justify-center"
                  >
                    <span
                      className={`w-1 h-9 rounded-full transition-colors ${
                        railDragging
                          ? 'bg-[var(--accent)]'
                          : 'bg-transparent group-hover:bg-[var(--accent)]/70'
                      }`}
                    />
                    {railDragging && (
                      <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-1 rounded-[6px] bg-[var(--ink)] text-white text-[11px] font-mono tnum whitespace-nowrap z-10">
                        案头 {railWidth}px
                      </span>
                    )}
                  </div>

                  <div
                    style={{ width: railWidth }}
                    className="shrink-0 min-h-0 flex flex-col"
                  >
                    <HomeDeskRail
                      vault={vaultStatus}
                      notes={notes}
                      schedules={schedules}
                      scheduleRuns={scheduleRuns}
                      trips={tripsList}
                      selectedTripId={travelPosition.current?.id}
                      runningScheduleId={runningScheduleId}
                      compact={railWidth < 400}
                      onQuickAddNote={quickAddHomeNote}
                      onToggleNote={toggleNoteVisible}
                      onRunSchedule={handleRunScheduleFromHome}
                      onSelectScene={setScene}
                      onOpenSettings={openSettings}
                      onPickPrompt={(prompt) => {
                        setAskInput(prompt);
                      }}
                    />
                  </div>
                </>
              )}

              {/* Narrow windows: rail turns into a right-hand drawer */}
              {isNarrow && railDrawerOpen && (
                <div className="fixed inset-0 z-40 flex justify-end">
                  <div
                    className="flex-1 bg-[#2b2620]/25"
                    onClick={() => setRailDrawerOpen(false)}
                  />
                  <div className="w-[min(424px,88vw)] h-full p-4 bg-[var(--bg-page)] shadow-[var(--sh-2)] flex flex-col gap-3">
                    <div className="flex items-center justify-between shrink-0">
                      <span className="text-[13px] font-semibold text-[var(--ink)]">案头</span>
                      <button
                        type="button"
                        onClick={() => setRailDrawerOpen(false)}
                        className="h-[28px] px-2.5 rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] text-[12px] text-[var(--ink-2)] hover:text-[var(--accent-ink)] cursor-pointer transition-colors"
                      >
                        收起
                      </button>
                    </div>
                    <HomeDeskRail
                      vault={vaultStatus}
                      notes={notes}
                      schedules={schedules}
                      scheduleRuns={scheduleRuns}
                      trips={tripsList}
                      selectedTripId={travelPosition.current?.id}
                      runningScheduleId={runningScheduleId}
                      onQuickAddNote={quickAddHomeNote}
                      onToggleNote={toggleNoteVisible}
                      onRunSchedule={handleRunScheduleFromHome}
                      onSelectScene={(s) => {
                        setRailDrawerOpen(false);
                        setScene(s);
                      }}
                      onOpenSettings={openSettings}
                      onPickPrompt={(prompt) => {
                        setRailDrawerOpen(false);
                        setAskInput(prompt);
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {(scene === 'wechat' || scene === 'articles') && <WechatPanel subTab={scene === 'articles' ? 'oa' : 'vault'} onCountChange={setWechatCount} />}

          {scene === 'files' && (
            <FilesPanel
              notes={notes}
              lbmSummary={status?.lbm.summary}
              onCreateNote={createDesktopNote}
              onToggleNoteVisible={toggleNoteVisible}
              onDeleteNote={deleteNote}
            />
          )}

          {scene === 'travel' && <TravelPanel position={travelPosition} onCountChange={setTripsCount} onSettings={()=>openSettings('mcp')} />}
        </main>

        <SettingsDrawer
          open={settingsOpen}
          activeTab={settingsTab}
          onTabChange={setSettingsTab}
          onClose={() => setSettingsOpen(false)}
          onDataChanged={refreshAll}
        />
      </div>
    </div>
  );
}
