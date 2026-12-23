import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  BookOpen,
  CheckCheck,
  ChevronDown,
  FileDown,
  Heart,
  MapPinned,
  Plus,
  StickyNote,
  X,
} from 'lucide-react';
import { api, tauriInvoke, type TripPlan, type TripStop, type AmapPoi } from '../lib/api';
import { Itinerary, Overview, Prepare, Wishlist } from './travel/Itinerary';
import { Arrange, MapTool, PlanForm, Sheet } from './travel/TravelTools';
import { price, type ReadingPosition, type Section } from './travel/route';
import './travel/travel.css';

type Panel =
  | { kind: 'map'; pair?: [string, string] }
  | { kind: 'plan' | 'delete' }
  | { kind: 'move'; stop: TripStop; from: number };
type Props = {
  position: MutableRefObject<ReadingPosition | null>;
  onCountChange: (n: number) => void;
  onSettings: () => void;
};

export function TravelPanel({ position, onCountChange, onSettings }: Props) {
  const [items, setItems] = useState<TripPlan[]>([]);
  const [selected, setSelected] = useState(position.current?.id);
  const [section, setSection] = useState<Section>(position.current?.section ?? 'day');
  const [index, setIndex] = useState(position.current?.day ?? 0);
  const [compact, setCompact] = useState(position.current?.compact ?? false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLElement>(null);
  const moved = useRef<string | null>(null);
  const seq = useRef(0);
  const trip = items.find((t) => t.id === selected) ?? items[0];

  function navigate(next: Section, i = index) {
    setSection(next);
    setIndex(i);
    setError('');
    setMessage('');
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  function select(id?: string) {
    setSelected(id);
    navigate('day', 0);
  }
  function show(next: Panel | null) {
    setPanel(next);
    setError('');
    setMessage('');
  }
  async function load() {
    const request = ++seq.current;
    setLoading(true);
    setLoadError(false);
    try {
      const res = await api.listTrips();
      if (request !== seq.current) return;
      setItems(res.items);
      onCountChange(res.items.length);
      const restored = res.items.find((t) => t.id === position.current?.id);
      if (!restored || index >= restored.days.length) select(restored?.id ?? res.items[0]?.id);
    } catch {
      if (request === seq.current) setLoadError(true);
    } finally {
      if (request === seq.current) setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, []);
  useEffect(() => {
    if (!message) return;
    const handle = window.setTimeout(() => setMessage(''), 5000);
    return () => window.clearTimeout(handle);
  }, [message]);
  useLayoutEffect(() => {
    if (!trip || !scroll.current) return;
    const old = position.current;
    const same = old && old.id === trip.id && old.day === index && old.section === section;
    scroll.current.scrollTop = same ? old.top : 0;
    position.current = { id: trip.id, day: index, section, compact, top: scroll.current.scrollTop };
    menu.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [trip?.id, index, section, compact]);
  useLayoutEffect(() => {
    if (!moved.current || panel || !scroll.current) return;
    const target = Array.from(scroll.current.querySelectorAll<HTMLElement>('[data-stop]')).find(
      (row) => row.dataset.stop === moved.current,
    );
    moved.current = null;
    target?.scrollIntoView({ block: 'nearest' });
  }, [panel, trip]);

  async function run(action: () => Promise<void>) {
    if (saving) return false;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await action();
      return true;
    } catch (err) {
      setError(
        err instanceof Error && err.message !== 'Failed to fetch'
          ? err.message
          : '暂时无法连接本机服务，请重试。',
      );
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function patch(data: Partial<TripPlan>) {
    if (!trip) return;
    const r = await api.updateTrip(trip.id, data);
    if (!r.ok) throw Error('行程未能保存，请重试。');
    setItems(r.items);
  }
  const update = (data: Partial<TripPlan>) => void run(() => patch(data));
  const open = (target: string) =>
    void run(async () => {
      const r = await api.openExternal(target);
      if (!r.ok) throw Error(r.error || '无法打开地图，请重试。');
    });
  const add = async (p: AmapPoi) =>
    run(async () => {
      if (!trip) return;
      if (
        [...trip.wishlist, ...trip.days.flatMap((d) => d.stops)].some(
          (s) => s.mapUrl === p.mapUrl && s.name === p.name,
        )
      ) {
        throw Error('该地点已在行程或心愿单中。');
      }
      const stop: TripStop = {
        id: 'amap_' + Date.now().toString(36),
        name: p.name,
        time: '备选',
        duration: '',
        mapUrl: p.mapUrl,
        category: /餐|美食|小吃|咖啡|茶/.test(p.type) ? 'food' : /酒店|宾馆/.test(p.type) ? 'hotel' : 'sight',
        costEstimate: Math.round(Number(p.cost) || 0),
        done: false,
        tip: [p.rating && '高德评分 ' + p.rating, p.address].filter(Boolean).join(' · '),
      };
      await patch({ wishlist: [stop, ...trip.wishlist] });
    });
  const lookup = (pair?: [string, string]) => show({ kind: 'map', pair });
  const switchDay = (i: number) => navigate('day', i);
  const arrange = (stop: TripStop, from: number) => show({ kind: 'move', stop, from });
  const planForm = (
    <PlanForm
      busy={saving}
      generate={(data) =>
        void run(async () => {
          const res = await api.generateTrip(data);
          if (!res.ok) throw Error('生成失败，请重试。');
          setItems(res.items);
          onCountChange(res.items.length);
          select(res.trip.id);
          show(null);
          const t = res.trip;
          setMessage(
            t.lbmArchiveStatus === 'failed'
              ? '行程已保存在本机，记忆归档失败。' + (t.lbmArchiveError || '')
              : t.syncedToLbm || t.lbmArchiveStatus === 'archived'
                ? '行程已保存，摘要已同步到记忆库。'
                : '行程已保存在本机，记忆归档待确认。',
          );
        })
      }
    />
  );
  const warning = error && (
    <p role="alert" className="trip-warning">
      {error}
      <button onClick={() => setError('')} aria-label="关闭错误">
        <X size={16} />
      </button>
    </p>
  );
  const active = (view: Section) => (section === view ? ('page' as const) : undefined);
  return (
    <div className="travel-page scene-page">
      <header className="trip-bar">
        <h1>旅行地图</h1>
        {trip && (
          <label className="trip-picker">
            <select
              aria-label="切换行程"
              value={trip.id}
              disabled={saving}
              onChange={(e) => select(e.target.value)}
            >
              {items.map((t, i) => (
                <option key={t.id} value={t.id}>
                  {t.destination} · {t.daysCount} 天
                  {items.filter((x) => x.destination === t.destination && x.daysCount === t.daysCount).length >
                  1
                    ? ' · ' + t.createdAt.slice(0, 10) + ' #' + (i + 1)
                    : ''}
                </option>
              ))}
            </select>
            <ChevronDown size={15} />
          </label>
        )}
        <div className="trip-actions">
          <button disabled={saving} onClick={() => lookup()}>
            <MapPinned size={16} />
            高德速查
          </button>
          {trip && (
            <>
              <button
                disabled={saving}
                onClick={() =>
                  void run(async () => {
                    const r = await api.exportTripHtml(trip.id);
                    if (!r.ok || !r.path) throw Error('导出路书失败，请重试。');
                    const result = await api.openExternal(r.path);
                    setMessage((result.ok ? '已导出手机路书。' : '已导出，请手动打开。') + r.path);
                  })
                }
              >
                <FileDown size={16} />
                导出路书
              </button>
              <button
                disabled={saving}
                onClick={() =>
                  void run(async () => {
                    const lines = trip.days.map(
                      (d) =>
                        '第 ' +
                        d.day +
                        ' 天　' +
                        d.title +
                        '\n' +
                        d.stops.map((s) => s.time + '　' + s.name).join('\n'),
                    );
                    const { note } = await api.createNote({
                      title: trip.destination + ' ' + trip.daysCount + ' 日行程',
                      content: [trip.summary, ...lines].join('\n\n'),
                      visible: true,
                    });
                    await tauriInvoke('open_note_window', { note });
                    setMessage('已将行程转成桌面便签。');
                  })
                }
              >
                <StickyNote size={16} />
                转便签
              </button>
              <button disabled={saving} className="trip-primary" onClick={() => show({ kind: 'plan' })}>
                <Plus size={17} />
                新建行程
              </button>
            </>
          )}
        </div>
      </header>
      {!panel && warning}
      {message && (
        <div className="trip-message" role="status">
          {message}
          <button onClick={() => setMessage('')} aria-label="关闭提示">
            <X size={16} />
          </button>
        </div>
      )}
      {loading ? (
        <p className="loading-line" role="status">
          正在读取行程…
        </p>
      ) : loadError ? (
        <p className="loading-line read-error" role="alert">
          未能读取行程。<button onClick={() => void load()}>重试</button>
        </p>
      ) : !trip ? (
        <div className="first-trip">
          <div>
            <div className="trip-landscape" />
            <h2>下一站，想去哪里？</h2>
            <p>规划好每天的路线，再按需调整地点和顺序。</p>
          </div>
          {planForm}
        </div>
      ) : (
        <div className="trip-book">
          <aside className="trip-rail">
            <button
              className="trip-cover"
              aria-current={active('overview')}
              onClick={() => navigate('overview')}
            >
              <span className="trip-landscape" />
              <span>
                <BookOpen size={17} />
                全程总览<small>人均 {price(trip.budget)}</small>
              </span>
            </button>
            <nav aria-label="按天查看" ref={menu}>
              {trip.days.map((d, i) => (
                <button
                  key={i}
                  data-day={i}
                  aria-current={i === index ? active('day') : undefined}
                  onClick={() => switchDay(i)}
                >
                  <small>第 {d.day} 天</small>
                  <span>{d.title || '暂无主题'}</span>
                  {!!d.stops.length && d.stops.every((s) => s.done) && <CheckCheck size={15} />}
                </button>
              ))}
            </nav>
            <div className="trip-links">
              <button aria-current={active('wishlist')} onClick={() => navigate('wishlist')}>
                <Heart size={17} />
                心愿单<small>{trip.wishlist.length} 个地点</small>
              </button>
              <button aria-current={active('prepare')} onClick={() => navigate('prepare')}>
                <CheckCheck size={17} />
                出行准备<small>清单与预算</small>
              </button>
            </div>
          </aside>
          <div
            className="trip-reader"
            role="region"
            aria-label="行程正文"
            ref={scroll}
            tabIndex={0}
            onScroll={(e) => {
              if (position.current) position.current.top = e.currentTarget.scrollTop;
            }}
          >
            {section === 'day' && (
              <Itinerary
                key={trip.id + '-' + index}
                {...{ trip, index, compact, setCompact, switchDay, update, open, arrange, lookup }}
                busy={saving}
                wishlist={() => navigate('wishlist')}
              />
            )}
            {section === 'overview' && (
              <Overview {...{ trip, switchDay }} remove={() => show({ kind: 'delete' })} />
            )}
            {section === 'wishlist' && <Wishlist {...{ trip, open, arrange, lookup }} busy={saving} />}
            {section === 'prepare' && <Prepare {...{ trip, update }} busy={saving} />}
          </div>
        </div>
      )}
      {panel && (
        <Sheet
          title={
            {
              plan: '新建行程',
              map: panel.kind === 'map' && panel.pair ? '两站之间的交通' : '高德速查',
              delete: '删除行程',
              move: '调整站点',
            }[panel.kind]
          }
          close={() => show(null)}
          busy={saving}
        >
          {panel.kind === 'plan' && planForm}
          {panel.kind === 'map' && (
            <MapTool
              city={trip?.destination ?? ''}
              pair={panel.pair}
              add={trip ? add : undefined}
              open={open}
              saving={saving}
              settings={() => {
                show(null);
                onSettings();
              }}
            />
          )}
          {trip && panel.kind === 'move' && (
            <Arrange
              plan={trip}
              stop={panel.stop}
              from={panel.from}
              day={index}
              busy={saving}
              save={(data, target) =>
                void run(async () => {
                  await patch(data);
                  show(null);
                  if (target >= 0) {
                    moved.current = panel.stop.id;
                    switchDay(target);
                  }
                  setMessage(target < 0 ? '已移回心愿单。' : '站点已保存。');
                })
              }
            />
          )}
          {trip && panel.kind === 'delete' && (
            <>
              <p>
                确定删除「{trip.destination} · {trip.daysCount} 天」的全部行程和心愿单？删除后无法恢复。
              </p>
              <div className="day-bottom">
                <button disabled={saving} onClick={() => show(null)}>
                  取消
                </button>
                <button
                  className="trip-danger"
                  disabled={saving}
                  onClick={() =>
                    void run(async () => {
                      const res = await api.deleteTrip(trip.id);
                      if (!res.ok) throw Error('删除失败，请重试。');
                      setItems(res.items);
                      onCountChange(res.items.length);
                      position.current = null;
                      select(res.items[0]?.id);
                      show(null);
                    })
                  }
                >
                  确认删除
                </button>
              </div>
            </>
          )}
          {warning}
        </Sheet>
      )}
    </div>
  );
}
