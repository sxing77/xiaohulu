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
export type LbmArchiveStatus = 'archived' | 'failed' | 'pending';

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
  syncedToLbm?: boolean;
  lbmArchiveStatus?: LbmArchiveStatus;
  lbmArchiveError?: string;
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

/** Raw payload shape tolerated from the model (aliases allowed). */
interface RawTripPayload {
  summary?: string;
  budgetBreakdown?: Partial<TripPlan['budgetBreakdown']>;
  days?: Array<{ day?: number; title?: string; subtitle?: string; stops?: Array<Partial<TripStop>> }>;
  wishlist?: Array<Partial<TripStop>>;
  packingChecklist?: unknown[];
  pitfalls?: unknown[];
  [k: string]: unknown;
}

/**
 * Resilient JSON parser for trip plans (mirrors files.ts strategy):
 * 1. Strip markdown fences, parse the balanced root object.
 * 2. Repair truncated JSON (reasoning models / small max_tokens) by rewinding to the
 *    last complete element and closing open brackets.
 * 3. Salvage what we can field-by-field so we never 500 on a near-miss.
 */
function parseTripPlanJson(content: string, reasoning?: string): RawTripPayload {
  const sources = [content ?? '', reasoning ?? ''].filter((s) => s && s.trim());

  for (const src of sources) {
    const cleaned = src
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const start = cleaned.indexOf('{');
    if (start === -1) continue;
    const body = cleaned.slice(start);

    // Stage 1: direct parse
    try {
      return JSON.parse(body) as RawTripPayload;
    } catch {
      /* continue */
    }

    // Stage 2: structural bracket & truncation repair
    let inStr = false;
    let escaped = false;
    const stack: Array<'{' | '['> = [];
    let lastSafeCut = -1;
    let lastSafeStack: Array<'{' | '['> = [];

    for (let i = 0; i < body.length; i++) {
      const ch = body[i]!;
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{' || ch === '[') {
        stack.push(ch);
      } else if (ch === '}' || ch === ']') {
        stack.pop();
        if (stack.length === 0) {
          try {
            return JSON.parse(body.slice(0, i + 1)) as RawTripPayload;
          } catch {
            break;
          }
        }
        if (stack.length <= 2) {
          lastSafeCut = i + 1;
          lastSafeStack = [...stack];
        }
      }
    }

    if (lastSafeCut > 0 && lastSafeStack.length > 0) {
      const prefix = body.slice(0, lastSafeCut).replace(/,\s*$/, '');
      const closers = [...lastSafeStack]
        .reverse()
        .map((open) => (open === '[' ? ']' : '}'))
        .join('');
      try {
        return JSON.parse(prefix + closers) as RawTripPayload;
      } catch {
        /* continue to Stage 3 */
      }
    }

    // Stage 3: field-level salvage — pull at least a usable day 1 / summary
    const summaryMatch = body.match(/"summary"\s*:\s*"((?:\\.|[^"\\])*)"/);
    const dayStops: RawTripPayload['days'] = [];
    const stopRe =
      /\{\s*"time"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"name"\s*:\s*"((?:\\.|[^"\\])*)"[^{}]*?"duration"\s*:\s*"((?:\\.|[^"\\])*)"/g;
    const stops: Array<Partial<TripStop>> = [];
    let sm: RegExpExecArray | null;
    while ((sm = stopRe.exec(body)) !== null) {
      stops.push({ time: sm[1], name: sm[2], duration: sm[3] });
      if (stops.length >= 8) break;
    }
    if (stops.length > 0) {
      dayStops.push({ day: 1, title: '第 1 天（部分生成）', subtitle: '', stops });
    }
    const pitfalls = [...body.matchAll(/"pitfalls"\s*:\s*\[([\s\S]*?)\]/)];
    const pit = pitfalls[0]
      ? [...pitfalls[0]![1]!.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((x) => x[1]!)
      : [];

    if (summaryMatch || stops.length > 0) {
      return { summary: summaryMatch?.[1], days: dayStops, pitfalls: pit };
    }
  }

  throw new Error('模型未返回有效旅行看板 JSON');
}

/**
 * Normalize loosely-shaped model output into the canonical TripPlan payload.
 * Models (esp. Chinese ones) often answer with Chinese keys such as
 * 行程安排 / 第1天 / 路线 / 上午 instead of days/stops. Map those across.
 */
function normalizeTripPayload(raw: RawTripPayload | null): RawTripPayload {
  if (!raw) return {};
  const pick = (obj: any, keys: string[]): any => {
    for (const k of keys) {
      if (obj?.[k] !== undefined && obj?.[k] !== null && obj?.[k] !== '') return obj[k];
    }
    return undefined;
  };

  // ── Shape-driven extraction ────────────────────────────────────────────
  // Reasoning models change their JSON schema on almost every call (days/stops,
  // itinerary/activities, itinerary/schedule, 行程安排/上午...). Instead of
  // chasing key names, walk the whole object and recognise things by SHAPE.
  const NAME_KEYS = ['name', 'title', 'activity', '活动', '名称', '地点', 'spot', 'place', '景点', 'poi', '项目', '餐厅'];  const isObj = (v: any): v is Record<string, any> => v && typeof v === 'object' && !Array.isArray(v);

  const looksLikeStop = (o: any): boolean =>
    isObj(o) && NAME_KEYS.some((k) => typeof o[k] === 'string' && o[k].trim().length > 0);

  const pickFrom = (o: any, keys: string[]): any => {
    for (const k of keys) {
      if (o?.[k] !== undefined && o?.[k] !== null && o?.[k] !== '') return o[k];
    }
    return undefined;
  };

  // Arrays that look like a list of stops (all/most items are stop-like)
  const arrayOfStops = (arr: any[]): boolean =>
    arr.length > 0 && arr.filter(looksLikeStop).length >= Math.ceil(arr.length * 0.6);

  // Arrays that look like days: items are objects that contain a nested stop array,
  // either directly ({day, stops}) or one level deeper ({ "第1天": { 时间安排: [...] } }).
  const hasNestedStopArray = (node: any, depth = 0): boolean => {
    if (depth > 3 || !isObj(node)) return false;
    for (const v of Object.values(node)) {
      if (Array.isArray(v) && arrayOfStops(v as any[])) return true;
      if (isObj(v) && hasNestedStopArray(v, depth + 1)) return true;
    }
    return false;
  };
  // An object counts as a "day" if it holds a nested stop array OR carries several
  // time-slot objects (上午/午餐/下午/晚餐 …) with descriptive content.
  const SLOT_KEY_RE = /^(上午|中午|午餐|下午|晚上|晚餐|morning|afternoon|evening|lunch|dinner)/;
  const looksLikeDayObject = (it: any): boolean => {
    if (!isObj(it)) return false;
    if (hasNestedStopArray(it)) return true;
    // unwrap single-key wrapper: { "第1天": {...} }
    const keys = Object.keys(it);
    const inner = keys.length === 1 && isObj(it[keys[0]!]) ? it[keys[0]!] : it;
    if (!isObj(inner)) return false;
    if (hasNestedStopArray(inner)) return true;
    return Object.keys(inner).filter((k) => SLOT_KEY_RE.test(k)).length >= 2;
  };
  const arrayOfDays = (arr: any[]): boolean =>
    arr.length > 0 && arr.filter((it) => looksLikeDayObject(it)).length >= Math.ceil(arr.length * 0.6);

  // DFS: collect every array with a rough depth, so we can pick the shallowest day list
  type ArrHit = { arr: any[]; depth: number; key: string };
  const allArrays: ArrHit[] = [];
  const seen = new Set<any>();
  const walk = (node: any, depth: number, key: string) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      allArrays.push({ arr: node, depth, key });
      node.slice(0, 40).forEach((item) => walk(item, depth + 1, key));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') walk(v, depth + 1, k);
    }
  };
  walk(raw, 0, 'root');

  const dayArrays = allArrays.filter((h) => arrayOfDays(h.arr)).sort((a, b) => a.depth - b.depth);
  // Arrays injected as *reference material* (prompt context such as 高德真实景点参考)
  // must never be treated as itinerary/wishlist content.
  const REF_KEY_RE = /参考|参考景点|高德|真实|reference|context|prompt/i;
  const stopArraysFlat = allArrays
    .filter((h) => arrayOfStops(h.arr) && !arrayOfDays(h.arr) && !REF_KEY_RE.test(h.key))
    .sort((a, b) => b.arr.length - a.arr.length);

  // Category inference
  const catMap: Record<string, StopCategory> = {
    景点: 'sight', 景区: 'sight', 公园: 'sight', 博物馆: 'sight', 寺: 'sight', 湖: 'sight',
    美食: 'food', 餐: 'food', 餐厅: 'food', 小吃: 'food', 饮: 'food',
    住宿: 'hotel', 酒店: 'hotel', 客栈: 'hotel', 民宿: 'hotel',
    购物: 'shop', 商城: 'shop', 商场: 'shop',
    交通: 'transport', 车站: 'transport', 机场: 'transport',
  };
  const FOOD_RE = /餐|吃|美食|火锅|小吃|茶|咖啡|羊肉|牛肉|面|饭|馆|烧烤|串|甜品|酒|食府|菜馆|饺子|包子/;
  const toCat = (v: unknown): StopCategory => {
    const s = String(v ?? '');
    if (['sight', 'food', 'hotel', 'shop', 'transport'].includes(s)) return s as StopCategory;
    for (const [zh, cat] of Object.entries(catMap)) if (s.includes(zh)) return cat;
    return FOOD_RE.test(s) ? 'food' : 'sight';
  };

  const toStop = (a: any, fallbackTime = '待定'): Partial<TripStop> | null => {
    if (typeof a === 'string' && a.trim()) {
      return {
        time: fallbackTime,
        name: a.trim().slice(0, 60),
        category: toCat(a),
        duration: '约 1.5 小时',
        tip: '',
        costEstimate: 0,
      };
    }
    if (!isObj(a)) return null;
    // Name may live under many keys; when absent, derive it from a descriptive
    // field such as 安排 / 推荐 (common in Chinese object-style itineraries).
    let name = pickFrom(a, NAME_KEYS);
    let derivedFromDesc = false;
    if (typeof name !== 'string' || !name.trim()) {
      const desc = pickFrom(a, ['安排', '推荐', 'description', 'desc', 'detail', '内容']);
      if (typeof desc === 'string' && desc.trim()) {
        name = desc.trim();
        derivedFromDesc = true;
      }
    }
    if (typeof name !== 'string' || !name.trim()) return null;
    // If the name came from a long description, take the leading place phrase.
    let displayName = name.trim();
    if (derivedFromDesc) {
      const cut = displayName.split(/[，。；,;(（:：]/)[0]?.trim();
      displayName = (cut && cut.length >= 2 ? cut : displayName).slice(0, 60);
    }
    const explicitCat = pickFrom(a, ['category', 'type', '类型', '分类']);
    const cost = pickFrom(a, [
      'costEstimate', 'cost_per_person_cny', 'cost', 'estimated_cost',
      '花费', '人均花费估算', '人均', 'per_capita_cny', 'budget',
    ]);
    return {
      time: String(pickFrom(a, ['time', '时间段', '开始时间', 'slot']) ?? fallbackTime).trim(),
      name: displayName,
      category: explicitCat ? toCat(explicitCat) : toCat(displayName),
      duration: String(pickFrom(a, ['duration', '时长', '游玩时长']) ?? '约 1.5 小时').trim(),
      transitToNext: pickFrom(a, ['transitToNext', '交通', '衔接', 'transit']),
      costEstimate: Number(cost) || 0,
      tip: String(pickFrom(a, ['tip', 'note', 'notes', '备注', '提示', '说明']) ?? '').trim(),
    };
  };

  const days: NonNullable<RawTripPayload['days']> = [];

  const collectStopsFrom = (dayObj: any): Array<Partial<TripStop>> => {
    const stops: Array<Partial<TripStop>> = [];

    // Unwrap single-key day objects like { "第1天": { ... } } / { "day1": {...} }
    let day = dayObj;
    if (isObj(dayObj) && !NAME_KEYS.some((k) => typeof dayObj[k] === 'string')) {
      const keys = Object.keys(dayObj);
      if (keys.length === 1 && isObj(dayObj[keys[0]!])) {
        day = dayObj[keys[0]!];
      }
    }

    // Universal slot handling: each slot value may be a string, a string[],
    // or an object with 名称/name/人均/per_capita.
    const SLOTS: Array<[string[], string]> = [
      [['上午', 'morning'], '09:30'],
      [['中午', '午餐', 'lunch'], '12:00'],
      [['下午', 'afternoon'], '14:30'],
      [['晚上', '晚餐', 'evening', 'dinner'], '18:30'],
    ];
    const pushSlotValue = (v: any, time: string) => {
      if (v == null) return;
      if (typeof v === 'string') {
        const s = toStop(v.trim(), time);
        if (s) stops.push({ ...s, time });
        return;
      }
      if (Array.isArray(v)) {
        for (const item of v) pushSlotValue(item, time);
        return;
      }
      // object form: { 名称/name, 人均/per_capita, ... }
      const s = toStop(v, time);
      if (s) stops.push({ ...s, time });
    };

    // 1) nested arrays of stops (activities/spots/节点...) — skip pure-string arrays,
    //    those are handled as slots below.
    for (const [k, v] of Object.entries(day ?? {})) {
      if (Array.isArray(v) && arrayOfStops(v as any[])) {
        const isSlotKey = SLOTS.some(([keys]) => keys.includes(k));
        for (const item of v as any[]) {
          const s = toStop(item);
          if (s) stops.push(isSlotKey ? { ...s, time: s.time || '待定' } : s);
        }
      }
    }

    // 2) explicit slots — values may be string / string[] / object.
    //    Walk every slot-like key on the day object so variants like "上午至中午"
    //    or "早餐" are also captured.
    const slotEntries: Array<[string, string]> = [
      ['上午', '09:30'],
      ['morning', '09:30'],
      ['中午', '12:00'],
      ['午餐', '12:00'],
      ['lunch', '12:00'],
      ['下午', '14:30'],
      ['afternoon', '14:30'],
      ['晚上', '18:30'],
      ['晚餐', '18:30'],
      ['evening', '18:30'],
      ['dinner', '18:30'],
    ];
    let didSlots = false;
    for (const [k, v] of Object.entries(day ?? {})) {
      const hit = slotEntries.find(([sk]) => k.startsWith(sk) || k.includes(sk));
      if (!hit) continue;
      // arrays of objects were already handled in step 1
      if (Array.isArray(v) && (v as any[]).every((x) => typeof x !== 'string')) continue;
      if (v == null || (typeof v === 'string' && !v.trim())) continue;
      pushSlotValue(v, hit[1]);
      didSlots = true;
    }
    void didSlots;

    // 3) accommodation / transport as extra stops when nothing else produced
    if (stops.length === 0) {
      const hotel = pickFrom(day, ['住宿', '住宿建议', 'hotel', 'accommodation']);
      if (hotel && typeof hotel === 'object') {
        const hn = pickFrom(hotel, ['名称', 'name', '区域', 'type']);
        if (hn) {
          stops.push({
            time: '当晚',
            name: String(hn).trim(),
            category: 'hotel',
            duration: '过夜',
            costEstimate: Number(pickFrom(hotel, ['人均', 'per_capita', '参考房费', 'cost'])) || 0,
            tip: String(pickFrom(hotel, ['推荐', 'note', '说明']) ?? '').trim(),
          });
        }
      }
    }

    return stops;
  };

  if (dayArrays.length > 0) {
    const chosen = dayArrays[0]!.arr;
    chosen.forEach((d: any, di: number) => {
      if (!isObj(d)) return;
      const stops = collectStopsFrom(d);
      if (stops.length === 0) return;
      const dayNum = Number(pickFrom(d, ['day', '天数', '日', 'dayIndex'])) || di + 1;
      const titleRaw =
        pickFrom(d, ['title', 'theme', '主题', '标题', 'name']) ??
        Object.entries(d).find(([k]) => /^第\s*\d+\s*天/.test(k))?.[1];
      const title =
        typeof titleRaw === 'string'
          ? titleRaw
          : isObj(titleRaw)
            ? String(pickFrom(titleRaw, ['name', 'title', 'theme', 'text']) ?? '')
            : '';
      days.push({
        day: dayNum,
        title: String(title).trim() || `第 ${dayNum} 天`,
        subtitle: String(pickFrom(d, ['subtitle', '片区', '说明', '路线', 'route', 'summary']) ?? '').trim(),
        stops,
      });
    });
  } else if (stopArraysFlat.length > 0) {
    // No day grouping — treat the biggest stop list as a single day
    const stops = stopArraysFlat[0]!.arr.map((x: any) => toStop(x)).filter((x): x is Partial<TripStop> => !!x);
    if (stops.length > 0) {
      days.push({ day: 1, title: '第 1 天', subtitle: '', stops });
    }
  }

  // Wishlist: stop-like arrays that are NOT the day array we consumed
  const consumedArr = dayArrays.length > 0 ? dayArrays[0]!.arr : null;
  const wishArrays = stopArraysFlat.filter((h) => h.arr !== consumedArr);
  let wishlist: Array<Partial<TripStop>> = [];
  // Prefer arrays whose key hints at alternatives/wishlist
  const wishHint = /wish|alternat|备选|心愿|backup|option/i;
  const hinted = wishArrays.filter((h) => wishHint.test(h.key));
  const wishSource = (hinted.length > 0 ? hinted : wishArrays).sort((a, b) => b.arr.length - a.arr.length)[0];
  if (wishSource) {
    wishlist = wishSource.arr
      .map((x: any) => toStop(x, '备选'))
      .filter((x): x is Partial<TripStop> => !!x)
      .slice(0, 6)
      .map((x) => ({ ...x, time: '备选' }));
  }

  // Packing checklist
  const rawPacking = pick(raw, ['packingChecklist', 'packing', '出行清单', '必备清单', '携带清单']);
  const packingChecklist = Array.isArray(rawPacking)
    ? rawPacking.map((x) => (typeof x === 'string' ? x : String((x as any)?.text ?? (x as any)?.name ?? ''))).filter(Boolean)
    : [];

  // Pitfalls: tips / pitfalls / 避坑 / 注意事项 / 备注
  const rawPit = pick(raw, ['pitfalls', 'tips', '避坑', '避坑提醒', '注意事项', '备注', 'warnings']);
  const pitfalls = Array.isArray(rawPit)
    ? rawPit
        .map((x) => (typeof x === 'string' ? x : String((x as any)?.text ?? (x as any)?.note ?? (x as any)?.tip ?? '')))
        .filter(Boolean)
    : typeof rawPit === 'string'
      ? [rawPit]
      : [];

  // Budget: budgetBreakdown / budget_breakdown_per_person_cny / 预算明细...
  const budgetRaw = pick(raw, [
    'budgetBreakdown',
    'budget_breakdown_per_person_cny',
    '预算估算_人均',
    '预算明细人均估算',
    '预算拆分',
    '预算',
    'budget',
  ]);
  const budgetBreakdown =
    budgetRaw && typeof budgetRaw === 'object'
      ? {
          lodging: Number(pick(budgetRaw, ['lodging', 'accommodation', '住宿', '住宿费'])) || undefined,
          food: Number(pick(budgetRaw, ['food', '餐饮', '餐饮费'])) || undefined,
          transport: Number(pick(budgetRaw, ['transport', '市内交通', '交通', '交通费'])) || undefined,
          tickets: Number(pick(budgetRaw, ['tickets', '门票', '门票与体验', '门票费'])) || undefined,
        }
      : undefined;

  const summaryRaw = pick(raw, ['summary', '摘要', '亮点', '总览', '行程亮点', 'overview']);
  const summary =
    summaryRaw === undefined
      ? undefined
      : Array.isArray(summaryRaw)
        ? summaryRaw.join('；')
        : typeof summaryRaw === 'object' && summaryRaw
          ? String((summaryRaw as any).text ?? '')
          : String(summaryRaw);

  return { summary, budgetBreakdown, days, wishlist, packingChecklist, pitfalls };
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
4. **你的整条回复只允许是一个 JSON 对象，不得有任何其他文字**：不要 Markdown 标题、不要表格、不要「以下是行程」之类开场白、不要 \`\`\` 代码块、不要结尾说明。回复第一个字符必须是 {，最后一个字符必须是 }。
5. **必须使用下列英文键名，不要翻译成中文键名**（不要写「行程安排」「第1天」「上午」，必须写 days/stops/time/name）：
{
  "summary": "2句精炼行程亮点与节奏总结",
  "budgetBreakdown": { "lodging": 800, "food": 600, "transport": 400, "tickets": 300 },
  "days": [
    {
      "day": 1,
      "title": "第 1 天主题",
      "subtitle": "片区顺路说明",
      "stops": [
        { "time": "09:30", "name": "真实地点名", "category": "sight", "duration": "约 2 小时", "transitToNext": "步行 10 分钟", "costEstimate": 60, "tip": "避坑提示" },
        { "time": "12:30", "name": "餐厅名", "category": "food", "duration": "约 1 小时", "transitToNext": "打车 12 分钟约 ¥15", "costEstimate": 80, "tip": "建议提前排队" },
        { "time": "14:30", "name": "下午景点", "category": "sight", "duration": "约 2 小时", "transitToNext": "步行 8 分钟", "costEstimate": 45, "tip": "" }
      ]
    }
  ],
  "wishlist": [
    { "time": "备选", "name": "备选好去处", "category": "sight", "duration": "约 1.5 小时", "costEstimate": 50, "tip": "适合雨天加塞" },
    { "time": "备选", "name": "备选餐厅", "category": "food", "duration": "约 1 小时", "costEstimate": 70, "tip": "排队久可换" }
  ],
  "packingChecklist": ["身份证/学生证", "舒适运动鞋", "晴雨伞", "充电宝"],
  "pitfalls": ["避坑提示 1", "避坑提示 2"]
}
硬性要求：每天的 stops 至少 3 项（含至少 1 个 food）；wishlist 至少 3 项；packingChecklist 至少 4 项；pitfalls 至少 2 项。category 只能取 sight / food / hotel / shop / transport 之一。`;

    const userMsg = `目的地：${destination}
天数：${daysCount} 天
总预算（人均）：¥${budget}
同行人群：${companions}
偏好风格：${style}
当地近期天气参考：${weatherOverview}
${amapContext ? '\n' + amapContext : ''}

现在只输出上面规定的那个 JSON 对象，不要输出任何其他内容。`;

    const res = await llm.chat(
      [
        { role: 'system', content: systemMsg },
        { role: 'user', content: userMsg },
      ],
      // 推理模型思考会先吃掉大量 token；jsonMode 强制 JSON 输出，预算给足以免截断。
      {
        temperature: 0.35,
        maxTokens: 8192,
        jsonMode: true,
        // 强约束：直接把看板 schema 交给模型，显著减少"自创键名"导致的解析失败。
        // 端点不支持 json_schema 时会自动回退到 json_object / 纯文本。
        jsonSchema: {
          name: 'trip_plan',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              budgetBreakdown: {
                type: 'object',
                properties: {
                  lodging: { type: 'number' },
                  food: { type: 'number' },
                  transport: { type: 'number' },
                  tickets: { type: 'number' },
                },
              },
              days: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    day: { type: 'number' },
                    title: { type: 'string' },
                    subtitle: { type: 'string' },
                    stops: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          time: { type: 'string' },
                          name: { type: 'string' },
                          category: { type: 'string', enum: ['sight', 'food', 'hotel', 'shop', 'transport'] },
                          duration: { type: 'string' },
                          transitToNext: { type: 'string' },
                          costEstimate: { type: 'number' },
                          tip: { type: 'string' },
                        },
                        required: ['time', 'name', 'category'],
                      },
                    },
                  },
                  required: ['day', 'title', 'stops'],
                },
              },
              wishlist: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    time: { type: 'string' },
                    name: { type: 'string' },
                    category: { type: 'string', enum: ['sight', 'food', 'hotel', 'shop', 'transport'] },
                    duration: { type: 'string' },
                    costEstimate: { type: 'number' },
                    tip: { type: 'string' },
                  },
                  required: ['name', 'category'],
                },
              },
              packingChecklist: { type: 'array', items: { type: 'string' } },
              pitfalls: { type: 'array', items: { type: 'string' } },
            },
            required: ['summary', 'days'],
          },
        },
      },
    );

    const parsed = normalizeTripPayload(parseTripPlanJson(res.content, res.reasoningContent ?? ''));

    // Debug aid: dump the raw model reply + normalized result when explicitly enabled.
    if (process.env.XIAOHULU_DEBUG_TRAVEL === '1') {
      try {
        const fsx = await import('node:fs');
        fsx.writeFileSync(
          path.join(os.tmpdir(), `xiaohulu-travel-debug-${Date.now()}.json`),
          JSON.stringify({ finishReason: res.finishReason, rawContent: res.content, rawReasoning: res.reasoningContent, parsed }, null, 2),
          'utf8',
        );
      } catch {
        /* ignore */
      }
    }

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
      packingChecklist: (parsed.packingChecklist?.length ? parsed.packingChecklist : ['身份证', '充电宝', '晴雨伞', '舒适运动鞋']).slice(0, 10).map((t, i) => ({
        id: `pk_${i}`,
        text: String(t).trim(),
        done: false,
      })),
      pitfalls: (parsed.pitfalls ?? []).slice(0, 6).map((p) => String(p).trim()).filter(Boolean),
      createdAt: now,
      updatedAt: now,
      syncedToLbm: false,
      lbmArchiveStatus: 'pending',
    };

    this.trips = [trip, ...this.trips].slice(0, 15);
    await this.save();

    // Archive concise trip summary to LBM (not huge JSON)
    const lbmSummary =
      `[旅行规划 · ${trip.destination} ${trip.daysCount}天]\n` +
      `预算 ¥${trip.budget} · ${trip.companions} · ${trip.style}\n` +
      `亮点：${trip.summary}\n` +
      trip.days.map((d) => `Day${d.day}(${d.title}): ${d.stops.map((s) => s.name).join(' → ')}`).join('\n');
    try {
      const ingestRes = await lbmIngestNote(lbmSummary, 'notes');
      if (ingestRes.ok === true) {
        trip.syncedToLbm = true;
        trip.lbmArchiveStatus = 'archived';
        trip.lbmArchiveError = undefined;
      } else {
        trip.syncedToLbm = false;
        trip.lbmArchiveStatus = 'failed';
        trip.lbmArchiveError = ingestRes.output || 'LBM 归档失败';
      }
    } catch (err) {
      trip.syncedToLbm = false;
      trip.lbmArchiveStatus = 'failed';
      trip.lbmArchiveError = (err as Error)?.message || 'LBM 归档失败';
    }
    await this.save();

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
