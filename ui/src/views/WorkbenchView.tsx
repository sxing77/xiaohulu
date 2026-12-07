import { useCallback, useEffect, useRef, useState } from 'react';
import { FilesPanel } from '../components/FilesPanel';
import { TravelPanel } from '../components/TravelPanel';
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
  type ScheduleItem,
  type ScheduleRunRecord,
  type StatusResponse,
  type StickyNote,
  type TripPlan,
  type WechatVaultStatusResponse,
} from '../lib/api';
import { fileToAttachedImage, type AttachedImage } from '../lib/image';

export function WorkbenchView() {
  const [scene, setScene] = useState<Scene>('ask');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [scheduleRuns, setScheduleRuns] = useState<ScheduleRunRecord[]>([]);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<WechatVaultStatusResponse | null>(null);
  const [tripsList, setTripsList] = useState<TripPlan[]>([]);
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

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const hydratedDigestsRef = useRef(false);
  const askAbortRef = useRef<AbortController | null>(null);
  const imageHintTimerRef = useRef<number | null>(null);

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
      const [st, nts, sch, dig, runsRes, vaultRes, tripsRes] = await Promise.all([
        api.status(),
        api.listNotes(),
        api.getSchedules(),
        api.getTodayDigests(),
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
      setTripsCount(st.tripsCount ?? 0);

      const digItems = dig.items ?? [];
      if (!hydratedDigestsRef.current && digItems.length > 0) {
        hydratedDigestsRef.current = true;
        const chronological: ChatTurn[] = [...digItems].reverse().map((dg) => ({
          id: dg.id,
          digestId: dg.id,
          time: dg.time,
          question: dg.question,
          shortSummary: dg.shortSummary,
          answer: dg.answer,
          streaming: false,
          images: dg.hasImage ? [{ name: dg.imageName || '已识图' }] : undefined,
        }));
        setTurns((prev) => {
          const existingIds = new Set(prev.map((x) => x.id));
          const toPrepend = chronological.filter((c) => !existingIds.has(c.id));
          return [...toPrepend, ...prev];
        });
        setCollapsedIds((prev) => {
          const next = new Set(prev);
          for (const c of chronological) next.add(c.id);
          return next;
        });
      }
    } catch {
      /* backend starting */
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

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
    const out = await api.archiveClearDigests();
    setTurns([]);
    setCollapsedIds(new Set());
    setShowJumpBottom(false);
    setDigestArchiveMsg(
      out.count > 0 ? `已将 ${out.count} 条精华归档进 LBM 并清空` : '已清空当前对话',
    );
    setTimeout(() => setDigestArchiveMsg(''), 3000);
  };

  const handleDeleteTurn = async (turn: ChatTurn) => {
    if (turn.digestId) {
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

  return (
    <div className="w-full h-full warm-desk-bg text-[#302c25] flex flex-col overflow-hidden">
      {/* Juice-1 Direction 1 — 「晨光暖伴」 Native Desktop Shell */}
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
        <TopNavBar
          activeScene={scene}
          onSceneChange={setScene}
          status={status}
          wechatCount={wechatCount}
          notesCount={notes.length}
          tripsCount={tripsCount}
          activeSchedulesCount={activeSchedulesCount}
          connectedMcpCount={connectedMcpCount}
          onCreateNote={createDesktopNote}
          onOpenSettings={openSettings}
        />

        <main className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
          {scene === 'ask' && (
            <div className="flex-1 min-h-0 min-w-0 grid grid-cols-1 lg:grid-cols-[1fr_388px] xl:grid-cols-[1fr_424px] gap-4 p-4 sm:p-5 overflow-hidden">
              {/* Left: Warm Companion Stage */}
              <div
                className={`min-h-0 min-w-0 rounded-[20px] border border-[#e8e3d8] bg-gradient-to-b from-[#fff9e8]/75 to-[#fffaf6]/95 flex flex-col relative overflow-hidden transition-colors ${
                  dragOverAsk ? 'ring-2 ring-[#ff9955]/50' : ''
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
                  onDeleteTurn={handleDeleteTurn}
                  onPopToLiveCard={popToLiveCard}
                  onTurnToNote={turnToNote}
                  onSelectScene={setScene}
                  onPickPrompt={(prompt, intent) => {
                    setAskInput(prompt);
                    if (intent) setAskIntent(intent);
                  }}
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
                  onOpenWechat={() => setScene('wechat')}
                  onCreateNote={createDesktopNote}
                  onSubmit={handleAsk}
                  onStop={handleStopAsk}
                />
              </div>

              {/* Right: Live Personal Desk Rail (WeChat + Tilted Todos + Schedule Runs + Travel) */}
              <HomeDeskRail
                vault={vaultStatus}
                notes={notes}
                schedules={schedules}
                scheduleRuns={scheduleRuns}
                trips={tripsList}
                runningScheduleId={runningScheduleId}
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
          )}

          {scene === 'wechat' && <WechatPanel onCountChange={setWechatCount} />}

          {scene === 'files' && (
            <FilesPanel
              notes={notes}
              lbmSummary={status?.lbm.summary}
              onCreateNote={createDesktopNote}
              onToggleNoteVisible={toggleNoteVisible}
              onDeleteNote={deleteNote}
            />
          )}

          {scene === 'travel' && <TravelPanel onCountChange={setTripsCount} />}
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
