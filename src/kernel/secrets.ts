/**
 * 密钥读取 —— 统一从环境变量与 ~/.xiaohulu/.env 取。
 *
 * 为什么单独成模块：
 * 1. 密钥不能进项目仓库 —— 存在用户 home 下的 .env
 * 2. 各处能力都要读，避免重复实现
 * 3. 一旦将来要接系统钥匙串，只改这里
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cache = new Map<string, string | null>();
let envLoaded = false;

function envPath(): string {
  return path.join(os.homedir(), '.xiaohulu', '.env');
}

/** 把 ~/.xiaohulu/.env 载入 process.env（不覆盖已有值）。 */
async function ensureEnvLoaded(): Promise<void> {
  if (envLoaded) return;
  envLoaded = true;
  try {
    const raw = await fs.readFile(envPath(), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2]!.trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (v && !process.env[m[1]!]) process.env[m[1]!] = v;
    }
  } catch {
    // 没有文件是正常的
  }
}

/** 读一个密钥。找不到返回 null。 */
export async function getSecret(name: string): Promise<string | null> {
  await ensureEnvLoaded();
  if (cache.has(name)) return cache.get(name)!;
  const v = process.env[name] ?? null;
  cache.set(name, v);
  return v;
}

/** 同步版本 —— 仅在已加载过之后可用（能力内部调用 getSecret 后再用）。 */
export function getSecretSync(name: string): string | null {
  return process.env[name] ?? cache.get(name) ?? null;
}

/** 写一个密钥到 ~/.xiaohulu/.env（供设置界面使用）。 */
export async function setSecret(name: string, value: string): Promise<void> {
  const file = envPath();
  await fs.mkdir(path.dirname(file), { recursive: true });

  let lines: string[] = [];
  try {
    lines = (await fs.readFile(file, 'utf8')).split(/\r?\n/);
  } catch {
    lines = [];
  }

  const kept = lines.filter((l) => l.trim() && !new RegExp(`^\\s*${name}\\s*=`).test(l));
  kept.push(`${name}=${value}`);
  await fs.writeFile(file, kept.join('\n') + '\n', 'utf8');

  process.env[name] = value;
  cache.set(name, value);
}

/** 列出已知密钥的配置状态（不返回值）。 */
export async function secretStatus(): Promise<Array<{ name: string; configured: boolean; masked: string | null }>> {
  await ensureEnvLoaded();
  const names = ['TAVILY_API_KEY', 'DEEPSEEK_API_KEY', 'XIAOHULU_LLM_API_KEY'];
  return names.map((n) => {
    const v = process.env[n] ?? null;
    return {
      name: n,
      configured: !!v,
      masked: v ? v.slice(0, 8) + '…' + v.slice(-4) : null,
    };
  });
}
