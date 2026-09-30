/**
 * 展开功能的验收 —— 用主进程自己的日志作为证据。
 *
 * 为什么放弃 GetWindowRect 那套外部测量：
 *   1. Electron 进程里有多个窗口，按尺寸过滤会匹配到错的（实测踩过）
 *   2. 按标题匹配要嵌套 PowerShell 引号，转义地狱
 *   3. 主进程日志里的 `set=` / `actual=` 本来就是权威数据
 *      （setPosition 之后立刻回读 getPosition，是同一份事实）
 *
 * 所以：以 XIAOHULU_DEBUG_POS=1 启动，本脚本触发展开/收起，
 * 然后解析主进程日志里的 [pos] 行。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PORT = 9222;
const LOG = path.join(os.tmpdir(), 'xh-expand.log');

/* ---------- CDP ---------- */
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
if (!page) throw new Error('找不到页面');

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
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('超时')); } }, 60000);
  });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
};

await send('Runtime.enable');

/* ---------- 读日志 ----------
   ⚠ PowerShell 的 Tee-Object 默认写 **UTF-16 LE**（BOM 是 ff fe），
   用 utf8 读会全是乱码、匹配不到 [pos]。
   所以先看 BOM 决定用哪种解码 —— 中文日志更容易被这个坑到。 */
async function readLogText() {
  try {
    const buf = await fs.readFile(LOG);
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le');
    if (buf[0] === 0xfe && buf[1] === 0xff) {
      // UTF-16 BE：换成 LE 再解
      const swapped = Buffer.from(buf);
      swapped.swap16();
      return swapped.toString('utf16le');
    }
    return buf.toString('utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

async function posLines() {
  const c = await readLogText();
  return c.split(/\r?\n/).filter((l) => l.includes('[pos]'));
}

/**
 * 等日志出现新的 [pos] 行。
 *
 * ⚠ Tee-Object 是带缓冲的，写盘有延迟 —— 触发后立刻读会读到旧内容。
 * 所以轮询等待，而不是读一次就下结论（我第一版就因此误判成"读不到日志"）。
 */
async function waitForPos(minCount, timeoutMs = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const lines = await posLines();
    if (lines.length >= minCount) return lines;
    await new Promise((r) => setTimeout(r, 250));
  }
  return posLines();
}

/** 解析一行 [pos]，取出尺寸与落点 */
function parse(line) {
  const sizeM = line.match(/size=(\d+)x(\d+)/);
  const setM = line.match(/set=\((-?\d+),(-?\d+)\)/);
  const actualM = line.match(/actual=\[(-?\d+),(-?\d+)\]/);
  return {
    w: sizeM ? +sizeM[1] : null,
    h: sizeM ? +sizeM[2] : null,
    set: setM ? [+setM[1], +setM[2]] : null,
    actual: actualM ? [+actualM[1], +actualM[2]] : null,
    expanded: line.includes('EXPANDED'),
    raw: line,
  };
}

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};
const settled = () => new Promise((r) => setTimeout(r, 1100));

/** 触发一次展开切换，返回其后新出现的 pos 行 */
async function toggleAndCapture() {
  const before = (await posLines()).length;
  await ev(`document.getElementById('btnExpand').click()`);
  const all = await waitForPos(before + 1);
  await settled();
  return (await posLines()).slice(before).map(parse);
}

console.log('注：需要以 XIAOHULU_DEBUG_POS=1 启动，日志写入 ' + LOG);
console.log('');

/**
 * 前置检查：日志必须**新鲜**。
 *
 * ⚠ 踩过的坑：只看文件存在 + 有 [pos] 行，会被**上次运行留下的旧日志**骗过 ——
 * 检查通过，但当前应用根本没开 DEBUG_POS，于是所有断言全红，
 * 看起来像功能坏了，其实只是启动方式不对。
 * 所以要检查最后修改时间。
 */
async function logIsFresh(maxAgeMs = 10 * 60 * 1000) {
  try {
    const st = await fs.stat(LOG);
    return Date.now() - st.mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

const initial = await waitForPos(1, 8000);
const fresh = await logIsFresh();
if (initial.length === 0 || !fresh) {
  console.log('─'.repeat(64));
  console.log(initial.length === 0 ? '跳过：读不到 [pos] 日志。' : '跳过：日志是旧的（当前应用没开 DEBUG_POS）。');
  console.log('');
  console.log('本脚本靠主进程的定位日志做证据，需要这样启动应用：');
  console.log('');
  console.log('  $env:XIAOHULU_DEBUG_POS="1"');
  console.log('  npx electron . --remote-debugging-port=9222 *>&1 |');
  console.log('    Tee-Object -FilePath "$env:TEMP\\xh-expand.log"');
  console.log('');
  console.log('  日志路径应为: ' + LOG);
  console.log('─'.repeat(64));

  if (!process.argv.includes('--auto')) {
    // 退出码 3 = 前置条件不满足（区别于测试失败）
    process.exit(3);
  }

  // ── 自动模式：自己拉起一个带日志的实例 ──
  console.log('\n[auto] 正在拉起带定位日志的实例…');
  const { spawn, execFileSync } = await import('node:child_process');
  const { createWriteStream } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');

  // 单实例锁会拒绝第二个，先停掉现有实例
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      'Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force'],
      { windowsHide: true });
  } catch { /* 没有就算了 */ }
  await new Promise((r) => setTimeout(r, 2000));

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = createWriteStream(LOG, { flags: 'w' });
  const app = spawn(
    process.execPath,
    [path.join(root, 'node_modules', 'electron', 'cli.js'), '.', '--remote-debugging-port=9222'],
    {
      cwd: root,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, XIAOHULU_DEBUG_POS: '1', XIAOHULU_NO_GREETING: '1' },
    },
  );
  app.stdout.pipe(out);
  app.stderr.pipe(out);
  app.unref();

  // 等就绪
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    await new Promise((r) => setTimeout(r, 500));
    if ((await posLines()).length > 0) break;
  }

  // 唤起一次，产生定位日志
  execFileSync('powershell', ['-NoProfile', '-Command', `
Add-Type @"
using System;using System.Runtime.InteropServices;
public class S{ [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte scan,uint f,UIntPtr e); }
"@
[S]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
[S]::keybd_event(0x20,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[S]::keybd_event(0x20,0,2,[UIntPtr]::Zero)
[S]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
`], { windowsHide: true });
  await new Promise((r) => setTimeout(r, 2500));

  const n = (await posLines()).length;
  if (n === 0) {
    console.log('[auto] ✗ 拉起来后仍读不到日志，放弃。');
    process.exit(3);
  }
  console.log(`[auto] ✓ 就绪（${n} 条记录），继续测试\n`);
} else {
  console.log(`✓ 已读到 ${initial.length} 条 [pos] 记录（日志是新的）\n`);
}

console.log('══ [1] 展开 ══');
const expLines = await toggleAndCapture();
const exp = expLines.find((l) => l.expanded);
check('触发了展开', !!exp, exp ? `${exp.w}x${exp.h} @ ${exp.set}` : expLines.map((l) => l.raw.slice(0, 60)).join(' / '));
check('展开尺寸明显更大', exp && exp.w >= 900, exp ? `${exp.w}x${exp.h}` : '');

console.log('\n══ [2] 收起（关键回归点） ══');
const colLines = await toggleAndCapture();
const col = colLines.find((l) => !l.expanded);
check('触发了收起', !!col, col ? `${col.w}x${col.h} @ ${col.set}` : '');
check('尺寸缩回紧凑', col && col.w <= 640, col ? `${col.w}x${col.h}` : '');
check('落点是真实生效的', col?.actual && col?.set &&
  Math.abs(col.actual[0] - col.set[0]) <= 2 && Math.abs(col.actual[1] - col.set[1]) <= 2,
  col ? `set=${col.set} actual=${col.actual}` : '');

console.log('\n══ [3] Ctrl+E 快捷键 ══');
const before3 = (await posLines()).length;
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'e',ctrlKey:true,bubbles:true}))`);
await settled();
const l3 = (await posLines()).slice(before3).map(parse);
check('Ctrl+E 触发展开', l3.some((l) => l.expanded), l3.map((l) => `${l.w}x${l.h}`).join(' '));

console.log('\n══ [4] 展开态 Esc 先收起 ══');
const before4 = (await posLines()).length;
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
await settled();
const l4 = (await posLines()).slice(before4).map(parse);
check('Esc 收起展开（而非关闭面板）', l4.some((l) => !l.expanded), l4.map((l) => `${l.w}x${l.h}`).join(' '));

console.log('\n══ [5] 布局确实变了 ══');
const bodyExp = await ev(`document.body.classList.contains('expanded')`);
check('当前为紧凑态', bodyExp === false);
const pad = await ev(`getComputedStyle(document.getElementById('transcript')).padding`);
check('紧凑态留白更小', pad !== '18px 26px 20px', pad);

console.log(`\n══ ${pass} 通过 / ${fail} 失败 ══`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
