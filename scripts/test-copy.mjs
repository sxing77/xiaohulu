/**
 * 复制能力与卡片渲染的验收。
 *
 * 验三点（对应两个真实缺陷）：
 *   1. 正文可选中复制（原来全局 user-select:none）
 *   2. 本地文件卡片有文字（原来只有序号 —— 字段名不匹配）
 *   3. 路径可复制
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
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('超时')); } }, 60000);
  });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '页面异常');
  return r.result?.value;
};

await send('Runtime.enable');

let pass = 0, fail = 0;
const check = (n, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

console.log('══ [1] 复制能力 ══');
const sel = await ev(`(function(){
  var body = getComputedStyle(document.body);
  var panel = document.querySelector('.panel');
  var head = document.querySelector('.panel-head');
  return {
    bodySelect: body.userSelect || body.webkitUserSelect,
    headSelect: head ? (getComputedStyle(head).userSelect || getComputedStyle(head).webkitUserSelect) : null,
    panelExists: !!panel
  };
})()`);
check('正文可选中', sel.bodySelect === 'text', `user-select: ${sel.bodySelect}`);
check('拖拽区仍禁选（避免拖动时选中文字）', sel.headSelect === 'none', `head: ${sel.headSelect}`);

console.log('\n══ [2] 本地文件卡片有文字 ══');
// 直接调富渲染，喂本地文件的真实数据结构。
// 路径用当前项目根 —— 保证在任何机器上 clone 后跑都合理。
const sampleDir = [process.cwd(), 'src', 'kernel'].join('\\');
const samplePath = (n) => [sampleDir, n].join('\\');
const rendered = await ev(`(function(){
  if (!window.XiaohuluRich) return { err: 'no rich module' };
  var data = {
    hits: [
      { name: 'local-search.ts', path: ${JSON.stringify(samplePath('local-search.ts'))}, dir: ${JSON.stringify(sampleDir)}, size: 9216, modified: '2026-09-29 09:48' },
      { name: 'agent.ts', path: ${JSON.stringify(samplePath('agent.ts'))}, dir: ${JSON.stringify(sampleDir)}, size: 16811, modified: '2026-09-29 09:23' }
    ],
    total: 2,
    query: 'local-search'
  };
  // ⚠ 容器必须「测完立刻移除」。
  //
  // 踩过的坑：第一版把测试容器以 position:fixed;left:0;top:0 插进真实页面
  // 而且**从不移除** —— 于是面板左上角永久挂着一块「找到 2 条」的卡片，
  // 看起来像应用的 bug（用户就是这么发现的）。
  // 测试污染了被测量的对象，比测不出来还糟。
  var box = document.createElement('div');
  box.id = 'test-card-box';
  // 离屏渲染：可以量尺寸，但不出现在用户眼前
  box.style.cssText = 'position:fixed;left:-99999px;top:0;width:490px;background:#fff;';
  document.body.appendChild(box);
  try {
    var node = window.XiaohuluRich.render('localfile', data);
    if (!node) return { err: 'render 返回 null' };
    box.appendChild(node);
    var heads = [].slice.call(box.querySelectorAll('.n-head')).map(function(e){ return e.textContent; });
    var dirs = [].slice.call(box.querySelectorAll('.n-dir')).map(function(e){ return e.textContent; });
    var metas = [].slice.call(box.querySelectorAll('.n-meta')).map(function(e){ return e.textContent; });
    var title = (box.querySelector('.n-title')||{}).textContent || '';
    // 复制能力要在元素还挂着的时候测
    var d = box.querySelector('.n-dir');
    var selectable = d ? (getComputedStyle(d).userSelect || getComputedStyle(d).webkitUserSelect) : null;
    var picked = '';
    if (d) {
      var rg = document.createRange();
      rg.selectNodeContents(d);
      var sel = window.getSelection();
      sel.removeAllRanges(); sel.addRange(rg);
      picked = sel.toString();
      sel.removeAllRanges();
    }
    return { heads: heads, dirs: dirs, metas: metas, title: title, selectable: selectable, picked: picked };
  } finally {
    // 无论成功失败都必须清掉，绝不留痕
    box.remove();
  }
})()`);

if (rendered.err) {
  check('渲染卡片', false, rendered.err);
} else {
  check('标题不为空', rendered.heads.length > 0 && rendered.heads[0].length > 0, JSON.stringify(rendered.heads));
  check('显示所在目录', rendered.dirs.length > 0, rendered.dirs[0] ?? '');
  check('显示大小/时间', rendered.metas.length > 0, rendered.metas[0] ?? '');
  console.log(`      卡片标题: ${rendered.title}`);
}

console.log('\n══ [3] 路径可复制 ══');
check('路径可被选中', rendered.selectable === 'text', rendered.selectable ?? '');
check('选中得到真实路径',
  String(rendered.picked ?? '').includes('local-search') || String(rendered.picked ?? '').includes('kernel'),
  rendered.picked ?? '');

console.log('\n══ [4] 测试不留残留（回归防护） ══');
// 这一条是被真实 bug 逼出来的：曾经的测试容器以 fixed 定位挂在页面左上角
// 且从不移除，看起来像应用的缺陷。测试不该污染被测量的对象。
const residue = await ev(`(function(){
  var bad = [];
  var kids = [].slice.call(document.body.children);
  kids.forEach(function(el){
    if (el.id === 'test-card-box') bad.push('test-card-box');
    // 其它游离在面板与对话流之外的可见元素也算残留
    if (el.tagName === 'DIV' &&
        !el.classList.contains('panel') &&
        !el.classList.contains('speech') &&
        !el.closest('#transcript') &&
        el.getBoundingClientRect().width > 0) {
      bad.push((el.id || el.className || 'div') + ' @' + Math.round(el.getBoundingClientRect().x));
    }
  });
  return bad;
})()`);
check('页面无测试残留元素', residue.length === 0, residue.length ? residue.join(', ') : '干净');

console.log(`\n══ ${pass} 通过 / ${fail} 失败 ══`);
ws.close();
process.exit(fail > 0 ? 1 : 0);
