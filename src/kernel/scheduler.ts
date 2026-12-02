/**
 * Lightweight Built-in Background Scheduler.
 *
 * Powers two autonomous loops inside the resident Xiaohulu Kernel:
 * 1. Daily Master Persona Evolution (default 18:00 local time, with same-day catch-up if PC was asleep).
 * 2. User-configured Schedules (`~/.xiaohulu/schedules.json`, supporting Chinese rules like
 *    "每天 08:30", "工作日 15:00", "每小时").
 */

export interface SchedulerTask {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  lastRunAt?: string;
}

export interface SchedulerDeps {
  getProfileAutoConfig: () => { enabled: boolean; hour: number; lastDate?: string };
  runProfileAutoEvolve: () => Promise<void>;
  loadSchedules: () => Promise<SchedulerTask[]>;
  runScheduleTask: (task: SchedulerTask) => Promise<void>;
  log: (...args: unknown[]) => void;
}

function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Check if a Chinese schedule string matches the current minute. */
function shouldFireSchedule(rule: string, now: Date, lastSlotKey?: string): string | null {
  const trimmed = rule.trim();
  const dayOfWeek = now.getDay(); // 0=Sun, 6=Sat
  const isWorkday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const hh = now.getHours();
  const mm = now.getMinutes();
  const dateKey = localDateKey(now);

  if (/每小时/.test(trimmed)) {
    const slot = `${dateKey}-${hh}`;
    return mm === 0 && lastSlotKey !== slot ? slot : null;
  }

  const timeMatch = trimmed.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})/);
  if (!timeMatch) return null;
  const targetH = Number(timeMatch[1]);
  const targetM = Number(timeMatch[2]);
  if (hh !== targetH || mm !== targetM) return null;

  if (/工作日/.test(trimmed) && !isWorkday) return null;
  if (/周末/.test(trimmed) && isWorkday) return null;

  const slot = `${dateKey}-${targetH}:${targetM}`;
  return lastSlotKey !== slot ? slot : null;
}

export class BackgroundScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busyProfile = false;
  private firedSlots = new Map<string, string>();

  constructor(private readonly deps: SchedulerDeps) {}

  start(): void {
    if (this.timer) return;
    // First check after 15s (let startup settle), then every 45s
    setTimeout(() => void this.tick(), 15_000);
    this.timer = setInterval(() => void this.tick(), 45_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    const now = new Date();
    const today = localDateKey(now);

    // 1. Daily 18:00 Master Persona Auto-Evolution
    try {
      const cfg = this.deps.getProfileAutoConfig();
      if (
        cfg.enabled &&
        !this.busyProfile &&
        now.getHours() >= cfg.hour &&
        cfg.lastDate !== today
      ) {
        this.busyProfile = true;
        this.deps.log(`触发每日 ${cfg.hour}:00 自动主人画像进化…`);
        try {
          await this.deps.runProfileAutoEvolve();
        } finally {
          this.busyProfile = false;
        }
      }
    } catch (err) {
      this.deps.log('自动画像进化失败:', (err as Error).message);
    }

    // 2. Enabled User Schedules
    try {
      const tasks = await this.deps.loadSchedules();
      for (const task of tasks) {
        if (!task.enabled) continue;
        const prevSlot = this.firedSlots.get(task.id);
        const slot = shouldFireSchedule(task.cron, now, prevSlot);
        if (!slot) continue;
        this.firedSlots.set(task.id, slot);
        this.deps.log(`定时任务触发：${task.name} (${task.cron})`);
        void this.deps.runScheduleTask(task).catch((err) => {
          this.deps.log(`定时任务「${task.name}」执行失败:`, (err as Error).message);
        });
      }
    } catch {
      /* ignore */
    }
  }
}
