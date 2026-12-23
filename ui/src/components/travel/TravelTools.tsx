import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeftRight, ChevronRight, Footprints, Car, Loader2, MapPin, Plus, Search, X } from 'lucide-react';
import { api, type AmapPoi, type AmapRouteResult, type TripPlan, type TripStop } from '../../lib/api';
import { adjacentPatch } from './route';

export function Sheet({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="trip-sheet"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button disabled={busy} onClick={close} aria-label="关闭">
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function PlanForm({
  busy,
  generate,
}: {
  busy: boolean;
  generate: (data: Parameters<typeof api.generateTrip>[0]) => void;
}) {
  const [city, setCity] = useState('');
  const [days, setDays] = useState('3');
  const [style, setStyle] = useState('顺路慢逛，尝当地美食，少走回头路');
  return (
    <form
      className="plan-form"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        generate({
          destination: city.trim(),
          daysCount: Number(days),
          budget: Number(data.get('budget')),
          companions: String(data.get('companions') || ''),
          style,
        });
      }}
    >
      <label>
        目的地
        <input value={city} placeholder="想去哪个城市？" required onChange={(e) => setCity(e.target.value)} />
      </label>
      <div className="trip-examples">
        {[
          ['南京', '3', '历史街区与小吃'],
          ['苏州', '2', '园林和老街'],
          ['成都', '4', '茶馆和川菜'],
        ].map(([name, n, theme]) => (
          <button
            key={name}
            type="button"
            onClick={() => {
              setCity(name);
              setDays(n);
              setStyle(theme);
            }}
          >
            {name} {n} 天
          </button>
        ))}
      </div>
      <div className="trip-fields">
        <label>
          天数（1–7 天）
          <input
            required
            type="number"
            min={1}
            max={7}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>
        <label>
          人均预算（元）
          <input required type="number" min={200} max={500000} name="budget" defaultValue={2500} />
        </label>
        <label>
          同行人
          <input name="companions" maxLength={60} defaultValue="两人自由行" />
        </label>
      </div>
      <label>
        旅行偏好
        <input maxLength={120} value={style} onChange={(e) => setStyle(e.target.value)} />
      </label>
      <button className="trip-primary" disabled={!city.trim() || busy}>
        {busy ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            正在规划路线…
          </>
        ) : (
          <>
            生成行程
            <ChevronRight size={16} />
          </>
        )}
      </button>
    </form>
  );
}

export function Arrange({
  plan,
  stop,
  from,
  day,
  save,
  busy,
}: {
  plan: TripPlan;
  stop: TripStop;
  from: number;
  day: number;
  busy: boolean;
  save: (patch: Partial<TripPlan>, target: number) => void;
}) {
  const [target, setTarget] = useState(from < 0 ? day : from);
  const [pos, setPos] = useState(from < 0 ? -1 : plan.days[from].stops.findIndex((s) => s.id === stop.id));
  const [time, setTime] = useState(['加塞', '待定', '备选'].includes(stop.time) ? '' : stop.time);
  const others = plan.days[target]?.stops.filter((s) => s.id !== stop.id) ?? [];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(adjacentPatch(plan, stop, from, target, pos < 0 ? others.length : pos, time), target);
      }}
    >
      <h3>{stop.name}</h3>
      <label>
        安排到
        <select
          value={target}
          onChange={(e) => {
            setTarget(Number(e.target.value));
            setPos(-1);
          }}
        >
          {plan.days.map((d, i) => (
            <option key={i} value={i}>
              第 {d.day} 天　{d.title}
            </option>
          ))}
          {from >= 0 && <option value={-1}>移回心愿单</option>}
        </select>
      </label>
      {target >= 0 && (
        <div className="trip-fields">
          <label>
            顺序
            <select value={pos < 0 ? others.length : pos} onChange={(e) => setPos(Number(e.target.value))}>
              {others.map((s, i) => (
                <option key={s.id} value={i}>
                  在「{s.name}」之前
                </option>
              ))}
              <option value={others.length}>{others.length ? '放到最后' : '第一站'}</option>
            </select>
          </label>
          <label>
            到达时间
            <input value={time} placeholder="待定" maxLength={30} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
      )}
      <p>按你选择的顺序排列。换站后，可在两站之间重新查交通。</p>
      <button disabled={busy} className="trip-primary">
        {target < 0 ? '移回心愿单' : '保存安排'}
      </button>
    </form>
  );
}

export function MapTool({
  city,
  pair,
  add,
  open,
  settings,
  saving,
}: {
  city: string;
  pair?: [string, string];
  add?: (poi: AmapPoi) => Promise<boolean>;
  open: (url: string) => void;
  settings: () => void;
  saving: boolean;
}) {
  const [mode, setMode] = useState<'search' | 'route'>(pair ? 'route' : 'search');
  const [area, setArea] = useState(city);
  const [keyword, setKeyword] = useState('');
  const [origin, setOrigin] = useState(pair?.[0] || '');
  const [dest, setDest] = useState(pair?.[1] || '');
  const [pois, setPois] = useState<AmapPoi[]>([]);
  const [route, setRoute] = useState<AmapRouteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const [missing, setMissing] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const clear = () => {
    setPois([]);
    setRoute(null);
    setMissing(false);
    setHint('');
  };
  async function query(type?: 'walking' | 'driving') {
    if (busy) return;
    clear();
    setBusy(true);
    try {
      if (type) {
        const r = await api.amapRoute(origin.trim(), dest.trim(), area.trim(), type);
        if (r.missingKey) setMissing(true);
        else if (!r.ok || !r.route) setHint(r.error || '没有找到路线，请检查起点和终点。');
        else setRoute(r.route);
      } else {
        const r = await api.amapPoi(keyword.trim(), area.trim());
        if (r.missingKey) setMissing(true);
        else if (!r.ok || !r.pois.length) setHint(r.error || '没有找到地点，请换个关键词。');
        else setPois(r.pois);
      }
    } catch {
      setHint('暂时无法连接高德，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="trip-inline">
        <button
          disabled={busy}
          aria-pressed={mode === 'search'}
          onClick={() => {
            setMode('search');
            clear();
          }}
        >
          搜地点
        </button>
        <button
          disabled={busy}
          aria-pressed={mode === 'route'}
          onClick={() => {
            setMode('route');
            clear();
          }}
        >
          查交通
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void query(mode === 'search' ? undefined : 'walking');
        }}
      >
        <label>
          城市
          <input
            disabled={busy}
            value={area}
            onChange={(e) => {
              setArea(e.target.value);
              clear();
            }}
            placeholder="可选，填写城市可缩小搜索范围"
          />
        </label>
        {mode === 'search' ? (
          <>
            <label>
              地点或关键词
              <input
                disabled={busy}
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  clear();
                }}
                placeholder="景点、美食或酒店"
              />
            </label>
            <button className="trip-primary" disabled={busy || !keyword.trim()}>
              <Search size={16} />
              搜索
            </button>
          </>
        ) : (
          <>
            <div className="trip-fields">
              <label>
                起点
                <input
                  disabled={busy}
                  value={origin}
                  onChange={(e) => {
                    setOrigin(e.target.value);
                    clear();
                  }}
                />
              </label>
              <button
                type="button"
                aria-label="交换起终点"
                disabled={busy}
                onClick={() => {
                  setOrigin(dest);
                  setDest(origin);
                  clear();
                }}
              >
                <ArrowLeftRight size={17} />
              </button>
              <label>
                终点
                <input
                  disabled={busy}
                  value={dest}
                  onChange={(e) => {
                    setDest(e.target.value);
                    clear();
                  }}
                />
              </label>
            </div>
            <div className="trip-fields">
              <button className="trip-primary" disabled={busy || !origin.trim() || !dest.trim()}>
                <Footprints size={17} />
                步行测算
              </button>
              <button
                className="trip-secondary"
                type="button"
                disabled={busy || !origin.trim() || !dest.trim()}
                onClick={() => void query('driving')}
              >
                <Car size={17} />
                驾车测算
              </button>
            </div>
          </>
        )}
      </form>
      {busy && <p role="status">正在查询高德…</p>}
      {hint && <p role="alert">{hint}</p>}
      {missing && (
        <p>
          查询需要先配置高德服务。<button onClick={settings}>打开设置</button>
        </p>
      )}
      {route && (
        <div className="trip-result">
          <h3>
            {route.mode === 'walking' ? '步行' : '驾车'}约 {route.durationMin} 分钟 · {route.distanceKm} 公里
          </h3>
          <p>
            {route.originName} → {route.destName}
            {route.mode === 'driving' && route.taxiCost != null && '　打车约 ¥' + route.taxiCost}
          </p>
          <button onClick={() => open(route.navUrl)}>
            <MapPin size={15} />
            在高德打开路线
          </button>
        </div>
      )}
      {pois.map((p, i) => {
        const key = p.location || p.mapUrl || p.name;
        return (
          <div key={i} className="trip-result">
            <h3>{p.name}</h3>
            <p>
              {[p.type, p.rating && p.rating + ' 分', p.cost && '人均 ¥' + p.cost, p.address]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <button onClick={() => open(p.mapUrl)}>
              <MapPin size={15} />
              地图
            </button>
            {add && (
              <button
                disabled={saving || added.includes(key)}
                onClick={async () => {
                  if (await add(p)) setAdded((prev) => [...prev, key]);
                }}
              >
                <Plus size={15} />
                {added.includes(key) ? '已加入' : '加入心愿单'}
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}
