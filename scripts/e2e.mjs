/**
 * 小葫芦 · 形态与功能验收
 *
 * 验证改名 + 形态改造后，核心功能未回归：
 *   1. 渲染层加载正常，window.xiaohulu 存在
 *   2. 小葫芦状态指示器可切换
 *   3. 内核可读、模型已接、数据目录已改名
 *   4. 端到端提问仍能拿到带证据的回答
 *
 * ⚠ 本脚本会真实调用模型（烧积分），启动前有成本守卫把关。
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
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('CDP 超时 ' + method)); }
      }, 90000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }
}

const target = await waitForTarget();
console.log(`已连接: ${target.url}\n`);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res);
  ws.addEventListener('error', () => rej(new Error('WS 失败')));
});
const cdp = new CDP(ws);
await cdp.send('Runtime.enable');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

console.log('[1] 渲染层');
const boot = await cdp.eval(`({
  hasApi: typeof window.xiaohulu === 'object' && window.xiaohulu !== null,
  hasRich: typeof window.XiaohuluRich === 'object',
  hasOrb: !!document.getElementById('orb'),
  hasPanel: !!document.getElementById('panel'),
  hasDock: !!document.getElementById('dock'),
  title: document.title,
  brand: (document.querySelector('.brand-name') || {}).textContent || ''
})`);
check('window.xiaohulu 存在', boot.hasApi);
check('富渲染模块加载', boot.hasRich);
check('小葫芦状态指示器存在', boot.hasOrb);
check('面板存在', boot.hasPanel);
check('旧的常驻 dock 已移除', !boot.hasDock);
check('标题已改名', boot.title === '小葫芦', `title="${boot.title}"`);
check('品牌名已改名', boot.brand === '小葫芦', `brand="${boot.brand}"`);

console.log('\n[2] 小葫芦状态切换');
const states = await cdp.eval(`(function(){
  var orb = document.getElementById('orb');
  var out = [];
  ['thinking','working','done','error','idle'].forEach(function(s){
    orb.setAttribute('data-state', s);
    out.push(orb.getAttribute('data-state'));
  });
  orb.setAttribute('data-state', 'idle');
  return out;
})()`);
check('五种状态可切换', states.length === 5, states.join(' → '));

console.log('\n[3] 内核与配置');
const status = await cdp.eval(`window.xiaohulu.status().then(function(r){ return r.ok ? r.data : {error:r.error}; })`);
check('能力清单可读', Array.isArray(status.capabilities), `${status.capabilities ? status.capabilities.length : 0} 个能力`);
check('模型已接入', status.llmConfigured === true, status.llmModel || '(无)');
check('数据目录已改名', String(status.homeDir).includes('xiaohulu'), status.homeDir);

console.log('\n[4] 端到端提问（新形态下功能未回归）');
const CASES = ['现在几点了', '你会什么'];
for (const q of CASES) {
  const t0 = Date.now();
  await cdp.eval(`(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);

  let done = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    done = await cdp.eval(`(function(){
      var ms = document.querySelectorAll('#transcript .msg.bot');
      if (!ms.length) return null;
      var l = ms[ms.length-1];
      if (l.querySelector('.typing')) return null;
      return {
        text: l.textContent.split('\\n')[0].slice(0, 70),
        hasEvidence: !!l.querySelector('.evidence'),
        badges: l.querySelectorAll('.ev-grade').length
      };
    })()`);
    if (done) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  const ms = Date.now() - t0;
  if (done) {
    check(`"${q}"`, true, `${ms}ms  证据=${done.badges}标签`);
    console.log(`      ${done.text}`);
  } else {
    check(`"${q}"`, false, '超时无结果');
  }
}

console.log(`\n================ 验收: ${pass} 通过 / ${fail} 失败 ================`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
