import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { BarChart3, Check, Copy, GripHorizontal, Pin, PinOff, StickyNote, X } from 'lucide-react';
import { GourdIcon } from '../components/GourdIcon';
import { RichResultView } from '../components/RichResultView';
import { WindowResizeHandles } from '../components/WindowResizeHandles';
import { api, dedupeEvidence, isTauri, tauriInvoke, tauriListen, type LiveCardPayload } from '../lib/api';

const LIFETIME_MS = 60_000;
const TICK_MS = 100;

export function LiveCardView() {
  const [card, setCard] = useState<LiveCardPayload | null>(null);
  const [remainingMs, setRemainingMs] = useState(LIFETIME_MS);
  const [hovered, setHovered] = useState(false);
  const [awake, setAwake] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [fadingOut, setFadingOut] = useState(false);
  const [copied, setCopied] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);

  const stateRef = useRef({
    hovered: false,
    awake: false,
    pinned: false,
    fadingOut: false,
    streaming: false,
  });
  stateRef.current = {
    hovered,
    awake,
    pinned,
    fadingOut,
    streaming: !!card?.streaming,
  };

  const initPayload = (payload: LiveCardPayload) => {
    setCard(payload);
    setRemainingMs(LIFETIME_MS);
    setAwake(false);
    setPinned(false);
    setFadingOut(false);
    setCopied(false);
    setNoteSaved(false);
  };

  const mergeUpdate = (payload: LiveCardPayload) => {
    setCard((prev) => {
      if (!prev || prev.id !== payload.id) {
        setRemainingMs(LIFETIME_MS);
        setFadingOut(false);
        return payload;
      }
      // Reset 60s countdown cleanly at the exact moment streaming finishes
      if (prev.streaming && !payload.streaming) {
        setRemainingMs(LIFETIME_MS);
      }
      return { ...prev, ...payload };
    });
  };

  useEffect(() => {
    tauriInvoke<LiveCardPayload | null>('get_latest_live_card').then((p) => {
      if (p) initPayload(p);
    });

    let un1: (() => void) | undefined;
    let un2: (() => void) | undefined;
    tauriListen<LiveCardPayload>('card:show', initPayload).then((fn) => {
      un1 = fn;
    });
    tauriListen<LiveCardPayload>('card:update', mergeUpdate).then((fn) => {
      un2 = fn;
    });
    return () => {
      un1?.();
      un2?.();
    };
  }, []);

  // 60-second smart auto-fade engine (waits until streaming finishes):
  useEffect(() => {
    if (!card) return;
    const timer = setInterval(() => {
      const s = stateRef.current;
      if (s.streaming || s.hovered || s.awake || s.pinned || s.fadingOut) return;

      setRemainingMs((prev) => {
        const next = prev - TICK_MS;
        if (next <= 0) {
          setFadingOut(true);
          setTimeout(() => {
            void tauriInvoke('hide_live_card');
          }, 520);
          return 0;
        }
        return next;
      });
    }, TICK_MS);

    return () => clearInterval(timer);
  }, [card?.id]);

  const handleClose = async () => {
    setFadingOut(true);
    setTimeout(() => {
      void tauriInvoke('hide_live_card');
    }, 200);
  };

  const handlePin = async () => {
    const next = !pinned;
    setPinned(next);
    if (next) setAwake(true);
    await tauriInvoke('set_live_card_pinned', { pinned: next });
  };

  const handleCopy = async () => {
    if (!card) return;
    await navigator.clipboard.writeText(card.answer);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleConvertToNote = async () => {
    if (!card) return;
    const { note } = await api.createNote({
      title: card.question.slice(0, 18) || '活卡片摘录',
      content: card.answer,
      visible: true,
    });
    await tauriInvoke('open_note_window', { note });
    setNoteSaved(true);
    setTimeout(() => setNoteSaved(false), 2000);
  };

  const handleOpenReport = async () => {
    if (!card?.reportPath) return;
    await api.openExternal(card.reportPath);
  };

  if (!card) {
    return <div className="w-full h-full bg-transparent" />;
  }

  const pct = Math.max(0, Math.min(100, (remainingMs / LIFETIME_MS) * 100));
  const secLeft = Math.ceil(remainingMs / 1000);

  const statusLabel = card.streaming
    ? card.statusText || '流式输出中…'
    : pinned
      ? '已钉住'
      : awake
        ? '已唤醒'
        : hovered
          ? '悬停暂停'
          : `${secLeft}s 后渐隐`;

  return (
    <div className="relative w-full h-full p-0 bg-transparent">
      <WindowResizeHandles minWidth={340} minHeight={220} />
      <motion.div
        initial={{ opacity: 0, y: -8, scale: 0.98 }}
        animate={fadingOut ? { opacity: 0, y: -14, scale: 0.97 } : { opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: fadingOut ? 0.48 : 0.2, ease: [0.22, 1, 0.36, 1] }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => {
          if (!awake) setAwake(true);
        }}
        className="w-full h-full rounded-[16px] bg-white text-[#141416] border border-[#d6dae1] flex flex-col overflow-hidden"
      >
        {/* Top Header */}
        <div className="px-3.5 py-2.5 border-b border-[#f1f3f5] flex items-center justify-between gap-2 select-none">
          <div
            onMouseDown={async (e) => {
              e.preventDefault();
              if (!isTauri()) return;
              const { getCurrentWindow } = await import('@tauri-apps/api/window');
              await getCurrentWindow().startDragging();
            }}
            className="flex items-center gap-2 min-w-0 flex-1 cursor-grab active:cursor-grabbing"
          >
            <GripHorizontal className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            <GourdIcon className="w-4 h-4 shrink-0" />
            <span className="text-[11px] font-bold text-[#d95d39] shrink-0">活卡片</span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#f3f4f6] text-[#525866] font-medium tnum truncate">
              {statusLabel}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handlePin();
              }}
              className={`h-6 px-2 rounded-md text-[10.5px] font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                pinned ? 'bg-[#fff1eb] text-[#c2410c]' : 'hover:bg-[#f3f4f6] text-[#525866]'
              }`}
              title={pinned ? '取消钉住' : '钉在桌面'}
            >
              {pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
              {pinned ? '已钉' : '钉住'}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleClose();
              }}
              className="w-6 h-6 rounded-md hover:bg-[#f3f4f6] text-[#6b7280] hover:text-[#141416] flex items-center justify-center cursor-pointer"
              title="关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Question + Rich Streaming Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5 select-text">
          <div className="text-[13px] font-bold text-[#141416] leading-snug">{card.question}</div>
          <RichResultView
            answer={card.answer}
            structuredData={card.structuredData}
            streaming={card.streaming}
            statusText={card.statusText}
          />

          {!card.streaming && card.evidence.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {dedupeEvidence(card.evidence)
                .slice(0, 5)
                .map((ev, idx) =>
                  ev.ref && /^https?:\/\//i.test(ev.ref) ? (
                    <button
                      key={idx}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void api.openExternal(ev.ref!);
                      }}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-[#f7f8fa] hover:bg-[#fff5eb] border border-[#e8eaef] hover:border-[#fed7aa] text-[#525866] hover:text-[#c2410c] cursor-pointer transition-colors"
                    >
                      {ev.label}
                      {ev.count > 1 ? ` ×${ev.count}` : ''}
                    </button>
                  ) : (
                    <span
                      key={idx}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-[#f7f8fa] border border-[#e8eaef] text-[#525866]"
                    >
                      {ev.label}
                      {ev.count > 1 ? ` ×${ev.count}` : ''}
                    </span>
                  ),
                )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-3.5 py-2 border-t border-[#f1f3f5] bg-[#fafbfc] flex items-center justify-between gap-2 text-[11px] select-none">
          <span className="text-[#6b7280] text-[10px] tnum truncate">
            {card.streaming
              ? '流式输出中…'
              : `${card.elapsedMs ? `${(card.elapsedMs / 1000).toFixed(1)}s · ` : ''}已归档 LBM`}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {card.reportPath && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleOpenReport();
                }}
                className="px-2 py-1 rounded-md bg-[#eef2ff] hover:bg-[#e0e7ff] text-[#3730a3] font-medium flex items-center gap-1 cursor-pointer transition-colors"
              >
                <BarChart3 className="w-3 h-3" />
                查看详报
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleCopy();
              }}
              className="px-2 py-1 rounded-md hover:bg-[#eceef2] text-[#4b5563] flex items-center gap-1 cursor-pointer transition-colors"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              {copied ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleConvertToNote();
              }}
              className="px-2.5 py-1 rounded-md bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] font-medium flex items-center gap-1 cursor-pointer transition-colors"
            >
              <StickyNote className="w-3 h-3" />
              {noteSaved ? '已转便签' : '转便签'}
            </button>
          </div>
        </div>

        {/* Ultra-thin 60s Fade Bar */}
        <div className="h-[3px] w-full bg-[#f1f3f5]">
          <div
            className="h-full bg-[#d95d39] transition-all duration-100"
            style={{
              width: card.streaming || pinned || awake ? '100%' : `${pct}%`,
              opacity: card.streaming ? 0.55 : pinned || awake ? 0.22 : 1,
            }}
          />
        </div>
      </motion.div>
    </div>
  );
}
