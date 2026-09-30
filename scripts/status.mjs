/**
 * 小葫芦状态自查 —— 「它到底还在不在跑？」
 *
 * 起因：进程被误杀后，按快捷键没反应，但屏幕上没有任何线索
 * 说明它已经不在了，只能自己猜是不是坏了。
 * 这个脚本一眼告诉你状态，以及没反应时该按哪个键。
 *
 * 用法：node scripts/status.mjs
 */

import { execFileSync } from 'node:child_process';

function findMainPids() {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | " +
          "Where-Object { $_.CommandLine -like '*xiaohulu*' } | " +
          'ForEach-Object { $_.ProcessId }',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  } catch {
    return [];
  }
}

/** 面板窗口是否可见（按标题精确匹配，避免匹配到别的窗口） */
function panelVisible() {
  const ps = `
Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;
public class P{
 [DllImport("user32.dll")] public static extern bool EnumWindows(EP cb, IntPtr p);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 public delegate bool EP(IntPtr h, IntPtr p);
}
"@
$pids = @(Get-Process -Name electron -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$script:found = $false
$cb = [P+EP]{
  param($h,$p)
  $pp=0; [P]::GetWindowThreadProcessId($h,[ref]$pp)|Out-Null
  if($pids -contains $pp){
    $t=New-Object System.Text.StringBuilder 256
    [P]::GetWindowText($h,$t,256)|Out-Null
    if($t.ToString() -eq "小葫芦"){ if([P]::IsWindowVisible($h)){ $script:found = $true } }
  }
  return $true
}
[P]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null
Write-Output $script:found
`;
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    return out === 'True';
  } catch {
    return false;
  }
}

/** 开机自启是否开启 */
function autoLaunchOn() {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "$v = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue).'electron.app.Electron'; " +
          "if ($v) { 'yes' } else { 'no' }",
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
    return out === 'yes';
  } catch {
    return false;
  }
}

/**
 * 探测「大脑」—— 本机模型网关通不通。
 *
 * 小葫芦的模型走 WorkBuddy 的本地网关（127.0.0.1:7863）。
 * 那个服务**不是常驻的**，WorkBuddy 不开它就不在 ——
 * 而小葫芦会因此"不回答"，用户却看不到任何原因。
 */
async function brainStatus() {
  const { promises: fs } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  let cfg;
  try {
    cfg = JSON.parse(await fs.readFile(path.join(os.homedir(), '.xiaohulu', 'config.json'), 'utf8'));
  } catch {
    return { state: 'missing', detail: '读不到 ~/.xiaohulu/config.json' };
  }

  // 兼容 v1（单 llm）与 v2（多 providers）
  const p = cfg?.providers?.[0] ?? cfg?.llm;
  if (!p) return { state: 'missing', detail: '配置里没有模型' };

  const url = new URL(p.baseURL);
  const host = url.hostname;
  const port = Number(url.port || 80);

  // 先看端口通不通（快速失败，不必等模型超时）
  const net = await import('node:net');
  const portOpen = await new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => { try { sock.destroy(); } catch { /* */ } resolve(v); };
    sock.setTimeout(1500);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });

  if (!portOpen) {
    return {
      state: 'gateway_down',
      detail: `${host}:${port} 没有服务在监听`,
      model: p.model,
      provider: p.name,
    };
  }

  // 端口通 → 真的调一次，确认模型能用
  const t0 = Date.now();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (p.apiKey) headers.Authorization = `Bearer ${p.apiKey}`;
    const r = await fetch(`${p.baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: p.model,
        messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 200,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const ms = Date.now() - t0;
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      let code = '';
      try { code = JSON.parse(t)?.error?.code ?? ''; } catch { /* */ }
      return { state: 'model_error', detail: `HTTP ${r.status} ${code}`.trim(), model: p.model, ms };
    }
    const j = await r.json();
    const msg = j?.choices?.[0]?.message ?? {};
    const out = String(msg.content ?? msg.reasoning_content ?? '').trim();
    return out
      ? { state: 'ok', model: p.model, provider: p.name, ms }
      : { state: 'model_error', detail: 'HTTP 200 但空回复', model: p.model, ms };
  } catch (e) {
    return {
      state: 'model_error',
      detail: e.name === 'AbortError' ? '超时' : e.message,
      model: p.model,
    };
  }
}

const pids = findMainPids();
const running = pids.length > 0;
const visible = running ? panelVisible() : false;
const auto = autoLaunchOn();

console.log('════ 小葫芦状态 ════\n');

const brain = await brainStatus();

if (running) {
  console.log(`  进程    ✓ 运行中（PID 主进程 + 渲染进程，共 ${pids.length} 个）`);
  console.log(`  面板    ${visible ? '● 显示中' : '○ 已收起（正常，它平时就是这样）'}`);
  console.log(`  开机自启 ${auto ? '✓ 已开启' : '✗ 未开启（重启电脑后要手动启动）'}`);

  // 大脑状态单独一块 —— 它是"答不上话"的常见根因
  if (brain.state === 'ok') {
    console.log(`  模型    ✓ 可用（${brain.model}，${brain.ms}ms）`);
  } else if (brain.state === 'gateway_down') {
    console.log(`  模型    ✗ 网关没起（${brain.detail}）`);
  } else {
    console.log(`  模型    ✗ ${brain.detail}`);
  }

  console.log('');
  console.log('  唤起方式：');
  console.log('    双击 Ctrl    ← 主热键');
  console.log('    Alt+Space   ← 备用（Electron 原生注册）');
  console.log('    托盘图标     ← 点一下，悬停可看热键是否可用');

  if (brain.state === 'gateway_down') {
    console.log('');
    console.log('  ⚠ 模型不可用 = 它能搜文件/查天气，但听不懂你的自然语言。');
    console.log('');
    console.log('  小葫芦用 WorkBuddy 的本地网关当大脑（不是常驻服务）：');
    console.log('    1. 启动 WorkBuddy，等它跑起来');
    console.log('    2. 再跑一次本脚本确认');
  } else if (brain.state !== 'ok') {
    console.log('');
    console.log('  ⚠ 模型异常。可以试试：');
    console.log('    node scripts/setup-model.mjs   # 重新配一个模型');
  }
} else {
  console.log('  进程    ✗ 没在运行');
  console.log('');
  console.log('  这就是快捷键没反应的原因 —— 它根本没启动。');
  console.log('');
  console.log('  启动：');
  console.log('    node scripts/start.mjs');
  console.log('');
  console.log(`  开机自启 ${auto ? '已开启' : '未开启'} —— 想让它跟着系统起来，`);
  console.log('  启动后右键托盘图标 → 勾选「开机自动启动」。');
}

console.log('');
