import { useCallback, useEffect, useRef, useState } from 'react';
import { FilesPanel } from '../components/FilesPanel';
import { TravelPanel } from '../components/TravelPanel';
import { WechatPanel } from '../components/WechatPanel';
import { ComposerBar } from '../components/workbench/ComposerBar';
import { ConversationStream } from '../components/workbench/ConversationStream';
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
  type StatusResponse,
  type StickyNote,
} from '../lib/api';
import { fileToAttachedImage, type AttachedImage } from '../lib/image';

export function WorkbenchView() {
  const [scene, setScene] = useState<Scene>('ask');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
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

  const openSettings = useCallback((tab: SettingsTab = 'models') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [st, nts, sch, dig] = await Promise.all([
        api.status(),
        api.listNotes(),
        api.getSchedules(),
        api.getTodayDigests(),
      ]);
      setStatus(st);
      setMcpServers(st.mcpServers ?? []);
      setNotes(nts.notes ?? []);
      setSchedules(sch.items ?? []);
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
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) return;
    setImageHint('');
    const added: AttachedImage[] = [];
    for (const f of list.slice(0, 4)) {
      try {
        added.push(await fileToAttachedImage(f));
      } catch (err) {
        setImageHint(`图片读取失败：${(err as Error).message}`);
      }
    }
    if (added.length > 0) {
      setAttachedImages((prev) => [...prev, ...added].slice(0, 4));
    }
  };

  const appendClipboardImages = (imgs: AttachedImage[]) => {
    if (imgs.length === 0) return;
    setImageHint('');
    setAttachedImages((prev) => [...prev, ...imgs].slice(0, 4));
  };

  const removeAttachedImage = (id: string) => {
    setAttachedImages((prev) => prev.filter((x) => x.id !== id));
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
        },
      );
    } catch (err) {
      patchTurn({
        answer: `请求失败：${(err as Error).message}`,
        streaming: false,
        statusText: undefined,
      });
    } finally {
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
    <div className="w-full h-full bg-[#f2f3f6] text-[#161922] p-2.5 flex flex-col overflow-hidden">
      {/* Elevated Main Work Canvas (#ffffff) */}
      <div className="relative flex-1 min-h-0 min-w-0 rounded-[14px] border border-[#e2e5ec] bg-white shadow-[0_1px_3px_rgba(16,20,30,0.05)] flex flex-col overflow-hidden">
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

        <main className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden bg-white">
          {scene === 'ask' && (
            <div
              className={`flex-1 min-h-0 min-w-0 flex flex-col relative transition-colors ${
                dragOverAsk ? 'bg-[#d95d39]/[0.03]' : ''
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
                onOpenWechat={() => setScene('wechat')}
                onCreateNote={createDesktopNote}
                onSubmit={handleAsk}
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
