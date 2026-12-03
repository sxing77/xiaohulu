/**
 * Optional enhanced data-source settings (`~/.xiaohulu/extras.json`).
 *
 * All fields are 100% optional:
 * - qweatherApiKey + qweatherHost: unlocks official Chinese weather warnings & life indices (和风天气).
 * - newsnowBaseUrl: points to a NewsNow instance (e.g. https://newsnow.busiyi.world or self-hosted)
 *   to unlock extra live hot lists (华尔街见闻 / 财联社 / 知乎 / 微博).
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ExtrasConfig {
  qweatherApiKey?: string;
  qweatherHost?: string;
  newsnowBaseUrl?: string;
  amapApiKey?: string;
}

export function getExtrasPath(homeDir?: string): string {
  const base = homeDir || process.env.XIAOHULU_HOME || path.join(os.homedir(), '.xiaohulu');
  return path.join(base, 'extras.json');
}

export async function loadExtras(homeDir?: string): Promise<ExtrasConfig> {
  try {
    const raw = await fs.readFile(getExtrasPath(homeDir), 'utf8');
    const parsed = JSON.parse(raw) as ExtrasConfig;
    return {
      qweatherApiKey: parsed.qweatherApiKey?.trim() || undefined,
      qweatherHost: parsed.qweatherHost?.trim() || undefined,
      newsnowBaseUrl: parsed.newsnowBaseUrl?.trim() || undefined,
      amapApiKey: parsed.amapApiKey?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export async function saveExtras(cfg: ExtrasConfig, homeDir?: string): Promise<void> {
  const file = getExtrasPath(homeDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const clean: ExtrasConfig = {
    ...(cfg.qweatherApiKey?.trim() ? { qweatherApiKey: cfg.qweatherApiKey.trim() } : {}),
    ...(cfg.qweatherHost?.trim() ? { qweatherHost: cfg.qweatherHost.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') } : {}),
    ...(cfg.newsnowBaseUrl?.trim() ? { newsnowBaseUrl: cfg.newsnowBaseUrl.trim().replace(/\/+$/, '') } : {}),
    ...(cfg.amapApiKey?.trim() ? { amapApiKey: cfg.amapApiKey.trim() } : {}),
  };
  await fs.writeFile(file, JSON.stringify(clean, null, 2), 'utf8');
}
