/**
 * 健壮 HTTP —— 统一处理超时、重试、多源回退。
 *
 * 为什么需要：实测 Open-Meteo 在本机网络下 5 次里失败 3 次，
 * 且失败时要等 14-15 秒才超时。用户看到的是"没找到"和 34 秒卡顿。
 *
 * 这不是代码 bug，是数据源不稳。对策：
 *   · 短超时（默认 6s）—— 快速失败好过长时间挂着
 *   · 同源重试一次 —— 瞬时抖动通常能恢复
 *   · 多源回退 —— 由调用方提供备用源
 */

export interface FetchOptions {
  /** 单次请求超时（毫秒），默认 6000 */
  timeoutMs?: number;
  /** 该源内重试次数，默认 1 */
  retries?: number;
  headers?: Record<string, string>;
}

const DEFAULT_UA = 'Xiaohulu/0.1 (personal assistant)';

/** 带超时的单次请求。 */
async function fetchOnce(
  url: string,
  opts: FetchOptions,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 6000);

  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'application/json, text/plain, */*',
        ...(opts.headers ?? {}),
      },
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** 单源：带重试的 JSON 获取。 */
export async function fetchJson<T = any>(
  url: string,
  opts: FetchOptions = {},
  signal?: AbortSignal,
): Promise<T> {
  const retries = opts.retries ?? 1;
  let lastErr: Error = new Error('未执行');

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchOnce(url, opts, signal);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err as Error;
      // 用户主动取消就不再重试
      if (signal?.aborted) throw lastErr;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw lastErr;
}

/** 单源：带重试的文本获取。 */
export async function fetchText(
  url: string,
  opts: FetchOptions = {},
  signal?: AbortSignal,
): Promise<string> {
  const retries = opts.retries ?? 1;
  let lastErr: Error = new Error('未执行');

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchOnce(url, opts, signal);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return await res.text();
    } catch (err) {
      lastErr = err as Error;
      if (signal?.aborted) throw lastErr;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw lastErr;
}

export interface SourceAttempt<T> {
  name: string;
  ok: boolean;
  value?: T;
  error?: string;
  elapsedMs: number;
}

export interface MultiSourceResult<T> {
  value: T;
  source: string;
  attempts: SourceAttempt<T>[];
}

/**
 * 多源回退：按顺序尝试，第一个成功的返回。
 * 失败的源记录在 attempts 里 —— 这就是「局限」要展示给用户的东西。
 */
export async function trySources<T>(
  sources: Array<{ name: string; run: (signal?: AbortSignal) => Promise<T> }>,
  signal?: AbortSignal,
): Promise<MultiSourceResult<T>> {
  const attempts: SourceAttempt<T>[] = [];

  for (const s of sources) {
    const t0 = Date.now();
    try {
      const value = await s.run(signal);
      attempts.push({ name: s.name, ok: true, value, elapsedMs: Date.now() - t0 });
      return { value, source: s.name, attempts };
    } catch (err) {
      attempts.push({
        name: s.name,
        ok: false,
        error: (err as Error).message,
        elapsedMs: Date.now() - t0,
      });
      if (signal?.aborted) break;
    }
  }

  const failures = attempts.map((a) => `${a.name}（${a.error}）`).join('；');
  throw new Error(`所有数据源都失败：${failures}`);
}
