/**
 * 用 CDP 直接截面板（精准，不用猜屏幕坐标）。
 * 顺便把小葫芦图标区域单独裁出来放大，便于检查造型。
 */

const PORT = 9222;
const { promises: fs } = await import('node:fs');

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
    setTimeout(() => {
      if (pending.has(i)) { pending.delete(i); rej(new Error('超时 ' + method)); }
    }, 60000);
  });

await send('Runtime.enable');
await send('Page.enable');

// 整个面板截图
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
await fs.writeFile('.probe/panel-cdp.png', Buffer.from(shot.data, 'base64'));
console.log('✓ .probe/panel-cdp.png');

// 小葫芦所在的 .brand 区域，单独截高清版
const box = await send('Runtime.evaluate', {
  expression: `(function(){
    var o = document.getElementById('orb');
    if(!o) return null;
    var r = o.getBoundingClientRect();
    return { x:r.x, y:r.y, w:r.width, h:r.height };
  })()`,
  returnByValue: true,
});
console.log('小葫芦位置:', JSON.stringify(box.result?.value));

const v = box.result?.value;
if (v) {
  const pad = 6;
  const clip = {
    x: Math.max(0, v.x - pad),
    y: Math.max(0, v.y - pad),
    width: v.w + pad * 2,
    height: v.h + pad * 2,
    scale: 4,
  };
  const orbShot = await send('Page.captureScreenshot', { format: 'png', clip });
  await fs.writeFile('.probe/orb-cdp.png', Buffer.from(orbShot.data, 'base64'));
  console.log('✓ .probe/orb-cdp.png (放大约 4 倍)');
}

ws.close();
process.exit(0);
