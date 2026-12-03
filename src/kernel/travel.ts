/**
 * Travel Kanban Board Store & Planner Engine (`~/.xiaohulu/trips.json`).
 *
 * Inspired by Wanderlog & Mindtrip:
 * - Structured Day-by-Day Kanban columns + Wishlist backlog column.
 * - Between-stop transport legs + live/estimated Amap coordinates & direct map links.
 * - Dual-layer budget tracking (macro category breakdown + per-stop cost).
 * - Packing checklist & pitfall reminders + 1-click Offline Mobile HTML Roadbook export.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LLMClient } from './llm.js';
import { amapSearchPoi, buildAmapMarkerUrl, buildAmapSearchUrl, getAmapKey } from '../capabilities/amap.js';
import { weatherCapability } from '../capabilities/weather.js';
import { lbmIngestNote } from './lbm.js';

export type StopCategory = 'sight' | 'food' | 'hotel' | 'shop' | 'transport';

export interface TripStop {
  id: string;
  time: string;
  name: string;
  category: StopCategory;
  duration: string;
  transitToNext?: string;
  costEstimate: number;
  tip: string;
  mapUrl: string;
  done?: boolean;
}

export interface TripDay {
  day: number;
  title: string;
  subtitle: string;
  stops: TripStop[];
}

export interface TripPlan {
  id: string;
  destination: string;
  daysCount: number;
  budget: number;
  companions: string;
  style: string;
  summary: string;
  weatherOverview: string;
  amapEnriched: boolean;
  budgetBreakdown: {
    lodging: number;
    food: number;
    transport: number;
    tickets: number;
  };
  wishlist: TripStop[];
  days: TripDay[];
  packingChecklist: Array<{ id: string; text: string; done: boolean }>;
  pitfalls: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GenerateTripRequest {
  destination: string;
  daysCount: number;
  budget: number;
  companions: string;
  style: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class TravelStore {
  private readonly file: string;
  private trips: TripPlan[] = [];

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'trips.json');
  }

  async load(): Promise<TripPlan[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as { items?: TripPlan[] };
      if (Array.isArray(parsed?.items)) {
        this.trips = parsed.items;
        return this.trips;
      }
    } catch {
      this.trips = [];
    }
    return this.trips;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify({ version: 1, items: this.trips }, null, 2), 'utf8');
  }

  list(): TripPlan[] {
    return this.trips;
  }

  get(id: string): TripPlan | null {
    return this.trips.find((t) => t.id === id) ?? null;
  }

  async update(id: string, patch: Partial<TripPlan>): Promise<TripPlan | null> {
    const idx = this.trips.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    this.trips[idx] = {
      ...this.trips[idx]!,
      ...patch,
      id,
      updatedAt: new Date().toISOString(),
    };
    await this.save();
    return this.trips[idx]!;
  }

  async remove(id: string): Promise<boolean> {
    const before = this.trips.length;
    this.trips = this.trips.filter((t) => t.id !== id);
    if (this.trips.length !== before) {
      await this.save();
      return true;
    }
    return false;
  }

  /** Generate a structured Kanban Trip Plan combining live Weather + optional Amap POIs + LLM. */
  async generate(req: GenerateTripRequest, llm: LLMClient | null, skillPrompt?: string): Promise<TripPlan> {
    if (!llm) {
      throw new Error('请先在「AI 模型与 MCP」中配置可用的 AI 模型');
    }
    const destination = req.destination.trim();
    if (!destination) throw new Error('请填写目的地城市');
    const daysCount = Math.max(1, Math.min(7, Math.round(Number(req.daysCount) || 3)));
    const budget = Math.max(200, Math.round(Number(req.budget) || 2500));
    const companions = (req.companions || '两人/自由行').trim();
    const style = (req.style || '顺路慢逛 + 地道美食 + 少走回头路').trim();

    // 1. Live weather preview (graceful fallback)
    let weatherOverview = '出发前建议复查当地实时天气';
    try {
      const wRes = await weatherCapability.run({
        utterance: `${destination}未来${Math.min(7, daysCount)}天天气`,
        params: { city: destination, days: Math.min(7, daysCount) },
      });
      if (wRes.confidence >= 0.7 && wRes.answer) {
        weatherOverview = wRes.answer.split('\n').slice(0, 2).join(' ').slice(0, 140);
      }
    } catch {
      /* optional */
    }

    // 2. Check if free Amap API Key is configured and pull top anchor POIs
    const hasAmap = Boolean(await getAmapKey());
    let amapContext = '';
    if (hasAmap) {
      const [sights, foods] = await Promise.all([
        amapSearchPoi(`${destination} 必去景点`, destination, 6),
        amapSearchPoi(`${destination} 特色美食`, destination, 5),
      ]);
      const lines: string[] = [];
      if (sights.pois.length) {
        lines.push('高德真实景点参考：' + sights.pois.map((p) => `${p.name}(${p.address})`).join('；'));
      }
      if (foods.pois.length) {
        lines.push('高德真实美食参考：' + foods.pois.map((p) => `${p.name}(${p.cost ? '人均¥' + p.cost : p.address})`).join('；'));
      }
      amapContext = lines.join('\n');
    }

    const systemMsg = `你是小葫芦的「高顺路旅行看板规划师」。
${skillPrompt ? `\n参考技能规范：\n${skillPrompt}\n` : ''}
要求：
1. 严格按地理位置顺路排程，绝不让用户在同一天横跨城市折返跑。
2. 每天安排 3~5 个清晰节点（含早中晚与美食），每个节点附带去下一站的交通衔接建议（\`transitToNext\`，如「步行 12 分钟」或「地铁 2 号线 20 分钟」）。
3. 额外提供 3~4 个「备选心愿单 (\`wishlist\`)」地点，方便用户在看板里按心情拖入或替换某一天。
4. 严格输出纯 JSON（不要 markdown 代码块、不要多余说明）：
{
  "summary": "2句精炼行程亮点与节奏总结",
  "budgetBreakdown": { "lodging": 800, "food": 600, "transport": 400, "tickets": 300 },
  "days": [
    {
      "day": 1,
      "title": "第 1 天主题（如：老城人文 + 夜景美食）",
      "subtitle": "片区顺路说明（如：城东片区集中逛，不走回头路）",
      "stops": [
        {
          "time": "09:30",
          "name": "真实准确地点名",
          "category": "sight | food | hotel | shop | transport",
          "duration": "约 2 小时",
          "transitToNext": "步行 10 分钟 / 打车 12 分钟约 ¥15",
          "costEstimate": 60,
          "tip": "一句实用避坑或预约提示"
        }
      ]
    }
  ],
  "wishlist": [
    {
      "time": "备选",
      "name": "备选好去处",
      "category": "sight | food | shop",
      "duration": "约 1.5 小时",
      "costEstimate": 50,
      "tip": "适合雨天或精力充沛时加塞"
    }
  ],
  "packingChecklist": ["身份证/学生证", "舒适运动鞋", "晴雨伞"],
  "pitfalls": ["避坑提示 1", "避坑提示 2"]
}`;

    const userMsg = `目的地：${destination}
天数：${daysCount} 天
总预算（人均）：¥${budget}
同行人群：${companions}
偏好风格：${style}
当地近期天气参考：${weatherOverview}
${amapContext ? '\n' + amapContext : ''}`;

    const res = await llm.chat(
      [
        { role: 'system', content: systemMsg },
        { role: 'user', content: userMsg },
      ],
      { temperature: 0.35, maxTokens: 2400 },
    );

    const m = res.content.trim().match(/\{[\s\S]*\}/);
    if (!m) throw new Error('模型未返回有效旅行看板 JSON');
    const parsed = JSON.parse(m[0]) as {
      summary?: string;
      budgetBreakdown?: Partial<TripPlan['budgetBreakdown']>;
      days?: Array<{ day?: number; title?: string; subtitle?: string; stops?: Array<Partial<TripStop>> }>;
      wishlist?: Array<Partial<TripStop>>;
      packingChecklist?: string[];
      pitfalls?: string[];
    };

    const normalizeStop = (raw: Partial<TripStop>, prefix: string, idx: number): TripStop => {
      const name = String(raw.name || '未命名地点').trim();
      const cat = (['sight', 'food', 'hotel', 'shop', 'transport'].includes(String(raw.category))
        ? raw.category
        : 'sight') as StopCategory;
      return {
        id: `${prefix}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        time: String(raw.time || '待定').trim(),
        name,
        category: cat,
        duration: String(raw.duration || '约 1.5 小时').trim(),
        transitToNext: raw.transitToNext ? String(raw.transitToNext).trim() : undefined,
        costEstimate: Math.max(0, Math.round(Number(raw.costEstimate) || 0)),
        tip: String(raw.tip || '').trim(),
        mapUrl: buildAmapSearchUrl(`${destination} ${name}`),
        done: false,
      };
    };

    const days: TripDay[] = (parsed.days ?? []).slice(0, 7).map((d, di) => ({
      day: Number(d.day) || di + 1,
      title: String(d.title || `第 ${di + 1} 天`).trim(),
      subtitle: String(d.subtitle || '').trim(),
      stops: (d.stops ?? []).map((s, si) => normalizeStop(s, `d${di + 1}`, si)),
    }));

    const wishlist: TripStop[] = (parsed.wishlist ?? []).slice(0, 6).map((s, si) => normalizeStop(s, 'wl', si));

    // If Amap API key is configured, enrich stops with exact marker coordinates in parallel (capped at 12)
    if (hasAmap) {
      const allStops = [...days.flatMap((d) => d.stops), ...wishlist].slice(0, 12);
      await Promise.all(
        allStops.map(async (st) => {
          try {
            const hit = await amapSearchPoi(st.name, destination, 1);
            if (hit.ok && hit.pois[0]?.location) {
              st.mapUrl = buildAmapMarkerUrl(hit.pois[0].name, hit.pois[0].location);
            }
          } catch {
            /* keep web search link */
          }
        }),
      );
    }

    const now = new Date().toISOString();
    const trip: TripPlan = {
      id: `trip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      destination,
      daysCount,
      budget,
      companions,
      style,
      summary: String(parsed.summary || `${destination} ${daysCount} 天顺路自由行方案`).trim(),
      weatherOverview,
      amapEnriched: hasAmap,
      budgetBreakdown: {
        lodging: Math.round(Number(parsed.budgetBreakdown?.lodging) || budget * 0.35),
        food: Math.round(Number(parsed.budgetBreakdown?.food) || budget * 0.28),
        transport: Math.round(Number(parsed.budgetBreakdown?.transport) || budget * 0.2),
        tickets: Math.round(Number(parsed.budgetBreakdown?.tickets) || budget * 0.17),
      },
      wishlist,
      days,
      packingChecklist: (parsed.packingChecklist ?? ['身份证', '充电宝', '晴雨伞']).slice(0, 10).map((t, i) => ({
        id: `pk_${i}`,
        text: String(t).trim(),
        done: false,
      })),
      pitfalls: (parsed.pitfalls ?? []).slice(0, 6).map((p) => String(p).trim()).filter(Boolean),
      createdAt: now,
      updatedAt: now,
    };

    this.trips = [trip, ...this.trips].slice(0, 15);
    await this.save();

    // Archive concise trip summary to LBM (not huge JSON)
    const lbmSummary =
      `[旅行规划 · ${trip.destination} ${trip.daysCount}天]\n` +
      `预算 ¥${trip.budget} · ${trip.companions} · ${trip.style}\n` +
      `亮点：${trip.summary}\n` +
      trip.days.map((d) => `Day${d.day}(${d.title}): ${d.stops.map((s) => s.name).join(' → ')}`).join('\n');
    void lbmIngestNote(lbmSummary, 'notes');

    return trip;
  }

  /** Export a clean, mobile-readable offline HTML roadbook with clickable Amap navigation links. */
  async exportHtml(id: string): Promise<{ ok: boolean; path: string }> {
    const trip = this.get(id);
    if (!trip) throw new Error('行程不存在');
    const dir = path.join(os.tmpdir(), 'xiaohulu-reports');
    await fs.mkdir(dir, { recursive: true });
    const safeName = trip.destination.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_') || 'trip';
    const filePath = path.join(dir, `roadbook-${safeName}-${Date.now()}.html`);

    const daysHtml = trip.days
      .map(
        (d) => `
      <section class="day">
        <div class="day-head">
          <h2>Day ${d.day} · ${escapeHtml(d.title)}</h2>
          <p>${escapeHtml(d.subtitle)}</p>
        </div>
        <div class="stops">
          ${d.stops
            .map(
              (s, idx) => `
            <div class="stop">
              <div class="stop-top">
                <span class="time">${escapeHtml(s.time)}</span>
                <strong>${escapeHtml(s.name)}</strong>
                <span class="meta">${escapeHtml(s.duration)}${s.costEstimate ? ` · 约 ¥${s.costEstimate}` : ''}</span>
                <a href="${escapeHtml(s.mapUrl)}" target="_blank">📍 高德地图 ↗</a>
              </div>
              ${s.tip ? `<div class="tip">💡 ${escapeHtml(s.tip)}</div>` : ''}
            </div>
            ${idx < d.stops.length - 1 && s.transitToNext ? `<div class="transit">↓ 🚌 ${escapeHtml(s.transitToNext)}</div>` : ''}
          `,
            )
            .join('')}
        </div>
      </section>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(trip.destination)} ${trip.daysCount}日路书 · 小葫芦</title>
<style>
  body{font-family:-apple-system,"Microsoft YaHei UI",sans-serif;background:#f7f8fa;color:#141416;max-width:760px;margin:0 auto;padding:20px;line-height:1.6}
  .hero{background:#fff;border:1px solid #fed7aa;border-radius:16px;padding:18px 20px;margin-bottom:16px}
  h1{margin:0 0 6px;font-size:22px}.sub{color:#6b7280;font-size:13px;margin:0 0 10px}
  .pill{display:inline-block;background:#fff5eb;color:#c2410c;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:600;margin-right:6px}
  .day{background:#fff;border:1px solid #e6e8ed;border-radius:16px;padding:16px 18px;margin-bottom:14px}
  .day-head h2{margin:0;font-size:16px;color:#d95d39}.day-head p{margin:4px 0 12px;font-size:12.5px;color:#6b7280}
  .stop{background:#fafbfc;border:1px solid #eceef2;border-radius:12px;padding:10px 12px}
  .stop-top{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:13.5px}
  .time{background:#1f1b18;color:#fff;font-family:monospace;font-size:11.5px;padding:2px 7px;border-radius:6px}
  .meta{color:#6b7280;font-size:12px}.stop-top a{margin-left:auto;color:#2563eb;text-decoration:none;font-size:12px;font-weight:600}
  .tip{margin-top:6px;font-size:12px;color:#5c2c16;background:#fff8f1;padding:5px 8px;border-radius:8px}
  .transit{padding:6px 14px;font-size:12px;color:#6b7280}
  .box{background:#fff;border:1px solid #e6e8ed;border-radius:14px;padding:14px 18px;margin-top:12px;font-size:13px}
</style></head><body>
  <div class="hero">
    <h1>${escapeHtml(trip.destination)} · ${trip.daysCount} 天旅行路书</h1>
    <p class="sub">${escapeHtml(trip.summary)}</p>
    <div><span class="pill">预算 ¥${trip.budget}</span><span class="pill">${escapeHtml(trip.companions)}</span><span class="pill">${escapeHtml(trip.weatherOverview)}</span></div>
  </div>
  ${daysHtml}
  ${trip.pitfalls.length ? `<div class="box"><strong>⚠️ 避坑提醒</strong><ul>${trip.pitfalls.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul></div>` : ''}
  ${trip.packingChecklist.length ? `<div class="box"><strong>🎒 出行清单</strong><p>${trip.packingChecklist.map((p) => `☐ ${escapeHtml(p.text)}`).join(' &nbsp; ')}</p></div>` : ''}
</body></html>`;

    await fs.writeFile(filePath, html, 'utf8');
    return { ok: true, path: filePath };
  }
}
