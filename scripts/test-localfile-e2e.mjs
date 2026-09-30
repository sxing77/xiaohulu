/**
 * 本地文件搜索的端到端验收 —— 验证模型真的会调用它。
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
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => {
      if (pending.has(i)) { pending.delete(i); rej(new Error('超时 ' + method)); }
    }, 150000);
  });

const evalInPage = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
};

await send('Runtime.enable');

const CASES = [
  { q: '帮我找一下 xiaohulu 项目里的 local-search 文件在哪' },
  { q: `${process.cwd()}\\src 下有哪些 ts 文件` },
];

let pass = 0, fail = 0;
for (const c of CASES) {
  const t0 = Date.now();
  await evalInPage(`(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(c.q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);

  let done = null;
  const deadline = Date.now() + 120000;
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
  if (done) {
    pass++;
    console.log(`✓ "${c.q}"  ${secs}s`);
    console.log('   ' + done.text.replace(/\s+/g, ' ').slice(0, 300));
  } else {
    fail++;
    console.log(`✗ "${c.q}"  ${secs}s 超时`);
  }
  console.log('');
}

console.log(`══ ${pass} 通过 / ${fail} 失败 ══`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
