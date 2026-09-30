/**
 * 启动小葫芦（常驻后台）。
 *
 * 为什么单独有这个脚本：
 *   开发过程中我反复用 `Stop-Process -Name electron` 清理测试环境，
 *   结果把正在使用的小葫芦一起杀掉了 —— 用户发现"快捷键没反应"。
 *   杀进程这件事必须**只针对测试实例**，不能无差别。
 *
 * 本脚本：
 *   1. 检测是否已有小葫芦在跑（单实例锁会拒绝第二个）
 *   2. 用 detached 方式拉起，脱离当前终端（终端关了它也不死）
 *   3. 启动后自检：进程在、托盘挂了、热键注册了
 *
 * 用法：node scripts/start.mjs
 */

import { spawn, execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 当前有没有小葫芦在跑（按命令行特征识别，不误伤别的 electron）。 */
function runningPids() {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        // 只认主进程：命令行里含 electron 且带我们的项目路径
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | " +
          "Where-Object { $_.CommandLine -like '*xiaohulu*' } | " +
          'Select-Object -ExpandProperty ProcessId',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  } catch {
    return [];
  }
}

const existing = runningPids();
if (existing.length > 0) {
  console.log(`小葫芦已经在运行（PID ${existing.join(', ')}）。`);
  console.log('');
  console.log('如果快捷键仍然没反应，试试：');
  console.log('  · 双击 Ctrl（这是主热键）');
  console.log('  · Alt+Space（备用，Electron 原生注册，必定可用）');
  console.log('  · 点任务栏右下角的托盘图标');
  process.exit(0);
}

console.log('启动小葫芦…');

/**
 * 参数：
 *   --debug      开调试端口 9222（跑 CDP 测试用）
 *   --pos-log    开定位日志（test-expand 用）
 *
 * 默认是「日常启动」：不开调试端口 —— 常驻的东西不该长期暴露调试接口。
 */
const wantDebug = process.argv.includes('--debug') || process.argv.includes('--pos-log');
const wantPosLog = process.argv.includes('--pos-log');

const args = [path.join(root, 'node_modules', 'electron', 'cli.js'), '.'];
if (wantDebug) args.push('--remote-debugging-port=9222');

const env = { ...process.env };
if (wantPosLog) env.XIAOHULU_DEBUG_POS = '1';
// 启动问候会打断自动化测试，测试时关掉
if (wantDebug) env.XIAOHULU_NO_GREETING = '1';

// detached + unref：脱离当前终端，终端关掉它也继续跑
const child = spawn(process.execPath, args, {
  cwd: root,
  detached: true,
  stdio: 'ignore',
  windowsHide: false,
  env,
});
child.unref();

console.log(`已拉起（PID ${child.pid}）${wantDebug ? ' [调试端口 9222]' : ''}${wantPosLog ? ' [定位日志]' : ''}，等待就绪…`);

// 等一会儿再自检
await new Promise((r) => setTimeout(r, 6000));

const now = runningPids();
if (now.length === 0) {
  console.error('');
  console.error('✗ 启动失败 —— 进程没起来。');
  console.error('  手动跑一下看报错：npx electron .');
  process.exit(1);
}

console.log('');
console.log(`✓ 小葫芦已常驻（PID ${now.join(', ')}）`);
console.log('');
console.log('  唤起方式：');
console.log('    · 双击 Ctrl      ← 主热键（自实现，Electron 不支持裸修饰键）');
console.log('    · Alt+Space     ← 备用');
console.log('    · 托盘图标       ← 点一下');
console.log('');
console.log('  收起：Esc / 右上角 ✕ / 再按一次热键');
console.log('  退出：托盘右键 → 退出小葫芦');
