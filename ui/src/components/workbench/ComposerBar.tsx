import { MessageCircle, BookOpen, Brain, MapPin, FolderOpen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, Check, ChevronDown, Eye, ImagePlus, Loader2, Settings2, Square, X } from 'lucide-react';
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
  { id: 'cmd-ask', token: '@问', aliases: ['/ask', '@ask'], badgeText: '@问 / /ask', kind: 'intent', intent: 'free', desc: '切换至自由问答模式' },
  { id: 'cmd-oa', token: '@公众号', aliases: ['/wechat', '/oa', '@wechat'], badgeText: '@公众号 / /wechat', kind: 'intent', intent: 'oa', desc: '优先检索微信公众号与文章抓取' },
  { id: 'cmd-mem', token: '@记忆', aliases: ['/memory', '/mem', '@memory'], badgeText: '@记忆 / /memory', kind: 'intent', intent: 'mem', desc: '检索个人 LBM 记忆与微信聊天沉淀' },
  { id: 'cmd-trip', token: '@地图', aliases: ['/travel', '/trip', '@travel'], badgeText: '@地图 / /travel', kind: 'intent', intent: 'trip', desc: '旅行规划与高德 POI / 路线查询' },
  { id: 'cmd-vision', token: '/识图', aliases: ['/vision', '/image'], badgeText: '/识图', kind: 'action', action: 'vision', desc: '选择图片走多模态识图模型' },
  { id: 'cmd-note', token: '/便签', aliases: ['/note', '/贴便签'], badgeText: '/便签', kind: 'action', action: 'note', desc: '新建一条桌面便签' },
  { id: 'cmd-settings', token: '/设置', aliases: ['/settings', '/config'], badgeText: '/设置', kind: 'action', action: 'settings', desc: '打开工作台设置抽屉' },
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
  onSwitchModel: (baseURL: string, model: string) => Promise<void>;
  onOpenWechat: () => void;
  onCreateNote: () => void | Promise<void>;
  onSubmit: () => void | Promise<void>;
  onStop: () => void;
}

function matchCommandTrigger(text: string, caretPos: number): { triggerToken: string } | null {
  const before = text.slice(0, caretPos);
  const m = before.match(/(?:^|\s)([@/][^\s]*)$/);
  return m ? { triggerToken: m[1]! } : null;
}

function filterCommands(triggerToken: string): PaletteCommand[] {
  const lower = triggerToken.toLowerCase();
  if (lower === '@') return PALETTE_COMMANDS.filter((c) => c.token.startsWith('@'));
  if (lower === '/') return PALETTE_COMMANDS.filter((c) => c.token.startsWith('/') || c.aliases.some((a) => a.startsWith('/')));
  return PALETTE_COMMANDS.filter((c) => c.token.toLowerCase().startsWith(lower) || c.aliases.some((a) => a.toLowerCase().startsWith(lower)));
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
  onSwitchModel,
  onOpenWechat,
  onCreateNote,
  onSubmit,
  onStop,
}: ComposerBarProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdToken, setCmdToken] = useState('');
  const [cmdIndex, setCmdIndex] = useState(0);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [switchingModelKey, setSwitchingModelKey] = useState<string | null>(null);

  const modelOptions = useMemo(() => {
    const out: Array<{ key: string; providerName: string; baseURL: string; model: string; vision?: boolean; isFallback?: boolean }> = [];
    const seen = new Set<string>();
    for (const p of status?.llmProviders ?? []) {
      const base = (p.baseURL || '').trim().replace(/\/+$/, '');
      const add = (m: string, isFallback?: boolean) => {
        const cleanM = (m || '').trim();
        if (!cleanM) return;
        const k = `${base}#${cleanM}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({
          key: k,
          providerName: p.name || cleanM,
          baseURL: p.baseURL,
          model: cleanM,
          vision: p.vision,
          isFallback,
        });
      };
      add(p.model, false);
      for (const fb of p.fallbacks ?? []) {
        add(fb, true);
      }
    }
    return out;
  }, [status?.llmProviders]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [modelMenuOpen]);

  const handlePickModel = async (opt: (typeof modelOptions)[number]) => {
    if (switchingModelKey) return;
    setSwitchingModelKey(opt.key);
    try {
      await onSwitchModel(opt.baseURL, opt.model);
      setModelMenuOpen(false);
    } finally {
      setSwitchingModelKey(null);
    }
  };

  const filteredCmds = useMemo(() => (cmdOpen ? filterCommands(cmdToken) : []), [cmdOpen, cmdToken]);

  useEffect(() => {
    if (cmdOpen && filteredCmds.length === 0) setCmdOpen(false);
    else if (cmdIndex >= filteredCmds.length) setCmdIndex(0);
  }, [cmdOpen, filteredCmds.length, cmdIndex]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 34), 124)}px`;
  }, [value]);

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
      const cleanedAfter = cleanedBefore === '' || /\s$/.test(cleanedBefore) ? after.replace(/^\s+/, '') : after;
      nextValue = `${cleanedBefore}${cleanedAfter}`;
      nextCaret = cleanedBefore.length;
    }
    onChange(nextValue);
    setCmdOpen(false);
    setCmdToken('');

    if (cmd.kind === 'intent' && cmd.intent) onIntentChange(cmd.intent);
    else if (cmd.action === 'vision') imageInputRef.current?.click();
    else if (cmd.action === 'note') void onCreateNote();
    else if (cmd.action === 'settings') onOpenSettings('models');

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
      if (e.key === 'ArrowDown') { e.preventDefault(); setCmdIndex((p) => (p + 1) % filteredCmds.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setCmdIndex((p) => (p - 1 + filteredCmds.length) % filteredCmds.length); return; }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyCommand(filteredCmds[cmdIndex] ?? filteredCmds[0]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCmdOpen(false); return; }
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

  const modelLabel = status?.llmConfigured
    ? status.llmModel || status.llmLabel || '模型在线'
    : '未配置模型';

  return (
    <div className="desk-composer shrink-0 relative z-20">
      <div className="relative w-full">
        {/* @ / Command Palette Popover */}
        {cmdOpen && filteredCmds.length > 0 && (
          <div
            role="listbox"
            aria-label="快捷指令面板"
            className="absolute left-0 bottom-[calc(100%+8px)] w-[350px] max-w-full rounded-[var(--r-card)] bg-[var(--bg-panel)] shadow-[var(--sh-2)] p-1.5 z-30"
          >
            <div className="flex items-center justify-between px-2.5 pt-0.5 pb-1.5 text-[11px] text-[var(--ink-3)]">
              <span>快捷指令与意图</span>
              <span className="font-mono text-[11px]">↑↓ · Enter · Esc</span>
            </div>
            <div className="space-y-0.5 max-h-[250px] overflow-y-auto">
              {filteredCmds.map((cmd, idx) => {
                const selected = idx === cmdIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => { e.preventDefault(); applyCommand(cmd); }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--r-ctl)] text-left transition-colors cursor-pointer ${
                      selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-sunken)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] font-semibold text-[var(--accent-ink)] px-1.5 py-0.5 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] shrink-0 font-mono">
                        {cmd.badgeText}
                      </span>
                      <span className="text-[12.5px] text-[var(--ink)] truncate">{cmd.desc}</span>
                    </span>
                    <span className="text-[11px] text-[var(--ink-3)] shrink-0 font-mono">Enter</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Intent Row */}
        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="显式意图模式">
            {INTENT_ORDER.map((key) => {
              const active = intent === key;
              const Icon = {free:MessageCircle, oa:BookOpen, mem:Brain, trip:MapPin, files:FolderOpen}[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active} data-intent={key}
                  onClick={() => onIntentChange(key)}
                  className={`inline-flex items-center h-[27px] px-2.5 rounded-[var(--r-ctl)] text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-semibold'
                      : 'text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)]'
                  }`}
                >
                  <Icon size={14}/>{INTENT_META[key].label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)]">
            {intent === 'oa' && (
              <button
                type="button"
                onClick={onOpenWechat}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] hover:bg-[#fbe6d5] text-[var(--accent-ink)] font-medium cursor-pointer"
              >
                <span>打开阅读库</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
            <span className="hidden lg:inline">Shift + Enter 换行</span>
          </div>
        </div>

        {imageHint && (
          <div className="mb-2 px-3 py-1.5 rounded-[var(--r-ctl)] bg-[var(--accent-soft)] text-[12px] text-[var(--accent-ink)]">
            {imageHint}
          </div>
        )}

        {/* Input Card */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (cmdOpen) return;
            void onSubmit();
          }}
          className="rounded-[var(--r-card)] bg-[var(--bg-panel)] shadow-[var(--sh-1)] focus-within:shadow-[var(--sh-2)] px-3.5 pt-2.5 pb-2 flex flex-col gap-2 transition-shadow"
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

          {attachedImages.length > 0 && (
            <div className="p-2 rounded-[var(--r-card)] bg-[var(--bg-sunken)] space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                {attachedImages.map((im) => (
                  <div key={im.id} className="flex items-center gap-2 rounded-[var(--r-ctl)] bg-[var(--bg-panel)] p-1 pr-1.5 text-[11px]">
                    <img src={im.dataUrl} alt={im.name} className="w-9 h-9 rounded-[5px] object-cover shrink-0" />
                    <div className="min-w-0 max-w-[140px]">
                      <div className="font-medium text-[var(--ink)] truncate">{im.name}</div>
                      <div className="text-[11px] text-[var(--ink-3)] font-mono tnum">{im.width}×{im.height} · {im.sizeKb}KB</div>
                    </div>
                    <button type="button" onClick={() => onRemoveImage(im.id)} className="p-1 text-[var(--ink-3)] hover:text-rose-600 cursor-pointer" title="移除图片">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="text-[12px]">
                {status?.visionSupported ? (
                  <span className="text-[var(--ok)] font-medium">将自动路由识图模型：{status.visionModel}</span>
                ) : (
                  <span className="text-[var(--accent-ink)]">
                    当前主力模型不支持识图，
                    <button type="button" onClick={() => onOpenSettings('models')} className="underline font-semibold ml-0.5 cursor-pointer">
                      点此配置多模态模型
                    </button>
                  </span>
                )}
              </div>
            </div>
          )}

          <textarea
            aria-label="提问内容"
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => {
              const nextVal = e.target.value;
              onChange(nextVal);
              evaluateAtCaret(nextVal, e.target.selectionStart ?? nextVal.length);
            }}
            onClick={(e) => evaluateAtCaret(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => void handlePaste(e)}
            placeholder={placeholder}
            className="w-full min-h-[34px] max-h-[124px] resize-none border-0 outline-none bg-transparent text-[15px] leading-[1.5] text-[var(--ink)] placeholder:text-[var(--ink-3)] overflow-y-auto"
          />

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                title="上传图片识图（或 Ctrl+V 粘贴截图）"
                className={`inline-flex items-center justify-center w-[30px] h-[30px] rounded-[var(--r-ctl)] transition-colors cursor-pointer ${
                  attachedImages.length > 0
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-sunken)] text-[var(--ink-3)] hover:text-[var(--ink)]'
                }`}
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => triggerCharButton('@')}
                title="意图指令 (@)"
                className="inline-flex items-center justify-center w-[30px] h-[30px] rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] text-[var(--ink-3)] hover:text-[var(--ink)] text-[12px] font-mono font-semibold cursor-pointer"
              >
                @
              </button>
              <button
                type="button"
                onClick={() => triggerCharButton('/')}
                title="快捷命令 (/)"
                className="inline-flex items-center justify-center w-[30px] h-[30px] rounded-[var(--r-ctl)] bg-[var(--bg-sunken)] text-[var(--ink-3)] hover:text-[var(--ink)] text-[12px] font-mono font-semibold cursor-pointer"
              >
                /
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div ref={modelMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 h-[30px] px-2.5 rounded-[var(--r-ctl)] text-[12px] font-medium max-w-[180px] transition-colors cursor-pointer ${
                    modelMenuOpen
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'bg-[var(--bg-sunken)] hover:bg-[var(--accent-soft)] text-[var(--ink-2)] hover:text-[var(--accent-ink)]'
                  }`}
                  title={`点击下拉切换模型：${modelLabel}`}
                  aria-expanded={modelMenuOpen}
                  aria-haspopup="listbox"
                >
                  {switchingModelKey ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0 text-[var(--accent)]" />
                  ) : null}
                  <span className="truncate">{modelLabel}</span>
                  <ChevronDown
                    className={`w-3 h-3 shrink-0 opacity-70 transition-transform ${
                      modelMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {modelMenuOpen && (
                  <div
                    role="listbox"
                    aria-label="快速切换当前模型"
                    className="absolute bottom-full right-0 mb-2 w-[272px] rounded-[var(--r-card)] bg-[var(--bg-panel)] shadow-[var(--sh-2)] p-1.5 z-40"
                  >
                    <div className="px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-3)] flex items-center justify-between">
                      <span>一键切换当前主力模型</span>
                      <span className="font-mono tnum">{modelOptions.length} 个可用</span>
                    </div>

                    <div className="max-h-[240px] overflow-y-auto space-y-0.5 py-0.5">
                      {modelOptions.length === 0 ? (
                        <div className="px-2.5 py-3 text-[12px] text-[var(--ink-3)] text-center">
                          暂未配置模型，请点下方添加
                        </div>
                      ) : (
                        modelOptions.map((opt) => {
                          const activeBase = (status?.llmBaseURL || '').trim().replace(/\/+$/, '');
                          const optBase = (opt.baseURL || '').trim().replace(/\/+$/, '');
                          const isActive = optBase === activeBase && opt.model === status?.llmModel;
                          const isSwitching = switchingModelKey === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              role="option"
                              aria-selected={isActive}
                              disabled={Boolean(switchingModelKey)}
                              onClick={() => void handlePickModel(opt)}
                              className={`w-full text-left px-2.5 py-2 rounded-[var(--r-ctl)] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                  : 'text-[var(--ink)] hover:bg-[var(--bg-sunken)]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[12.5px] font-semibold truncate">{opt.model}</span>
                                  {opt.vision && (
                                    <span className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-[var(--ok-soft)] text-[var(--ok)] shrink-0">
                                      <Eye className="w-2.5 h-2.5" />
                                      识图
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--ink-3)] truncate">
                                  {opt.providerName}
                                  {opt.isFallback ? ' · 备用模型' : ''}
                                </div>
                              </div>
                              {isSwitching ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                              ) : isActive ? (
                                <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                              ) : null}
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="border-t border-[var(--line)] mt-1 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setModelMenuOpen(false);
                          onOpenSettings('models');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-[var(--r-ctl)] text-left text-[12px] text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--bg-sunken)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        <span>管理模型与密钥…</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {asking ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex items-center gap-1 h-[34px] px-3 rounded-full bg-[var(--ink)] hover:bg-[#494338] text-white text-[12px] font-medium cursor-pointer"
                  title="停止生成"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!value.trim() && !attachedImages.length}
                  className="w-[36px] h-[36px] rounded-xl disabled:opacity-55 bg-[var(--accent)] hover:bg-[var(--accent-ink)] text-white inline-flex items-center justify-center shadow-[0_6px_14px_-6px_var(--accent)] transition-transform hover:scale-105 cursor-pointer"
                  title="发送（Enter）"
                  aria-label="发送"
                >
                  <ArrowUp className="w-4 h-4" strokeWidth={2.4} />
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
