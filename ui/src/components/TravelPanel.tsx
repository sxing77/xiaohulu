import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Compass,
  ExternalLink,
  FileDown,
  Loader2,
  MapPin,
  Navigation,
  Plus,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import {
  api,
  tauriInvoke,
  type AmapPoi,
  type AmapRouteResult,
  type StopCategory,
  type TripPlan,
  type TripStop,
} from '../lib/api';

const CAT_META: Record<StopCategory, { label: string; cls: string }> = {
  sight: { label: '景点', cls: 'bg-[#eff6ff] text-[#1d4ed8]' },
  food: { label: '美食', cls: 'bg-[#fff5eb] text-[#c2410c]' },
  hotel: { label: '住宿', cls: 'bg-purple-50 text-purple-700' },
  shop: { label: '逛街', cls: 'bg-pink-50 text-pink-700' },
  transport: { label: '交通', cls: 'bg-slate-100 text-slate-700' },
};

export function TravelPanel({ onCountChange }: { onCountChange?: (n: number) => void }) {
  const [trips, setTrips] = useState<TripPlan[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'kanban' | 'checklist' | 'amap'>('kanban');

  // Generator form
  const [dest, setDest] = useState('');
  const [daysCount, setDaysCount] = useState(3);
  const [budget, setBudget] = useState(2500);
  const [companions, setCompanions] = useState('两人/自由行');
  const [style, setStyle] = useState('顺路慢逛 + 地道美食 + 少走回头路');
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState('');

  // Quick Amap lookup state
  const [mapCity, setMapCity] = useState('');
  const [poiQuery, setPoiQuery] = useState('');
  const [poiResults, setPoiResults] = useState<AmapPoi[]>([]);
  const [routeOrigin, setRouteOrigin] = useState('');
  const [routeDest, setRouteDest] = useState('');
  const [routeRes, setRouteRes] = useState<AmapRouteResult | null>(null);
  const [mapBusy, setMapBusy] = useState(false);
  const [mapMsg, setMapMsg] = useState('');

  const loadTrips = async () => {
    try {
      const res = await api.listTrips();
      setTrips(res.items);
      onCountChange?.(res.items.length);
      if (res.items.length > 0 && !activeId) {
        setActiveId(res.items[0]!.id);
      }
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void loadTrips();
  }, []);

  const activeTrip = trips.find((t) => t.id === activeId) ?? trips[0] ?? null;

  const handleGenerate = async () => {
    if (!dest.trim() || generating) return;
    setGenerating(true);
    setMsg('正在综合当地天气、高德坐标与顺路规则生成旅行看板…');
    try {
      const res = await api.generateTrip({
        destination: dest.trim(),
        daysCount,
        budget,
        companions,
        style,
      });
      setTrips(res.items);
      setActiveId(res.trip.id);
      setViewMode('kanban');
      onCountChange?.(res.items.length);
      setDest('');
      setMsg(
        `已生成《${res.trip.destination} ${res.trip.daysCount}日顺路看板》${res.trip.amapEnriched ? '（已挂载高德精准坐标）' : '（已附高德直达地图链接）'}，摘要已同步 LBM`,
      );
    } catch (err) {
      setMsg(`生成失败：${(err as Error).message}`);
    } finally {
      setGenerating(false);
    }
  };

  const patchActive = async (patch: Partial<TripPlan>) => {
    if (!activeTrip) return;
    const res = await api.updateTrip(activeTrip.id, patch);
    setTrips(res.items);
  };

  const toggleStopDone = async (dayIdx: number, stopId: string) => {
    if (!activeTrip) return;
    const nextDays = activeTrip.days.map((d, idx) =>
      idx !== dayIdx
        ? d
        : {
            ...d,
            stops: d.stops.map((s) => (s.id === stopId ? { ...s, done: !s.done } : s)),
          },
    );
    await patchActive({ days: nextDays });
  };

  const moveWishlistToDay = async (stop: TripStop, targetDayIdx: number) => {
    if (!activeTrip) return;
    const nextWishlist = activeTrip.wishlist.filter((w) => w.id !== stop.id);
    const nextDays = activeTrip.days.map((d, idx) =>
      idx === targetDayIdx ? { ...d, stops: [...d.stops, { ...stop, time: '加塞' }] } : d,
    );
    await patchActive({ wishlist: nextWishlist, days: nextDays });
  };

  const moveStopToWishlist = async (dayIdx: number, stop: TripStop) => {
    if (!activeTrip) return;
    const nextDays = activeTrip.days.map((d, idx) =>
      idx === dayIdx ? { ...d, stops: d.stops.filter((s) => s.id !== stop.id) } : d,
    );
    await patchActive({ days: nextDays, wishlist: [stop, ...activeTrip.wishlist] });
  };

  const togglePacking = async (id: string) => {
    if (!activeTrip) return;
    const next = activeTrip.packingChecklist.map((p) => (p.id === id ? { ...p, done: !p.done } : p));
    await patchActive({ packingChecklist: next });
  };

  const handleExportHtml = async () => {
    if (!activeTrip) return;
    const res = await api.exportTripHtml(activeTrip.id);
    if (res.ok && res.path) {
      await api.openExternal(res.path);
      setMsg(`已生成离线手机路书：${res.path}`);
    }
  };

  const handleTurnToNote = async () => {
    if (!activeTrip) return;
    const lines = activeTrip.days.map(
      (d) => `Day ${d.day}（${d.title}）\n` + d.stops.map((s) => `· ${s.time} ${s.name}`).join('\n'),
    );
    const { note } = await api.createNote({
      title: `${activeTrip.destination} ${activeTrip.daysCount}日行程`,
      content: `${activeTrip.summary}\n\n${lines.join('\n\n')}`,
      visible: true,
    });
    await tauriInvoke('open_note_window', { note });
    setMsg('已将精简行程转为桌面便签');
  };

  const handleDeleteTrip = async (id: string) => {
    const res = await api.deleteTrip(id);
    setTrips(res.items);
    onCountChange?.(res.items.length);
    if (activeId === id) setActiveId(res.items[0]?.id ?? null);
  };

  const runPoiSearch = async () => {
    if (!poiQuery.trim() || mapBusy) return;
    setMapBusy(true);
    setMapMsg('');
    try {
      const res = await api.amapPoi(poiQuery.trim(), mapCity.trim() || activeTrip?.destination);
      if (res.missingKey) {
        setPoiResults([]);
        setMapMsg('未配置免费高德 AMAP_API_KEY：请前往「AI 模型与 MCP → 天气、新闻与地图增强源」填写个人免费 Key（月 5,000 次搜点 + 15 万次路线免费）');
      } else if (!res.ok) {
        setMapMsg(`查询失败：${res.error || '未知错误'}`);
      } else {
        setPoiResults(res.pois);
        setMapMsg(`找到 ${res.pois.length} 个高德真实地点，可点「+ 进心愿单」直接塞入当前行程`);
      }
    } finally {
      setMapBusy(false);
    }
  };

  const runRouteCalc = async (mode: 'driving' | 'walking') => {
    if (!routeOrigin.trim() || !routeDest.trim() || mapBusy) return;
    setMapBusy(true);
    setMapMsg('');
    try {
      const res = await api.amapRoute(
        routeOrigin.trim(),
        routeDest.trim(),
        mapCity.trim() || activeTrip?.destination,
        mode,
      );
      if (res.missingKey) {
        setRouteRes(null);
        setMapMsg('未配置免费高德 AMAP_API_KEY：前往「AI 模型与 MCP」填写后即可实时测算驾车/步行耗时与打车费');
      } else if (!res.ok || !res.route) {
        setMapMsg(`路线规划失败：${res.error || '未知错误'}`);
      } else {
        setRouteRes(res.route);
      }
    } finally {
      setMapBusy(false);
    }
  };

  const addPoiToWishlist = async (p: AmapPoi) => {
    if (!activeTrip) return;
    const stop: TripStop = {
      id: `amap_${Date.now().toString(36)}`,
      time: '备选',
      name: p.name,
      category: /餐|美食|小吃|咖啡|茶/.test(p.type) ? 'food' : /酒店|宾馆/.test(p.type) ? 'hotel' : 'sight',
      duration: '约 1.5 小时',
      costEstimate: Math.round(Number(p.cost) || 0),
      tip: [p.rating ? `高德评分 ${p.rating}` : '', p.address].filter(Boolean).join(' · '),
      mapUrl: p.mapUrl,
      done: false,
    };
    await patchActive({ wishlist: [stop, ...activeTrip.wishlist] });
    setMapMsg(`已将「${p.name}」加入《${activeTrip.destination}》心愿单`);
  };

  const plannedStopCost = activeTrip
    ? activeTrip.days.reduce((sum, d) => sum + d.stops.reduce((s2, st) => s2 + (st.costEstimate || 0), 0), 0)
    : 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-6 gap-4 overflow-hidden">
      <header className="flex items-center justify-between pb-3 border-b border-[#eceef2] gap-3 shrink-0">
        <div>
          <h1 className="text-[17px] font-bold text-[#141416]">旅行看板 &amp; 高德地图导览</h1>
          <p className="text-[12px] text-[#6b7280] mt-0.5">
            借鉴 Wanderlog 看板体验：按天排程 + 站间交通衔接 + 备选心愿单 + 预算条 + 离线手机路书
          </p>
        </div>
        <div className="flex items-center gap-1.5 bg-[#f3f4f6] p-1 rounded-xl text-xs shrink-0">
          {[
            { id: 'kanban' as const, label: '行程看板' },
            { id: 'checklist' as const, label: '清单与避坑' },
            { id: 'amap' as const, label: '高德速查' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setViewMode(t.id)}
              className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors ${
                viewMode === t.id ? 'bg-white text-[#141416] shadow-xs font-semibold' : 'text-[#525866]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {/* Compact Trip Generator Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleGenerate();
        }}
        className="grid grid-cols-12 gap-2 text-xs shrink-0"
      >
        <input
          type="text"
          value={dest}
          onChange={(e) => setDest(e.target.value)}
          placeholder="想去哪？（如：南京 / 苏州 / 成都）"
          className="col-span-3 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-3 py-2 outline-none focus:border-[#d95d39] focus:bg-white"
        />
        <input
          type="number"
          min={1}
          max={7}
          value={daysCount}
          onChange={(e) => setDaysCount(Number(e.target.value) || 3)}
          className="col-span-1 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-2.5 py-2 outline-none focus:border-[#d95d39] focus:bg-white text-center"
          title="出行天数 (1~7天)"
        />
        <input
          type="number"
          step={100}
          value={budget}
          onChange={(e) => setBudget(Number(e.target.value) || 2000)}
          className="col-span-2 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-2.5 py-2 outline-none focus:border-[#d95d39] focus:bg-white"
          title="人均总预算 (¥)"
          placeholder="预算 ¥"
        />
        <input
          type="text"
          value={companions}
          onChange={(e) => setCompanions(e.target.value)}
          placeholder="同行人"
          className="col-span-2 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-2.5 py-2 outline-none focus:border-[#d95d39] focus:bg-white"
        />
        <input
          type="text"
          value={style}
          onChange={(e) => setStyle(e.target.value)}
          placeholder="偏好（慢逛/美食/亲子/特种兵）"
          className="col-span-2 rounded-xl border border-[#d6dae1] bg-[#fafbfc] px-2.5 py-2 outline-none focus:border-[#d95d39] focus:bg-white"
        />
        <button
          type="submit"
          disabled={generating || !dest.trim()}
          className="col-span-2 rounded-xl bg-[#d95d39] hover:bg-[#e56a46] disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {generating ? '排程中…' : '生成看板'}
        </button>
      </form>

      {msg && (
        <div className="px-3.5 py-2 rounded-xl bg-[#fff5eb] border border-[#fed7aa] text-xs text-[#9a3412] font-medium shrink-0">
          {msg}
        </div>
      )}

      {/* Saved Trips Strip */}
      {trips.length > 0 && viewMode !== 'amap' && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 shrink-0">
          {trips.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveId(t.id)}
              className={`px-3 py-1 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer transition-colors ${
                activeTrip?.id === t.id
                  ? 'bg-[#1f1b18] text-white'
                  : 'bg-[#f3f4f6] text-[#525866] hover:bg-[#e5e7eb]'
              }`}
            >
              {t.destination} · {t.daysCount}天
            </button>
          ))}
        </div>
      )}

      {/* VIEW 3: Quick Amap POI & Route Tool */}
      {viewMode === 'amap' ? (
        <div className="flex-1 overflow-y-auto space-y-4 pr-1">
          {mapMsg && (
            <div className="px-3.5 py-2 rounded-xl bg-[#eff6ff] border border-[#bfdbfe] text-xs text-[#1d4ed8]">
              {mapMsg}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            {/* POI Search */}
            <div className="rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3">
              <div className="text-xs font-bold text-[#141416] flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-[#d95d39]" />
                高德搜景点 / 美食 / 酒店（免费配额 5,000次/月）
              </div>
              <div className="flex gap-2 text-xs">
                <input
                  type="text"
                  value={mapCity}
                  onChange={(e) => setMapCity(e.target.value)}
                  placeholder="城市（如 杭州）"
                  className="w-24 rounded-lg border border-[#d6dae1] px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                />
                <input
                  type="text"
                  value={poiQuery}
                  onChange={(e) => setPoiQuery(e.target.value)}
                  placeholder="关键词（如 老门东小吃 / 西湖咖啡）"
                  className="flex-1 rounded-lg border border-[#d6dae1] px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                />
                <button
                  type="button"
                  disabled={mapBusy}
                  onClick={() => void runPoiSearch()}
                  className="px-3 py-1.5 rounded-lg bg-[#1f1b18] text-white font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Search className="w-3.5 h-3.5" />
                  搜点
                </button>
              </div>
              <div className="space-y-2 max-h-[260px] overflow-y-auto">
                {poiResults.map((p, idx) => (
                  <div
                    key={`${p.name}-${idx}`}
                    className="rounded-xl border border-[#eceef2] bg-[#fafbfc] p-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#141416] truncate">{p.name}</div>
                      <div className="text-[11px] text-[#6b7280] truncate">
                        {p.address} {p.rating ? `· ★${p.rating}` : ''} {p.cost ? `· 人均¥${p.cost}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {activeTrip && (
                        <button
                          type="button"
                          onClick={() => void addPoiToWishlist(p)}
                          className="px-2 py-1 rounded-lg bg-[#fff5eb] text-[#c2410c] text-[10.5px] font-semibold cursor-pointer"
                        >
                          + 心愿单
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void api.openExternal(p.mapUrl)}
                        className="p-1.5 rounded-lg hover:bg-[#e5e7eb] text-[#2563eb] cursor-pointer"
                        title="高德地图打开"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Route Calc */}
            <div className="rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3">
              <div className="text-xs font-bold text-[#141416] flex items-center gap-1.5">
                <Navigation className="w-4 h-4 text-[#d95d39]" />
                高德路线耗时与打车估价（免费配额 15万次/月）
              </div>
              <div className="space-y-2 text-xs">
                <input
                  type="text"
                  value={routeOrigin}
                  onChange={(e) => setRouteOrigin(e.target.value)}
                  placeholder="起点（如：杭州东站）"
                  className="w-full rounded-lg border border-[#d6dae1] px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                />
                <input
                  type="text"
                  value={routeDest}
                  onChange={(e) => setRouteDest(e.target.value)}
                  placeholder="终点（如：西湖断桥）"
                  className="w-full rounded-lg border border-[#d6dae1] px-2.5 py-1.5 outline-none focus:border-[#d95d39]"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={mapBusy}
                    onClick={() => void runRouteCalc('driving')}
                    className="flex-1 py-1.5 rounded-lg bg-[#d95d39] text-white font-semibold cursor-pointer"
                  >
                    驾车 / 打车测算
                  </button>
                  <button
                    type="button"
                    disabled={mapBusy}
                    onClick={() => void runRouteCalc('walking')}
                    className="flex-1 py-1.5 rounded-lg bg-[#1f1b18] text-white font-semibold cursor-pointer"
                  >
                    步行测算
                  </button>
                </div>
              </div>

              {routeRes && (
                <div className="rounded-xl border border-[#fed7aa] bg-[#fffaf5] p-3 space-y-1.5 text-xs">
                  <div className="font-bold text-[#9a3412]">
                    {routeRes.originName} → {routeRes.destName}
                  </div>
                  <div className="text-[#5c2c16] flex flex-wrap gap-3">
                    <span>距离 <strong>{routeRes.distanceKm} km</strong></span>
                    <span>耗时 <strong>约 {routeRes.durationMin} 分钟</strong></span>
                    {routeRes.taxiCost && <span>打车约 <strong>¥{routeRes.taxiCost}</strong></span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void api.openExternal(routeRes.navUrl)}
                    className="text-[11.5px] text-[#2563eb] font-semibold hover:underline cursor-pointer flex items-center gap-1"
                  >
                    📍 在高德地图打开导航 ↗
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : !activeTrip ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 text-[#6b7280]">
          <Compass className="w-11 h-11 text-[#d95d39]/80" />
          <div className="text-sm font-bold text-[#141416]">还没有旅行看板</div>
          <div className="text-xs max-w-md leading-relaxed">
            在上方输入目的地、天数与预算，小葫芦会自动结合当地天气、顺路规则与高德地图生成 Day-by-Day 看板与备选心愿单，还可导出手机离线路书。
          </div>
          <div className="flex gap-2">
            {['南京 3天 慢逛历史与小吃', '苏州 2天 园林平江路', '成都 4天 吃喝松弛游'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  const parts = preset.split(' ');
                  setDest(parts[0] || '南京');
                  setDaysCount(Number(parts[1]?.replace('天', '')) || 3);
                  setStyle(parts[2] || '顺路慢逛');
                }}
                className="px-3 py-1.5 rounded-full bg-[#f7f8fa] hover:bg-[#eceef2] border border-[#e5e7eb] text-xs text-[#374151] cursor-pointer"
              >
                试试：{preset}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 gap-3 overflow-hidden">
          {/* Active Trip Macro Header + Budget Bar */}
          <div className="rounded-2xl border border-[#e6e8ed] bg-[#fcfcfd] px-4 py-3 flex items-center justify-between gap-4 shrink-0">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[14.5px] font-bold text-[#141416]">
                  {activeTrip.destination} · {activeTrip.daysCount} 日看板
                </span>
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#fff5eb] text-[#c2410c] font-semibold">
                  预算 ¥{activeTrip.budget}（已排站估 ¥{plannedStopCost}）
                </span>
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#f3f4f6] text-[#525866] truncate max-w-[280px]">
                  {activeTrip.weatherOverview}
                </span>
              </div>
              <div className="text-[11.5px] text-[#525866] truncate">{activeTrip.summary}</div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleExportHtml()}
                className="px-2.5 py-1.5 rounded-lg bg-[#1f1b18] hover:bg-[#322c27] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5" />
                导出手机路书
              </button>
              <button
                type="button"
                onClick={() => void handleTurnToNote()}
                className="px-2.5 py-1.5 rounded-lg bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <StickyNote className="w-3.5 h-3.5" />
                转便签
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteTrip(activeTrip.id)}
                className="p-1.5 rounded-lg hover:bg-red-50 text-[#9ca3af] hover:text-red-600 cursor-pointer"
                title="删除此行程"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* VIEW 1: Horizontal Day-by-Day Kanban + Wishlist Backlog */}
          {viewMode === 'kanban' && (
            <div className="flex-1 flex gap-3 overflow-x-auto pb-1 min-h-0">
              {activeTrip.days.map((d, dIdx) => (
                <div
                  key={d.day}
                  className="w-[300px] shrink-0 rounded-2xl border border-[#e6e8ed] bg-[#fafbfc] p-3 flex flex-col gap-2.5 min-h-0"
                >
                  <div className="pb-2 border-b border-[#e8eaef] shrink-0">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#d95d39]">Day {d.day} · {d.title}</span>
                      <span className="text-[10px] font-mono text-[#6b7280]">{d.stops.length} 站</span>
                    </div>
                    {d.subtitle && <div className="text-[11px] text-[#6b7280] mt-0.5">{d.subtitle}</div>}
                  </div>

                  <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
                    {d.stops.map((st, sIdx) => {
                      const cat = CAT_META[st.category] ?? CAT_META.sight;
                      return (
                        <div key={st.id} className="space-y-1">
                          <div
                            className={`rounded-xl border p-2.5 space-y-1.5 transition-all ${
                              st.done
                                ? 'border-emerald-200 bg-emerald-50/40 opacity-75'
                                : 'border-[#e8eaef] bg-white hover:border-[#fed7aa]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => void toggleStopDone(dIdx, st.id)}
                                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                                    st.done
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : 'border-[#cbd5e1] bg-white'
                                  }`}
                                  title="标记已打卡"
                                >
                                  {st.done && <Check className="w-3 h-3" />}
                                </button>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#1f1b18] text-white shrink-0">
                                  {st.time}
                                </span>
                                <span className={`text-[10px] px-1.5 py-0.2 rounded font-medium shrink-0 ${cat.cls}`}>
                                  {cat.label}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void moveStopToWishlist(dIdx, st)}
                                className="text-[10px] text-[#9ca3af] hover:text-[#d95d39] cursor-pointer shrink-0"
                                title="移回备选心愿单"
                              >
                                移出
                              </button>
                            </div>

                            <div className={`text-[12.5px] font-bold leading-snug ${st.done ? 'line-through text-[#6b7280]' : 'text-[#141416]'}`}>
                              {st.name}
                            </div>

                            {st.tip && <div className="text-[11px] text-[#525866] leading-snug">{st.tip}</div>}

                            <div className="flex items-center justify-between text-[10.5px] pt-1 border-t border-[#f3f4f6]">
                              <span className="text-[#6b7280]">
                                {st.duration}
                                {st.costEstimate > 0 ? ` · ¥${st.costEstimate}` : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => void api.openExternal(st.mapUrl)}
                                className="text-[#2563eb] hover:underline font-medium flex items-center gap-0.5 cursor-pointer"
                              >
                                📍 高德
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </div>

                          {/* Between-Card Transport Connector */}
                          {sIdx < d.stops.length - 1 && st.transitToNext && (
                            <div className="flex items-center gap-1.5 px-2.5 py-0.5 text-[10.5px] text-[#6b7280]">
                              <ArrowRight className="w-3 h-3 text-[#d95d39] rotate-90 shrink-0" />
                              <span className="truncate">{st.transitToNext}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Wishlist Backlog Column */}
              <div className="w-[265px] shrink-0 rounded-2xl border border-dashed border-[#fed7aa] bg-[#fffaf5] p-3 flex flex-col gap-2.5 min-h-0">
                <div className="pb-2 border-b border-[#fde2c6] shrink-0">
                  <div className="text-xs font-bold text-[#9a3412]">✨ 备选心愿单 ({activeTrip.wishlist.length})</div>
                  <div className="text-[10.5px] text-[#7c2d12]/80 mt-0.5">随心加塞到任意一天的行程列</div>
                </div>
                <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                  {activeTrip.wishlist.map((w) => (
                    <div key={w.id} className="rounded-xl border border-[#f5d0a9] bg-white p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[12px] font-bold text-[#141416] truncate">{w.name}</span>
                        <button
                          type="button"
                          onClick={() => void api.openExternal(w.mapUrl)}
                          className="text-[10.5px] text-[#2563eb] cursor-pointer shrink-0"
                        >
                          📍地图
                        </button>
                      </div>
                      {w.tip && <div className="text-[11px] text-[#6b7280] leading-snug">{w.tip}</div>}
                      <div className="flex flex-wrap gap-1 pt-1">
                        {activeTrip.days.map((d, dIdx) => (
                          <button
                            key={d.day}
                            type="button"
                            onClick={() => void moveWishlistToDay(w, dIdx)}
                            className="px-2 py-0.5 rounded bg-[#fff5eb] hover:bg-[#ffead6] text-[#c2410c] text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            Day {d.day}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* VIEW 2: Budget Breakdown + Packing Checklist + Pitfalls */}
          {viewMode === 'checklist' && (
            <div className="flex-1 grid grid-cols-12 gap-4 overflow-y-auto pr-1">
              <div className="col-span-5 rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-3 h-fit">
                <div className="text-xs font-bold text-[#141416]">预算拆分估算（人均 ¥{activeTrip.budget}）</div>
                {[
                  { label: '住宿', val: activeTrip.budgetBreakdown.lodging },
                  { label: '餐饮美食', val: activeTrip.budgetBreakdown.food },
                  { label: '交通出行', val: activeTrip.budgetBreakdown.transport },
                  { label: '门票体验', val: activeTrip.budgetBreakdown.tickets },
                ].map((b) => {
                  const pct = Math.min(100, Math.round((b.val / Math.max(1, activeTrip.budget)) * 100));
                  return (
                    <div key={b.label} className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="text-[#374151] font-medium">{b.label}</span>
                        <span className="font-mono text-[#141416] font-semibold">¥{b.val} ({pct}%)</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#eef0f4] overflow-hidden">
                        <div className="h-full rounded-full bg-[#d95d39]" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="col-span-7 space-y-4">
                <div className="rounded-2xl border border-[#fed7aa] bg-[#fffaf5] p-4 space-y-2">
                  <div className="text-xs font-bold text-[#9a3412] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#d95d39]" />
                    目的地避坑与预约提醒
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-[#5c2c16]">
                    {activeTrip.pitfalls.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-2xl border border-[#e6e8ed] bg-white p-4 space-y-2.5">
                  <div className="text-xs font-bold text-[#141416]">出行物品清单（点击打勾）</div>
                  <div className="grid grid-cols-2 gap-2">
                    {activeTrip.packingChecklist.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void togglePacking(p.id)}
                        className={`text-left px-3 py-2 rounded-xl border text-xs flex items-center gap-2 cursor-pointer ${
                          p.done
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 line-through'
                            : 'border-[#eceef2] bg-[#fafbfc] text-[#374151]'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            p.done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-[#cbd5e1] bg-white'
                          }`}
                        >
                          {p.done && <Check className="w-3 h-3" />}
                        </span>
                        {p.text}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
