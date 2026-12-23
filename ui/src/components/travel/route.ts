import type { TripPlan, TripStop } from '../../lib/api';

export type Section = 'day' | 'overview' | 'wishlist' | 'prepare';
export interface ReadingPosition {
  id: string;
  section: Section;
  day: number;
  compact: boolean;
  top: number;
}

export const price = (n: number) => '¥' + (n || 0).toLocaleString('zh-CN');
export const cost = (stops: TripStop[]) => stops.reduce((sum, s) => sum + (Number(s.costEstimate) || 0), 0);

export function adjacentPatch(
  plan: TripPlan,
  stop: TripStop,
  from: number,
  target: number,
  position: number,
  time: string,
) {
  // A transfer instruction belongs to a particular pair of consecutive stops.
  // Never keep it after either endpoint changes.
  const wishlist = plan.wishlist.filter((s) => s.id !== stop.id);
  const days = plan.days.map((d, i) => {
    if (i !== target && i !== from) return d;
    const stops = d.stops.filter((s) => s.id !== stop.id);
    if (i === target) stops.splice(position, 0, { ...stop, time: time.trim() || '待定' });
    const next = new Map(d.stops.map((s, j) => [s.id, d.stops[j + 1]?.id]));
    return {
      ...d,
      stops: stops.map((s, j) => {
        if (!s.transitToNext || (next.has(s.id) && next.get(s.id) === stops[j + 1]?.id)) return s;
        return { ...s, transitToNext: undefined };
      }),
    };
  });
  if (target < 0) wishlist.unshift({ ...stop, transitToNext: undefined });
  return { days, wishlist };
}
