/**
 * 一键跑全部测试。
 *
 * 分三类：
 *   · 纯逻辑（不依赖运行中的应用、不烧积分）—— 直接跑
 *   · 需要应用在跑（走 CDP，不烧积分）
 *   · 需要应用在跑 + 会调用模型（烧积分，有成本守卫）
 *
 * 前置条件不满足的会被标记为「跳过」而不是「失败」——
 * 区分这两者很重要，否则一屏红字会掩盖真正的问题。
 *
 * 用法：node scripts/test-all.mjs [--with-model]
 *   --with-model  连会烧积分的那几个也跑（有守卫把关）
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const withModel = process.argv.includes('--with-model');

const SUITES = [
  { name: 'test-guard',      need: [],            note: '成本守卫自身' },
  { name: 'test-news',       need: [],            note: '新闻分类（直接调能力）' },
  { name: 'test-report',     need: [],            note: '详报 HTML 生成' },
  { name: 'test-localfile',  need: [],            note: '本地文件搜索' },
  { name: 'test-copy',       need: ['app'],       note: '复制能力 + 卡片渲染' },
  { name: 'test-no-residue', need: ['app'],       note: '页面无残留（连问三轮）' },
  { name: 'test-expand',     need: ['app', 'poslog'], note: '展开/收起（需定位日志）' },
  { name: 'e2e',             need: ['app', 'model'], note: '端到端形态与功能' },
  { name: 'test-localfile-e2e', need: ['app', 'model'], note: '本地搜索端到端' },
  // ⚠ 必须放最后：它会重启应用来模拟「管道断开」，
  // 重启后其它 CDP 测试持有的页面就失效了（实测踩过）。
  { name: 'test-epipe',      need: ['app'],       note: 'EPIPE 不崩进程（会重启应用）' },
];

/** 应用是否在跑（CDP 端口是否响应） */
async function appRunning() {
  try {
    const r = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(1500) });
    const list = await r.json();
    return list.some((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch {
    return false;
  }
}

/** 当前模型是否免费（复用守卫的判断） */
async function modelIsFree() {
  // ⚠ Windows 上动态 import 绝对路径必须转成 file:// URL，
  // 直接用 'D:\\...' 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME。
  const { pathToFileURL } = await import('node:url');
  const mod = await import(pathToFileURL(path.join(here, '_guard.mjs')).href);
  const r = await mod.checkModelCost();
  return { ok: r.ok, model: r.model, reason: r.reason };
}

/**
 * 按测试需要拉起应用。
 *
 * 为什么要这个：CDP 类测试都要求「应用在跑且开着调试端口」，
 * 而日常启动（scripts/start.mjs）默认**不开**调试端口 ——
 * 常驻的东西不该长期暴露调试接口。
 * 所以跑测试时由这里拉起一个合适形态的实例。
 *
 * 单实例锁会拒绝第二个实例，所以先停掉现有的。
 */
async function launchForTest({ wantPosLog = false } = {}) {
  const { spawn, execFileSync } = await import('node:child_process');
  const { createWriteStream } = await import('node:fs');
  const root = path.dirname(here);

  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      'Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force'],
      { windowsHide: true });
  } catch { /* 没有就算了 */ }
  await new Promise((r) => setTimeout(r, 2000));

  const args = [
    path.join(root, 'node_modules', 'electron', 'cli.js'), '.',
    '--remote-debugging-port=9222',
  ];
  const env = { ...process.env, XIAOHULU_NO_GREETING: '1' };
  if (wantPosLog) env.XIAOHULU_DEBUG_POS = '1';

  const child = spawn(process.execPath, args, {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });

  // test-expand 依赖定位日志落到文件
  if (wantPosLog) {
    const logPath = path.join(os.tmpdir(), 'xh-expand.log');
    const out = createWriteStream(logPath, { flags: 'w' });
    child.stdout.pipe(out);
    child.stderr.pipe(out);
  }
  child.unref();

  // 等 CDP 就绪
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    await new Promise((r) => setTimeout(r, 600));
    if (await appRunning()) break;
  }

  if (wantPosLog) {
    // 唤起一次以产生定位日志
    try {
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
    } catch { /* 忽略 */ }
    await new Promise((r) => setTimeout(r, 2500));
  }

  return appRunning();
}

function runSuite(name) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, `${name}.mjs`)], {
      cwd: path.dirname(here),
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { out += d.toString('utf8'); });
    child.on('exit', (code) => resolve({ code, out }));
  });
}

/** 从输出里抠出「X 通过 / Y 失败」 */
function parseResult(out) {
  const m = out.match(/(\d+)\s*通过\s*\/\s*(\d+)\s*失败/);
  if (m) return { pass: +m[1], fail: +m[2] };
  return null;
}

console.log('════════ 小葫芦 · 全量测试 ════════\n');

let runningAi = await appRunning();
const model = await modelIsFree();

// 需要 CDP 的测试存在但应用没跑 → 自动拉起（带调试端口）
const needApp = SUITES.some((s) => s.need.includes('app'));
if (!runningAi && needApp && !process.argv.includes('--no-launch')) {
  const needPos = SUITES.some((s) => s.need.includes('poslog'));
  process.stdout.write(`应用未运行，正在拉起测试实例${needPos ? '（含定位日志）' : ''}… `);
  runningAi = await launchForTest({ wantPosLog: needPos });
  console.log(runningAi ? '就绪 ✓' : '失败 ✗');
}

console.log(`环境：应用${runningAi ? '运行中 ✓' : '未运行 ✗'}   模型 ${model.model ?? '?'} ${model.ok ? '(免费 ✓)' : `(${model.reason.slice(0, 30)}…)`}`);
console.log(`模式：${withModel ? '含模型测试（会调用模型）' : '仅不烧积分的测试'}（加 --with-model 跑全部）\n`);

const results = [];
for (const s of SUITES) {
  // 前置条件检查
  const missing = [];
  for (const need of s.need) {
    if (need === 'app' && !runningAi) missing.push('应用未运行');
    if (need === 'poslog' && !runningAi) missing.push('应用未运行');
    if (need === 'model' && !withModel) missing.push('未加 --with-model');
    if (need === 'model' && !model.ok) missing.push('模型非免费');
  }
  if (missing.length) {
    console.log(`  跳过 ${s.name.padEnd(22)} ${missing.join('；')}`);
    results.push({ ...s, status: 'skipped' });
    continue;
  }

  process.stdout.write(`  运行 ${s.name.padEnd(22)} `);
  const { code, out } = await runSuite(s.name);
  const r = parseResult(out);

  if (code === 3) {
    console.log('跳过（前置条件不满足）');
    results.push({ ...s, status: 'skipped' });
  } else if (code === 2) {
    console.log('拒绝（成本守卫拦截）');
    results.push({ ...s, status: 'blocked' });
  } else if (r) {
    const ok = r.fail === 0;
    console.log(`${r.pass} 通过 / ${r.fail} 失败  ${ok ? '✓' : '✗'}`);
    results.push({ ...s, status: ok ? 'pass' : 'fail', ...r });
  } else {
    console.log(`异常退出 code=${code}`);
    results.push({ ...s, status: 'error', code });
  }
}

/* ---------- 汇总 ---------- */
const passed = results.filter((r) => r.status === 'pass');
const failed = results.filter((r) => r.status === 'fail' || r.status === 'error');
const skipped = results.filter((r) => r.status === 'skipped');
const blocked = results.filter((r) => r.status === 'blocked');

console.log('\n──────── 汇总 ────────');
const totalPass = passed.reduce((a, r) => a + (r.pass ?? 0), 0);
const totalFail = failed.reduce((a, r) => a + (r.fail ?? 0), 0);
console.log(`  通过 ${passed.length} 套（${totalPass} 项断言）`);
if (failed.length) console.log(`  失败 ${failed.length} 套（${totalFail} 项）: ${failed.map((f) => f.name).join(', ')}`);
if (skipped.length) console.log(`  跳过 ${skipped.length} 套: ${skipped.map((f) => f.name).join(', ')}`);
if (blocked.length) console.log(`  拦截 ${blocked.length} 套: ${blocked.map((f) => f.name).join(', ')}`);

if (skipped.length) {
  console.log('\n  跳过的怎么跑：');
  if (!runningAi) {
    console.log('    · 应用未运行 → 先启动：');
    console.log('        $env:XIAOHULU_DEBUG_POS="1"');
    console.log('        npx electron . --remote-debugging-port=9222 *>&1 |');
    console.log('          Tee-Object -FilePath "$env:TEMP\\xh-expand.log"');
  }
  if (!withModel) console.log('    · 模型相关 → 加 --with-model（有成本守卫把关）');
  if (!model.ok) console.log(`    · 模型未放行 → node scripts/setup-model.mjs`);
}

process.exit(failed.length > 0 ? 1 : 0);
