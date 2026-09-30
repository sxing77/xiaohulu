/**
 * 详报端到端验收 —— 确认「提问 → 生成 HTML → 自动打开默认浏览器」整条链路。
 *
 * 验证方式：
 *   1. 记录提问前详报目录里的文件数
 *   2. 通过 CDP 提交问题，走完整链路（模型 → 能力 → host.openHtml）
 *   3. 检查详报目录是否新增了 HTML 文件
 *   4. 读取文件确认内容完整
 *
 * ⚠ 本脚本会真实调用模型（烧积分），启动前有成本守卫把关。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { assertFreeModel } from './_guard.mjs';

await assertFreeModel();

const PORT = 9222;
const REPORT_DIR = path.join(os.tmpdir(), 'xiaohulu-reports');

async function waitForTarget(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* 等 */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('CDP 超时');
}

async function listReports() {
  try {
    return (await fs.readdir(REPORT_DIR)).filter((f) => f.endsWith('.html'));
  } catch {
    return [];
  }
}

const target = await waitForTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res);
  ws.addEventListener('error', () => rej(new Error('WS 失败')));
});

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

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => {
      if (pending.has(i)) { pending.delete(i); rej(new Error('超时 ' + method)); }
    }, 150000);
  });
}

async function evalInPage(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
}

await send('Runtime.enable');

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

const CASES = ['杭州未来三天天气', '今天有什么新闻'];

for (const q of CASES) {
  console.log(`\n════ "${q}" ════`);
  const before = await listReports();

  const t0 = Date.now();
  await evalInPage(`(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);

  let done = null;
  const deadline = Date.now() + 140000;
  while (Date.now() < deadline) {
    done = await evalInPage(`(function(){
      var ms = document.querySelectorAll('#transcript .msg.bot');
      if (!ms.length) return null;
      var l = ms[ms.length-1];
      if (l.querySelector('.typing')) return null;
      return { text: l.textContent.slice(0, 400) };
    })()`);
    if (done) break;
    await new Promise((r) => setTimeout(r, 600));
  }

  const secs = Math.round((Date.now() - t0) / 1000);
  const after = await listReports();
  const added = after.filter((f) => !before.includes(f));

  check(`回答完成 (${secs}s)`, !!done);
  check('生成了详报文件', added.length > 0, added.join(', ') || '无');

  if (added.length > 0) {
    const file = path.join(REPORT_DIR, added[0]);
    const content = await fs.readFile(file, 'utf8');
    const st = await fs.stat(file);
    check('HTML 内容完整', content.startsWith('<!doctype html>') && content.includes('</html>'),
      `${Math.round(st.size / 1024)}KB`);
    check('离线自包含（无 CDN）', !/https?:\/\/[^"']*\.(js|css)/i.test(content));

    // 提取标题
    const titleM = content.match(/<title>([^<]+)<\/title>/);
    console.log(`      标题: ${titleM ? titleM[1] : '(无)'}`);
    console.log(`      路径: ${file}`);
  }

  if (done) {
    const tail = done.text.split('\n').filter((l) => l.includes('浏览器') || l.includes('📊'));
    if (tail.length) console.log(`      提示: ${tail[0].slice(0, 80)}`);
  }
}

console.log(`\n================ ${pass} 通过 / ${fail} 失败 ================`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
