import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, GripHorizontal, Pin, PinOff, Plus, Trash2, X } from 'lucide-react';
import { WindowResizeHandles } from '../components/WindowResizeHandles';
import { api, isTauri, tauriInvoke, type StickyNote } from '../lib/api';

interface StickyNoteViewProps {
  noteId: string;
}

const COLOR_STYLES: Record<
  StickyNote['color'],
  { bg: string; border: string; headerBorder: string; accent: string }
> = {
  cream: {
    bg: 'rgba(255, 252, 240, 0.98)',
    border: 'rgba(226, 198, 128, 0.72)',
    headerBorder: 'rgba(232, 214, 166, 0.75)',
    accent: '#8a5d14',
  },
  white: {
    bg: 'rgba(255, 255, 255, 0.98)',
    border: 'rgba(218, 224, 232, 0.95)',
    headerBorder: 'rgba(241, 245, 249, 1)',
    accent: '#374151',
  },
  sage: {
    bg: 'rgba(243, 250, 245, 0.98)',
    border: 'rgba(167, 216, 184, 0.72)',
    headerBorder: 'rgba(200, 232, 210, 0.75)',
    accent: '#1e6b47',
  },
};

export function StickyNoteView({ noteId }: StickyNoteViewProps) {
  const [note, setNote] = useState<StickyNote | null>(null);
  const [title, setTitle] = useState('便签');
  const [content, setContent] = useState('');
  const [savedState, setSavedState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef({ title: '便签', content: '', dirty: false });

  const flushPendingSave = useCallback(
    async (opts?: { keepalive?: boolean; syncLbm?: boolean; extraPatch?: Partial<StickyNote> }) => {
      if (!noteId) return;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const draft = draftRef.current;
      if (!draft.dirty && !opts?.extraPatch) return;
      try {
        const { note: updated } = await api.updateNote(
          noteId,
          {
            title: draft.title,
            content: draft.content,
            syncLbm: opts?.syncLbm ?? true,
            ...(opts?.extraPatch ?? {}),
          },
          { keepalive: opts?.keepalive },
        );
        draft.dirty = false;
        setNote(updated);
        setSavedState('saved');
        if (idleTimer.current) clearTimeout(idleTimer.current);
        idleTimer.current = setTimeout(() => setSavedState('idle'), 1400);
      } catch {
        setSavedState('idle');
        if (opts?.extraPatch) {
          api.updateNote(noteId, opts.extraPatch, { keepalive: opts?.keepalive }).catch(() => {});
        }
      }
    },
    [noteId],
  );

  useEffect(() => {
    if (!noteId) return;
    api
      .getNote(noteId)
      .then(({ note: n }) => {
        setNote(n);
        setTitle(n.title);
        setContent(n.content);
        draftRef.current = { title: n.title, content: n.content, dirty: false };
      })
      .catch(() => {
        /* ignore if offline */
      });

    if (!isTauri()) return;
    let geomTimer: ReturnType<typeof setTimeout> | null = null;
    let unlistenMove: (() => void) | undefined;
    let unlistenResize: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;

    import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const saveGeom = () => {
        if (geomTimer) clearTimeout(geomTimer);
        geomTimer = setTimeout(async () => {
          try {
            const factor = await win.scaleFactor();
            const pos = await win.outerPosition();
            const size = await win.innerSize();
            await api.updateNote(noteId, {
              x: Math.round(pos.x / factor),
              y: Math.round(pos.y / factor),
              width: Math.round(size.width / factor),
              height: Math.round(size.height / factor),
            });
          } catch {
            /* ignore */
          }
        }, 500);
      };
      unlistenMove = await win.onMoved(saveGeom);
      unlistenResize = await win.onResized(saveGeom);
      unlistenClose = await win.onCloseRequested((event) => {
        event.preventDefault();
        void (async () => {
          try {
            await flushPendingSave({ keepalive: true, syncLbm: true });
          } finally {
            await tauriInvoke('close_note_window', { id: noteId });
          }
        })();
      });
    });

    return () => {
      if (geomTimer) clearTimeout(geomTimer);
      unlistenMove?.();
      unlistenResize?.();
      unlistenClose?.();
    };
  }, [flushPendingSave, noteId]);

  useEffect(() => {
    if (!noteId) return;
    const flushOnUnload = () => {
      void flushPendingSave({ keepalive: true, syncLbm: true });
    };
    const onBeforeUnload = () => {
      flushOnUnload();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushOnUnload();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', flushOnUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', flushOnUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushPendingSave, noteId]);

  useEffect(() => {
    return () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, []);

  const scheduleSave = (nextTitle: string, nextContent: string, syncLbm = true) => {
    draftRef.current = { title: nextTitle, content: nextContent, dirty: true };
    setSavedState('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      void flushPendingSave({ syncLbm });
    }, 550);
  };

  const togglePin = async () => {
    const next = !(note?.alwaysOnTop ?? false);
    await tauriInvoke('set_note_always_on_top', { id: noteId, alwaysOnTop: next });
    try {
      const { note: updated } = await api.updateNote(noteId, { alwaysOnTop: next });
      setNote(updated);
    } catch {
      setNote((prev) => (prev ? { ...prev, alwaysOnTop: next } : prev));
    }
  };

  const setColor = async (color: StickyNote['color']) => {
    setNote((prev) => (prev ? { ...prev, color } : prev));
    try {
      const { note: updated } = await api.updateNote(noteId, { color });
      setNote(updated);
    } catch {
      /* ignore */
    }
  };

  const handleHide = async () => {
    try {
      await flushPendingSave({ extraPatch: { visible: false }, syncLbm: true });
    } catch {
      api.updateNote(noteId, { visible: false }).catch(() => {});
    }
    await tauriInvoke('close_note_window', { id: noteId });
  };

  const handleDelete = async () => {
    api.deleteNote(noteId).catch(() => {});
    await tauriInvoke('close_note_window', { id: noteId });
  };

  const handleNewNote = async () => {
    try {
      const { note: created } = await api.createNote({ title: '新便签', content: '', visible: true });
      await tauriInvoke('open_note_window', { note: created });
    } catch {
      /* ignore */
    }
  };

  const startDrag = async () => {
    if (!isTauri()) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  };

  const palette = COLOR_STYLES[note?.color ?? 'cream'];

  return (
    <div className="relative w-full h-full p-0 bg-transparent">
      <WindowResizeHandles
        minWidth={200}
        minHeight={140}
        onResizeEnd={(b) => {
          void api.updateNote(noteId, b).catch(() => {});
        }}
      />
      <div
        className="w-full h-full rounded-[14px] flex flex-col overflow-hidden"
        style={{
          background: palette.bg,
          border: `1.5px solid ${palette.border}`,
        }}
      >
        {/* Top Bar: ONLY the dedicated grip icon starts window drag — buttons & input are 100% clickable! */}
        <div
          className="px-2.5 py-2 flex items-center justify-between gap-1.5 select-none"
          style={{ borderBottom: `1px solid ${palette.headerBorder}` }}
        >
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              void startDrag();
            }}
            className="w-5 h-5 rounded hover:bg-black/8 flex items-center justify-center text-neutral-400 cursor-grab active:cursor-grabbing shrink-0"
            title="按住拖动便签位置"
          >
            <GripHorizontal className="w-3.5 h-3.5" />
          </button>

          <input
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              scheduleSave(e.target.value, content, false);
            }}
            placeholder="便签标题"
            className="bg-transparent text-[12px] font-bold outline-none min-w-0 flex-1"
            style={{ color: palette.accent }}
          />

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void setColor('cream')}
              className="w-3 h-3 rounded-full bg-[#fef3c7] border border-[#d4b05d] cursor-pointer hover:scale-110 transition-transform"
              title="奶油暖纸"
            />
            <button
              type="button"
              onClick={() => void setColor('white')}
              className="w-3 h-3 rounded-full bg-white border border-gray-300 cursor-pointer hover:scale-110 transition-transform"
              title="纯净白纸"
            />
            <button
              type="button"
              onClick={() => void setColor('sage')}
              className="w-3 h-3 rounded-full bg-[#dcfce7] border border-[#86c99e] cursor-pointer hover:scale-110 transition-transform"
              title="清浅竹绿"
            />

            <button
              type="button"
              onClick={() => void handleNewNote()}
              className="w-5 h-5 rounded hover:bg-black/8 flex items-center justify-center text-neutral-600 cursor-pointer"
              title="再贴一张新便签"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void togglePin()}
              className={`w-5 h-5 rounded flex items-center justify-center cursor-pointer ${
                note?.alwaysOnTop
                  ? 'bg-black/10 text-[#c2410c]'
                  : 'hover:bg-black/8 text-neutral-500'
              }`}
              title={note?.alwaysOnTop ? '取消置顶' : '置顶在所有窗口之上'}
            >
              {note?.alwaysOnTop ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="w-5 h-5 rounded hover:bg-red-500/12 flex items-center justify-center text-neutral-500 hover:text-red-600 cursor-pointer"
              title="删除便签"
            >
              <Trash2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleHide()}
              className="w-5 h-5 rounded hover:bg-black/8 flex items-center justify-center text-neutral-500 hover:text-neutral-900 cursor-pointer"
              title="关闭便签（保留在工作台）"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Freeform Editable Body */}
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            scheduleSave(title, e.target.value, true);
          }}
          placeholder="随手写点什么…（按住左上角 ⋯ 拖动，四边可自由调整大小）"
          className="flex-1 w-full resize-none bg-transparent px-3 py-2.5 text-[12.5px] leading-relaxed text-[#262626] placeholder:text-neutral-400 outline-none select-text"
        />

        {/* Minimal Footer — also acts as drag handle on the left */}
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            void startDrag();
          }}
          className="px-3 py-1 flex items-center justify-between text-[9.5px] text-neutral-400 select-none cursor-grab active:cursor-grabbing"
        >
          <span className="flex items-center gap-1">
            {savedState === 'saved' ? (
              <>
                <Check className="w-3 h-3 text-emerald-600" />
                <span className="text-emerald-700">已同步 LBM</span>
              </>
            ) : savedState === 'saving' ? (
              '保存中…'
            ) : (
              '常驻便签 · 自动同步 LBM'
            )}
          </span>
          <span>四边可调大小 ◢</span>
        </div>
      </div>
    </div>
  );
}
