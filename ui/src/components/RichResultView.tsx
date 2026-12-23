import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { AlertTriangle, Check, Copy, ExternalLink } from 'lucide-react';
import { api } from '../lib/api';
import { normalizeMarkdownForRender } from '../lib/markdown';

interface WeatherWarning {
  title: string;
  level: string;
  typeName: string;
  text?: string;
}

interface WeatherIndex {
  name: string;
  category: string;
  text?: string;
}

interface WeatherData {
  kind?: 'weather';
  city: string;
  current: {
    temp: number;
    feels: number;
    humidity: number;
    wind: number;
    desc: string;
    emoji: string;
  };
  aqi?: { usAqi: number; pm25: number; pm10: number; label: string };
  warnings?: WeatherWarning[];
  indices?: WeatherIndex[];
  hourly?: Array<{ time: string; temp: number; emoji: string; pop: number | null }>;
  forecast?: Array<{
    date: string;
    weekday: string;
    desc: string;
    emoji: string;
    min: number;
    max: number;
    pop: number | null;
    sunset?: string;
    uv?: number;
  }>;
  extras?: Record<string, string | number>;
}

interface NewsItemData {
  title: string;
  link: string;
  source: string;
  category?: string;
  hotValue?: string;
  summary?: string;
}

interface NewsGroupData {
  id?: string;
  label: string;
  items: NewsItemData[];
}

interface NewsData {
  kind?: 'news';
  items?: NewsItemData[];
  groups?: NewsGroupData[];
  totalFetched?: number;
}

function isWeatherData(d: unknown): d is WeatherData {
  return !!d && typeof d === 'object' && ('current' in d || (d as { kind?: string }).kind === 'weather');
}

function isNewsData(d: unknown): d is NewsData {
  return !!d && typeof d === 'object' && ('groups' in d || (d as { kind?: string }).kind === 'news');
}

function aqiBadgeClass(aqi: number): string {
  if (aqi <= 50) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (aqi <= 100) return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-rose-50 text-rose-700 border-rose-200';
}

function WeatherRichBlock({ data }: { data: WeatherData }) {
  const days = data.forecast ?? [];
  const globalMin = days.length ? Math.min(...days.map((d) => d.min)) : 0;
  const globalMax = days.length ? Math.max(...days.map((d) => d.max)) : 30;
  const span = Math.max(1, globalMax - globalMin);
  const today = days[0];
  const windDir = data.extras?.['风向'] ? String(data.extras['风向']) : '风速';

  return (
    <div className="space-y-3">
      {/* QWeather Official Warnings Banner (when QWeather API key configured) */}
      {data.warnings && data.warnings.length > 0 && (
        <div className="space-y-1.5">
          {data.warnings.slice(0, 2).map((w, idx) => (
            <div
              key={idx}
              className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 flex items-start gap-2 text-[11.5px] text-amber-900"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold leading-snug">{w.title}</div>
                {w.text && <div className="text-[11px] text-amber-800/90 line-clamp-2 mt-0.5">{w.text}</div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Hero + AQI + 4 Micro KPIs */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[12px] font-bold text-[#302c25]">{data.city}</span>
            {data.aqi && (
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full border font-medium tnum ${aqiBadgeClass(data.aqi.usAqi)}`}
              >
                空气{data.aqi.label} · AQI {data.aqi.usAqi} · PM2.5 {data.aqi.pm25}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-3xl leading-none">{data.current.emoji}</span>
            <span className="text-[32px] font-light tracking-tight leading-none tnum text-[#302c25]">
              {Math.round(data.current.temp)}
              <span className="text-[14px] font-medium text-[#6f685c] align-top ml-0.5">°C</span>
            </span>
            <div className="text-[11px] leading-snug">
              <div className="font-semibold text-[#302c25]">{data.current.desc}</div>
              <div className="text-[#6f685c] tnum">
                体感 {Math.round(data.current.feels)}°
                {today ? ` · ${Math.round(today.min)}°~${Math.round(today.max)}°` : ''}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[10.5px] tnum shrink-0">
          <div className="px-2 py-1 rounded-lg bg-[#fffaf6] border border-[#eee8dc]">
            <span className="text-[#6f685c]">湿度 </span>
            <span className="font-semibold text-[#302c25]">{Math.round(data.current.humidity)}%</span>
          </div>
          <div className="px-2 py-1 rounded-lg bg-[#fffaf6] border border-[#eee8dc]">
            <span className="text-[#6f685c]">{windDir} </span>
            <span className="font-semibold text-[#302c25]">{Math.round(data.current.wind)}</span>
          </div>
          {today?.uv !== undefined && (
            <div className="px-2 py-1 rounded-lg bg-[#fffaf6] border border-[#eee8dc]">
              <span className="text-[#6f685c]">紫外线 </span>
              <span className="font-semibold text-[#302c25]">{Math.round(today.uv)}</span>
            </div>
          )}
          {today?.sunset && (
            <div className="px-2 py-1 rounded-lg bg-[#fffaf6] border border-[#eee8dc]">
              <span className="text-[#6f685c]">日落 </span>
              <span className="font-semibold text-[#302c25]">{today.sunset.slice(11, 16)}</span>
            </div>
          )}
        </div>
      </div>

      {/* QWeather Life Indices Strip */}
      {data.indices && data.indices.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {data.indices.slice(0, 4).map((idx, i) => (
            <div
              key={i}
              title={idx.text || ''}
              className="px-2.5 py-1 rounded-lg bg-[#fffaf2] border border-[#f2d0b1] text-[10.5px] text-[#6f685c]"
            >
              <span className="text-[#d97630]">{idx.name}：</span>
              <span className="font-semibold text-[#302c25]">{idx.category}</span>
            </div>
          ))}
        </div>
      )}

      {/* Hourly Forecast Strip */}
      {data.hourly && data.hourly.length > 0 && (
        <div className="rounded-xl bg-[#fffaf6] border border-[#eee8dc] px-2.5 py-2">
          <div className="text-[10px] text-[#6f685c] mb-1.5 font-medium">逐小时趋势</div>
          <div className="flex gap-2 overflow-x-auto pb-0.5 tnum">
            {data.hourly.slice(0, 12).map((h, i) => (
              <div key={i} className="flex flex-col items-center gap-0.5 min-w-[36px] shrink-0">
                <span className="text-[10px] text-[#6f685c]">{i === 0 ? '现在' : h.time}</span>
                <span className="text-sm leading-tight">{h.emoji}</span>
                <span className="text-[11px] font-semibold text-[#302c25]">{Math.round(h.temp)}°</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Day Range Bars */}
      {days.length > 0 && (
        <div className="space-y-1.5 text-[11px] tnum">
          {days.slice(0, 5).map((d, i) => {
            const leftPct = ((d.min - globalMin) / span) * 100;
            const widthPct = Math.max(12, ((d.max - d.min) / span) * 100);
            return (
              <div key={d.date} className="flex items-center gap-2">
                <span className="w-10 text-[#6f685c] font-medium shrink-0">
                  {i === 0 ? '今天' : i === 1 ? '明天' : `周${d.weekday}`}
                </span>
                <span className="w-5 text-center shrink-0">{d.emoji}</span>
                <span className="w-7 text-right text-[#969081] shrink-0">{Math.round(d.min)}°</span>
                <div className="flex-1 h-1.5 rounded-full bg-[#f1ecdf] overflow-hidden relative">
                  <div
                    className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-[#60a5fa] via-[#fbbf24] to-[#f97316]"
                    style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                  />
                </div>
                <span className="w-7 font-semibold text-[#302c25] shrink-0">{Math.round(d.max)}°</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function NewsRichBlock({ data }: { data: NewsData }) {
  const groups = (data.groups ?? []).filter((g) => g.items && g.items.length > 0);
  const [activeIdx, setActiveIdx] = useState(0);
  const currentGroup = groups[activeIdx] ?? { label: '综合', items: data.items ?? [] };

  const openLink = (url: string) => {
    if (!url) return;
    void api.openExternal(url);
  };

  return (
    <div className="space-y-2.5">
      {groups.length > 1 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {groups.map((g, idx) => (
            <button
              key={g.label}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIdx(idx);
              }}
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                idx === activeIdx
                  ? 'bg-[#302c25] text-white'
                  : 'bg-[#f4f6f9] text-[#6f685c] hover:bg-[#f6f1e7]'
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>
      )}

      <div className="divide-y divide-[#eee8dc]">
        {currentGroup.items.slice(0, 7).map((it, idx) => (
          <button
            key={`${it.title}-${idx}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openLink(it.link);
            }}
            className="w-full text-left py-2 first:pt-0.5 last:pb-0.5 flex items-start gap-2.5 group cursor-pointer"
          >
            <span className="text-[11px] font-mono font-bold text-[#ff9955] mt-0.5 shrink-0 w-5 tnum">
              {String(idx + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12.5px] font-semibold text-[#302c25] group-hover:text-[#ff9955] leading-snug transition-colors flex items-center gap-1">
                <span className="line-clamp-2">{it.title}</span>
                {it.link && (
                  <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-70 shrink-0 transition-opacity" />
                )}
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#969081]">
                <span className="px-1.5 py-0.2 rounded bg-[#f4f6f9] text-[#6f685c] font-medium">
                  {it.source}
                </span>
                {it.hotValue && <span className="text-[#d97630] font-medium">{it.hotValue}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

/** 从 React children 里提取纯文本（用于判断段落长短）。 */
function extractText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (typeof node === 'object' && 'props' in (node as Record<string, unknown>)) {
    const props = (node as { props?: { children?: unknown } }).props;
    return extractText(props?.children);
  }
  return '';
}

/** Safe WeChat/Web image renderer (`no-referrer` bypasses mmbiz.qpic.cn hotlink 403). */
function SafeMarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (!src || src.startsWith('data:image/svg+xml')) return null;
  if (failed) {
    return alt ? (
      <span className="inline-block my-1 px-2 py-0.5 rounded bg-[#f6f1e7] text-[11px] text-[#8c8578]">
        [图片：{alt}]
      </span>
    ) : null;
  }
  return (
    <span className={loaded ? 'block my-2.5' : 'block my-1'}>
      <img
        src={src}
        alt={alt || ''}
        referrerPolicy="no-referrer"
        onLoad={(e) => {
          // Auto-hide 1px/tracking pixel spacers common in WeChat OA articles
          if (e.currentTarget.naturalWidth <= 4 && e.currentTarget.naturalHeight <= 4) {
            setFailed(true);
            return;
          }
          setLoaded(true);
        }}
        onError={() => setFailed(true)}
        onClick={() => void api.openExternal(src)}
        className={
          loaded
            ? 'max-w-full max-h-[420px] object-contain rounded-xl border border-[#eee8dc] bg-[#fffaf6] cursor-pointer hover:opacity-95 transition-opacity'
            : 'max-w-full max-h-[420px] object-contain opacity-0'
        }
      />
      {loaded && alt && alt.trim() && alt.trim().length <= 60 && (
        <span className="block text-[11px] text-[#969081] mt-1">{alt}</span>
      )}
    </span>
  );
}

/** Fenced code block wrapper with language badge + 1-click Copy button. */
function MarkdownCodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const rawText = extractText(children).replace(/\n$/, '');
  let lang = '';
  if (children && typeof children === 'object' && 'props' in (children as unknown as Record<string, unknown>)) {
    const cls = String((children as unknown as { props?: { className?: string } }).props?.className || '');
    const m = cls.match(/language-([a-zA-Z0-9_+-]+)/);
    if (m?.[1]) lang = m[1];
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="my-2.5 max-w-full rounded-[var(--r-card)] bg-[var(--bg-sunken)] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#ece4d6] text-[11px] text-[var(--ink-3)]">
        <span className="font-mono uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 hover:text-[var(--ink)] cursor-pointer transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-[var(--ok)]" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="p-3 overflow-x-auto font-mono text-[11.5px] leading-[1.6] text-[var(--ink)]">
        {children}
      </pre>
    </div>
  );
}

function MarkdownProse({
  content,
  compact,
  comfortable,
}: {
  content: string;
  compact?: boolean;
  comfortable?: boolean;
}) {
  const normalized = useMemo(() => normalizeMarkdownForRender(content), [content]);
  const roomy = comfortable && !compact;

  return (
    <div
      data-prose={compact ? "small" : "normal"}
      className={
        compact
          ? 'min-w-0 max-w-full text-[12px] leading-[1.68] text-[var(--ink-2)]'
          : roomy
            ? 'min-w-0 max-w-full text-[15px] leading-[1.72] text-[var(--ink)]'
            : 'min-w-0 max-w-full text-[13.5px] leading-[1.75] text-[var(--ink)]'
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          h1: ({ children }) => (
            <h1
              className={`${roomy ? 'text-[19px]' : 'text-[15.5px]'} font-bold text-[var(--ink)] mt-3.5 mb-2 first:mt-0 break-words`}
            >
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2
              className={`${roomy ? 'text-[17px]' : 'text-[14px]'} font-bold text-[var(--ink)] mt-3.5 mb-1.5 first:mt-0 flex items-center gap-1.5 break-words`}
            >
              <span className="w-1 h-3.5 rounded-full bg-[var(--accent)] inline-block shrink-0" />
              <span className="min-w-0">{children}</span>
            </h2>
          ),
          h3: ({ children }) => (
            <h3
              className={`${roomy ? 'text-[15.5px]' : 'text-[13px]'} font-bold text-[var(--ink)] mt-3 mb-1 first:mt-0 break-words`}
            >
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4
              className={`${roomy ? 'text-[14.5px]' : 'text-[12.5px]'} font-semibold text-[var(--ink)] mt-2.5 mb-1 first:mt-0 break-words`}
            >
              {children}
            </h4>
          ),
          h5: ({ children }) => (
            <h5 className="text-[12px] font-semibold text-[var(--ink-2)] mt-2 mb-0.5 first:mt-0 break-words">{children}</h5>
          ),
          h6: ({ children }) => (
            <h6 className="text-[11.5px] font-semibold text-[var(--ink-3)] mt-2 mb-0.5 first:mt-0 break-words">{children}</h6>
          ),
          p: ({ children }) => {
            const text = extractText(children).trim();
            const isShort = text.length > 0 && text.length <= 24;
            return (
              <p className={`break-words ${isShort ? 'mb-1 leading-[1.65]' : 'mb-2.5 last:mb-0'}`}>
                {children}
              </p>
            );
          },
          strong: ({ children }) => <strong className="font-semibold text-[var(--ink)]">{children}</strong>,
          em: ({ children }) => <em className="italic text-[var(--ink-2)]">{children}</em>,
          del: ({ children }) => <del className="line-through text-[var(--ink-3)]">{children}</del>,
          ul: ({ children }) => (
            <ul className="list-disc pl-4.5 mb-2.5 last:mb-0 space-y-1 marker:text-[var(--accent)]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-4.5 mb-2.5 last:mb-0 space-y-1 marker:text-[var(--accent)] marker:font-semibold">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-[1.68] pl-0.5 break-words">{children}</li>,
          input: ({ checked, type }) =>
            type === 'checkbox' ? (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                className="mr-1.5 align-middle accent-[var(--accent)] pointer-events-none"
              />
            ) : null,
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 px-3.5 py-2 rounded-r-[var(--r-ctl)] bg-[var(--bg-sunken)] border-l-[3px] border-[var(--accent)] text-[var(--ink-2)] text-[12.5px] leading-[1.65] break-words">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-3 border-[var(--line)]" />,
          table: ({ children }) => (
            <div className="my-2.5 max-w-full overflow-x-auto rounded-[var(--r-card)] bg-[var(--bg-panel)] shadow-[var(--sh-ctl)]">
              <table className="w-full text-[12px] border-collapse text-left">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[var(--bg-sunken)] text-[var(--ink)] font-semibold">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="px-2.5 py-1.5 border-b border-[var(--line)] whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => {
            const text = extractText(children).trim();
            const shortKey = text.length > 0 && text.length <= 10;
            return (
              <td
                className={`px-2.5 py-1.5 border-b border-[var(--line)] align-top ${
                  shortKey ? 'first:whitespace-nowrap first:font-medium first:text-[var(--ink)] break-words' : 'break-words'
                }`}
              >
                {children}
              </td>
            );
          },
          img: ({ src, alt }) => <SafeMarkdownImage src={src} alt={alt} />,
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return (
                <code className="font-mono text-[11.5px] text-[var(--ink)] whitespace-pre">
                  {children}
                </code>
              );
            }
            return (
              <code className="px-1.5 py-0.5 rounded-[5px] bg-[var(--bg-sunken)] text-[var(--accent-ink)] font-mono text-[11.5px] break-words [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:text-[var(--ink)] [pre_&]:rounded-none [pre_&]:whitespace-pre">
                {children}
              </code>
            );
          },
          pre: ({ children }) => <MarkdownCodeBlock>{children}</MarkdownCodeBlock>,
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (href) void api.openExternal(href);
              }}
              className="text-[var(--accent-ink)] underline decoration-[#f0c9a8] hover:decoration-[var(--accent)] underline-offset-2 cursor-pointer break-all"
            >
              {children}
            </a>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

interface RichResultViewProps {
  answer: string;
  structuredData?: unknown;
  streaming?: boolean;
  statusText?: string;
  comfortable?: boolean;
}

export function RichResultView({
  answer,
  structuredData,
  streaming,
  statusText,
  comfortable,
}: RichResultViewProps) {
  const hasWeather = isWeatherData(structuredData);
  const hasNews = isNewsData(structuredData);

  return (
    <div className="space-y-3 min-w-0 w-full">
      {hasWeather && <WeatherRichBlock data={structuredData} />}
      {hasNews && <NewsRichBlock data={structuredData} />}

      {/* Streaming / Final AI Summary Prose (Full GFM Markdown) */}
      {(answer || streaming) && (
        <div
          className={
            hasWeather || hasNews
              ? 'px-3 py-2.5 rounded-[var(--r-card)] bg-[var(--bg-sunken)] break-words min-w-0'
              : 'break-words min-w-0'
          }
        >
          {answer ? (
            <MarkdownProse content={answer} compact={hasWeather || hasNews} comfortable={comfortable} />
          ) : (
            <span className="text-[12.5px] text-[var(--ink-2)]">{statusText || '正在生成回答…'}</span>
          )}
          {streaming && (
            <span className="inline-block w-[6px] h-[14px] bg-[var(--accent)] align-middle ml-1 animate-pulse rounded-[1px]" />
          )}
        </div>
      )}
    </div>
  );
}
