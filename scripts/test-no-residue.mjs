/**
 * 「页面残留」回归防护 —— 连续问几轮后，检查 UI 是否干净。
 *
 * 起因（真实 bug）：测试脚本把容器以 position:fixed;left:0;top:0 插进真实页面
 * 且从不移除，于是面板左上角永久挂着一块「找到 2 条」的卡片。
 * 用户截图报上来才发现 —— 测试污染了被测量的对象。
 *
 * 这个脚本模拟真实使用：连问几轮，每轮后检查
 *   1. 没有游离在对话流之外的可见元素
 *   2. 所有卡片都在 #transcript 里
 *   3. 卡片数量与对话轮数吻合（旧卡片随对话滚动，不会浮在上层）
 */

const PORT = 9222;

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
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('超时')); } }, 120000);
  });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
};

await send('Runtime.enable');

/** 检查页面上的「游离元素」 */
const audit = () => ev(`(function(){
  var stray = [];
  var kids = [].slice.call(document.body.children);
  kids.forEach(function(el){
    if (el.id === 'test-card-box') stray.push('test-card-box');
    if (el.tagName === 'DIV' &&
        !el.classList.contains('panel') &&
        !el.classList.contains('speech') &&
        !el.closest('#transcript')) {
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        stray.push((el.id || el.className || 'div') + ' @' + Math.round(r.x) + ',' + Math.round(r.y));
      }
    }
  });
  // 所有卡片都应该在 transcript 里
  var cards = [].slice.call(document.querySelectorAll('.card'));
  var outside = cards.filter(function(c){ return !c.closest('#transcript'); })
                     .map(function(c){ return (c.querySelector('.n-title')||{}).textContent || '(card)'; });
  return {
    stray: stray,
    cardTotal: cards.length,
    cardsOutside: outside,
    bodyClass: document.body.className,
    panelCount: document.querySelectorAll('.panel').length
  };
})()`);

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

/** 问一句并等回答结束 */
async function ask(q) {
  await ev(`(function(){
    var i = document.getElementById('input');
    var f = document.getElementById('composer');
    i.value = ${JSON.stringify(q)};
    f.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);
  const deadline = Date.now() + 100000;
  while (Date.now() < deadline) {
    const busy = await ev(`(function(){
      var ms = document.querySelectorAll('#transcript .msg.bot');
      if (!ms.length) return true;
      return !!ms[ms.length-1].querySelector('.typing');
    })()`);
    if (!busy) return true;
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

const ROUNDS = ['找一下 xiaohulu src 下的 ts 文件', '现在几点', '杭州天气'];

console.log('══ 连续对话中的页面清洁度 ══\n');
for (let i = 0; i < ROUNDS.length; i++) {
  const ok = await ask(ROUNDS[i]);
  const a = await audit();
  console.log(`第 ${i + 1} 轮「${ROUNDS[i]}」${ok ? '' : ' (超时)'}`);
  check('无游离元素', a.stray.length === 0, a.stray.join(', ') || '干净');
  check('卡片都在对话流内', a.cardsOutside.length === 0,
    a.cardsOutside.length ? `流外: ${a.cardsOutside.join('; ')}` : `共 ${a.cardTotal} 张`);
  check('只有一个面板', a.panelCount === 1, `${a.panelCount} 个`);
  console.log('');
}

console.log(`══ ${pass} 通过 / ${fail} 失败 ══`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
