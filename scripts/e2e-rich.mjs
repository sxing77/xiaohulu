/**
 * 富渲染验收 —— 确认结构化数据真的被画成卡片。
 *
 * 前提：以 --remote-debugging-port=9222 启动 Electron
 *
 * ⚠ 会烧积分，启动前有成本守卫把关。
 */

import { assertFreeModel } from './_guard.mjs';

await assertFreeModel();

const PORT = Number(process.env.XIAOHULU_CDP_PORT || 9222);
const BASE = `http://127.0.0.1:${PORT}`;

async function waitForTarget(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await (await fetch(`${BASE}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* 未就绪 */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('等待 CDP 目标超时');
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('CDP 超时 ' + method)); } }, 90000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)));
    }
    return r.result?.value;
  }
}

const target = await waitForTarget();
console.log(`已连接: ${target.url}`);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res);
  ws.addEventListener('error', () => rej(new Error('WS 连接失败')));
});
const cdp = new CDP(ws);
await cdp.send('Runtime.enable');

// 展开面板
await cdp.eval(`(function(){
  var o = document.getElementById('orb');
  o.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, button:0}));
  window.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, button:0}));
  return true;
})()`);
console.log('面板已展开');

const CASES = [
  { q: '杭州未来一周天气怎么样', expectCard: 'weather', label: '天气卡片' },
  { q: '今天有什么新闻', expectCard: 'news', label: '新闻卡片' },
];

let pass = 0, fail = 0;

for (const c of CASES) {
  console.log(`\n──── 提问: ${c.q}`);
  const t0 = Date.now();
  await cdp.eval(`(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(c.q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);

  let done = null;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    done = await cdp.eval(`(function(){
      var ms = document.querySelectorAll('#transcript .msg.bot');
      if (!ms.length) return null;
      var l = ms[ms.length-1];
      if (l.querySelector('.typing')) return null;
      var card = l.querySelector('.card');
      return {
        text: l.textContent.slice(0, 160),
        hasCard: !!card,
        cardClass: card ? card.className : '',
        weatherDays: l.querySelectorAll('.w-day').length,
        newsItems: l.querySelectorAll('.n-item').length,
        evBlocks: l.querySelectorAll('.evidence').length,
        badges: l.querySelectorAll('.ev-grade').length
      };
    })()`);
    if (done) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const ms = Date.now() - t0;
  if (!done) {
    console.log(`  ✗ 超时未渲染 (${ms}ms)`);
    fail++;
    continue;
  }

  const cardOk = done.hasCard && done.cardClass.includes(c.expectCard);
  if (cardOk) pass++; else fail++;

  console.log(`  ${cardOk ? '✓' : '✗'} ${c.label}: ${done.hasCard ? done.cardClass : '无卡片'}  (${ms}ms)`);
  if (c.expectCard === 'weather') console.log(`      预报天数格: ${done.weatherDays}`);
  if (c.expectCard === 'news') console.log(`      新闻条目: ${done.newsItems}`);
  console.log(`      证据块: ${done.evBlocks}, 证据标签: ${done.badges}`);
  console.log(`      文字: ${done.text.split('\n')[0].slice(0, 80)}`);
}

console.log(`\n================ 富渲染验收: ${pass} 通过 / ${fail} 失败 ================`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
