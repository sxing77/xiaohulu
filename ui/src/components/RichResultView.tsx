import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, ExternalLink } from 'lucide-react';
import { api } from '../lib/api';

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
            <span className="text-[12px] font-bold text-[#161922]">{data.city}</span>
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
            <span className="text-[32px] font-light tracking-tight leading-none tnum text-[#161922]">
              {Math.round(data.current.temp)}
              <span className="text-[14px] font-medium text-[#545b6b] align-top ml-0.5">°C</span>
            </span>
            <div className="text-[11px] leading-snug">
              <div className="font-semibold text-[#161922]">{data.current.desc}</div>
              <div className="text-[#545b6b] tnum">
                体感 {Math.round(data.current.feels)}°
                {today ? ` · ${Math.round(today.min)}°~${Math.round(today.max)}°` : ''}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[10.5px] tnum shrink-0">
          <div className="px-2 py-1 rounded-lg bg-[#f7f8fa] border border-[#e2e5ec]">
            <span className="text-[#545b6b]">湿度 </span>
            <span className="font-semibold text-[#161922]">{Math.round(data.current.humidity)}%</span>
          </div>
          <div className="px-2 py-1 rounded-lg bg-[#f7f8fa] border border-[#e2e5ec]">
            <span className="text-[#545b6b]">{windDir} </span>
            <span className="font-semibold text-[#161922]">{Math.round(data.current.wind)}</span>
          </div>
          {today?.uv !== undefined && (
            <div className="px-2 py-1 rounded-lg bg-[#f7f8fa] border border-[#e2e5ec]">
              <span className="text-[#545b6b]">紫外线 </span>
              <span className="font-semibold text-[#161922]">{Math.round(today.uv)}</span>
            </div>
          )}
          {today?.sunset && (
            <div className="px-2 py-1 rounded-lg bg-[#f7f8fa] border border-[#e2e5ec]">
              <span className="text-[#545b6b]">日落 </span>
              <span className="font-semibold text-[#161922]">{today.sunset.slice(11, 16)}</span>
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
              className="px-2.5 py-1 rounded-lg bg-[#fffaf8] border border-[#f3c4b5] text-[10.5px] text-[#545b6b]"
            >
              <span className="text-[#b84523]">{idx.name}：</span>
              <span className="font-semibold text-[#161922]">{idx.category}</span>
            </div>
          ))}
        </div>
      )}

      {/* Hourly Forecast Strip */}
      {data.hourly && data.hourly.length > 0 && (
        <div className="rounded-xl bg-[#f7f8fa] border border-[#e2e5ec] px-2.5 py-2">
          <div className="text-[10px] text-[#545b6b] mb-1.5 font-medium">逐小时趋势</div>
          <div className="flex gap-2 overflow-x-auto pb-0.5 tnum">
            {data.hourly.slice(0, 12).map((h, i) => (
              <div key={i} className="flex flex-col items-center gap-0.5 min-w-[36px] shrink-0">
                <span className="text-[10px] text-[#545b6b]">{i === 0 ? '现在' : h.time}</span>
                <span className="text-sm leading-tight">{h.emoji}</span>
                <span className="text-[11px] font-semibold text-[#161922]">{Math.round(h.temp)}°</span>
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
                <span className="w-10 text-[#545b6b] font-medium shrink-0">
                  {i === 0 ? '今天' : i === 1 ? '明天' : `周${d.weekday}`}
                </span>
                <span className="w-5 text-center shrink-0">{d.emoji}</span>
                <span className="w-7 text-right text-[#838b9c] shrink-0">{Math.round(d.min)}°</span>
                <div className="flex-1 h-1.5 rounded-full bg-[#e8ebf0] overflow-hidden relative">
                  <div
                    className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-[#60a5fa] via-[#fbbf24] to-[#f97316]"
                    style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                  />
                </div>
                <span className="w-7 font-semibold text-[#161922] shrink-0">{Math.round(d.max)}°</span>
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
                  ? 'bg-[#181c26] text-white'
                  : 'bg-[#f4f6f9] text-[#545b6b] hover:bg-[#eff1f5]'
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>
      )}

      <div className="divide-y divide-[#e2e5ec]">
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
            <span className="text-[11px] font-mono font-bold text-[#d95d39] mt-0.5 shrink-0 w-5 tnum">
              {String(idx + 1).padStart(2, '0')}
            </span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12.5px] font-semibold text-[#161922] group-hover:text-[#d95d39] leading-snug transition-colors flex items-center gap-1">
                <span className="line-clamp-2">{it.title}</span>
                {it.link && (
                  <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-70 shrink-0 transition-opacity" />
                )}
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#838b9c]">
                <span className="px-1.5 py-0.2 rounded bg-[#f4f6f9] text-[#545b6b] font-medium">
                  {it.source}
                </span>
                {it.hotValue && <span className="text-[#b84523] font-medium">{it.hotValue}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function MarkdownProse({ content, compact }: { content: string; compact?: boolean }) {
  return (
    <div
      className={
        compact
          ? 'min-w-0 max-w-full text-[12px] leading-[1.68] text-[#545b6b]'
          : 'min-w-0 max-w-full text-[13px] leading-[1.72] text-[#161922]'
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="text-[14.5px] font-bold text-[#161922] mt-3 mb-1.5 first:mt-0 break-words">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-[13.5px] font-bold text-[#161922] mt-3 mb-1.5 first:mt-0 flex items-center gap-1.5 break-words">
              <span className="w-1 h-3.5 rounded-full bg-[#d95d39] inline-block shrink-0" />
              <span className="min-w-0">{children}</span>
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-[12.5px] font-bold text-[#161922] mt-2.5 mb-1 first:mt-0 break-words">{children}</h3>
          ),
          p: ({ children }) => <p className="mb-2 last:mb-0 break-words">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold text-[#161922]">{children}</strong>,
          em: ({ children }) => <em className="italic text-[#545b6b]">{children}</em>,
          ul: ({ children }) => (
            <ul className="list-disc pl-4 mb-2 last:mb-0 space-y-1 marker:text-[#d95d39]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-4 mb-2 last:mb-0 space-y-1 marker:text-[#d95d39] marker:font-semibold">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-[1.65] pl-0.5 break-words">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-2 px-3 py-2 rounded-r-xl bg-[#fffaf8] border-l-[3px] border-[#d95d39] text-[#545b6b] text-[12.5px] break-words">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-2.5 border-[#e2e5ec]" />,
          table: ({ children }) => (
            <div className="my-2.5 max-w-full overflow-x-auto rounded-xl border border-[#e2e5ec]">
              <table className="w-full text-[12px] border-collapse text-left">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-[#f4f6f9] text-[#161922] font-semibold">{children}</thead>,
          th: ({ children }) => (
            <th className="px-2.5 py-1.5 border-b border-[#e2e5ec] whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-2.5 py-1.5 border-b border-[#e2e5ec] align-top break-words">{children}</td>
          ),
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return (
                <code className="font-mono text-[11.5px] text-[#161922] whitespace-pre">
                  {children}
                </code>
              );
            }
            return (
              <code className="px-1.5 py-0.5 rounded bg-[#f1f3f7] text-[#b84523] font-mono text-[11.5px] break-words [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:text-[#161922] [pre_&]:rounded-none [pre_&]:whitespace-pre">
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre className="my-2 max-w-full overflow-x-auto rounded-xl bg-[#f1f3f7] border border-[#e2e5ec] p-2.5 font-mono text-[11.5px] text-[#161922]">
              {children}
            </pre>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (href) void api.openExternal(href);
              }}
              className="text-[#b84523] underline decoration-[#f3c4b5] hover:decoration-[#d95d39] underline-offset-2 cursor-pointer break-all"
            >
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

interface RichResultViewProps {
  answer: string;
  structuredData?: unknown;
  streaming?: boolean;
  statusText?: string;
}

export function RichResultView({ answer, structuredData, streaming, statusText }: RichResultViewProps) {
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
              ? 'px-3 py-2.5 rounded-xl bg-[#fffaf8] border border-[#f3c4b5] break-words min-w-0'
              : 'break-words min-w-0'
          }
        >
          {answer ? (
            <MarkdownProse content={answer} compact={hasWeather || hasNews} />
          ) : (
            <span className="text-[12.5px] text-[#545b6b]">{statusText || '正在生成回答…'}</span>
          )}
          {streaming && (
            <span className="inline-block w-[6px] h-[14px] bg-[#d95d39] align-middle ml-1 animate-pulse rounded-[1px]" />
          )}
        </div>
      )}
    </div>
  );
}
