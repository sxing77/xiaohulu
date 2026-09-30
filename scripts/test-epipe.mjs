/**
 * EPIPE 崩溃的回归测试。
 *
 * 真实崩溃（用户截图）：
 *   Error: EPIPE: broken pipe, write
 *     at console.log (node:internal/console/constructor:378:26)
 *     at positionNearCursor (...)
 *     at setExpanded (...)
 *   → 弹「A JavaScript error occurred in the main process」，整个应用挂掉
 *
 * 触发条件：进程带 stdout 管道启动，管道另一端关闭后任何 console.log 都会抛。
 * 现实里对应「终端被关掉」「日志重定向的 stream 被销毁」。
 *
 * 本测试真实复现这个场景：
 *   1. 带 stdout 管道拉起应用
 *   2. **销毁管道**（模拟终端退出）
 *   3. 通过 CDP 触发展开/收起（会走 positionNearCursor + 日志）
 *   4. 断言进程仍然活着
 */

import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9222;

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

/** 小葫芦主进程是否还在（按命令行特征匹配，不误伤别的 electron） */
function alive() {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | " +
        "Where-Object { $_.CommandLine -like '*xiaohulu*' } | " +
        'Measure-Object | Select-Object -ExpandProperty Count'],
      { encoding: 'utf8', windowsHide: true },
    );
    return Number(out.trim()) > 0;
  } catch {
    return false;
  }
}

/**
 * 等进程真的起来。
 * ⚠ 只 sleep 固定时间不够稳：套件里前一个实例可能刚被杀，
 * 此刻计数为 0，会误判成"启动失败"（单独跑时不会遇到，实测踩过）。
 */
async function waitAlive(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (alive()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

/** 等 CDP 就绪 */
async function waitCdp(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(1200) });
      const list = await r.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* 等 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

console.log('══ EPIPE 崩溃回归 ══\n');

// 先停掉现有实例（单实例锁会拒绝第二个）
try {
  execFileSync('powershell', ['-NoProfile', '-Command',
    'Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force'],
    { windowsHide: true });
} catch { /* 没有就算了 */ }
await new Promise((r) => setTimeout(r, 2000));

console.log('[1] 带 stdout 管道拉起应用');
const child = spawn(
  process.execPath,
  [path.join(root, 'node_modules', 'electron', 'cli.js'), '.', '--remote-debugging-port=9222'],
  {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],       // ← 关键：管道，不是 ignore
    env: { ...process.env, XIAOHULU_DEBUG_POS: '1', XIAOHULU_NO_GREETING: '1' },
  },
);
// 不 pipe 到任何地方 —— 只是持有它，稍后销毁
check('应用已拉起', await waitAlive(), `PID ${child.pid}`);

const page = await waitCdp();
check('CDP 就绪', !!page);
if (!page) {
  console.log('\n无法继续（应用没起来）');
  process.exit(3);
}

console.log('\n[2] 销毁 stdout/stderr 管道（模拟终端退出）');
child.stdout?.destroy();
child.stderr?.destroy();
// 再关掉底层的读端
try { child.stdout?.unpipe(); } catch { /* 忽略 */ }
console.log('  已销毁管道');

console.log('\n[3] 触发展开/收起（会走 positionNearCursor + 日志）');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('超时')); } }, 30000);
  });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
};
await send('Runtime.enable');

// 反复切换 —— 每次都会写日志，之前必然 EPIPE
let toggled = 0;
for (let i = 0; i < 4; i++) {
  try {
    await ev(`document.getElementById('btnExpand').click()`);
    toggled++;
  } catch (e) {
    console.log(`  第 ${i + 1} 次切换失败: ${e.message}`);
    break;
  }
  await new Promise((r) => setTimeout(r, 700));
}
console.log(`  完成 ${toggled}/4 次切换`);

console.log('\n[4] 关键断言：进程还活着吗');
await new Promise((r) => setTimeout(r, 1500));
const stillAlive = alive();
check('主进程未崩溃', stillAlive);
check('完成全部切换', toggled === 4, `${toggled}/4`);

// CDP 还能连 = 渲染层也还活着
let cdpOk = false;
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
  cdpOk = (await r.json()).some((t) => t.type === 'page');
} catch { /* 挂了 */ }
check('渲染层仍可通信', cdpOk);

ws.close();
console.log(`\n══ ${pass} 通过 / ${fail} 失败 ══`);

// 收尾：恢复成日常常驻状态
try {
  execFileSync('powershell', ['-NoProfile', '-Command',
    'Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force'],
    { windowsHide: true });
} catch { /* 忽略 */ }
await new Promise((r) => setTimeout(r, 1500));
spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs')], {
  cwd: root, detached: true, stdio: 'ignore',
}).unref();
console.log('（已恢复日常常驻实例）');

process.exit(fail > 0 ? 1 : 0);
