/**
 * 高德地图（Amap Web Service API）轻量直连能力 —— 个人认证开发者完全免费：
 * - 路径规划 / 地理编码：150,000 次/月
 * - POI 地点/美食/景点搜索：5,000 次/月
 *
 * 在「AI 模型与 MCP」填入免费 AMAP_API_KEY 即自动激活真实坐标、驾车/步行耗时与直达导航链接；
 * 未填 Key 时也能优雅返回高德网页地图直达链接并引导配置。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import { loadExtras } from '../kernel/extras.js';

export interface AmapPoi {
  name: string;
  address: string;
  city: string;
  location: string; // "lng,lat"
  type: string;
  rating?: string;
  cost?: string;
  mapUrl: string;
}

export interface AmapRouteResult {
  originName: string;
  destName: string;
  distanceKm: number;
  durationMin: number;
  taxiCost?: number;
  mode: 'driving' | 'walking';
  navUrl: string;
}

export async function getAmapKey(): Promise<string | null> {
  const ext = await loadExtras();
  return ext.amapApiKey || process.env.AMAP_API_KEY?.trim() || process.env.AMAP_MAPS_API_KEY?.trim() || null;
}

export function buildAmapSearchUrl(query: string): string {
  return `https://ditu.amap.com/search?query=${encodeURIComponent(query)}`;
}

export function buildAmapMarkerUrl(name: string, location?: string): string {
  if (location && location.includes(',')) {
    return `https://uri.amap.com/marker?position=${encodeURIComponent(location)}&name=${encodeURIComponent(name)}&src=xiaohulu`;
  }
  return buildAmapSearchUrl(name);
}

export async function amapSearchPoi(
  keywords: string,
  city?: string,
  limit = 6,
): Promise<{ ok: boolean; pois: AmapPoi[]; missingKey?: boolean; error?: string }> {
  const key = await getAmapKey();
  if (!key) {
    return { ok: false, pois: [], missingKey: true };
  }
  const params = new URLSearchParams({
    key,
    keywords: keywords.trim(),
    offset: String(Math.max(1, Math.min(12, limit))),
    page: '1',
    extensions: 'all',
  });
  if (city?.trim()) params.set('city', city.trim());

  const res = await fetch(`https://restapi.amap.com/v3/place/text?${params.toString()}`);
  if (!res.ok) return { ok: false, pois: [], error: `HTTP ${res.status}` };
  const j = (await res.json()) as {
    status?: string;
    info?: string;
    pois?: Array<{
      name?: string;
      address?: string | string[];
      cityname?: string;
      location?: string;
      type?: string;
      biz_ext?: { rating?: string | string[]; cost?: string | string[] };
    }>;
  };
  if (j.status !== '1') {
    return { ok: false, pois: [], error: j.info || '高德接口返回错误' };
  }

  const pois: AmapPoi[] = (j.pois ?? []).map((p) => {
    const name = String(p.name || '').trim();
    const loc = typeof p.location === 'string' ? p.location : '';
    const addr = Array.isArray(p.address) ? p.address.join('') : String(p.address || '');
    const rating = Array.isArray(p.biz_ext?.rating) ? '' : String(p.biz_ext?.rating || '');
    const cost = Array.isArray(p.biz_ext?.cost) ? '' : String(p.biz_ext?.cost || '');
    return {
      name,
      address: addr,
      city: String(p.cityname || city || ''),
      location: loc,
      type: String(p.type || ''),
      rating: rating || undefined,
      cost: cost || undefined,
      mapUrl: buildAmapMarkerUrl(name, loc),
    };
  });
  return { ok: true, pois };
}

export async function amapPlanRoute(
  origin: string,
  destination: string,
  city?: string,
  mode: 'driving' | 'walking' = 'driving',
): Promise<{ ok: boolean; route?: AmapRouteResult; missingKey?: boolean; error?: string }> {
  const key = await getAmapKey();
  if (!key) return { ok: false, missingKey: true };

  const [oRes, dRes] = await Promise.all([
    amapSearchPoi(origin, city, 1),
    amapSearchPoi(destination, city, 1),
  ]);
  const oPoi = oRes.pois[0];
  const dPoi = dRes.pois[0];
  if (!oPoi?.location || !dPoi?.location) {
    return { ok: false, error: `未能定位起点「${origin}」或终点「${destination}」` };
  }

  const endpoint =
    mode === 'walking'
      ? 'https://restapi.amap.com/v3/direction/walking'
      : 'https://restapi.amap.com/v3/direction/driving';
  const params = new URLSearchParams({
    key,
    origin: oPoi.location,
    destination: dPoi.location,
  });
  const res = await fetch(`${endpoint}?${params.toString()}`);
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const j = (await res.json()) as {
    status?: string;
    info?: string;
    route?: {
      taxi_cost?: string;
      paths?: Array<{ distance?: string; duration?: string }>;
    };
  };
  if (j.status !== '1' || !j.route?.paths?.length) {
    return { ok: false, error: j.info || '路线规划无结果' };
  }
  const path0 = j.route.paths[0]!;
  const distanceKm = Math.round((Number(path0.distance || 0) / 1000) * 10) / 10;
  const durationMin = Math.max(1, Math.round(Number(path0.duration || 0) / 60));
  const taxiCost = j.route.taxi_cost ? Math.round(Number(j.route.taxi_cost)) : undefined;

  const navUrl =
    `https://uri.amap.com/navigation?from=${encodeURIComponent(oPoi.location + ',' + oPoi.name)}` +
    `&to=${encodeURIComponent(dPoi.location + ',' + dPoi.name)}&mode=${mode === 'walking' ? 'walk' : 'car'}&src=xiaohulu`;

  return {
    ok: true,
    route: {
      originName: oPoi.name,
      destName: dPoi.name,
      distanceKm,
      durationMin,
      taxiCost: Number.isFinite(taxiCost) ? taxiCost : undefined,
      mode,
      navUrl,
    },
  };
}

export const amapCapability: Capability = {
  id: 'amap-maps',
  name: '高德地图查询',
  description:
    '调用高德地图查询景点/美食/酒店地点（mode="poi"）或规划两点间驾车/步行路线、真实距离、预计耗时与预估打车费（mode="route"），并返回可点击的高德导航链接。',
  permissions: CapabilityPermission.NetworkAccess,
  routing: {
    examples: [
      '从西湖到杭州东站开车多久',
      '南京老门东附近有什么美食',
      '帮我查一下上海外滩到迪士尼路线',
      '高德地图搜一下附近咖啡馆',
    ],
    fastPath: false,
    priority: 5,
  },
  params: [
    { name: 'mode', description: '查询类型：poi（搜地点/美食/景点）或 route（查路线耗时）', required: true },
    { name: 'query', description: '搜地点时的关键词（mode=poi 时必填）', required: false },
    { name: 'city', description: '所在城市名，如 杭州 / 南京', required: false },
    { name: 'origin', description: '起点名称（mode=route 时必填）', required: false },
    { name: 'destination', description: '终点名称（mode=route 时必填）', required: false },
    { name: 'travelMode', description: '出行方式：driving（驾车，默认）或 walking（步行）', required: false },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const mode = String(inv.params.mode || 'poi').toLowerCase();
    const city = typeof inv.params.city === 'string' ? inv.params.city : undefined;

    if (mode === 'route') {
      const origin = String(inv.params.origin || '').trim();
      const dest = String(inv.params.destination || '').trim();
      const travelMode = String(inv.params.travelMode || 'driving') === 'walking' ? 'walking' : 'driving';
      if (!origin || !dest) {
        return {
          answer: '查路线需要告诉我起点和终点名称哦。',
          evidence: [{ grade: 'none', label: '缺少起终点' }],
          confidence: 0.3,
        };
      }
      const res = await amapPlanRoute(origin, dest, city, travelMode);
      if (res.missingKey) {
        const url = buildAmapSearchUrl(`${origin} 到 ${dest}`);
        return {
          answer:
            `暂未配置免费高德 API Key，无法获取精准实时耗时。\n` +
            `- 可先点击打开 [高德地图网页查路线](${url})\n` +
            `- 去 [高德开放平台](https://lbs.amap.com/) 完成个人实名免费申请 Web 服务 Key（月 15 万次免费），填进工作台「AI 模型与 MCP → 天气、新闻与地图增强源」即可解锁精准路线与耗时。`,
          evidence: [{ grade: 'none', label: '未配置 AMAP_API_KEY' }],
          confidence: 0.4,
        };
      }
      if (!res.ok || !res.route) {
        return {
          answer: `高德路线查询未成功：${res.error || '未知错误'}`,
          evidence: [{ grade: 'none', label: '高德路线查询失败' }],
          confidence: 0.2,
        };
      }
      const r = res.route;
      const modeText = r.mode === 'walking' ? '步行' : '驾车/打车';
      const taxiText = r.taxiCost ? `，预估打车约 **¥${r.taxiCost}**` : '';
      return {
        answer:
          `从 **${r.originName}** 到 **${r.destName}**（${modeText}）：\n` +
          `- 距离：**${r.distanceKm} 公里**\n` +
          `- 预计耗时：**约 ${r.durationMin} 分钟**${taxiText}\n` +
          `- 导航直达：[在高德地图打开路线 ↗](${r.navUrl})`,
        data: { kind: 'amap-route', route: r },
        evidence: [{ grade: 'direct', label: `高德地图 · ${modeText}路线`, ref: r.navUrl }],
        confidence: 0.94,
      };
    }

    // POI search
    const q = String(inv.params.query || inv.utterance || '').trim();
    const res = await amapSearchPoi(q, city, 6);
    if (res.missingKey) {
      const url = buildAmapSearchUrl(city ? `${city} ${q}` : q);
      return {
        answer:
          `暂未配置免费高德 API Key。可先直接点 [高德地图搜索「${q}」](${url})，或在工作台「AI 模型与 MCP」填入免费个人高德 Web 服务 Key（每月 5,000 次 POI 免费额度）解锁结构化地点与坐标。`,
        evidence: [{ grade: 'none', label: '未配置 AMAP_API_KEY' }],
        confidence: 0.4,
      };
    }
    if (!res.ok || res.pois.length === 0) {
      return {
        answer: `高德地图未搜到与「${q}」相关的地点${res.error ? `（${res.error}）` : ''}。`,
        evidence: [{ grade: 'none', label: '高德 POI 无命中' }],
        confidence: 0.3,
      };
    }

    const lines = res.pois.map((p, i) => {
      const extra = [p.rating ? `评分 ${p.rating}` : '', p.cost ? `人均 ¥${p.cost}` : '']
        .filter(Boolean)
        .join(' · ');
      return `${i + 1}. **[${p.name}](${p.mapUrl})**${extra ? `（${extra}）` : ''} — ${p.address || p.city}`;
    });
    const evidence: Evidence[] = [
      { grade: 'aggregate', label: `高德地图 · ${res.pois.length} 个地点`, count: res.pois.length },
      ...res.pois.slice(0, 3).map((p): Evidence => ({ grade: 'direct', label: p.name, ref: p.mapUrl })),
    ];

    return {
      answer: `在高德地图为你找到以下地点：\n\n${lines.join('\n')}`,
      data: { kind: 'amap-poi', pois: res.pois },
      evidence,
      confidence: 0.93,
    };
  },
};
