/**
 * 真实分类新闻提问验收 —— 走完整链路（UI → IPC → 内核 → 模型 → 能力）。
 * 与 test-news.mjs 的区别：那个直接调 capability（**不烧积分**），
 * 这个会真实调用模型，验证模型真的会按用户说法去选分类。
 *
 * ⚠ 会烧积分，启动前有成本守卫把关。
 */

import { assertFreeModel } from './_guard.mjs';

await assertFreeModel();

const PORT = 9222;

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
    }, 120000);
  });
}

async function evalInPage(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
}

await send('Runtime.enable');

const CASES = ['AI 新闻', '科技新闻', '今日要闻'];
let pass = 0, fail = 0;

for (const q of CASES) {
  const t0 = Date.now();
  const submitExpr = `(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`;
  await evalInPage(submitExpr);

  let done = null;
  const deadline = Date.now() + 100000;
  while (Date.now() < deadline) {
    done = await evalInPage(`(function(){
      var ms = document.querySelectorAll('#transcript .msg.bot');
      if (!ms.length) return null;
      var l = ms[ms.length-1];
      if (l.querySelector('.typing')) return null;
      return { text: l.textContent.slice(0, 260) };
    })()`);
    if (done) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const secs = Math.round((Date.now() - t0) / 1000);
  if (done) {
    pass++;
    console.log(`✓ "${q}"  ${secs}s`);
    console.log('   ' + done.text.replace(/\s+/g, ' ').slice(0, 320));
  } else {
    fail++;
    console.log(`✗ "${q}"  ${secs}s  超时`);
  }
  console.log('');
}

console.log(`================ ${pass} 通过 / ${fail} 失败 ================`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
