import { useState } from 'react';
import {
  AlarmClock,
  ArrowDown,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock3,
  Landmark,
  List,
  MapPin,
  Navigation,
  PencilLine,
  Plus,
  Search,
  Trash2,
  Utensils,
  BedDouble,
  ShoppingBag,
  TramFront,
} from 'lucide-react';
import type { TripPlan, TripStop } from '../../lib/api';
import { cost, price } from './route';

const categories = {
  sight: ['景点', Landmark],
  food: ['美食', Utensils],
  hotel: ['住宿', BedDouble],
  transport: ['交通', TramFront],
  shop: ['逛街', ShoppingBag],
} as const;

type Props = {
  trip: TripPlan;
  index: number;
  compact: boolean;
  busy: boolean;
  setCompact: (v: boolean) => void;
  switchDay: (i: number) => void;
  update: (patch: Partial<TripPlan>) => void;
  open: (url: string) => void;
  arrange: (s: TripStop, from: number) => void;
  lookup: (pair?: [string, string]) => void;
  wishlist: () => void;
};

export function Itinerary({
  trip,
  index,
  compact,
  busy,
  setCompact,
  switchDay,
  update,
  open,
  arrange,
  lookup,
  wishlist,
}: Props) {
  const day = trip.days[index];
  const [expanded, setExpanded] = useState<string[]>([]);
  if (!day) return <p>这份行程暂无分日安排。</p>;
  const { stops } = day;
  const toggle = (s: TripStop) =>
    update({
      days: trip.days.map((d, i) =>
        i !== index
          ? d
          : { ...d, stops: stops.map((row) => (row.id === s.id ? { ...row, done: !row.done } : row)) },
      ),
    });
  return (
    <>
      <div className="day-head">
        <div className="trip-row">
          <span className="day-no">第 {day.day} 天</span>
          <span>
            {stops.length} 站{cost(stops) > 0 && '　站点估算 ' + price(cost(stops))}
          </span>
          <button aria-pressed={compact} className="trip-slim" onClick={() => setCompact(!compact)}>
            <List size={16} />
            {compact ? '详细路线' : '精简路线'}
          </button>
          <button aria-label="前一天" title="前一天" disabled={!index} onClick={() => switchDay(index - 1)}>
            <ChevronLeft size={19} />
          </button>
          <button
            aria-label="后一天"
            title="后一天"
            disabled={index >= trip.days.length - 1}
            onClick={() => switchDay(index + 1)}
          >
            <ChevronRight size={19} />
          </button>
        </div>
        <h2>{day.title || '当日路线'}</h2>
        {!compact && day.subtitle && <p>{day.subtitle}</p>}
      </div>
      <ol className="day-line" data-compact={compact}>
        {stops.map((s, i) => {
          const next = stops[i + 1];
          const [label, Icon] = categories[s.category] ?? categories.sight;
          const detail = !compact || expanded.includes(s.id);
          return (
            <li key={s.id} className="day-stop" data-stop={s.id} data-done={!!s.done}>
              <time>{s.time === '加塞' ? '待定' : s.time}</time>
              <button
                className="day-marker"
                aria-pressed={!!s.done}
                disabled={busy}
                aria-label={(s.done ? '取消打卡 ' : '打卡 ') + s.name}
                title={s.done ? '取消打卡' : '标记已到达'}
                onClick={() => toggle(s)}
              >
                {s.done ? <Check size={16} strokeWidth={3} /> : i + 1}
              </button>
              <div className="stop-body">
                <div className="stop-top">
                  <h3>{s.name}</h3>
                  <button
                    className="trip-link"
                    disabled={!s.mapUrl}
                    onClick={() => open(s.mapUrl)}
                    title="在高德地图中打开"
                  >
                    <MapPin size={15} />
                    地图
                  </button>
                  {compact ? (
                    <button
                      aria-expanded={detail}
                      onClick={() =>
                        setExpanded((prev) => (detail ? prev.filter((id) => id !== s.id) : [...prev, s.id]))
                      }
                    >
                      {detail ? '收起' : '详情'}
                    </button>
                  ) : (
                    <button disabled={busy} onClick={() => arrange(s, index)}>
                      <PencilLine size={14} />
                      调整
                    </button>
                  )}
                </div>
                {detail && (
                  <div className="stop-meta">
                    <span>
                      <Icon size={15} />
                      {label}
                    </span>
                    {s.duration && (
                      <span>
                        <Clock3 size={14} />
                        {s.duration}
                      </span>
                    )}
                    {s.costEstimate > 0 && <span>{price(s.costEstimate)} / 人</span>}
                    <button disabled={busy} aria-pressed={!!s.done} onClick={() => toggle(s)}>
                      <CircleCheck size={15} />
                      {s.done ? '已打卡' : '打卡'}
                    </button>
                    {compact && (
                      <button disabled={busy} onClick={() => arrange(s, index)}>
                        <PencilLine size={14} />
                        调整
                      </button>
                    )}
                  </div>
                )}
                {detail && s.tip && <p>{s.tip}</p>}
                {next && (
                  <div className="transfer">
                    <ArrowDown size={15} />
                    <span>{s.transitToNext || '前往下一站'}</span>
                    <button onClick={() => lookup([s.name, next.name])} title={s.name + ' → ' + next.name}>
                      <Navigation size={14} />
                      查交通
                    </button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!stops.length && <p className="trip-empty">当天没有安排，可以从心愿单选择地点，或用高德搜地点。</p>}
      <div className="day-bottom">
        <button onClick={wishlist}>
          <Plus size={16} />
          从心愿单添加
        </button>
        <button onClick={() => lookup()}>
          <Search size={16} />
          搜地点
        </button>
        {trip.days[index + 1] && (
          <button className="trip-link" onClick={() => switchDay(index + 1)}>
            下一天
            <ArrowRight size={16} />
          </button>
        )}
      </div>
    </>
  );
}

export function Overview({
  trip,
  switchDay,
  remove,
}: Pick<Props, 'trip' | 'switchDay'> & { remove: () => void }) {
  const failed = trip.lbmArchiveStatus === 'failed';
  return (
    <section className="trip-info">
      <h2>
        {trip.destination} · {trip.daysCount} 天行程
      </h2>
      <p>{[trip.companions, trip.style].filter(Boolean).join(' · ')}</p>
      <p>{trip.summary}</p>
      <div className="trip-weather">
        <AlarmClock size={17} />
        <span>规划时的天气参考　{trip.weatherOverview || '暂无记录，请在出发前确认。'}</span>
      </div>
      {trip.days.map((day, i) => (
        <button key={i} className="overview-day" onClick={() => switchDay(i)}>
          <span className="day-no">第 {day.day} 天</span>
          <div>
            <h3>{day.title}</h3>
            <p>{day.stops.map((s) => s.name).join(' → ') || '暂无安排'}</p>
          </div>
          <ChevronRight size={18} />
        </button>
      ))}
      <div className="day-bottom">
        <span>
          {failed
            ? '本地已保存，记忆归档失败。' + (trip.lbmArchiveError || '')
            : trip.syncedToLbm || trip.lbmArchiveStatus === 'archived'
              ? '已归档到记忆库'
              : '本地已保存，记忆归档待确认'}
        </span>
        <button className="trip-danger" onClick={remove}>
          <Trash2 size={16} />
          删除行程
        </button>
      </div>
    </section>
  );
}

export function Wishlist({
  trip,
  open,
  arrange,
  lookup,
  busy,
}: Pick<Props, 'trip' | 'open' | 'arrange' | 'lookup' | 'busy'>) {
  return (
    <section className="trip-info">
      <div className="trip-row">
        <h2>心愿单</h2>
        <button className="trip-link" onClick={() => lookup()}>
          <Search size={16} />
          搜地点
        </button>
      </div>
      {!trip.wishlist.length && <p>还没有备选地点。用高德搜索后加入，也可以从每日路线移回这里。</p>}
      {trip.wishlist.map((s) => (
        <div className="trip-result" key={s.id}>
          <h3>{s.name}</h3>
          <p>{[s.duration, s.costEstimate > 0 && price(s.costEstimate), s.tip].filter(Boolean).join(' · ')}</p>
          <button onClick={() => open(s.mapUrl)} disabled={!s.mapUrl}>
            <MapPin size={16} />
            地图
          </button>
          <button className="trip-link" disabled={busy || !trip.days.length} onClick={() => arrange(s, -1)}>
            <Plus size={16} />
            安排到行程
          </button>
        </div>
      ))}
    </section>
  );
}

export function Prepare({ trip, update, busy }: Pick<Props, 'trip' | 'update' | 'busy'>) {
  const { packingChecklist: pack, budgetBreakdown: parts } = trip;
  const fees = [
    ['住宿', parts.lodging],
    ['餐饮', parts.food],
    ['交通', parts.transport],
    ['门票', parts.tickets],
  ] as const;
  return (
    <section className="trip-info">
      <h2>出行准备</h2>
      <h3>预约与提醒</h3>
      {trip.pitfalls.length ? (
        <ul>
          {trip.pitfalls.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      ) : (
        <p>暂无提醒</p>
      )}
      <h3>
        随身物品　{pack.filter((p) => p.done).length} / {pack.length}
      </h3>
      <div className="trip-pack">
        {pack.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              checked={p.done}
              disabled={busy}
              onChange={() =>
                update({
                  packingChecklist: pack.map((item) =>
                    item.id === p.id ? { ...item, done: !item.done } : item,
                  ),
                })
              }
            />
            {p.text}
          </label>
        ))}
      </div>
      <h3>人均预算　{price(trip.budget)}</h3>
      {fees.map(([name, value]) => (
        <div className="budget-row" key={name}>
          <span>{name}</span>
          <meter min={0} max={Math.max(1, trip.budget)} value={value || 0} />
          <span>{price(value)}</span>
          <span>{Math.round((100 * (value || 0)) / Math.max(1, trip.budget))}%</span>
        </div>
      ))}
      <p>
        各项预算来自生成时的估算。当前路线中，已标价的站点合计 {price(cost(trip.days.flatMap((d) => d.stops)))}
        。
      </p>
    </section>
  );
}
