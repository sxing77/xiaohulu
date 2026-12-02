/**
 * 天气能力 —— 双源自动回退（实测驱动）。
 *
 * 为什么是双源：本机网络下实测 Open-Meteo 5 次失败 3 次，
 * 且每次失败要等 14-15 秒。met.no 3 次全成功、最快 336ms。
 * 所以策略是：Open-Meteo 优先（字段全、预报长），失败则用 met.no。
 *
 * 这不是过度设计 —— 单源时用户会看到「没找到杭州」这种莫名其妙的回答。
 */

import type { Capability, CapabilityInvocation, CapabilityResult } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import { fetchJson, trySources } from '../kernel/http.js';
import { weatherReportHtml } from '../kernel/report-html.js';
import { loadExtras } from '../kernel/extras.js';

const WMO: Record<number, string> = {
  0: '晴', 1: '大致晴朗', 2: '局部多云', 3: '阴',
  45: '有雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '中雨',
  56: '冻毛毛雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹',
};

export function weatherEmoji(code: number): string {
  if (code === 0) return '☀️';
  if (code <= 2) return '🌤️';
  if (code === 3) return '☁️';
  if (code === 45 || code === 48) return '🌫️';
  if (code >= 51 && code <= 57) return '🌦️';
  if (code >= 61 && code <= 67) return '🌧️';
  if (code >= 71 && code <= 77) return '❄️';
  if (code >= 80 && code <= 82) return '🌧️';
  if (code >= 85 && code <= 86) return '🌨️';
  if (code >= 95) return '⛈️';
  return '🌡️';
}

/** met.no 的 symbol_code → 中文 + emoji + 近似 WMO code */
function metNoSymbol(sym: string): { desc: string; emoji: string; code: number } {
  const s = sym.replace(/_(day|night|polartwilight)$/, '');
  const map: Record<string, { desc: string; emoji: string; code: number }> = {
    clearsky: { desc: '晴', emoji: '☀️', code: 0 },
    fair: { desc: '大致晴朗', emoji: '🌤️', code: 1 },
    partlycloudy: { desc: '局部多云', emoji: '⛅', code: 2 },
    cloudy: { desc: '多云', emoji: '☁️', code: 3 },
    fog: { desc: '有雾', emoji: '🌫️', code: 45 },
    lightrain: { desc: '小雨', emoji: '🌦️', code: 61 },
    rain: { desc: '中雨', emoji: '🌧️', code: 63 },
    heavyrain: { desc: '大雨', emoji: '🌧️', code: 65 },
    lightrainshowers: { desc: '阵雨', emoji: '🌦️', code: 80 },
    rainshowers: { desc: '强阵雨', emoji: '🌧️', code: 81 },
    heavyrainshowers: { desc: '暴雨', emoji: '🌧️', code: 82 },
    lightsleet: { desc: '雨夹雪', emoji: '🌨️', code: 71 },
    sleet: { desc: '雨夹雪', emoji: '🌨️', code: 73 },
    lightsnow: { desc: '小雪', emoji: '🌨️', code: 71 },
    snow: { desc: '中雪', emoji: '❄️', code: 73 },
    heavysnow: { desc: '大雪', emoji: '❄️', code: 75 },
    rainshowersandthunder: { desc: '雷阵雨', emoji: '⛈️', code: 95 },
    heavyrainandthunder: { desc: '强雷雨', emoji: '⛈️', code: 99 },
    sleetshowersandthunder: { desc: '雷雨夹雪', emoji: '⛈️', code: 96 },
    snowshowersandthunder: { desc: '雷阵雪', emoji: '⛈️', code: 96 },
    partlycloudyandthunder: { desc: '雷阵雨', emoji: '⛈️', code: 95 },
  };
  for (const [k, v] of Object.entries(map)) {
    if (s === k) return v;
  }
  for (const [k, v] of Object.entries(map)) {
    if (s.includes(k)) return v;
  }
  return { desc: s || '未知', emoji: '🌡️', code: 3 };
}

function comfortHint(temp: number, feels: number, wind: number, humidity: number): string {
  const bits: string[] = [];
  if (feels >= 35) bits.push('闷热得厉害，尽量避开正午出门');
  else if (feels >= 30) bits.push('偏热，注意补水');
  else if (feels >= 25) bits.push('温度挺舒服');
  else if (feels >= 15) bits.push('凉爽宜人');
  else if (feels >= 5) bits.push('有点凉，外套备着');
  else bits.push('挺冷的，注意保暖');

  if (humidity >= 85) bits.push('湿度很高，体感更闷');
  else if (humidity <= 30) bits.push('空气偏干');
  if (wind >= 30) bits.push('风不小');
  return bits.join('，');
}

/** 兜底城市提取（模型没给 city 时才用）。只认明确行政区后缀。 */
function extractCity(utterance: string, params: Record<string, unknown>): string | null {
  if (typeof params.city === 'string' && params.city.trim()) return params.city.trim();

  const m = utterance.match(/([\u4e00-\u9fa5]{2,8}?(?:市|县|区|镇|州|盟|旗))(?![市县区镇州盟旗])/);
  if (m) return m[1]!;

  const cleaned = utterance
    .replace(/未来\s*\d+\s*天|未来一周|未来几天|这周|本周|下周|今天|明天|后天|现在|目前/g, ' ')
    .replace(/请问|帮我|查一下|查下|看看|想看看|想知道|怎么样|如何|多少度|气温|温度|天气|预报|冷不冷|热不热|会不会下雨|下雨吗|要带伞吗|适合|出门/g, ' ')
    .replace(/[?？。，,、!！]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m2 = cleaned.match(/[\u4e00-\u9fa5]{2,8}/);
  return m2 ? m2[0] : null;
}

function extractDays(utterance: string, params: Record<string, unknown>): number {
  const fromParam = Number(params.days);
  if (Number.isFinite(fromParam) && fromParam >= 1 && fromParam <= 16) return Math.floor(fromParam);
  if (/未来一周|这周|本周|一周|下周|7\s*天|七天/.test(utterance)) return 7;
  const m = utterance.match(/(\d{1,2})\s*天/);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 16) return n;
  }
  if (/明天/.test(utterance)) return 2;
  return 3;
}

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 地理编码结果缓存（进程内，1 小时有效）。
 *
 * 两个原因：
 * 1. 两个数据源都要先地理编码，不缓存就是重复请求
 * 2. 地理编码本身也会抖动 —— 缓存能显著提升整体成功率
 */
const geoCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof geocodeRaw>> }>();
const GEO_TTL_MS = 60 * 60 * 1000;

async function geocodeRaw(city: string, signal?: AbortSignal) {
  const url =
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}` +
    `&count=1&language=zh&format=json`;
  const json = await fetchJson<any>(url, { timeoutMs: 5000, retries: 1 }, signal);
  const hit = json?.results?.[0];
  if (!hit) return null;
  return {
    name: hit.name as string,
    admin: hit.admin1 as string | undefined,
    country: hit.country as string | undefined,
    latitude: hit.latitude as number,
    longitude: hit.longitude as number,
  };
}

async function geocode(city: string, signal?: AbortSignal) {
  const key = city.trim().toLowerCase();
  const hit = geoCache.get(key);
  if (hit && Date.now() - hit.at < GEO_TTL_MS) return hit.value;

  const value = await geocodeRaw(city, signal);
  if (value) geoCache.set(key, { at: Date.now(), value });
  return value;
}

interface Normalized {
  cityLabel: string;
  current: { temp: number; feels: number; humidity: number; wind: number; desc: string; emoji: string; code: number; time?: string };
  forecast: Array<{
    date: string; weekday: string; desc: string; emoji: string; code: number;
    min: number; max: number; pop: number | null;
    sunrise?: string; sunset?: string; uv?: number;
  }>;
  /** 未来 24 小时逐小时（Open-Meteo 有，met.no 无） */
  hourly?: Array<{ time: string; temp: number; emoji: string; pop: number | null }>;
  /** 额外实况指标 */
  extras?: Record<string, string | number>;
  /** 实时空气质量（Open-Meteo Air Quality，免 key） */
  aqi?: { usAqi: number; pm25: number; pm10: number; label: string };
  /** 可选和风天气官方预警与生活指数（配了 QWeather Key 自动生效） */
  warnings?: Array<{ title: string; level: string; typeName: string; text?: string }>;
  indices?: Array<{ name: string; category: string; text?: string }>;
  lat?: number;
  lon?: number;
  timezone: string;
  sourceLabel: string;
  sourceUrl: string;
  rawQuote: string;
}

function aqiLabel(aqi: number): string {
  if (aqi <= 50) return '优';
  if (aqi <= 100) return '良';
  if (aqi <= 150) return '轻度污染';
  if (aqi <= 200) return '中度污染';
  return '重度污染';
}

async function fetchAqi(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<Normalized['aqi'] | undefined> {
  try {
    const url =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
      `&current=us_aqi,pm2_5,pm10`;
    const j = await fetchJson<any>(url, { timeoutMs: 3500, retries: 0 }, signal);
    const c = j?.current;
    if (!c || !Number.isFinite(Number(c.us_aqi))) return undefined;
    const usAqi = Math.round(Number(c.us_aqi));
    return {
      usAqi,
      pm25: Math.round(Number(c.pm2_5 ?? 0) * 10) / 10,
      pm10: Math.round(Number(c.pm10 ?? 0) * 10) / 10,
      label: aqiLabel(usAqi),
    };
  } catch {
    return undefined;
  }
}

async function fetchQWeatherEnhancements(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<{
  warnings?: Normalized['warnings'];
  indices?: Normalized['indices'];
}> {
  try {
    const extras = await loadExtras();
    const apiKey = extras.qweatherApiKey || process.env.QWEATHER_API_KEY?.trim();
    if (!apiKey) return {};
    const host = (extras.qweatherHost || process.env.QWEATHER_HOST || 'devapi.qweather.com')
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    const loc = `${lon.toFixed(2)},${lat.toFixed(2)}`;
    const headers = { 'X-QW-Api-Key': apiKey };

    const [warnRes, idxRes] = await Promise.allSettled([
      fetch(`https://${host}/v7/warning/now?location=${loc}&lang=zh&key=${encodeURIComponent(apiKey)}`, {
        headers,
        signal,
      }).then((r) => (r.ok ? r.json() : null)),
      fetch(`https://${host}/v7/indices/1d?type=3,1,2,9&location=${loc}&lang=zh&key=${encodeURIComponent(apiKey)}`, {
        headers,
        signal,
      }).then((r) => (r.ok ? r.json() : null)),
    ]);

    const warnings: NonNullable<Normalized['warnings']> = [];
    if (warnRes.status === 'fulfilled' && warnRes.value?.code === '200' && Array.isArray(warnRes.value.warning)) {
      for (const w of warnRes.value.warning.slice(0, 3)) {
        if (!w?.title) continue;
        warnings.push({
          title: String(w.title),
          level: String(w.severityColor || w.level || ''),
          typeName: String(w.typeName || ''),
          text: w.text ? String(w.text).slice(0, 140) : undefined,
        });
      }
    }

    const indices: NonNullable<Normalized['indices']> = [];
    if (idxRes.status === 'fulfilled' && idxRes.value?.code === '200' && Array.isArray(idxRes.value.daily)) {
      for (const d of idxRes.value.daily.slice(0, 4)) {
        if (!d?.name || !d?.category) continue;
        indices.push({
          name: String(d.name).replace(/指数$/, ''),
          category: String(d.category),
          text: d.text ? String(d.text) : undefined,
        });
      }
    }

    return {
      warnings: warnings.length > 0 ? warnings : undefined,
      indices: indices.length > 0 ? indices : undefined,
    };
  } catch {
    return {};
  }
}

/** 源 A：Open-Meteo（字段最全，含逐小时） */
async function fromOpenMeteo(city: string, days: number, signal?: AbortSignal): Promise<Normalized> {
  const place = await geocode(city, signal);
  if (!place) throw new Error(`地理编码找不到「${city}」`);

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
    // 实况：温度/湿度/体感/天气码/风速/风向/气压/云量/降水
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,` +
    `wind_speed_10m,wind_direction_10m,surface_pressure,cloud_cover,precipitation` +
    // 多天：天气码/最高最低温/降水概率/日出日落/紫外线
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,` +
    `sunrise,sunset,uv_index_max` +
    // 逐小时：温度/天气码/降水概率（取未来 24 小时）
    `&hourly=temperature_2m,weather_code,precipitation_probability` +
    `&timezone=auto&forecast_days=${days}`;

  const [json, aqi, qw] = await Promise.all([
    fetchJson<any>(url, { timeoutMs: 6000, retries: 1 }, signal),
    fetchAqi(place.latitude, place.longitude, signal),
    fetchQWeatherEnhancements(place.latitude, place.longitude, signal),
  ]);
  const cur = json?.current;
  const daily = json?.daily;
  if (!cur || !daily) throw new Error('Open-Meteo 响应结构异常');

  const code = Number(cur.weather_code);

  // 风向转文字
  const dirDeg = Number(cur.wind_direction_10m);
  const dirText = Number.isFinite(dirDeg) ? windDirection(dirDeg) : undefined;

  const extras: Record<string, string | number> = {};
  if (Number.isFinite(Number(cur.surface_pressure))) {
    extras['气压'] = Math.round(Number(cur.surface_pressure));
  }
  if (Number.isFinite(Number(cur.cloud_cover))) {
    extras['云量'] = `${Math.round(Number(cur.cloud_cover))}%`;
  }
  if (Number.isFinite(Number(cur.precipitation))) {
    extras['降水量'] = `${Number(cur.precipitation)} mm`;
  }
  if (dirText) extras['风向'] = dirText;

  // 逐小时：从当前小时起取 24 个
  const hourlyRaw = json?.hourly;
  let hourly: Normalized['hourly'];
  if (hourlyRaw?.time && hourlyRaw?.temperature_2m) {
    const nowIso = String(cur.time ?? '');
    // 找到第一个 >= 当前时刻的索引
    let startIdx = 0;
    if (nowIso) {
      const found = (hourlyRaw.time as string[]).findIndex((t) => String(t) >= nowIso);
      if (found >= 0) startIdx = found;
    }
    hourly = (hourlyRaw.time as string[])
      .slice(startIdx, startIdx + 24)
      .map((t, i) => {
        const idx = startIdx + i;
        const hc = Number(hourlyRaw.weather_code?.[idx] ?? 0);
        const hp = hourlyRaw.precipitation_probability?.[idx];
        return {
          time: String(t).slice(11, 16),
          temp: Number(hourlyRaw.temperature_2m[idx]),
          emoji: weatherEmoji(hc),
          pop: hp == null ? null : Number(hp),
        };
      })
      .filter((h) => Number.isFinite(h.temp));
  }

  return {
    cityLabel: [place.name, place.admin].filter(Boolean).join(' · '),
    current: {
      temp: Number(cur.temperature_2m),
      feels: Number(cur.apparent_temperature),
      humidity: Number(cur.relative_humidity_2m),
      wind: Number(cur.wind_speed_10m),
      desc: WMO[code] ?? `未知(${code})`,
      emoji: weatherEmoji(code),
      code,
      time: cur.time,
    },
    forecast: daily.time.map((t: string, i: number) => {
      const c = Number(daily.weather_code[i]);
      const uv = daily.uv_index_max?.[i];
      return {
        date: t,
        weekday: WEEKDAY[new Date(t + 'T00:00:00').getDay()]!,
        desc: WMO[c] ?? '未知',
        emoji: weatherEmoji(c),
        code: c,
        min: Number(daily.temperature_2m_min[i]),
        max: Number(daily.temperature_2m_max[i]),
        pop: daily.precipitation_probability_max?.[i] ?? null,
        sunrise: daily.sunrise?.[i] ? String(daily.sunrise[i]) : undefined,
        sunset: daily.sunset?.[i] ? String(daily.sunset[i]) : undefined,
        uv: uv == null ? undefined : Number(uv),
      };
    }),
    hourly,
    extras: Object.keys(extras).length ? extras : undefined,
    aqi,
    warnings: qw.warnings,
    indices: qw.indices,
    timezone: json.timezone ?? '本地时区',
    sourceLabel: 'Open-Meteo',
    sourceUrl: url,
    rawQuote: `temperature_2m=${cur.temperature_2m}°C, apparent=${cur.apparent_temperature}°C, humidity=${cur.relative_humidity_2m}%, wind=${cur.wind_speed_10m}km/h, pressure=${cur.surface_pressure}hPa, weather_code=${code}(${WMO[code] ?? '?'})`,
  };
}

/** 风向角度 → 中文方位 */
function windDirection(deg: number): string {
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const idx = Math.round(deg / 45) % 8;
  return dirs[idx]! + '风';
}

/** 源 B：met.no（实测最稳，覆盖 10 天，但没有降水概率） */
async function fromMetNo(city: string, days: number, signal?: AbortSignal): Promise<Normalized> {
  const place = await geocode(city, signal);
  if (!place) throw new Error(`地理编码找不到「${city}」`);

  const url =
    `https://api.met.no/weatherapi/locationforecast/2.0/compact` +
    `?lat=${place.latitude.toFixed(4)}&lon=${place.longitude.toFixed(4)}`;

  const json = await fetchJson<any>(
    url,
    { timeoutMs: 6000, retries: 1, headers: { 'User-Agent': 'Xiaohulu/0.1 personal-assistant' } },
    signal,
  );

  const ts: any[] = json?.properties?.timeseries;
  if (!Array.isArray(ts) || ts.length === 0) throw new Error('met.no 响应结构异常');

  const first = ts[0].data.instant.details;
  const sym = ts[0].data.next_1_hours?.summary?.symbol_code ?? ts[0].data.next_6_hours?.summary?.symbol_code ?? '';
  const symInfo = metNoSymbol(String(sym));

  // 按天聚合：每天取最高/最低温，降水取当天 6 小时预报最大概率的近似（用降水量代替）
  const byDay = new Map<string, any[]>();
  for (const t of ts) {
    const d = String(t.time).slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(t);
  }

  const forecast = [...byDay.entries()].slice(0, days).map(([date, entries]) => {
    const temps = entries
      .map((e) => e.data?.instant?.details?.air_temperature)
      .filter((v) => typeof v === 'number') as number[];
    const min = temps.length ? Math.min(...temps) : 0;
    const max = temps.length ? Math.max(...temps) : 0;

    // 取当天正午那条的符号作为日代表
    const noon = entries.find((e) => String(e.time).includes('T12:')) ?? entries[Math.floor(entries.length / 2)]!;
    const daySym = noon.data?.next_6_hours?.summary?.symbol_code ?? noon.data?.next_1_hours?.summary?.symbol_code ?? sym;
    const info = metNoSymbol(String(daySym));

    // 用当天各时段降水量之和作为降水信号
    let precip = 0;
    for (const e of entries) {
      const p = e.data?.next_6_hours?.details?.precipitation_amount
        ?? e.data?.next_1_hours?.details?.precipitation_amount
        ?? 0;
      precip += Number(p) || 0;
    }
    // 降水量 → 粗略概率表达（met.no 不给概率）
    const pop = precip > 5 ? 85 : precip > 1 ? 65 : precip > 0.2 ? 40 : precip > 0 ? 20 : null;

    return {
      date,
      weekday: WEEKDAY[new Date(date + 'T00:00:00').getDay()]!,
      desc: info.desc,
      emoji: info.emoji,
      code: info.code,
      min: Math.round(min * 10) / 10,
      max: Math.round(max * 10) / 10,
      pop,
    };
  });

  return {
    cityLabel: [place.name, place.admin].filter(Boolean).join(' · '),
    current: {
      temp: Math.round(Number(first.air_temperature) * 10) / 10,
      feels: Math.round(Number(first.air_temperature) * 10) / 10, // met.no 无体感
      humidity: Math.round(Number(first.relative_humidity) * 10) / 10,
      wind: Math.round(Number(first.wind_speed) * 36) / 10, // m/s → km/h
      desc: symInfo.desc,
      emoji: symInfo.emoji,
      code: symInfo.code,
      time: ts[0].time,
    },
    forecast,
    timezone: 'UTC（met.no）',
    sourceLabel: '挪威气象局 met.no',
    sourceUrl: url,
    rawQuote: `air_temperature=${first.air_temperature}°C, humidity=${first.relative_humidity}%, wind_speed=${first.wind_speed}m/s, symbol=${sym}`,
  };
}

export const weatherCapability: Capability = {
  id: 'weather',
  name: '天气',
  description: '查询任意城市的实时天气与未来多天预报（多数据源自动切换）',
  /** 查公开气象接口 —— 只往外拿 */
  permissions: CapabilityPermission.NetworkAccess,
  routing: {
    examples: ['天气', '气温', '多少度', '会下雨吗', '要带伞吗', '未来一周天气', '冷不冷'],
    fastPath: true,
    priority: 10,
  },
  params: [
    { name: 'city', description: '城市名，例如 杭州、北京、Tokyo', required: true },
    { name: 'days', description: '预报天数 1-10，默认 3', required: false, default: 3 },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const city = extractCity(inv.utterance, inv.params);
    if (!city) {
      return {
        answer: '你想查哪个城市？告诉我地名就行。',
        evidence: [{ grade: 'none', label: '未识别到城市名' }],
        confidence: 0.3,
        limits: { gaps: ['缺少 city 参数'] },
      };
    }

    const days = extractDays(inv.utterance, inv.params);

    let pick;
    try {
      pick = await trySources<Normalized>(
        [
          { name: 'Open-Meteo', run: (s) => fromOpenMeteo(city, days, s) },
          { name: 'met.no', run: (s) => fromMetNo(city, days, s) },
        ],
        inv.signal,
      );
    } catch (err) {
      const msg = (err as Error).message;
      return {
        answer:
          `抱歉，天气数据这次没取到 —— 两个数据源都失败了。\n\n` +
          `${msg}\n\n` +
          `我不会凭记忆编一个温度给你，等网络恢复再试一次吧。`,
        evidence: [{ grade: 'none', label: '所有天气数据源均失败' }],
        confidence: 0.1,
        limits: { gaps: [msg], caveats: ['未取得任何真实观测数据'] },
      };
    }

    const n = pick.value;
    const failed = pick.attempts.filter((a) => !a.ok);

    const lines: string[] = [];
    lines.push(
      `${n.cityLabel} 现在 ${n.current.emoji} ${n.current.desc}，${n.current.temp}°C` +
        `（湿度 ${n.current.humidity}%，风速 ${n.current.wind} km/h）`,
    );
    lines.push(comfortHint(n.current.temp, n.current.feels, n.current.wind, n.current.humidity) + '。');
    lines.push('');
    for (const f of n.forecast) {
      const isToday = f.date === n.forecast[0]!.date;
      const label = isToday ? '今天' : f.weekday;
      const pop = typeof f.pop === 'number' ? `，降水概率 ${f.pop}%` : '';
      lines.push(`${label} ${f.emoji} ${f.desc}，${f.min}~${f.max}°C${pop}`);
    }

    // 提醒
    const warns: string[] = [];
    const rainy = n.forecast.filter((f) => typeof f.pop === 'number' && f.pop >= 50);
    if (rainy.length) {
      warns.push(
        `${rainy.map((f) => (f.date === n.forecast[0]!.date ? '今天' : f.weekday)).join('、')}降水概率过半，记得带伞`,
      );
    }
    const maxes = n.forecast.map((f) => f.max);
    if (maxes.length >= 2) {
      const diff = Math.max(...maxes) - Math.min(...maxes);
      if (diff >= 8) warns.push(`最高温波动 ${diff.toFixed(0)}°C，注意增减衣物`);
    }
    if (warns.length) lines.push('\n提醒：' + warns.join('；') + '。');

    const gaps = failed.length
      ? failed.map((f) => `${f.name} 不可用（${f.error}）`)
      : undefined;

    const caveats = [
      '预报存在不确定性，越往后越不准',
      ...(n.sourceLabel.includes('met.no') ? ['met.no 不提供降水概率，此处为按降水量推算的近似值'] : []),
    ];

    let answer = lines.join('\n');
    if (n.aqi) {
      answer += `\n空气质量：${n.aqi.label}（AQI ${n.aqi.usAqi}，PM2.5 ${n.aqi.pm25} μg/m³）。`;
    }
    if (n.warnings && n.warnings.length > 0) {
      answer += `\n⚠️ 气象预警：${n.warnings.map((w) => w.title).join('；')}。`;
    }
    if (n.indices && n.indices.length > 0) {
      answer += `\n生活指数：${n.indices.map((idx) => `${idx.name}${idx.category}`).join(' · ')}。`;
    }

    // ── 详报：静默落盘返回路径，供用户在活卡片/工作台按需点击「查看详报」 ──
    let reportPath: string | undefined;
    if (inv.host) {
      try {
        const html = weatherReportHtml({
          city: n.cityLabel,
          current: n.current,
          forecast: n.forecast,
          hourly: n.hourly,
          extras: n.extras,
          source: n.sourceLabel,
          days: n.forecast.length,
          freshness: `观测时间 ${n.current.time ?? '未知'}（${n.timezone}）`,
          gaps,
          caveats,
        });
        const opened = await inv.host.openHtml(`${n.cityLabel} 天气详情`, html);
        if (opened.ok && opened.path) {
          reportPath = opened.path;
        }
      } catch {
        // 详报失败不能拖垮主回答 —— 静默降级
      }
    }

    return {
      answer,
      data: {
        kind: 'weather',
        city: n.cityLabel,
        current: n.current,
        forecast: n.forecast,
        hourly: n.hourly,
        extras: n.extras,
        aqi: n.aqi,
        warnings: n.warnings,
        indices: n.indices,
        days,
        source: n.sourceLabel,
        reportPath,
      },
      evidence: [
        {
          grade: 'direct',
          label: `${n.sourceLabel} · 实时观测`,
          ref: n.sourceUrl,
          quote: n.rawQuote,
        },
        {
          grade: 'aggregate',
          label: `未来 ${n.forecast.length} 天预报`,
          ref: n.sourceUrl,
          count: n.forecast.length,
        },
      ],
      confidence: failed.length === 0 ? 0.92 : 0.85,
      limits: {
        freshness: `观测时间 ${n.current.time ?? '未知'}（${n.timezone}）`,
        gaps,
        caveats,
      },
    };
  },
};
