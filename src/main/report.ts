/**
 * 宿主页 —— 生成详细 HTML 并用系统默认浏览器打开。
 *
 * 存在的理由：小葫芦的面板是 500x340 的浮层，适合"问一句答一句"，
 * 但装不下逐小时天气曲线、几十条分类新闻这类详细数据。
 * 浏览器窗口大、能滚动、能放图表 —— 详报就交给它。
 *
 * 设计：能力层只调用 CapabilityHost.openHtml()，不碰 Electron，
 * 这样内核在纯 Node 环境下也能独立测试（只是不打开浏览器）。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { shell } from 'electron';
import type { CapabilityHost } from '../kernel/contract.js';

/**
 * 安全日志 —— stdout 被关闭时（terminal 退出 / 日志 stream 销毁）
 * console.log 会抛 EPIPE，未捕获就会崩掉整个主进程。写日志不该有这种后果。
 */
function log(...args: unknown[]): void {
  try {
    console.log(...args);
  } catch {
    /* stdout 没了就算了 */
  }
}

/** 详报存放目录。保留最近若干份，避免无限堆积。 */
function reportDir(): string {
  return path.join(os.tmpdir(), 'xiaohulu-reports');
}

/** 文件名：可读 + 时间戳，便于用户在浏览器标签里辨认。 */
function safeFileName(title: string): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\..+$/, '')
    .replace('T', '-');
  // 去掉文件名非法字符，保留中文
  const base = title.replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 40) || 'report';
  return `${base}-${stamp}.html`;
}

/** 清理旧文件：只保留最近 20 份。 */
async function prune(dir: string, keep = 20): Promise<void> {
  try {
    const files = await fs.readdir(dir);
    if (files.length <= keep) return;
    const withStat = await Promise.all(
      files.map(async (f) => {
        const st = await fs.stat(path.join(dir, f));
        return { f, mtime: st.mtimeMs };
      }),
    );
    withStat.sort((a, b) => b.mtime - a.mtime);
    for (const item of withStat.slice(keep)) {
      await fs.unlink(path.join(dir, item.f)).catch(() => {});
    }
  } catch {
    // 清理失败不影响主流程
  }
}

export const hostBridge: CapabilityHost = {
  async openHtml(title, html) {
    const dir = reportDir();
    try {
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, safeFileName(title));
      await fs.writeFile(file, html, 'utf8');
      await prune(dir);

      // shell.openPath 用系统默认程序打开（.html → 默认浏览器），
      // 比 openExternal('file://...') 在 Windows 上更可靠。
      const err = await shell.openPath(file);
      if (err) {
        return { path: file, ok: false, error: err };
      }
      log(`[report] 已打开详报: ${file}`);
      return { path: file, ok: true };
    } catch (e) {
      return { path: '', ok: false, error: (e as Error).message };
    }
  },

  /** 用默认程序打开文件/目录（如 .md → 编辑器、.pdf → 阅读器）。 */
  async openPath(target) {
    try {
      // 先确认存在 —— 否则 openPath 的错误信息很不友好
      await fs.access(target);
      const err = await shell.openPath(target);
      if (err) return { ok: false, error: err };
      log(`[open] ${target}`);
      return { ok: true };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { ok: false, error: '文件不存在（可能已被移动或删除）' };
      return { ok: false, error: (e as Error).message };
    }
  },

  /**
   * 在资源管理器里定位到文件并选中它。
   *
   * Windows 上用 `explorer /select,"路径"`。
   * ⚠ explorer.exe 即使成功也常返回非 0 退出码，所以**不能用退出码判断成败** ——
   * 这里只捕获"根本没启动起来"的错误，其余视为已发起。
   */
  async revealInFolder(target) {
    try {
      await fs.access(target);
      const { spawn } = await import('node:child_process');
      const child = spawn('explorer.exe', [`/select,${target}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      log(`[reveal] ${target}`);
      return { ok: true };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { ok: false, error: '文件不存在（可能已被移动或删除）' };
      return { ok: false, error: (e as Error).message };
    }
  },
};
