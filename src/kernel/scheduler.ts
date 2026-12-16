/**
 * Lightweight Built-in Background Scheduler.
 *
 * Powers two autonomous loops inside the resident Xiaohulu Kernel:
 * 1. Daily Master Persona Evolution (default 18:00 local time, with same-day catch-up if PC was asleep).
 * 2. User-configured Schedules (`~/.xiaohulu/schedules.json`, supporting Chinese rules like
 *    "每天 08:30", "工作日 15:00", "每小时").
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

export type CatchUpPolicy = 'auto' | 'always' | 'never';

export interface SchedulerTask {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  lastRunAt?: string;
  catchUpPolicy?: CatchUpPolicy;
  maxCatchUpMinutes?: number;
}

export interface SchedulerDeps {
  getProfileAutoConfig: () => { enabled: boolean; hour: number; lastDate?: string };
  runProfileAutoEvolve: () => Promise<void>;
  loadSchedules: () => Promise<SchedulerTask[]>;
  runScheduleTask: (task: SchedulerTask) => Promise<void>;
  log: (...args: unknown[]) => void;
  stateFile?: string;
}

export type ScheduleEvaluationReason =
  | 'on_time'
  | 'catch_up'
  | 'already_fired'
  | 'missed_expired'
  | 'not_due'
  | 'invalid';

export interface ScheduleEvaluation {
  shouldFire: boolean;
  slot: string | null;
  reason: ScheduleEvaluationReason;
}

export interface FiredSlotRecord {
  slot: string;
  firedAt: string;
  reason: ScheduleEvaluationReason;
}

interface SchedulerStateFile {
  version: 1;
  firedSlots: Record<string, FiredSlotRecord>;
}

const DEFAULT_MAX_CATCH_UP_MINUTES = 240;
const HOURLY_MAX_CATCH_UP_MINUTES = 55;
const ON_TIME_GRACE_MINUTES = 2;

const TIME_SENSITIVE_RE =
  /吃药|服药|用药|提醒|闹钟|会议|开会|面试|打卡|预约|挂号|接人|接娃|送娃|出发|赶车|乘车|高铁|火车|航班|飞机|起床|体检|生日|喝水|下班|抢票|准点|倒计时/;

function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Validate a Chinese schedule rule (e.g. "每天 08:30", "工作日 15:00", "周末 10:00", "每小时"). */
export function validateScheduleRule(rule: string): { ok: boolean; error?: string } {
  const trimmed = (rule ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: '请填写时间规则（如：每天 08:30、工作日 15:00、周末 10:00、每小时）' };
  }
  if (/^每小时$/.test(trimmed)) {
    return { ok: true };
  }
  const m = trimmed.match(/^(?:(每天|工作日|周末)\s*)?(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
  if (!m) {
    return {
      ok: false,
      error: `不支持的时间规则「${trimmed}」，请使用「每天 08:30」「工作日 15:00」「周末 10:00」或「每小时」`,
    };
  }
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59) {
    return { ok: false, error: `时间超出范围「${trimmed}」（小时需在 0–23，分钟需在 0–59）` };
  }
  return { ok: true };
}

function resolveMaxCatchUpMinutes(task: Pick<SchedulerTask, 'maxCatchUpMinutes'>): number {
  const raw = task.maxCatchUpMinutes;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  return DEFAULT_MAX_CATCH_UP_MINUTES;
}

/** 判断一条定时任务是否属于时间敏感提醒（错过时间窗口后不再补跑）。 */
export function isTimeSensitiveReminder(
  task: Pick<SchedulerTask, 'name' | 'prompt' | 'catchUpPolicy'>,
): boolean {
  if (task.catchUpPolicy === 'never') return true;
  if (task.catchUpPolicy === 'always') return false;
  const text = `${task.name ?? ''} ${task.prompt ?? ''}`;
  return TIME_SENSITIVE_RE.test(text);
}

export function evaluateScheduleTask(
  task: Pick<SchedulerTask, 'cron' | 'name' | 'prompt' | 'catchUpPolicy' | 'maxCatchUpMinutes'>,
  now: Date,
  lastSlotKey?: string,
): ScheduleEvaluation {
  const trimmed = (task.cron ?? '').trim();
  const dayOfWeek = now.getDay(); // 0=Sun, 6=Sat
  const isWorkday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const hh = now.getHours();
  const mm = now.getMinutes();
  const dateKey = localDateKey(now);

  if (/^每小时$/.test(trimmed)) {
    const slot = `${dateKey}-${hh}`;
    if (lastSlotKey === slot) return { shouldFire: false, slot, reason: 'already_fired' };
    if (mm <= ON_TIME_GRACE_MINUTES) return { shouldFire: true, slot, reason: 'on_time' };
    if (isTimeSensitiveReminder(task)) return { shouldFire: false, slot, reason: 'missed_expired' };
    const maxCatchUp = Math.min(HOURLY_MAX_CATCH_UP_MINUTES, resolveMaxCatchUpMinutes(task));
    if (mm <= maxCatchUp) return { shouldFire: true, slot, reason: 'catch_up' };
    return { shouldFire: false, slot, reason: 'missed_expired' };
  }

  const timeMatch = trimmed.match(/^(?:(每天|工作日|周末)\s*)?(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
  if (!timeMatch) return { shouldFire: false, slot: null, reason: 'invalid' };
  const targetH = Number(timeMatch[2]);
  const targetM = Number(timeMatch[3]);
  if (
    !Number.isInteger(targetH) ||
    targetH < 0 ||
    targetH > 23 ||
    !Number.isInteger(targetM) ||
    targetM < 0 ||
    targetM > 59
  ) {
    return { shouldFire: false, slot: null, reason: 'invalid' };
  }
  if (timeMatch[1] === '工作日' && !isWorkday) {
    return { shouldFire: false, slot: null, reason: 'not_due' };
  }
  if (timeMatch[1] === '周末' && isWorkday) {
    return { shouldFire: false, slot: null, reason: 'not_due' };
  }

  const slot = `${dateKey}-${targetH}:${targetM}`;
  if (lastSlotKey === slot) return { shouldFire: false, slot, reason: 'already_fired' };

  const diffMin = hh * 60 + mm - (targetH * 60 + targetM);
  if (diffMin < 0) return { shouldFire: false, slot, reason: 'not_due' };
  if (diffMin <= ON_TIME_GRACE_MINUTES) return { shouldFire: true, slot, reason: 'on_time' };
  if (isTimeSensitiveReminder(task)) return { shouldFire: false, slot, reason: 'missed_expired' };
  if (diffMin <= resolveMaxCatchUpMinutes(task)) return { shouldFire: true, slot, reason: 'catch_up' };
  return { shouldFire: false, slot, reason: 'missed_expired' };
}

export class BackgroundScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busyProfile = false;
  private firedSlots = new Map<string, FiredSlotRecord>();
  private stateLoaded = false;
  private stateLoading: Promise<void> | null = null;

  constructor(private readonly deps: SchedulerDeps) {}

  async loadState(): Promise<void> {
    const file = this.deps.stateFile;
    if (!file) {
      this.stateLoaded = true;
      return;
    }
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SchedulerStateFile>;
      const entries = parsed?.firedSlots;
      if (entries && typeof entries === 'object') {
        for (const [taskId, rec] of Object.entries(entries)) {
          if (!rec || typeof rec !== 'object' || typeof rec.slot !== 'string') continue;
          if (this.firedSlots.has(taskId)) continue;
          this.firedSlots.set(taskId, {
            slot: rec.slot,
            firedAt: typeof rec.firedAt === 'string' ? rec.firedAt : new Date().toISOString(),
            reason: rec.reason ?? 'on_time',
          });
        }
      }
    } catch {
      /* missing or corrupt state file */
    }
    this.stateLoaded = true;
  }

  private async ensureStateLoaded(): Promise<void> {
    if (this.stateLoaded) return;
    if (!this.stateLoading) {
      this.stateLoading = this.loadState().finally(() => {
        this.stateLoading = null;
      });
    }
    await this.stateLoading;
  }

  async saveState(): Promise<void> {
    const file = this.deps.stateFile;
    if (!file) return;
    const firedSlots: Record<string, FiredSlotRecord> = {};
    for (const [taskId, rec] of this.firedSlots) {
      firedSlots[taskId] = rec;
    }
    const payload: SchedulerStateFile = { version: 1, firedSlots };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(payload, null, 2), 'utf8');
  }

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

  private async tick(now?: Date): Promise<void> {
    await this.tickNow(now);
  }

  async tickNow(now: Date = new Date()): Promise<void> {
    await this.ensureStateLoaded();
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
        const prev = this.firedSlots.get(task.id);
        const evaluation = evaluateScheduleTask(task, now, prev?.slot);
        if (!evaluation.shouldFire || !evaluation.slot) continue;
        const record: FiredSlotRecord = {
          slot: evaluation.slot,
          firedAt: now.toISOString(),
          reason: evaluation.reason,
        };
        this.firedSlots.set(task.id, record);
        try {
          await this.saveState();
        } catch (err) {
          this.deps.log('保存定时任务状态失败:', (err as Error).message);
        }
        const suffix = evaluation.reason === 'catch_up' ? ' [补跑]' : '';
        this.deps.log(`定时任务触发：${task.name} (${task.cron})${suffix}`);
        void this.deps.runScheduleTask(task).catch((err) => {
          this.deps.log(`定时任务「${task.name}」执行失败:`, (err as Error).message);
        });
      }
    } catch {
      /* ignore */
    }
  }
}
