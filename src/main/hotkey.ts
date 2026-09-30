/**
 * 全局热键 —— 双击 Ctrl 检测。
 *
 * 为什么不用 Electron 的 globalShortcut：
 * 实测它**不支持裸修饰键**（Ctrl / Alt / Shift 全部报
 * "conversion failure"）。这是硬限制，不是配置问题。
 *
 * 所以自己实现：PowerShell 常驻子进程轮询 GetAsyncKeyState，
 * 检测到双击通过 stdout 通知主进程。
 *
 * ⚠ 已知风险（诚实记录）：
 * 在部分受限环境（会话隔离 / 特殊权限）下 GetAsyncKeyState
 * 可能读不到任何按键。所以本模块带**自检**：启动时验证能否读到按键，
 * 读不到就明确报告，并回退到备用快捷键（Alt+Space），而不是静默失效。
 */

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';

/** 双击判定窗口（毫秒）。太小会漏，太大会误触。 */
const DOUBLE_WINDOW_MS = 400;

/**
 * 轮询脚本。
 *
 * 输出协议（纯 ASCII，避免编码问题）：
 *   READY              —— 已开始轮询
 *   DOUBLE             —— 检测到双击 Ctrl
 *   SELFCHECK:<n>      —— 自检：n 秒内读到的按键次数
 */
function buildScript(vk: number, windowMs: number): string {
  return String.raw`
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class XHKey {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int v);
}
"@

$VK = ${vk}
$WINDOW = ${windowMs}
$prev = $false
$lastTap = 0

# 自检：2 秒内是否能读到任何按键沿（用户此刻可能没按，所以只做能力探测）
$probeEnd = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 1500
$probeCount = 0
while ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt $probeEnd) {
  $s = [XHKey]::GetAsyncKeyState($VK)
  if ($s -ne 0) { $probeCount++ }
  Start-Sleep -Milliseconds 10
}
Write-Output ("SELFCHECK:" + $probeCount)
Write-Output "READY"

while ($true) {
  $s = [XHKey]::GetAsyncKeyState($VK)
  $down = (($s -band 0x8000) -ne 0)
  if ($down -and -not $prev) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($lastTap -gt 0 -and ($now - $lastTap) -le $WINDOW) {
      Write-Output "DOUBLE"
      $lastTap = 0
    } else {
      $lastTap = $now
    }
  }
  $prev = $down
  Start-Sleep -Milliseconds 12
}
`;
}

export interface HotkeyEvents {
  onDoubleTap: () => void;
  onStatus?: (s: { ready: boolean; selfcheckHits: number; warning?: string }) => void;
}

export class DoubleCtrlHotkey {
  private child: ChildProcess | null = null;
  private scriptPath: string | null = null;
  private stopped = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private buf = '';

  /** 轮询子进程是否真的起来了（`READY` 之后为 true） */
  private ready = false;
  /** 自检读到的按键次数；<0 表示还没收到自检结果 */
  private selfcheckHits = -1;

  constructor(private events: HotkeyEvents) {}

  /**
   * 热键是否可用。
   *
   * 「起得来」不等于「读得到按键」：某些环境下 PowerShell 的 GetAsyncKeyState
   * 拿不到全局按键（自检返回 0 次）。这种情况要如实报告为不可用，
   * 让上层引导用户改用备用热键 —— 而不是让人按半天没反应。
   */
  isReady(): boolean {
    if (!this.ready) return false;
    // 自检 0 命中 → 环境读不到按键，视为不可用
    if (this.selfcheckHits === 0) return false;
    return true;
  }

  /** 自检详情（用于托盘提示 / 日志） */
  get selfcheck(): { hits: number; ready: boolean } {
    return { hits: this.selfcheckHits, ready: this.ready };
  }

  async start(): Promise<void> {
    this.stopped = false;
    const dir = path.join(os.tmpdir(), 'xiaohulu');
    await fs.mkdir(dir, { recursive: true });

    // 清理上次留下的轮询脚本 —— 否则每启动一次就堆一个，
    // 实测跑了一天开发后攒了 26 个孤儿文件。
    await this.pruneOldScripts(dir);

    const p = path.join(dir, `keypoll-${process.pid}.ps1`);
    await fs.writeFile(p, buildScript(0x11 /* VK_CONTROL */, DOUBLE_WINDOW_MS), 'utf8');
    this.scriptPath = p;
    this.spawnChild();
  }

  /**
   * 清掉不再对应任何存活进程的轮询脚本。
   * 文件名里带 PID，所以能判断它属于的进程还在不在。
   */
  private async pruneOldScripts(dir: string): Promise<void> {
    try {
      const files = await fs.readdir(dir);
      for (const f of files) {
        const m = f.match(/^keypoll-(\d+)\.ps1$/);
        if (!m) continue;
        const pid = Number(m[1]);
        if (pid === process.pid) continue; // 自己的留着（重启子进程还要用）
        try {
          // 进程还在就不动它 —— 可能真的跑着另一个实例
          process.kill(pid, 0);
        } catch {
          // 进程不在了 → 这是孤儿文件，删掉
          await fs.unlink(path.join(dir, f)).catch(() => {});
        }
      }
    } catch {
      // 清理失败不影响主流程
    }
  }

  private spawnChild(): void {
    if (this.stopped || !this.scriptPath) return;

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    this.child = child;

    child.stdout?.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      const lines = this.buf.split(/\r?\n/);
      this.buf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;

        if (line === 'DOUBLE') {
          try { this.events.onDoubleTap(); } catch { /* 回调异常不影响轮询 */ }
          continue;
        }
        if (line.startsWith('SELFCHECK:')) {
          const hits = Number(line.slice('SELFCHECK:'.length)) || 0;
          this.selfcheckHits = hits;
          // 自检读不到按键 → 明确警告（不静默失效）
          this.events.onStatus?.({
            ready: this.ready,
            selfcheckHits: hits,
            warning:
              hits === 0
                ? '自检未读到按键：若双击 Ctrl 无效，可能是环境限制，建议改用 Alt+Space'
                : undefined,
          });
          continue;
        }
        if (line === 'READY') {
          this.ready = true;
          this.events.onStatus?.({ ready: true, selfcheckHits: this.selfcheckHits });
        }
      }
    });

    child.stderr?.on('data', () => { /* 忽略噪音 */ });

    child.on('exit', () => {
      this.child = null;
      if (this.stopped) return;
      // 子进程意外退出 → 2 秒后重启，保证热键长期可用
      this.restartTimer = setTimeout(() => this.spawnChild(), 2000);
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.child?.kill();
    this.child = null;
    if (this.scriptPath) {
      fs.unlink(this.scriptPath).catch(() => {});
      this.scriptPath = null;
    }
  }
}
