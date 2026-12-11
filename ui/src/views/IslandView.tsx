import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CornerDownLeft,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  LayoutGrid,
  Loader2,
  NotebookPen,
  Search,
  Sparkles,
  StickyNote as StickyNoteIcon,
  X,
} from 'lucide-react';
import { GourdIcon } from '../components/GourdIcon';
import {
  api,
  extractStructuredData,
  isTauri,
  tauriInvoke,
  tauriListen,
  type LiveCardPayload,
} from '../lib/api';
import {
  extractImagesFromClipboard,
  fileToAttachedImage,
  type AttachedImage,
} from '../lib/image';

type IslandState = 'compact' | 'expanded' | 'running' | 'done';

export function IslandView() {
  const [state, setState] = useState<IslandState>('compact');
  const [query, setQuery] = useState('');
  const [clipboardText, setClipboardText] = useState('');
  const [useClipboard, setUseClipboard] = useState(false);
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [statusTip, setStatusTip] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const islandFileRef = useRef<HTMLInputElement>(null);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadClipboard = async () => {
    try {
      const clip = (await tauriInvoke<string>('read_clipboard_text')) ?? '';
      const clean = clip.trim();
      if (clean && clean.length >= 2 && clean.length <= 2000) {
        setClipboardText(clean);
      } else {
        setClipboardText('');
        setUseClipboard(false);
      }
    } catch {
      /* ignore */
    }
  };

  const openExpanded = async () => {
    if (doneTimerRef.current) clearTimeout(doneTimerRef.current);
    await tauriInvoke('set_island_mode', { mode: 'expanded' });
    setState('expanded');
    void loadClipboard();
    setTimeout(() => inputRef.current?.focus(), 60);
  };

  const collapse = async () => {
    setState('compact');
    setStatusTip('');
    await tauriInvoke('set_island_mode', { mode: 'compact' });
  };

  const hideIsland = async () => {
    setState('compact');
    setStatusTip('');
    await tauriInvoke('hide_island');
  };

  const startDrag = async () => {
    if (!isTauri()) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  };

  // Persist user's dragged island position automatically
  useEffect(() => {
    if (!isTauri()) return;
    let moveTimer: ReturnType<typeof setTimeout> | null = null;
    let unlistenMove: (() => void) | undefined;
    import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      unlistenMove = await win.onMoved(() => {
        if (moveTimer) clearTimeout(moveTimer);
        moveTimer = setTimeout(() => {
          void tauriInvoke('save_island_position');
        }, 300);
      });
    });
    return () => {
      if (moveTimer) clearTimeout(moveTimer);
      unlistenMove?.();
    };
  }, []);

  // Rust owns Alt+Q toggle & resizes first, then emits `island:state`
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    tauriListen<boolean>('island:state', (expanded) => {
      if (expanded) {
        if (doneTimerRef.current) clearTimeout(doneTimerRef.current);
        setState('expanded');
        void loadClipboard();
        setTimeout(() => inputRef.current?.focus(), 60);
      } else {
        setState('compact');
        setStatusTip('');
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && state === 'expanded') {
        void collapse();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state]);

  const showDoneBanner = async (msg: string) => {
    setState('done');
    setStatusTip(msg);
    await tauriInvoke('set_island_mode', { mode: 'status' });
    if (doneTimerRef.current) clearTimeout(doneTimerRef.current);
    doneTimerRef.current = setTimeout(() => {
      setState('compact');
      setStatusTip('');
      void tauriInvoke('set_island_mode', { mode: 'compact' });
    }, 3200);
  };

  const handleIslandPaste = async (e: React.ClipboardEvent) => {
    const imgs = await extractImagesFromClipboard(e.clipboardData);
    if (imgs.length > 0) {
      e.preventDefault();
      setAttachedImage(imgs[0]!);
    }
  };

  const handleSubmit = async (overridePrompt?: string) => {
    const img = overridePrompt ? null : attachedImage;
    const text = (overridePrompt ?? query).trim() || (img ? '请识别并详细解读这张图片的内容' : '');
    if (!text) return;

    const ctx = useClipboard && clipboardText ? clipboardText : undefined;
    setQuery('');
    setUseClipboard(false);
    setAttachedImage(null);
    setState('running');
    setStatusTip(img ? '正在多模态识图…' : '正在理解你的问题…');
    await tauriInvoke('set_island_mode', { mode: 'status' });

    const cardId = `card_${Date.now()}`;
    let accText = '';
    let structuredData: unknown = undefined;
    let reportPath: string | undefined = undefined;
    let cardShown = false;

    const pushCard = async (partial: Partial<LiveCardPayload>) => {
      const payload: LiveCardPayload = {
        id: cardId,
        question: text,
        answer: accText,
        streaming: true,
        statusText: statusTip,
        structuredData,
        reportPath,
        route: 'kernel',
        confidence: 0.9,
        evidence: [],
        createdAt: Date.now(),
        ...partial,
      };
      if (!cardShown) {
        cardShown = true;
        await tauriInvoke('show_live_card', { payload });
      } else {
        await tauriInvoke('update_live_card', { payload });
      }
    };

    // Show streaming Live Card right away so user sees live progress & tokens
    await pushCard({ statusText: '正在思考…' });

    let lastFlush = 0;
    try {
      const finalResp = await api.askStream(
        text,
        ctx,
        (ev) => {
          if (ev.type === 'status') {
            setStatusTip(ev.message);
            void pushCard({ statusText: ev.message });
          } else if (ev.type === 'tool_start') {
            setStatusTip(ev.message);
            void pushCard({ statusText: ev.message });
          } else if (ev.type === 'tool_done') {
            const ext = extractStructuredData(ev.data);
            if (ext.data) structuredData = ext.data;
            if (ext.reportPath) reportPath = ext.reportPath;
            void pushCard({ structuredData, reportPath, statusText: '已获取实时数据，正在整理…' });
          } else if (ev.type === 'delta') {
            accText += ev.text;
            const now = Date.now();
            if (now - lastFlush >= 55) {
              lastFlush = now;
              void pushCard({ answer: accText, streaming: true, statusText: '流式输出中' });
            }
          } else if (ev.type === 'done') {
            const r = ev.response;
            const ext = extractStructuredData(r.result.data);
            if (ext.data) structuredData = ext.data;
            if (ext.reportPath) reportPath = ext.reportPath;
            accText = r.result.answer || accText;
            void pushCard({
              answer: accText,
              streaming: false,
              statusText: undefined,
              structuredData,
              reportPath,
              route: r.route,
              confidence: r.result.confidence,
              elapsedMs: r.result.elapsedMs,
              evidence: r.result.evidence ?? [],
            });
          } else if (ev.type === 'error') {
            accText = `请求失败：${ev.message}`;
            void pushCard({
              answer: accText,
              streaming: false,
              route: 'fallback',
              confidence: 0,
              evidence: [{ grade: 'none', label: '请求异常' }],
            });
          }
        },
        img ? { images: [img.dataUrl], imageName: img.name, source: 'island' as const } : { source: 'island' as const },
      );

      const brief = finalResp?.result.answer
        ? finalResp.result.answer.replace(/\s+/g, ' ').slice(0, 18)
        : text.slice(0, 14);
      await showDoneBanner(`已完成 · ${brief}`);
    } catch (err) {
      accText = `请求失败：${(err as Error).message}\n\n请打开「工作台 → 设置 → AI 模型」检查模型配置。`;
      await pushCard({
        answer: accText,
        streaming: false,
        route: 'fallback',
        confidence: 0,
        evidence: [{ grade: 'none', label: '本地请求异常' }],
      });
      await showDoneBanner('执行异常，请检查模型配置');
    }
  };

  const quickCreateNote = async () => {
    const content = (query.trim() || clipboardText.trim() || '').trim();
    const title = content ? content.slice(0, 14) : '随手便签';
    setQuery('');
    await collapse();
    try {
      const { note } = await api.createNote({ title, content, visible: true });
      await tauriInvoke('open_note_window', { note });
      await showDoneBanner('已贴到桌面便签');
    } catch {
      /* ignore */
    }
  };

  const quickSaveLbm = async () => {
    const text = (query.trim() || clipboardText.trim()).trim();
    if (!text) return;
    setQuery('');
    await collapse();
    setState('running');
    setStatusTip('正在写入 LBM 记忆…');
    await tauriInvoke('set_island_mode', { mode: 'status' });
    try {
      await api.lbmIngest(text);
      await showDoneBanner('已存入 LBM 外挂记忆');
    } catch {
      await showDoneBanner('LBM 写入失败');
    }
  };

  const openWorkbench = async () => {
    await collapse();
    await tauriInvoke('open_workbench');
  };

  // ── COMPACT / RUNNING / DONE PILL (100% WYSIWYG flush, zero outer padding/frame) ──
  if (state !== 'expanded') {
    const isStatusWide = state === 'running' || state === 'done';
    return (
      <div className="w-full h-full flex items-center justify-center p-0.5 select-none bg-transparent overflow-hidden">
        <div
          className="w-full h-full px-2.5 rounded-full bg-[#181c26] text-[#f8f9fb] border border-white/15 flex items-center justify-between gap-2 min-w-0 overflow-hidden transition-all"
        >
          {/* Left drag grip (movable island!) */}
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              void startDrag();
            }}
            className="w-4 h-6 flex items-center justify-center text-white/40 hover:text-white/80 cursor-grab active:cursor-grabbing shrink-0"
            title="按住拖动灵动岛到任意位置"
          >
            <GripVertical className="w-3.5 h-3.5" />
          </button>

          {/* Clickable center area: icon + live status text */}
          <div
            onClick={() => state !== 'running' && void openExpanded()}
            className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer overflow-hidden"
          >
            {state === 'running' ? (
              <Loader2 className="w-4 h-4 text-[#d95d39] animate-spin shrink-0" />
            ) : state === 'done' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <GourdIcon className="w-4 h-4 shrink-0" />
            )}
            <span
              className={`text-[12px] font-medium tracking-tight truncate ${
                state === 'done' ? 'text-emerald-200' : 'text-white/95'
              }`}
            >
              {statusTip || '小葫芦'}
            </span>
          </div>

          {/* Right compact controls */}
          <div className="flex items-center gap-1 shrink-0">
            {!isStatusWide && (
              <span
                onClick={() => void openExpanded()}
                className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-white/10 text-white/75 cursor-pointer hover:bg-white/16"
              >
                Alt+Q
              </span>
            )}
            <button
              type="button"
              title="打开工作台"
              onClick={() => void openWorkbench()}
              className="w-6 h-6 rounded-full hover:bg-white/14 flex items-center justify-center text-white/75 hover:text-white transition-colors cursor-pointer"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            {!isStatusWide && (
              <button
                type="button"
                title="收起灵动岛（随时按 Alt+Q 重新唤出）"
                onClick={() => void hideIsland()}
                className="w-6 h-6 rounded-full hover:bg-white/14 flex items-center justify-center text-white/55 hover:text-white transition-colors cursor-pointer"
              >
                <EyeOff className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── EXPANDED ASK CAPSULE (100% WYSIWYG flush, zero outer padding/frame) ──
  return (
    <div className="w-full h-full p-0.5 select-none bg-transparent overflow-hidden">
      <div className="w-full h-full rounded-[18px] bg-[#181c26] text-[#f8f9fb] border border-white/15 p-3.5 flex flex-col justify-between gap-2 overflow-hidden">
        <div className="flex items-center justify-between gap-2 text-[11.5px] min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                void startDrag();
              }}
              className="w-4 h-5 flex items-center justify-center text-white/40 hover:text-white/80 cursor-grab active:cursor-grabbing shrink-0"
              title="拖动移动位置"
            >
              <GripVertical className="w-3.5 h-3.5" />
            </button>
            <GourdIcon className="w-4 h-4 shrink-0" />
            <span className="font-semibold text-white/95 shrink-0">葫芦提问舱</span>
            {attachedImage && (
              <span className="px-2 py-0.5 rounded-full bg-[#d95d39]/90 text-white text-[10px] font-medium flex items-center gap-1 min-w-0 max-w-[170px]">
                <ImageIcon className="w-3 h-3 shrink-0" />
                <span className="truncate">{attachedImage.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachedImage(null)}
                  className="hover:opacity-75 cursor-pointer shrink-0"
                  title="移除图片"
                >
                  ×
                </button>
              </span>
            )}
            {!attachedImage && clipboardText && (
              <button
                type="button"
                onClick={() => setUseClipboard((v) => !v)}
                className={`px-2 py-0.5 rounded-full text-[10px] transition-colors cursor-pointer truncate min-w-0 max-w-[190px] ${
                  useClipboard
                    ? 'bg-[#d95d39] text-white font-medium'
                    : 'bg-white/10 text-white/75 hover:bg-white/16'
                }`}
                title={clipboardText}
              >
                {useClipboard ? '已附带剪贴板' : `剪贴板：${clipboardText}`}
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void openWorkbench()}
              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/16 text-white/85 hover:text-white text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
            >
              <LayoutGrid className="w-3 h-3" />
              工作台
            </button>
            <button
              type="button"
              onClick={() => void collapse()}
              className="w-6 h-6 rounded-lg hover:bg-white/14 flex items-center justify-center text-white/65 hover:text-white cursor-pointer"
              title="收回 (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          className="flex items-center gap-2 rounded-xl bg-white/[0.07] border border-white/14 focus-within:border-[#d95d39] px-2.5 py-2 transition-colors min-w-0 shrink-0"
        >
          <input
            ref={islandFileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                void fileToAttachedImage(f).then(setAttachedImage).catch(() => {});
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={() => islandFileRef.current?.click()}
            className={`h-7 px-2 rounded-lg text-[11px] flex items-center gap-1 cursor-pointer transition-colors shrink-0 ${
              attachedImage
                ? 'bg-[#d95d39]/30 text-[#ffd5c6]'
                : 'bg-white/10 hover:bg-white/16 text-white/80'
            }`}
            title="上传图片识图，或在输入框直接按 Ctrl+V 粘贴截图"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            识图
          </button>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPaste={(e) => void handleIslandPaste(e)}
            placeholder={
              attachedImage
                ? '补充想问这张图的问题（留空直接按 Enter 解读）…'
                : '问任何事，或直接 Ctrl+V 粘贴截图识图…'
            }
            className="flex-1 min-w-0 bg-transparent text-[13.5px] text-white placeholder:text-white/40 outline-none"
            autoFocus
          />
          <button
            type="submit"
            className="h-7 px-3 rounded-lg bg-[#d95d39] hover:bg-[#c54e2b] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors shrink-0"
          >
            发送
            <CornerDownLeft className="w-3 h-3" />
          </button>
        </form>

        <div className="flex items-center justify-between gap-2 text-[11px] pt-0.5 min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 overflow-hidden whitespace-nowrap">
            <button
              type="button"
              onClick={() => void quickCreateNote()}
              className="px-2.5 py-1 rounded-lg bg-[#d95d39]/20 hover:bg-[#d95d39]/30 text-[#ffc4b0] flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <StickyNoteIcon className="w-3 h-3" />
              贴成桌面便签
            </button>
            <button
              type="button"
              onClick={() => void quickSaveLbm()}
              className="px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/14 text-white/85 flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <NotebookPen className="w-3 h-3" />
              速存 LBM
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit('今天有什么新闻热榜')}
              className="px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/14 text-white/85 flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <Search className="w-3 h-3" />
              今日热榜
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit('杭州今天天气怎么样')}
              className="px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/14 text-white/85 flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <Sparkles className="w-3 h-3" />
              查天气
            </button>
          </div>
          <span className="text-[10px] text-white/40 font-mono shrink-0">Esc 收回</span>
        </div>
      </div>
    </div>
  );
}
