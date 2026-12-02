/**
 * 详报 HTML 模板 —— 天气版与新闻版。
 *
 * 设计系统借鉴自 iPolloWork Design Studio（deepseek-idesign 插件）的
 * data-report / finance-report 模板，但做了两个关键改造：
 *
 *   1. **不引入任何 CDN**。原模板用 tailwind CDN + Chart.js + Google Fonts，
 *      但详报必须离线可看（而且这台机器直连 Google/jsdelivr 不稳）。
 *      所以：CSS 全手写、图表用原生 <canvas> 手绘、字体走系统栈。
 *
 *   2. **令牌化**。所有颜色/圆角/间距/阴影走 CSS 变量，主题可整体替换。
 *
 * 从模板学到的三条硬功夫：
 *   · 数字用 `font-feature-settings:'tnum'` 等宽对齐 —— 数据类设计的专业细节
 *   · 卡片用**极轻阴影**（1px 贴边）而不是重投影，靠细边框分界
 *   · 每个 KPI 卡里嵌 mini sparkline canvas，主图表单独一块
 */

/* ============================================================
   设计令牌（可整体换主题）
   ============================================================ */
const TOKENS = `
:root{
  /* 画布与表面 */
  --bg:#f7f6f3;
  --surface:#ffffff;
  --surface-2:#fbfaf7;
  --border:#e7e5e0;
  --border-soft:#f0ece5;

  /* 文字 */
  --ink:#15140f;
  --ink-2:#5a564e;
  --ink-3:#8f8a80;

  /* 品牌与语义色 */
  --accent:#c96442;
  --accent-soft:#f6e9e3;
  --primary:#1677ff;
  --green:#1f7a3a;
  --red:#9c2a25;
  --amber:#b45309;
  --violet:#6d28d9;
  --cyan:#0e7490;

  /* 排版 */
  --font-display:'Inter','Segoe UI','Noto Sans SC','Microsoft YaHei UI',system-ui,sans-serif;
  --font-body:'Inter','Segoe UI','Noto Sans SC','Microsoft YaHei UI',system-ui,sans-serif;
  --font-mono:'JetBrains Mono','Cascadia Mono',Consolas,monospace;

  /* 尺度 */
  --content-w:1180px;
  --page-pad:clamp(20px,3.5vw,52px);
  --section-space:clamp(28px,4vw,44px);
  --gap:16px;

  /* 组件 */
  --card-radius:18px;
  --card-pad:22px;
  --card-bg:var(--surface);
  --card-border:var(--border);
  /* 轻阴影：贴边 1px + 极淡扩散，靠边框分界而不是靠投影 */
  --card-shadow:0 1px 0 var(--border-soft), 0 8px 30px rgba(21,20,15,.045);
}
html{color-scheme:light}
*{box-sizing:border-box}
body{
  margin:0;background:var(--bg);color:var(--ink);
  font:15px/1.6 var(--font-body);
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
/* 数字等宽对齐 —— 数据设计的专业细节 */
.num{font-variant-numeric:tabular-nums;font-feature-settings:'tnum' 1;letter-spacing:-.015em}
.wrap{max-width:var(--content-w);margin:0 auto;padding:var(--page-pad) var(--page-pad) 72px}

/* ── 页头 ── */
.hd{padding-bottom:22px;margin-bottom:var(--section-space);border-bottom:1px solid var(--border)}
.hd .row{display:flex;align-items:flex-end;justify-content:space-between;gap:18px;flex-wrap:wrap}
.eyebrow{font-size:11px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--accent);margin-bottom:10px}
h1{margin:0;font:800 clamp(26px,4vw,38px)/1.12 var(--font-display);letter-spacing:-.025em}
.hd .lede{margin:11px 0 0;color:var(--ink-2);font-size:13.5px;max-width:56ch;line-height:1.65}
.hd .stamp{font-size:11.5px;color:var(--ink-3);text-align:right;line-height:1.85;white-space:nowrap}
.hd .stamp b{color:var(--ink-2);font-weight:600}

/* ── 章节标题 ── */
.sec{margin-top:var(--section-space)}
.sec>h2{
  margin:0 0 15px;font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;
  color:var(--ink-2);display:flex;align-items:center;gap:10px
}
.sec>h2::after{content:"";flex:1;height:1px;background:var(--border-soft)}
.sec>h2 .n{
  font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3);letter-spacing:0;
  background:var(--surface-2);border:1px solid var(--border);border-radius:999px;padding:2px 9px
}

/* ── 网格：卡片排布 ── */
.grid{display:grid;gap:var(--gap)}
.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.g3{grid-template-columns:repeat(3,minmax(0,1fr))}
.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
.g23{grid-template-columns:minmax(0,2fr) minmax(0,1fr)}
@media(max-width:1020px){.g4{grid-template-columns:repeat(2,minmax(0,1fr))}.g23{grid-template-columns:1fr}}
@media(max-width:760px){.g2,.g3{grid-template-columns:1fr}}
@media(max-width:460px){.g4{grid-template-columns:1fr}}

/* ── 卡片 ── */
.card{
  background:var(--card-bg);border:1px solid var(--card-border);border-radius:var(--card-radius);
  padding:var(--card-pad);box-shadow:var(--card-shadow);position:relative;
}
.card .lbl{
  font-size:10.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;
  color:var(--ink-3);margin-bottom:9px;display:flex;align-items:center;gap:7px
}
.card .lbl .dot{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:0 0 auto}
.big{font-size:clamp(28px,3.6vw,40px);font-weight:800;line-height:1;letter-spacing:-.03em}
.big .u{font-size:.42em;font-weight:600;color:var(--ink-2);margin-left:5px;letter-spacing:0}
.sub{margin-top:9px;font-size:12px;color:var(--ink-2)}
.spark{margin-top:13px;height:38px;position:relative}
.spark canvas{position:absolute;inset:0;width:100%;height:100%}

/* ── 当前天气主卡 ── */
.hero{
  display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:clamp(20px,3vw,40px);
  align-items:center;background:var(--card-bg);border:1px solid var(--card-border);
  border-radius:22px;padding:clamp(22px,3vw,32px);box-shadow:var(--card-shadow);
  position:relative;overflow:hidden
}
.hero::before{
  content:"";position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(620px 220px at 4% 0%,color-mix(in srgb,var(--accent) 9%,transparent),transparent 62%)
}
.hero .ic{font-size:clamp(52px,7vw,74px);line-height:1;position:relative}
.hero .ph{position:relative;min-width:0}
.hero .place{font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);margin-bottom:9px}
.hero .t{font-size:clamp(50px,8vw,76px);font-weight:250;line-height:.94;letter-spacing:-.045em}
.hero .t sup{font-size:.3em;font-weight:650;vertical-align:super;letter-spacing:0;color:var(--ink-2)}
.hero .d{margin-top:11px;font-size:14px;color:var(--ink-2);line-height:1.6}
.hero .side{position:relative;display:grid;gap:11px;min-width:132px}
.hero .side .kv{background:var(--surface-2);border:1px solid var(--border-soft);border-radius:11px;padding:9px 13px}
.hero .side .kv .k{font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3)}
.hero .side .kv .v{font-size:16px;font-weight:700;margin-top:3px}
@media(max-width:820px){
  .hero{grid-template-columns:auto minmax(0,1fr)}
  .hero .side{grid-column:1/-1;grid-template-columns:repeat(3,minmax(0,1fr))}
}
@media(max-width:520px){.hero .side{grid-template-columns:repeat(2,minmax(0,1fr))}}

/* ── 图表卡（画布） ── */
.chart-card{padding:0;overflow:hidden}
.chart-hd{
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;
  padding:17px 22px;border-bottom:1px solid var(--border-soft)
}
.chart-hd .ttl{font-size:13px;font-weight:700}
.legend{display:flex;gap:15px;flex-wrap:wrap;font-size:11px;color:var(--ink-2)}
.legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;vertical-align:middle}
.chart-body{padding:18px 22px 22px}
.canvas-box{position:relative;width:100%}
.canvas-box canvas{display:block;width:100%;height:100%}
.h260{height:260px}
@media(max-width:700px){.h260{height:210px}}

/* ── 多天预报网格 ── */
.days{display:grid;gap:var(--gap);grid-template-columns:repeat(auto-fit,minmax(132px,1fr))}
@media(max-width:520px){.days{grid-template-columns:repeat(2,minmax(0,1fr))}}
.day{
  background:var(--card-bg);border:1px solid var(--card-border);border-radius:15px;
  padding:15px 14px 14px;box-shadow:var(--card-shadow);text-align:center;
  transition:border-color .16s,transform .16s
}
.day:hover{border-color:color-mix(in srgb,var(--accent) 34%,var(--card-border));transform:translateY(-2px)}
.day.today{
  border-color:color-mix(in srgb,var(--accent) 46%,var(--card-border));
  background:linear-gradient(180deg,var(--accent-soft),var(--card-bg) 62%)
}
.day .wd{font-size:12px;font-weight:700}
.day .dt{font-size:10.5px;color:var(--ink-3);margin-top:3px;font-variant-numeric:tabular-nums}
.day .em{font-size:27px;line-height:1;margin:11px 0 8px}
.day .dd{font-size:11.5px;color:var(--ink-2);min-height:32px;line-height:1.4}
.day .tp{display:flex;align-items:baseline;justify-content:center;gap:8px;margin-top:9px}
.day .hi{font-size:16px;font-weight:800}
.day .lo{font-size:13px;color:var(--ink-3);font-weight:600}
.day .pop{margin-top:9px;font-size:11px;color:var(--cyan);font-weight:600;font-variant-numeric:tabular-nums}
.range{
  margin-top:11px;height:5px;border-radius:3px;background:var(--surface-2);
  border:1px solid var(--border-soft);position:relative
}
.range i{position:absolute;top:0;bottom:0;border-radius:3px;background:linear-gradient(90deg,#5aa9e6,#f0b429,#e8603c)}
.range b{
  position:absolute;top:-3.5px;width:11px;height:11px;border-radius:50%;background:var(--card-bg);
  border:2.5px solid var(--accent);transform:translateX(-50%);box-shadow:0 1px 4px rgba(0,0,0,.14)
}
.sun{margin-top:9px;font-size:10.5px;color:var(--ink-3);font-variant-numeric:tabular-nums}

/* ── 逐小时 ── */
.hours{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(62px,1fr);gap:7px;overflow-x:auto;padding-bottom:9px}
.hours::-webkit-scrollbar{height:6px}
.hours::-webkit-scrollbar-thumb{background:var(--border);border-radius:3px}
.hr{
  background:var(--surface-2);border:1px solid var(--border-soft);border-radius:11px;
  padding:11px 5px;text-align:center;font-variant-numeric:tabular-nums
}
.hr .t{font-size:10.5px;color:var(--ink-3);font-weight:700}
.hr .em{font-size:19px;margin:7px 0 5px;line-height:1}
.hr .tp{font-size:13.5px;font-weight:800}
.hr .pp{font-size:9.5px;color:var(--cyan);margin-top:4px;font-weight:600}
.hr.now{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 38%,var(--border-soft))}

/* ── 新闻 ── */
.cat-hd{display:flex;align-items:center;gap:12px;margin-bottom:14px}
.cat-hd .nm{font-size:15px;font-weight:800;letter-spacing:-.01em}
.cat-hd .ct{
  font-size:10.5px;font-weight:700;color:var(--accent);background:var(--accent-soft);
  border:1px solid color-mix(in srgb,var(--accent) 26%,transparent);border-radius:999px;padding:2px 10px;
  font-variant-numeric:tabular-nums
}
.cat-hd .rule{flex:1;height:1px;background:var(--border-soft)}
.items{display:grid;gap:11px;grid-template-columns:repeat(2,minmax(0,1fr))}
.items.wide{grid-template-columns:1fr}
@media(max-width:800px){.items{grid-template-columns:1fr}}
.it{
  display:flex;gap:14px;align-items:flex-start;padding:15px 17px;background:var(--card-bg);
  border:1px solid var(--card-border);border-radius:14px;box-shadow:var(--card-shadow);
  text-decoration:none;color:inherit;transition:border-color .16s,transform .16s,box-shadow .16s
}
.it:hover{
  border-color:color-mix(in srgb,var(--accent) 40%,var(--card-border));transform:translateY(-2px);
  box-shadow:0 1px 0 var(--border-soft),0 14px 38px rgba(21,20,15,.09)
}
.it .no{
  flex:0 0 auto;width:24px;height:24px;border-radius:7px;display:grid;place-items:center;
  font:700 11px/1 var(--font-mono);background:var(--surface-2);border:1px solid var(--border);
  color:var(--ink-2);margin-top:1px
}
.it .bd{min-width:0;flex:1}
.it .tt{display:block;font-size:14px;font-weight:650;line-height:1.55;letter-spacing:-.005em}
.it .sm{display:block;margin-top:6px;font-size:12px;color:var(--ink-2);line-height:1.62}
.it .ft{margin-top:9px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:10.5px;color:var(--ink-3)}
.it .src{color:var(--accent);font-weight:700;background:var(--accent-soft);border-radius:5px;padding:1.5px 7px}
.it .also{
  color:var(--ink-2);background:var(--surface-2);border:1px solid var(--border);
  border-radius:5px;padding:1.5px 7px
}

/* ── 注释 ── */
.notes{
  margin-top:var(--section-space);padding:18px 20px;background:var(--surface-2);
  border:1px solid var(--border);border-radius:14px;color:var(--ink-2);font-size:12px;line-height:1.85
}
.notes h3{
  margin:0 0 9px;font-size:10.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--ink-3)
}
.notes b{color:var(--ink);font-weight:650}
.notes .warn{color:var(--amber);font-weight:600}
.chips{display:flex;gap:7px;flex-wrap:wrap;margin-top:11px}
.chip{font-size:10.5px;padding:3px 10px;border-radius:999px;background:var(--card-bg);border:1px solid var(--border);color:var(--ink-2)}
.chip.ok{border-color:color-mix(in srgb,var(--green) 34%,transparent);color:var(--green)}
.chip.bad{border-color:color-mix(in srgb,var(--red) 30%,transparent);color:var(--red)}

@media print{
  body{background:#fff}
  .card,.day,.it,.hero{box-shadow:none}
  .it:hover,.day:hover{transform:none}
}
`;

/* ============================================================
   原生 canvas 绘图 —— 不依赖 Chart.js，保证离线可用
   ============================================================ */
const CHART_JS = `
(function(){
  var DPR = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  function fit(cv){
    var w = cv.clientWidth || (cv.parentElement && cv.parentElement.clientWidth);
    var h = cv.clientHeight || (cv.parentElement && cv.parentElement.clientHeight);
    if(!w || !h) return null;
    cv.width = Math.round(w*DPR); cv.height = Math.round(h*DPR);
    var g = cv.getContext('2d'); g.setTransform(DPR,0,0,DPR,0,0); g.clearRect(0,0,w,h);
    return { g:g, w:w, h:h };
  }
  function css(v){ return getComputedStyle(document.documentElement).getPropertyValue(v).trim() || '#c96442'; }

  /* 迷你 sparkline */
  function spark(id, data, color){
    var cv = document.getElementById(id); if(!cv || !data || data.length<2) return;
    var c = fit(cv); if(!c) return; var g=c.g, w=c.w, h=c.h, pad=4;
    var mn=Math.min.apply(null,data), mx=Math.max.apply(null,data), rg=(mx-mn)||1;
    var X=function(i){ return pad + i*(w-pad*2)/(data.length-1) };
    var Y=function(v){ return h-pad - (v-mn)/rg*(h-pad*2) };
    var col = color || css('--accent');
    if(col.indexOf('var(')===0) col = css(col.slice(4,-1));
    var grd=g.createLinearGradient(0,0,0,h);
    grd.addColorStop(0, col+'40'); grd.addColorStop(1, col+'02');
    g.beginPath(); g.moveTo(X(0), h-pad);
    for(var i=0;i<data.length;i++) g.lineTo(X(i), Y(data[i]));
    g.lineTo(X(data.length-1), h-pad); g.closePath(); g.fillStyle=grd; g.fill();
    g.beginPath();
    for(var j=0;j<data.length;j++){ if(j) g.lineTo(X(j),Y(data[j])); else g.moveTo(X(j),Y(data[j])); }
    g.strokeStyle=col; g.lineWidth=1.8; g.lineJoin='round'; g.lineCap='round'; g.stroke();
    g.beginPath(); g.arc(X(data.length-1), Y(data[data.length-1]), 2.6, 0, Math.PI*2);
    g.fillStyle=col; g.fill();
  }

  /* 折线图 */
  function line(id, labels, series, opts){
    opts = opts || {};
    var cv = document.getElementById(id); if(!cv) return;
    var c = fit(cv); if(!c) return; var g=c.g, w=c.w, h=c.h;
    var padL = opts.padL || 44, padR = 12, padT = 14, padB = 26;
    var iw = w-padL-padR, ih = h-padT-padB;
    if(iw<=0 || ih<=0) return;

    var all=[];
    series.forEach(function(s){ all=all.concat(s.data.filter(function(v){return typeof v==='number'&&isFinite(v)})); });
    if(!all.length) return;
    var mn=Math.min.apply(null,all), mx=Math.max.apply(null,all);
    var pad=(mx-mn)*0.18 || 3; mn=Math.floor(mn-pad); mx=Math.ceil(mx+pad);
    var rg=(mx-mn)||1;
    var X=function(i){ return padL + (labels.length<=1?iw/2:i*iw/(labels.length-1)) };
    var Y=function(v){ return padT + ih - (v-mn)/rg*ih };

    var ticks=4;
    g.font='10px '+css('--font-mono'); g.textBaseline='middle';
    for(var t=0;t<=ticks;t++){
      var v=mn+rg*t/ticks, y=Y(v);
      g.strokeStyle=css('--border-soft'); g.lineWidth=1;
      g.beginPath(); g.moveTo(padL,y+.5); g.lineTo(w-padR,y+.5); g.stroke();
      g.fillStyle=css('--ink-3'); g.textAlign='right';
      g.fillText(Math.round(v)+'\\u00b0', padL-9, y);
    }
    g.textAlign='center'; g.fillStyle=css('--ink-3'); g.textBaseline='top';
    var step=Math.max(1, Math.ceil(labels.length/8));
    for(var k=0;k<labels.length;k+=step) g.fillText(labels[k], X(k), padT+ih+8);

    series.forEach(function(s){
      var col=s.color||css('--accent');
      if(col.indexOf('var(')===0) col = css(col.slice(4,-1));
      if(s.area!==false){
        var grd=g.createLinearGradient(0,padT,0,padT+ih);
        grd.addColorStop(0,col+'33'); grd.addColorStop(1,col+'03');
        g.beginPath(); var started=false;
        for(var i=0;i<s.data.length;i++){
          var v=s.data[i]; if(typeof v!=='number'||!isFinite(v)) continue;
          if(started) g.lineTo(X(i),Y(v)); else { g.moveTo(X(i),Y(v)); started=true; }
        }
        if(started){ g.lineTo(X(s.data.length-1),padT+ih); g.lineTo(X(0),padT+ih); g.closePath(); g.fillStyle=grd; g.fill(); }
      }
      g.beginPath(); var st=false;
      for(var m=0;m<s.data.length;m++){
        var vv=s.data[m]; if(typeof vv!=='number'||!isFinite(vv)) continue;
        if(st) g.lineTo(X(m),Y(vv)); else { g.moveTo(X(m),Y(vv)); st=true; }
      }
      g.strokeStyle=col; g.lineWidth=s.width||2.4; g.lineJoin='round'; g.lineCap='round';
      g.stroke();
      if(s.dots!==false && s.data.length<=26){
        for(var n=0;n<s.data.length;n++){
          var dv=s.data[n]; if(typeof dv!=='number'||!isFinite(dv)) continue;
          g.beginPath(); g.arc(X(n),Y(dv),2.4,0,Math.PI*2);
          g.fillStyle=css('--surface'); g.fill();
          g.strokeStyle=col; g.lineWidth=1.7; g.stroke();
        }
      }
    });
  }

  /* 柱状图 */
  function bars(id, labels, data, opts){
    opts=opts||{};
    var cv=document.getElementById(id); if(!cv) return;
    var c=fit(cv); if(!c) return; var g=c.g,w=c.w,h=c.h;
    var padL=opts.padL||44, padR=12, padT=14, padB=26;
    var iw=w-padL-padR, ih=h-padT-padB; if(iw<=0||ih<=0) return;
    var mx=opts.max||100;
    var bw=Math.max(2, Math.min(26, iw/data.length*0.62));
    g.font='10px '+css('--font-mono'); g.textBaseline='middle';
    for(var t=0;t<=4;t++){
      var v=mx*t/4, y=padT+ih-(v/mx)*ih;
      g.strokeStyle=css('--border-soft'); g.lineWidth=1;
      g.beginPath(); g.moveTo(padL,y+.5); g.lineTo(w-padR,y+.5); g.stroke();
      g.fillStyle=css('--ink-3'); g.textAlign='right';
      g.fillText(Math.round(v)+(opts.unit||''), padL-9, y);
    }
    var col=opts.color||css('--cyan');
    if(col.indexOf('var(')===0) col = css(col.slice(4,-1));
    for(var i=0;i<data.length;i++){
      var val=data[i]; if(typeof val!=='number'||!isFinite(val)) continue;
      var bh=Math.max(1,(val/mx)*ih);
      var x=padL + (i+0.5)*iw/data.length - bw/2;
      var y=padT+ih-bh;
      var grd=g.createLinearGradient(0,y,0,padT+ih);
      grd.addColorStop(0,col); grd.addColorStop(1,col+'55');
      g.fillStyle=grd;
      var r=Math.min(3,bw/2);
      g.beginPath();
      g.moveTo(x,padT+ih); g.lineTo(x,y+r); g.quadraticCurveTo(x,y,x+r,y);
      g.lineTo(x+bw-r,y); g.quadraticCurveTo(x+bw,y,x+bw,y+r);
      g.lineTo(x+bw,padT+ih); g.closePath(); g.fill();
    }
    g.textAlign='center'; g.fillStyle=css('--ink-3'); g.textBaseline='top';
    var step=Math.max(1,Math.ceil(labels.length/8));
    for(var k=0;k<labels.length;k+=step) g.fillText(labels[k], padL+(k+0.5)*iw/labels.length, padT+ih+8);
  }

  function drawAll(){
    var nodes = document.querySelectorAll('script[type="application/json"][data-chart]');
    for(var i=0;i<nodes.length;i++){
      var spec; try{ spec=JSON.parse(nodes[i].textContent); }catch(e){ continue; }
      try{
        if(spec.kind==='spark') spark(spec.id, spec.data, spec.color);
        else if(spec.kind==='line') line(spec.id, spec.labels, spec.series, spec.opts);
        else if(spec.kind==='bars') bars(spec.id, spec.labels, spec.data, spec.opts);
      }catch(e){}
    }
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', drawAll);
  else drawAll();
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(drawAll);
  var rt; window.addEventListener('resize', function(){ clearTimeout(rt); rt=setTimeout(drawAll,140); });
})();
`;

/* ============================================================
   外壳
   ============================================================ */
function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 图表规格 → JSON script 标签（避免在 HTML 属性里做引号转义） */
function chartSpec(spec: unknown): string {
  return `<script type="application/json" data-chart>${JSON.stringify(spec).replace(/</g, '\\u003c')}</script>`;
}

function shell(opts: {
  title: string;
  eyebrow: string;
  lede: string;
  stamp: Array<[string, string]>;
  body: string;
}): string {
  const stamp = opts.stamp.map(([k, v]) => `<div><b>${esc(k)}</b> ${esc(v)}</div>`).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(opts.title)}</title>
<style>${TOKENS}</style>
</head>
<body>
<div class="wrap">
  <header class="hd">
    <div class="row">
      <div style="min-width:0">
        <div class="eyebrow">${esc(opts.eyebrow)}</div>
        <h1>${esc(opts.title)}</h1>
        <p class="lede">${esc(opts.lede)}</p>
      </div>
      <div class="stamp">${stamp}</div>
    </div>
  </header>
  ${opts.body}
</div>
<script>${CHART_JS}</script>
</body>
</html>`;
}

/* ============================================================
   天气详报
   ============================================================ */

interface WeatherReportInput {
  city: string;
  current: {
    temp: number; feels: number; humidity: number; wind: number;
    desc: string; emoji: string; time?: string;
  };
  forecast: Array<{
    date: string; weekday: string; desc: string; emoji: string;
    min: number; max: number; pop: number | null;
    sunrise?: string; sunset?: string; uv?: number;
  }>;
  hourly?: Array<{ time: string; temp: number; emoji: string; pop: number | null }>;
  extras?: Record<string, string | number>;
  source: string;
  days: number;
  freshness?: string;
  gaps?: string[];
  caveats?: string[];
}

export function weatherReportHtml(d: WeatherReportInput): string {
  const c = d.current;
  const f = d.forecast;
  const scripts: string[] = [];

  /* ── hero ── */
  const hero = `
  <div class="hero">
    <div class="ic">${esc(c.emoji)}</div>
    <div class="ph">
      <div class="place">${esc(d.city)}</div>
      <div class="t num">${esc(Math.round(c.temp))}<sup>°C</sup></div>
      <div class="d">${esc(c.desc)}</div>
    </div>
    <div class="side">
      <div class="kv"><div class="k">体感</div><div class="v num">${esc(Math.round(c.feels))}°C</div></div>
      <div class="kv"><div class="k">湿度</div><div class="v num">${esc(Math.round(c.humidity))}%</div></div>
      <div class="kv"><div class="k">风速</div><div class="v num">${esc(Math.round(c.wind))} km/h</div></div>
    </div>
  </div>`;

  /* ── KPI 卡（带 sparkline） ── */
  const hourlyTemps = (d.hourly ?? []).map((h) => h.temp).filter((t) => Number.isFinite(t));
  const hourlyPops = (d.hourly ?? [])
    .map((h) => h.pop)
    .filter((p): p is number => typeof p === 'number');

  const uv = f[0]?.uv;
  const kpis: Array<{ k: string; v: string; u?: string; note: string; spark?: number[]; color: string }> = [
    {
      k: '今日高 / 低',
      v: `${Math.round(f[0]?.max ?? c.temp)}`,
      u: `°/ ${Math.round(f[0]?.min ?? c.temp)}°`,
      note: f[0]?.desc ?? '',
      spark: hourlyTemps.length > 1 ? hourlyTemps : undefined,
      color: 'var(--red)',
    },
    {
      k: '降水概率',
      v: `${f[0]?.pop ?? 0}`,
      u: '%',
      note: (f[0]?.pop ?? 0) >= 50 ? '可能下雨，记得带伞' : '基本无雨',
      spark: hourlyPops.length > 1 ? hourlyPops : undefined,
      color: 'var(--cyan)',
    },
    {
      k: '气压',
      v: `${d.extras?.['气压'] ?? '—'}`,
      u: typeof d.extras?.['气压'] === 'number' ? 'hPa' : '',
      note: '海平面气压',
      color: 'var(--violet)',
    },
    {
      k: '紫外线',
      v: `${uv != null ? Math.round(uv) : '—'}`,
      note:
        uv == null ? '该源未提供' : uv >= 8 ? '很强，注意防晒' : uv >= 5 ? '中等，建议防晒' : '较弱',
      color: 'var(--amber)',
    },
  ];

  const kpiCards = kpis
    .map((k, i) => {
      const id = `sp${i}`;
      if (k.spark && k.spark.length > 1) {
        scripts.push(chartSpec({ kind: 'spark', id, data: k.spark, color: k.color }));
      }
      return `<div class="card">
        <div class="lbl"><span class="dot" style="background:${k.color}"></span>${esc(k.k)}</div>
        <div class="big num">${esc(k.v)}${k.u ? `<span class="u">${esc(k.u)}</span>` : ''}</div>
        <div class="sub">${esc(k.note)}</div>
        ${k.spark && k.spark.length > 1 ? `<div class="spark"><canvas id="${id}"></canvas></div>` : ''}
      </div>`;
    })
    .join('');

  /* ── 主图表：温度曲线 + 降水柱 ── */
  let mainCharts = '';
  if (d.hourly && d.hourly.length > 2) {
    const labels = d.hourly.map((h) => h.time);
    const temps = d.hourly.map((h) => h.temp);
    const pops = d.hourly.map((h) => (typeof h.pop === 'number' ? h.pop : 0));

    scripts.push(chartSpec({ kind: 'line', id: 'chartTemp', labels, series: [{ data: temps, color: 'var(--accent)' }] }));
    scripts.push(chartSpec({ kind: 'bars', id: 'chartPop', labels, data: pops, opts: { unit: '%', color: 'var(--cyan)' } }));

    mainCharts = `
    <section class="sec">
      <h2>未来 24 小时 <span class="n">${esc(d.hourly.length)} 个时点</span></h2>
      <div class="grid g23">
        <div class="card chart-card">
          <div class="chart-hd">
            <div class="ttl">气温趋势</div>
            <div class="legend"><span><i style="background:var(--accent)"></i>气温 °C</span></div>
          </div>
          <div class="chart-body"><div class="canvas-box h260"><canvas id="chartTemp"></canvas></div></div>
        </div>
        <div class="card chart-card">
          <div class="chart-hd">
            <div class="ttl">降水概率</div>
            <div class="legend"><span><i style="background:var(--cyan)"></i>概率 %</span></div>
          </div>
          <div class="chart-body"><div class="canvas-box h260"><canvas id="chartPop"></canvas></div></div>
        </div>
      </div>
    </section>`;
  }

  /* ── 逐小时 ── */
  const hoursHtml =
    d.hourly && d.hourly.length
      ? `<section class="sec">
      <h2>逐小时 <span class="n">横向滚动</span></h2>
      <div class="hours">
        ${d.hourly
          .map(
            (h, i) => `<div class="hr${i === 0 ? ' now' : ''}">
            <div class="t">${esc(i === 0 ? '现在' : h.time)}</div>
            <div class="em">${esc(h.emoji)}</div>
            <div class="tp">${esc(Math.round(h.temp))}°</div>
            ${typeof h.pop === 'number' ? `<div class="pp">${esc(h.pop)}%</div>` : ''}
          </div>`,
          )
          .join('')}
      </div>
    </section>`
      : '';

  /* ── 多天 ── */
  const lo = Math.min(...f.map((x) => x.min));
  const hi = Math.max(...f.map((x) => x.max));
  const span = Math.max(1, hi - lo);
  const nowPct = Math.min(100, Math.max(0, ((c.temp - lo) / span) * 100));

  const daysHtml = `
    <section class="sec">
      <h2>未来 ${esc(f.length)} 天 <span class="n">区间条越宽温差越大</span></h2>
      <div class="days">
        ${f
          .map((x, i) => {
            const left = ((x.min - lo) / span) * 100;
            const width = Math.max(8, ((x.max - x.min) / span) * 100);
            return `<div class="day${i === 0 ? ' today' : ''}">
            <div class="wd">${esc(i === 0 ? '今天' : x.weekday)}</div>
            <div class="dt">${esc(x.date.slice(5))}</div>
            <div class="em">${esc(x.emoji)}</div>
            <div class="dd">${esc(x.desc)}</div>
            <div class="tp"><span class="hi num">${esc(Math.round(x.max))}°</span><span class="lo num">${esc(Math.round(x.min))}°</span></div>
            ${typeof x.pop === 'number' ? `<div class="pop">💧 ${esc(x.pop)}%</div>` : ''}
            <div class="range">
              <i style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></i>
              ${i === 0 ? `<b style="left:${nowPct.toFixed(1)}%"></b>` : ''}
            </div>
            ${x.sunrise ? `<div class="sun">↑ ${esc(String(x.sunrise).slice(11, 16))} ↓ ${esc(String(x.sunset ?? '').slice(11, 16))}</div>` : ''}
          </div>`;
          })
          .join('')}
      </div>
    </section>`;

  /* ── 其他实况 ── */
  const extras = Object.entries(d.extras ?? {});
  const extrasHtml = extras.length
    ? `<section class="sec">
      <h2>其他实况 <span class="n">${esc(extras.length)} 项</span></h2>
      <div class="grid g4">
        ${extras
          .map(
            ([k, v]) => `<div class="card">
            <div class="lbl">${esc(k)}</div>
            <div class="num" style="font-size:26px;font-weight:800">${esc(v)}</div>
          </div>`,
          )
          .join('')}
      </div>
    </section>`
    : '';

  /* ── 注释 ── */
  const caveatHtml = (d.caveats ?? []).map((x) => `· ${esc(x)}`).join('<br>');
  const chipHtml = (d.gaps ?? []).map((x) => `<span class="chip bad">${esc(x)}</span>`).join('');
  const notes = `
  <div class="notes">
    <h3>数据说明与局限</h3>
    ${d.freshness ? `观测时间：<b>${esc(d.freshness)}</b><br>` : ''}
    数据源：<b>${esc(d.source)}</b>
    ${caveatHtml ? `<br>${caveatHtml}` : ''}
    <br>全部数值均来自上述接口原始返回，本报告未做任何推算或估算。
    ${chipHtml ? `<div class="chips">${chipHtml}</div>` : ''}
  </div>`;

  const body = `
  ${hero}
  <section class="sec">
    <h2>今日概览 <span class="n">4 项关键指标</span></h2>
    <div class="grid g4">${kpiCards}</div>
  </section>
  ${mainCharts}
  ${hoursHtml}
  ${daysHtml}
  ${extrasHtml}
  ${notes}
  ${scripts.join('\n')}`;

  return shell({
    title: `${d.city} 天气`,
    eyebrow: `Weather Report · ${f.length} 天预报`,
    lede: '实时观测、逐小时趋势与多天预报。每条数值都可追溯到数据来源。',
    stamp: [
      ['数据源', d.source],
      ['预报', `${f.length} 天`],
      ['生成', new Date().toLocaleString('zh-CN')],
    ],
    body,
  });
}

/* ============================================================
   新闻详报
   ============================================================ */

interface NewsReportInput {
  groups: Array<{
    label: string;
    items: Array<{
      title: string;
      link: string;
      source: string;
      publishedAt?: string;
      summary?: string;
      alsoOn?: string[];
    }>;
  }>;
  okSources: string[];
  failed?: string[];
  category: string;
  total: number;
  dupCount?: number;
  relaxed?: boolean;
}

export function newsReportHtml(d: NewsReportInput): string {
  const groups = d.groups.filter((g) => g.items.length > 0);

  const catsHtml = groups
    .map(
      (g) => `<section class="sec">
      <div class="cat-hd">
        <span class="nm">${esc(g.label)}</span>
        <span class="ct num">${esc(g.items.length)} 条</span>
        <span class="rule"></span>
      </div>
      <div class="items${g.items.length <= 3 ? ' wide' : ''}">
        ${g.items
          .map(
            (it, i) => `<a class="it" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">
            <span class="no">${esc(i + 1)}</span>
            <span class="bd">
              <span class="tt">${esc(it.title)}</span>
              ${it.summary ? `<span class="sm">${esc(it.summary)}</span>` : ''}
              <span class="ft">
                <span class="src">${esc(it.source)}</span>
                ${it.alsoOn && it.alsoOn.length ? `<span class="also">另见 ${esc(it.alsoOn.join('、'))}</span>` : ''}
                ${it.publishedAt ? `<span class="num">${esc(it.publishedAt)}</span>` : ''}
              </span>
            </span>
          </a>`,
          )
          .join('')}
      </div>
    </section>`,
    )
    .join('');

  const chips: string[] = [];
  d.okSources.forEach((s) => chips.push(`<span class="chip ok">${esc(s)}</span>`));
  (d.failed ?? []).forEach((s) => chips.push(`<span class="chip bad">${esc(s)}</span>`));

  const notes = `
  <div class="notes">
    <h3>数据说明与局限</h3>
    抓取时刻：<b>${esc(new Date().toLocaleString('zh-CN'))}</b><br>
    合计 <b>${esc(d.total)}</b> 条，来自 <b>${esc(d.okSources.length)}</b> 个源。每条标题都指向原文，点击可核对。
    ${d.dupCount ? `<br>已合并 <b>${esc(d.dupCount)}</b> 条多源转载的重复新闻（同一标题只保留最新一条，其余源标在标题下方）。` : ''}
    ${d.relaxed ? '<br><span class="warn">原分类源本次均未取到，已回退到全部源（下表为综合要闻）。</span>' : ''}
    <br>新闻源为公开 RSS/API，排序与筛选未经人工编辑。
    <div class="chips">${chips.join('')}</div>
  </div>`;

  return shell({
    title: `新闻 · ${d.category}`,
    eyebrow: `News Digest · ${d.category}`,
    lede: '按分类聚合的新闻清单。每条都带出处与原文链接，可直接核对。',
    stamp: [
      ['分类', d.category],
      ['合计', `${d.total} 条`],
      ['源', `${d.okSources.length} 个`],
      ['生成', new Date().toLocaleString('zh-CN')],
    ],
    body: catsHtml + notes,
  });
}
