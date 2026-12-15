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
  food: { label: '美食', cls: 'bg-[#fff3e6] text-[#d97630]' },
  hotel: { label: '住宿', cls: 'bg-[#f4f6f9] text-[#363c48]' },
  shop: { label: '逛街', cls: 'bg-amber-50 text-amber-800' },
  transport: { label: '交通', cls: 'bg-[#eef1f5] text-[#6f685c]' },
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
      const archived = res.trip.lbmArchiveStatus === 'archived' || res.trip.syncedToLbm;
      const archiveHint = archived
        ? '摘要已同步 LBM'
        : res.trip.lbmArchiveStatus === 'failed'
          ? `本地已保存，但 LBM 归档失败${res.trip.lbmArchiveError ? `：${res.trip.lbmArchiveError}` : '（请检查 LBM 连接）'}`
          : '本地已保存，LBM 归档结果待确认';
      setMsg(
        `已生成《${res.trip.destination} ${res.trip.daysCount}日顺路看板》${res.trip.amapEnriched ? '（已挂载高德精准坐标）' : '（已附高德直达地图链接）'}，${archiveHint}`,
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
        setMapMsg('未配置免费高德 AMAP_API_KEY：请前往「设置 → MCP 与搜索」填写个人免费 Key（月 5,000 次搜点 + 15 万次路线免费）');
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
        setMapMsg('未配置免费高德 AMAP_API_KEY：前往「设置 → MCP 与搜索」填写后即可实时测算驾车/步行耗时与打车费');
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
    <div className="flex-1 flex flex-col min-h-0 p-4 sm:p-5 gap-3.5 overflow-hidden bg-transparent">
      <header className="flex flex-wrap items-center justify-between pb-3 border-b border-[#eee8dc] gap-2 min-w-0 shrink-0">
        <div className="min-w-0 flex-1">
          <h1 className="text-[16px] font-bold text-[#302c25] tracking-tight truncate">旅行看板 &amp; 高德地图导览</h1>
          <p className="text-[12px] text-[#6f685c] mt-0.5 truncate">
            按天排程 + 站间交通衔接 + 备选心愿单 + 预算条 + 离线手机路书
          </p>
        </div>
        <div className="flex items-center gap-1 bg-[#f1ecdf] p-1 rounded-xl text-xs shrink-0">
          {[
            { id: 'kanban' as const, label: '行程看板' },
            { id: 'checklist' as const, label: '清单与避坑' },
            { id: 'amap' as const, label: '高德速查' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setViewMode(t.id)}
              className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors whitespace-nowrap ${
                viewMode === t.id ? 'bg-[#302c25] text-white shadow-xs font-semibold' : 'text-[#6f685c] hover:text-[#302c25]'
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
        className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-2 text-xs shrink-0 min-w-0"
      >
        <input
          type="text"
          value={dest}
          onChange={(e) => setDest(e.target.value)}
          placeholder="想去哪？（如：南京 / 苏州 / 成都）"
          className="col-span-2 sm:col-span-3 lg:col-span-3 min-w-0 rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-[#302c25] outline-none focus:border-[#ff9955]"
        />
        <input
          type="number"
          min={1}
          max={7}
          value={daysCount}
          onChange={(e) => setDaysCount(Number(e.target.value) || 3)}
          className="col-span-1 sm:col-span-1 lg:col-span-1 min-w-0 rounded-xl border border-[#e5dfd5] bg-white px-2.5 py-2 text-[#302c25] outline-none focus:border-[#ff9955] text-center tnum"
          title="出行天数 (1~7天)"
        />
        <input
          type="number"
          step={100}
          value={budget}
          onChange={(e) => setBudget(Number(e.target.value) || 2000)}
          className="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0 rounded-xl border border-[#e5dfd5] bg-white px-2.5 py-2 text-[#302c25] outline-none focus:border-[#ff9955] tnum"
          title="人均总预算 (¥)"
          placeholder="预算 ¥"
        />
        <input
          type="text"
          value={companions}
          onChange={(e) => setCompanions(e.target.value)}
          placeholder="同行人"
          className="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0 rounded-xl border border-[#e5dfd5] bg-white px-2.5 py-2 text-[#302c25] outline-none focus:border-[#ff9955]"
        />
        <input
          type="text"
          value={style}
          onChange={(e) => setStyle(e.target.value)}
          placeholder="偏好（慢逛/美食/亲子/特种兵）"
          className="col-span-1 sm:col-span-2 lg:col-span-2 min-w-0 rounded-xl border border-[#e5dfd5] bg-white px-2.5 py-2 text-[#302c25] outline-none focus:border-[#ff9955]"
        />
        <button
          type="submit"
          disabled={generating || !dest.trim()}
          className="col-span-2 sm:col-span-2 lg:col-span-2 py-2 rounded-xl bg-[#ff9955] hover:bg-[#eb7f33] disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {generating ? '排程中…' : '生成看板'}
        </button>
      </form>

      {msg && (
        <div className="px-3.5 py-2 rounded-xl bg-[#fff3e6] border border-[#f2d0b1] text-xs text-[#d97630] font-medium shrink-0">
          {msg}
        </div>
      )}

      {/* Saved Trips Strip */}
      {trips.length > 0 && viewMode !== 'amap' && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 shrink-0 min-w-0">
          {trips.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveId(t.id)}
              className={`px-3 py-1 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer transition-colors ${
                activeTrip?.id === t.id
                  ? 'bg-[#302c25] text-white font-semibold'
                  : 'bg-white border border-[#eee8dc] text-[#6f685c] hover:bg-[#f6f1e7]'
              }`}
            >
              {t.destination} · {t.daysCount}天
            </button>
          ))}
        </div>
      )}

      {/* VIEW 3: Quick Amap POI & Route Tool */}
      {viewMode === 'amap' ? (
        <div className="flex-1 overflow-y-auto space-y-4 pr-1 min-w-0">
          {mapMsg && (
            <div className="px-3.5 py-2 rounded-xl bg-[#eff6ff] border border-[#bfdbfe] text-xs text-[#1d4ed8]">
              {mapMsg}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
            {/* POI Search */}
            <div className="rounded-xl border border-[#eee8dc] bg-white p-4 space-y-3 min-w-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <div className="text-xs font-bold text-[#302c25] flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-[#ff9955] shrink-0" />
                <span>高德搜景点 / 美食 / 酒店（免费配额 5,000次/月）</span>
              </div>
              <div className="flex flex-wrap sm:flex-nowrap gap-2 text-xs min-w-0">
                <input
                  type="text"
                  value={mapCity}
                  onChange={(e) => setMapCity(e.target.value)}
                  placeholder="城市（如 杭州）"
                  className="w-24 min-w-0 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[#302c25] outline-none focus:border-[#ff9955]"
                />
                <input
                  type="text"
                  value={poiQuery}
                  onChange={(e) => setPoiQuery(e.target.value)}
                  placeholder="关键词（如 老门东小吃 / 西湖咖啡）"
                  className="flex-1 min-w-0 rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[#302c25] outline-none focus:border-[#ff9955]"
                />
                <button
                  type="button"
                  disabled={mapBusy}
                  onClick={() => void runPoiSearch()}
                  className="px-3 py-1.5 rounded-lg bg-[#302c25] hover:bg-[#453f35] text-white font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Search className="w-3.5 h-3.5" />
                  搜点
                </button>
              </div>
              <div className="space-y-2 max-h-[260px] overflow-y-auto">
                {poiResults.map((p, idx) => (
                  <div
                    key={`${p.name}-${idx}`}
                    className="rounded-xl border border-[#eee8dc] bg-[#fffaf6] p-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#302c25] truncate">{p.name}</div>
                      <div className="text-[11px] text-[#6f685c] truncate">
                        {p.address} {p.rating ? `· 评分 ${p.rating}` : ''} {p.cost ? `· 人均¥${p.cost}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {activeTrip && (
                        <button
                          type="button"
                          onClick={() => void addPoiToWishlist(p)}
                          className="px-2 py-1 rounded-lg bg-[#fff3e6] border border-[#f2d0b1] text-[#d97630] text-[10.5px] font-semibold cursor-pointer"
                        >
                          + 心愿单
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void api.openExternal(p.mapUrl)}
                        className="p-1.5 rounded-lg hover:bg-[#f6f1e7] text-[#2563eb] cursor-pointer"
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
            <div className="rounded-xl border border-[#eee8dc] bg-white p-4 space-y-3 min-w-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
              <div className="text-xs font-bold text-[#302c25] flex items-center gap-1.5">
                <Navigation className="w-4 h-4 text-[#ff9955] shrink-0" />
                <span>高德路线耗时与打车估价（免费配额 15万次/月）</span>
              </div>
              <div className="space-y-2 text-xs">
                <input
                  type="text"
                  value={routeOrigin}
                  onChange={(e) => setRouteOrigin(e.target.value)}
                  placeholder="起点（如：杭州东站）"
                  className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[#302c25] outline-none focus:border-[#ff9955]"
                />
                <input
                  type="text"
                  value={routeDest}
                  onChange={(e) => setRouteDest(e.target.value)}
                  placeholder="终点（如：西湖断桥）"
                  className="w-full rounded-lg border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-[#302c25] outline-none focus:border-[#ff9955]"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={mapBusy}
                    onClick={() => void runRouteCalc('driving')}
                    className="flex-1 py-1.5 rounded-lg bg-[#ff9955] hover:bg-[#eb7f33] text-white font-semibold cursor-pointer"
                  >
                    驾车 / 打车测算
                  </button>
                  <button
                    type="button"
                    disabled={mapBusy}
                    onClick={() => void runRouteCalc('walking')}
                    className="flex-1 py-1.5 rounded-lg bg-[#302c25] hover:bg-[#453f35] text-white font-semibold cursor-pointer"
                  >
                    步行测算
                  </button>
                </div>
              </div>

              {routeRes && (
                <div className="rounded-xl border border-[#f2d0b1] bg-[#fffaf2] p-3 space-y-1.5 text-xs">
                  <div className="font-bold text-[#d97630]">
                    {routeRes.originName} → {routeRes.destName}
                  </div>
                  <div className="text-[#6f685c] flex flex-wrap gap-3">
                    <span>距离 <strong className="text-[#302c25]">{routeRes.distanceKm} km</strong></span>
                    <span>耗时 <strong className="text-[#302c25]">约 {routeRes.durationMin} 分钟</strong></span>
                    {routeRes.taxiCost && <span>打车约 <strong className="text-[#302c25]">¥{routeRes.taxiCost}</strong></span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void api.openExternal(routeRes.navUrl)}
                    className="text-[11.5px] text-[#2563eb] font-semibold hover:underline cursor-pointer flex items-center gap-1"
                  >
                    <MapPin className="w-3 h-3" />
                    在高德地图打开导航
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : !activeTrip ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 text-[#6f685c] px-4">
          <Compass className="w-11 h-11 text-[#ff9955]/80" />
          <div className="text-sm font-bold text-[#302c25]">还没有旅行看板</div>
          <div className="text-xs max-w-md leading-relaxed">
            在上方输入目的地、天数与预算，小葫芦会自动结合当地天气、顺路规则与高德地图生成 Day-by-Day 看板与备选心愿单，还可导出手机离线路书。
          </div>
          <div className="flex flex-wrap justify-center gap-2">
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
                className="px-3 py-1.5 rounded-full bg-white hover:bg-[#f6f1e7] border border-[#eee8dc] text-xs text-[#302c25] cursor-pointer"
              >
                试试：{preset}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 gap-3 overflow-hidden">
          {/* Active Trip Macro Header + Budget Bar */}
          <div className="rounded-xl border border-[#eee8dc] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0 min-w-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[14.5px] font-bold text-[#302c25]">
                  {activeTrip.destination} · {activeTrip.daysCount} 日看板
                </span>
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#fff3e6] border border-[#f2d0b1] text-[#d97630] font-semibold tnum">
                  预算 ¥{activeTrip.budget}（已排站估 ¥{plannedStopCost}）
                </span>
                {(() => {
                  const archived = activeTrip.lbmArchiveStatus === 'archived' || activeTrip.syncedToLbm;
                  const failed = activeTrip.lbmArchiveStatus === 'failed';
                  const label = archived
                    ? '✓ 已归档 LBM'
                    : failed
                      ? `⚠ 本地已保存，LBM 归档失败${activeTrip.lbmArchiveError ? `：${activeTrip.lbmArchiveError}` : ''}`
                      : '○ 本地已保存，LBM 归档待确认';
                  const cls = archived
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : failed
                      ? 'bg-[#fdecea] border-[#f5c2bd] text-[#b42318]'
                      : 'bg-[#f4f6f9] border-[#e5dfd5] text-[#6f685c]';
                  return (
                    <span
                      className={`text-[10.5px] px-2 py-0.5 rounded-full border font-medium truncate max-w-[280px] ${cls}`}
                      title={failed ? activeTrip.lbmArchiveError : label}
                    >
                      {label}
                    </span>
                  );
                })()}
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#fffaf6] border border-[#eee8dc] text-[#6f685c] truncate max-w-[260px]">
                  {activeTrip.weatherOverview}
                </span>
              </div>
              <div className="text-[11.5px] text-[#6f685c] truncate">{activeTrip.summary}</div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleExportHtml()}
                className="px-2.5 py-1.5 rounded-lg bg-[#302c25] hover:bg-[#453f35] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <FileDown className="w-3.5 h-3.5" />
                导出手机路书
              </button>
              <button
                type="button"
                onClick={() => void handleTurnToNote()}
                className="px-2.5 py-1.5 rounded-lg bg-[#fff3e6] hover:bg-[#ffe8cf] border border-[#f2d0b1] text-[#d97630] text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <StickyNote className="w-3.5 h-3.5" />
                转便签
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteTrip(activeTrip.id)}
                className="p-1.5 rounded-lg hover:bg-red-50 text-[#969081] hover:text-red-600 cursor-pointer"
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
                  className="w-[296px] shrink-0 rounded-xl border border-[#eee8dc] bg-white p-3 flex flex-col gap-2.5 min-h-0 shadow-[0_1px_2px_rgba(16,20,30,0.03)]"
                >
                  <div className="pb-2 border-b border-[#eee8dc] shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#ff9955] truncate">Day {d.day} · {d.title}</span>
                      <span className="text-[10px] font-mono text-[#969081] shrink-0">{d.stops.length} 站</span>
                    </div>
                    {d.subtitle && <div className="text-[11px] text-[#6f685c] mt-0.5 truncate">{d.subtitle}</div>}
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
                                : 'border-[#eee8dc] bg-[#fffaf6]/70 hover:border-[#f2d0b1] hover:bg-white'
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
                                      : 'border-[#e5dfd5] bg-white'
                                  }`}
                                  title="标记已打卡"
                                >
                                  {st.done && <Check className="w-3 h-3" />}
                                </button>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#302c25] text-white shrink-0">
                                  {st.time}
                                </span>
                                <span className={`text-[10px] px-1.5 py-0.2 rounded font-medium shrink-0 ${cat.cls}`}>
                                  {cat.label}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void moveStopToWishlist(dIdx, st)}
                                className="text-[10px] text-[#969081] hover:text-[#ff9955] cursor-pointer shrink-0"
                                title="移回备选心愿单"
                              >
                                移出
                              </button>
                            </div>

                            <div className={`text-[12.5px] font-bold leading-snug ${st.done ? 'line-through text-[#969081]' : 'text-[#302c25]'}`}>
                              {st.name}
                            </div>

                            {st.tip && <div className="text-[11px] text-[#6f685c] leading-snug">{st.tip}</div>}

                            <div className="flex items-center justify-between text-[10.5px] pt-1 border-t border-[#eee8dc]">
                              <span className="text-[#969081] tnum">
                                {st.duration}
                                {st.costEstimate > 0 ? ` · ¥${st.costEstimate}` : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => void api.openExternal(st.mapUrl)}
                                className="text-[#2563eb] hover:underline font-medium flex items-center gap-0.5 cursor-pointer"
                              >
                                <MapPin className="w-2.5 h-2.5" />
                                高德
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </div>

                          {/* Between-Card Transport Connector */}
                          {sIdx < d.stops.length - 1 && st.transitToNext && (
                            <div className="flex items-center gap-1.5 px-2.5 py-0.5 text-[10.5px] text-[#6f685c]">
                              <ArrowRight className="w-3 h-3 text-[#ff9955] rotate-90 shrink-0" />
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
              <div className="w-[265px] shrink-0 rounded-xl border border-dashed border-[#f2d0b1] bg-[#fffaf2] p-3 flex flex-col gap-2.5 min-h-0">
                <div className="pb-2 border-b border-[#f2d0b1]/60 shrink-0">
                  <div className="text-xs font-bold text-[#d97630] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#ff9955]" />
                    <span>备选心愿单 ({activeTrip.wishlist.length})</span>
                  </div>
                  <div className="text-[10.5px] text-[#6f685c] mt-0.5">随心加塞到任意一天的行程列</div>
                </div>
                <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                  {activeTrip.wishlist.map((w) => (
                    <div key={w.id} className="rounded-xl border border-[#eee8dc] bg-white p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[12px] font-bold text-[#302c25] truncate">{w.name}</span>
                        <button
                          type="button"
                          onClick={() => void api.openExternal(w.mapUrl)}
                          className="text-[10.5px] text-[#2563eb] flex items-center gap-0.5 cursor-pointer shrink-0"
                        >
                          <MapPin className="w-2.5 h-2.5" />
                          地图
                        </button>
                      </div>
                      {w.tip && <div className="text-[11px] text-[#6f685c] leading-snug">{w.tip}</div>}
                      <div className="flex flex-wrap gap-1 pt-1">
                        {activeTrip.days.map((d, dIdx) => (
                          <button
                            key={d.day}
                            type="button"
                            onClick={() => void moveWishlistToDay(w, dIdx)}
                            className="px-2 py-0.5 rounded bg-[#fff3e6] hover:bg-[#ffe8cf] border border-[#f2d0b1] text-[#d97630] text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer"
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
            <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-4 overflow-y-auto pr-1 min-w-0">
              <div className="md:col-span-5 min-w-0 rounded-xl border border-[#eee8dc] bg-white p-4 space-y-3 h-fit shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                <div className="text-xs font-bold text-[#302c25]">预算拆分估算（人均 ¥{activeTrip.budget}）</div>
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
                        <span className="text-[#6f685c] font-medium">{b.label}</span>
                        <span className="font-mono text-[#302c25] font-semibold tnum">¥{b.val} ({pct}%)</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#f1ecdf] overflow-hidden">
                        <div className="h-full rounded-full bg-[#ff9955]" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="md:col-span-7 min-w-0 space-y-4">
                <div className="rounded-xl border border-[#f2d0b1] bg-[#fffaf2] p-4 space-y-2">
                  <div className="text-xs font-bold text-[#d97630] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#ff9955]" />
                    目的地避坑与预约提醒
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-[#6f685c]">
                    {activeTrip.pitfalls.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-[#eee8dc] bg-white p-4 space-y-2.5 shadow-[0_1px_2px_rgba(16,20,30,0.03)]">
                  <div className="text-xs font-bold text-[#302c25]">出行物品清单（点击打勾）</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {activeTrip.packingChecklist.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void togglePacking(p.id)}
                        className={`text-left px-3 py-2 rounded-xl border text-xs flex items-center gap-2 cursor-pointer ${
                          p.done
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 line-through'
                            : 'border-[#eee8dc] bg-[#fffaf6] text-[#302c25]'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            p.done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-[#e5dfd5] bg-white'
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
