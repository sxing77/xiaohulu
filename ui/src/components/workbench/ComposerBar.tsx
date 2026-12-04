import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ImagePlus, Loader2, Send, X } from 'lucide-react';
import type { AskIntent, StatusResponse } from '../../lib/api';
import { extractImagesFromClipboard, type AttachedImage } from '../../lib/image';
import { INTENT_META, INTENT_ORDER, type SettingsTab } from './types';

interface PaletteCommand {
  id: string;
  token: string;
  aliases: string[];
  badgeText: string;
  kind: 'intent' | 'action';
  intent?: AskIntent;
  action?: 'vision' | 'note' | 'settings';
  desc: string;
}

const PALETTE_COMMANDS: PaletteCommand[] = [
  {
    id: 'cmd-ask',
    token: '@问',
    aliases: ['/ask', '@ask'],
    badgeText: '@问 / /ask',
    kind: 'intent',
    intent: 'free',
    desc: '切换至自由问答模式',
  },
  {
    id: 'cmd-oa',
    token: '@公众号',
    aliases: ['/wechat', '/oa', '@wechat'],
    badgeText: '@公众号 / /wechat',
    kind: 'intent',
    intent: 'oa',
    desc: '优先检索微信公众号与文章抓取',
  },
  {
    id: 'cmd-mem',
    token: '@记忆',
    aliases: ['/memory', '/mem', '@memory'],
    badgeText: '@记忆 / /memory',
    kind: 'intent',
    intent: 'mem',
    desc: '检索个人 LBM 记忆与微信聊天沉淀',
  },
  {
    id: 'cmd-trip',
    token: '@地图',
    aliases: ['/travel', '/trip', '@travel'],
    badgeText: '@地图 / /travel',
    kind: 'intent',
    intent: 'trip',
    desc: '旅行规划与高德 POI / 路线查询',
  },
  {
    id: 'cmd-files',
    token: '@整理',
    aliases: ['/files', '@files'],
    badgeText: '@整理 / /files',
    kind: 'intent',
    intent: 'files',
    desc: '本地目录浏览与安全归档整理',
  },
  {
    id: 'cmd-vision',
    token: '/识图',
    aliases: ['/vision', '/image'],
    badgeText: '/识图',
    kind: 'action',
    action: 'vision',
    desc: '选择图片走多模态识图模型',
  },
  {
    id: 'cmd-note',
    token: '/便签',
    aliases: ['/note', '/贴便签'],
    badgeText: '/便签',
    kind: 'action',
    action: 'note',
    desc: '新建一条桌面便签',
  },
  {
    id: 'cmd-settings',
    token: '/设置',
    aliases: ['/settings', '/config'],
    badgeText: '/设置',
    kind: 'action',
    action: 'settings',
    desc: '打开工作台设置抽屉',
  },
];

export interface ComposerBarProps {
  value: string;
  onChange: (val: string) => void;
  intent: AskIntent;
  onIntentChange: (intent: AskIntent) => void;
  asking: boolean;
  attachedImages: AttachedImage[];
  imageHint: string;
  status: StatusResponse | null;
  onAppendImages: (files: FileList | File[]) => Promise<void>;
  onAppendClipboardImages: (images: AttachedImage[]) => void;
  onRemoveImage: (id: string) => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenWechat: () => void;
  onCreateNote: () => void | Promise<void>;
  onSubmit: () => void | Promise<void>;
}

function matchCommandTrigger(
  text: string,
  caretPos: number,
): { triggerToken: string } | null {
  const before = text.slice(0, caretPos);
  // Open ONLY when @ or / is at index 0 or immediately after whitespace.
  // Prevents triggering on email addresses (foo@bar.com) or URLs (https://example.com/a).
  const m = before.match(/(?:^|\s)([@/][^\s]*)$/);
  if (!m) return null;
  return { triggerToken: m[1]! };
}

function filterCommands(triggerToken: string): PaletteCommand[] {
  const lower = triggerToken.toLowerCase();
  if (lower === '@') {
    return PALETTE_COMMANDS.filter((c) => c.token.startsWith('@'));
  }
  if (lower === '/') {
    return PALETTE_COMMANDS.filter(
      (c) => c.token.startsWith('/') || c.aliases.some((a) => a.startsWith('/')),
    );
  }
  return PALETTE_COMMANDS.filter(
    (c) =>
      c.token.toLowerCase().startsWith(lower) ||
      c.aliases.some((a) => a.toLowerCase().startsWith(lower)),
  );
}

export function ComposerBar({
  value,
  onChange,
  intent,
  onIntentChange,
  asking,
  attachedImages,
  imageHint,
  status,
  onAppendImages,
  onAppendClipboardImages,
  onRemoveImage,
  onOpenSettings,
  onOpenWechat,
  onCreateNote,
  onSubmit,
}: ComposerBarProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdToken, setCmdToken] = useState('');
  const [cmdIndex, setCmdIndex] = useState(0);

  const filteredCmds = useMemo(
    () => (cmdOpen ? filterCommands(cmdToken) : []),
    [cmdOpen, cmdToken],
  );

  useEffect(() => {
    if (cmdOpen && filteredCmds.length === 0) {
      setCmdOpen(false);
    } else if (cmdIndex >= filteredCmds.length) {
      setCmdIndex(0);
    }
  }, [cmdOpen, filteredCmds.length, cmdIndex]);

  const evaluateAtCaret = (nextVal: string, caret: number) => {
    const matched = matchCommandTrigger(nextVal, caret);
    if (!matched) {
      setCmdOpen(false);
      setCmdToken('');
      return;
    }
    const list = filterCommands(matched.triggerToken);
    if (list.length === 0) {
      setCmdOpen(false);
      setCmdToken('');
      return;
    }
    setCmdToken(matched.triggerToken);
    setCmdIndex(0);
    setCmdOpen(true);
  };

  const applyCommand = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const after = value.slice(caret);

    let nextValue = value;
    let nextCaret = caret;

    if (/(?:^|\s)([@/][^\s]*)$/.test(before)) {
      const cleanedBefore = before.replace(/(^|\s)([@/][^\s]*)$/, '$1');
      const cleanedAfter =
        cleanedBefore === '' || /\s$/.test(cleanedBefore)
          ? after.replace(/^\s+/, '')
          : after;
      nextValue = `${cleanedBefore}${cleanedAfter}`;
      nextCaret = cleanedBefore.length;
    }

    onChange(nextValue);
    setCmdOpen(false);
    setCmdToken('');

    if (cmd.kind === 'intent' && cmd.intent) {
      onIntentChange(cmd.intent);
    } else if (cmd.action === 'vision') {
      imageInputRef.current?.click();
    } else if (cmd.action === 'note') {
      void onCreateNote();
    } else if (cmd.action === 'settings') {
      onOpenSettings('models');
    }

    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (target) {
        target.focus();
        target.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const triggerCharButton = (ch: '@' | '/') => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const after = value.slice(caret);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const inserted = `${needsSpace ? ' ' : ''}${ch}`;
    const nextVal = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    onChange(nextVal);
    setCmdToken(ch);
    setCmdIndex(0);
    setCmdOpen(true);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (target) {
        target.focus();
        target.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const imgs = await extractImagesFromClipboard(e.clipboardData);
    if (imgs.length > 0) {
      e.preventDefault();
      onAppendClipboardImages(imgs);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (cmdOpen && filteredCmds.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCmdIndex((prev) => (prev + 1) % filteredCmds.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCmdIndex((prev) => (prev - 1 + filteredCmds.length) % filteredCmds.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        applyCommand(filteredCmds[cmdIndex] ?? filteredCmds[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setCmdOpen(false);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void onSubmit();
    }
  };

  const placeholder =
    attachedImages.length > 0
      ? '补充想问这张图片的问题（留空直接按 Enter 解读）…'
      : INTENT_META[intent].placeholder;

  return (
    <div className="shrink-0 relative px-4 pt-1.5 pb-3 z-20">
      <div className="relative max-w-[860px] mx-auto w-full rounded-[13px] bg-white border border-[#cfd4df] shadow-[0_8px_24px_rgba(16,20,30,0.09),0_1px_2px_rgba(16,20,30,0.05)] px-3 pt-2 pb-2.5">
        {/* @ / Command Palette Popover */}
        {cmdOpen && filteredCmds.length > 0 && (
          <div
            role="listbox"
            aria-label="快捷指令面板"
            className="absolute left-2.5 bottom-[calc(100%+8px)] w-[350px] max-w-[calc(100%-20px)] rounded-[11px] bg-white border border-[#cfd4df] shadow-[0_8px_24px_rgba(16,20,30,0.12)] p-1.5 z-30"
          >
            <div className="flex items-center justify-between px-2 pt-0.5 pb-1.5 text-[10.5px] text-[#838b9c] font-semibold">
              <span>显式意图与快捷命令</span>
              <span className="font-mono">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
            </div>
            <div className="space-y-0.5 max-h-[260px] overflow-y-auto">
              {filteredCmds.map((cmd, idx) => {
                const selected = idx === cmdIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyCommand(cmd);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[7px] text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#eff1f5] outline outline-1 outline-[#d95d39]/40'
                        : 'hover:bg-[#eff1f5]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] font-semibold text-[#b84523] px-1.5 py-0.5 rounded-[5px] bg-[#d95d39]/10 shrink-0 font-mono">
                        {cmd.badgeText}
                      </span>
                      <span className="text-[12px] text-[#161922] truncate">{cmd.desc}</span>
                    </span>
                    <span className="text-[10.5px] text-[#838b9c] shrink-0 font-mono">Enter</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Explicit Intent Capsule Row */}
        <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="显式意图模式">
            {INTENT_ORDER.map((key) => {
              const active = intent === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-intent={key}
                  onClick={() => onIntentChange(key)}
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#181c26] text-white border-[#181c26]'
                      : 'bg-[#f7f8fa] text-[#545b6b] border-[#e2e5ec] hover:text-[#161922] hover:border-[#cfd4df]'
                  }`}
                >
                  {INTENT_META[key].label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#838b9c]">
            {intent === 'oa' && (
              <button
                type="button"
                onClick={onOpenWechat}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-[#d95d39]/10 hover:bg-[#d95d39]/15 text-[#b84523] text-[11px] font-medium cursor-pointer transition-colors"
              >
                <span>去公众号阅读</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
            <span className="font-mono">Alt+Q 灵动岛</span>
          </div>
        </div>

        {/* Image Hint / Error Banner */}
        {imageHint && (
          <div className="mb-1.5 px-2.5 py-1 rounded-[7px] bg-amber-50 border border-amber-200 text-[11px] text-amber-800">
            {imageHint}
          </div>
        )}

        {/* Attached Images Strip & Multimodal Routing Banner */}
        {attachedImages.length > 0 && (
          <div className="mb-2 px-2.5 py-2 rounded-[8px] bg-[#f7f8fa] border border-[#e2e5ec] space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              {attachedImages.map((im) => (
                <div
                  key={im.id}
                  className="flex items-center gap-2 rounded-[7px] bg-white border border-[#cfd4df] p-1 pr-1.5 text-[11px]"
                >
                  <img
                    src={im.dataUrl}
                    alt={im.name}
                    className="w-9 h-9 rounded-[5px] object-cover border border-[#e2e5ec] shrink-0"
                  />
                  <div className="min-w-0 max-w-[150px]">
                    <div className="font-medium text-[#161922] truncate">{im.name}</div>
                    <div className="text-[10px] text-[#838b9c] font-mono tnum">
                      {im.width}×{im.height} · {im.sizeKb}KB
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveImage(im.id)}
                    className="p-1 rounded hover:bg-red-50 text-[#838b9c] hover:text-red-600 cursor-pointer"
                    title="移除图片"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] flex-wrap">
              {status?.visionSupported ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[5px] bg-[#1f7a53]/11 text-[#1f7a53] font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#1f7a53]" />
                  将自动使用支持识图的模型处理：{status.visionModel}
                </span>
              ) : (
                <span className="text-[#b4690e]">
                  当前尚未配置支持识图的模型（主力为纯文本模型），
                  <button
                    type="button"
                    onClick={() => onOpenSettings('models')}
                    className="underline font-semibold ml-0.5 text-[#b84523] hover:text-[#d95d39] cursor-pointer"
                  >
                    点此去添加多模态模型
                  </button>
                </span>
              )}
            </div>
          </div>
        )}

        {/* Main Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (cmdOpen) return;
            void onSubmit();
          }}
          className="flex items-end gap-2"
        >
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void onAppendImages(e.target.files);
                e.target.value = '';
              }
            }}
          />

          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => {
              const nextVal = e.target.value;
              onChange(nextVal);
              evaluateAtCaret(nextVal, e.target.selectionStart ?? nextVal.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              evaluateAtCaret(target.value, target.selectionStart ?? target.value.length);
            }}
            onKeyDown={handleKeyDown}
            onPaste={(e) => void handlePaste(e)}
            placeholder={placeholder}
            className="flex-1 min-w-0 min-h-[36px] max-h-[96px] resize-none border-0 outline-none bg-transparent py-1.5 px-0.5 text-[13px] leading-[1.45] text-[#161922] placeholder:text-[#838b9c]"
          />

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => triggerCharButton('@')}
              title="打开意图指令 (@)"
              className="inline-flex items-center justify-center h-[30px] px-2 rounded-[7px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-[#f7f8fa] hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922] text-[11.5px] font-mono font-semibold transition-colors cursor-pointer"
            >
              @
            </button>
            <button
              type="button"
              onClick={() => triggerCharButton('/')}
              title="打开动作命令 (/)"
              className="inline-flex items-center justify-center h-[30px] px-2 rounded-[7px] border border-[#e2e5ec] hover:border-[#cfd4df] bg-[#f7f8fa] hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922] text-[11.5px] font-mono font-semibold transition-colors cursor-pointer"
            >
              /
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              title={
                status?.visionSupported
                  ? `上传图片识图（或 Ctrl+V 粘贴截图 · ${status.visionModel}）`
                  : '上传图片识图（或 Ctrl+V 粘贴截图）'
              }
              className={`inline-flex items-center gap-1 h-[30px] px-2.5 rounded-[7px] border text-[11.5px] font-medium transition-colors cursor-pointer ${
                attachedImages.length > 0
                  ? 'border-[#d95d39]/35 bg-[#d95d39]/10 text-[#b84523]'
                  : 'border-[#e2e5ec] hover:border-[#cfd4df] bg-[#f7f8fa] hover:bg-[#eff1f5] text-[#545b6b] hover:text-[#161922]'
              }`}
            >
              <ImagePlus className="w-3.5 h-3.5 text-[#d95d39] shrink-0" />
              <span>识图</span>
            </button>
            <button
              type="submit"
              disabled={asking}
              className="inline-flex items-center gap-1.5 h-[30px] px-3 rounded-[7px] bg-[#d95d39] hover:bg-[#c8512e] disabled:opacity-50 text-white text-[12px] font-semibold transition-colors cursor-pointer"
            >
              {asking ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{asking ? '思考中' : '发送'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
