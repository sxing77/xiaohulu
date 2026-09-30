/* ============================================================
   小葫芦 · 渲染层
   形态：整个窗口就是一个面板。小葫芦是面板头部的状态指示。
   职责：展示状态、收集输入、渲染结果与证据。
   不含任何业务逻辑 —— 全部委托给内核（经 preload 桥）。
   ============================================================ */

(function () {
  'use strict';

  // 故障可见性：任何脚本级异常都要显示出来，而不是静默失败。
  window.addEventListener('error', function (e) {
    try {
      var s = document.getElementById('speech');
      if (s) {
        s.textContent = '脚本错误：' + (e.message || '未知');
        s.classList.add('show');
      }
    } catch (_) { /* 无能为力 */ }
  });

  var api = window.xiaohulu;
  if (!api) {
    var sp = document.getElementById('speech');
    if (sp) {
      sp.textContent = 'preload 未加载：window.xiaohulu 不存在';
      sp.classList.add('show');
    }
    return;
  }

  var orb = document.getElementById('orb');
  var speech = document.getElementById('speech');
  var panel = document.getElementById('panel');
  var panelHead = document.querySelector('.panel-head');
  var transcript = document.getElementById('transcript');
  var input = document.getElementById('input');
  var composer = document.getElementById('composer');
  var routeBadge = document.getElementById('routeBadge');
  var statusPane = document.getElementById('statusPane');
  var btnStatus = document.getElementById('btnStatus');
  var btnHide = document.getElementById('btnHide');
  var btnExpand = document.getElementById('btnExpand');

  /** 滚到对话末尾（展开后尤其需要，否则看不到最新回答）。 */
  function scrollToEnd() {
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }

  var busy = false;
  var dragging = false;
  var speechTimer = 0;

  /* ---------- 状态指示（小葫芦） ---------- */
  function setState(s) {
    orb.setAttribute('data-state', s);
  }

  function say(text, ms) {
    speech.textContent = text;
    speech.classList.add('show');
    if (speechTimer) clearTimeout(speechTimer);
    if (ms) {
      speechTimer = setTimeout(function () {
        speech.classList.remove('show');
      }, ms);
    }
  }

  function hideSpeech() {
    speech.classList.remove('show');
  }

  /* ---------- 面板显隐（由主进程驱动） ---------- */
  function onShown() {
    hideSpeech();
    input.focus();
    refreshStatus().catch(function () {});
  }

  function requestHide() {
    hideSpeech();
    try { api.hidePanel(); } catch (e) { /* 忽略 */ }
  }

  /* ---------- 消息渲染 ---------- */
  function addMessage(role, text) {
    var div = document.createElement('div');
    div.className = 'msg ' + (role === 'user' ? 'user' : 'bot');
    div.textContent = text;
    transcript.appendChild(div);
    transcript.scrollTop = transcript.scrollHeight;
    return div;
  }

  function addTyping() {
    var div = document.createElement('div');
    div.className = 'msg bot';
    div.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    transcript.appendChild(div);
    transcript.scrollTop = transcript.scrollHeight;
    return div;
  }

  var GRADE_LABEL = {
    direct: '直引',
    aggregate: '聚合',
    inferred: '推断',
    none: '无据'
  };

  function renderResult(route, capId, result, notes) {
    var box = document.createElement('div');
    box.className = 'msg bot';

    var answer = document.createElement('div');
    answer.textContent = result.answer || '(空)';
    box.appendChild(answer);

    /* ---- 富渲染卡片（天气/新闻/搜索/时间） ---- */
    if (window.XiaohuluRich) {
      var card = window.XiaohuluRich.render(capId, result.data);
      if (card) box.appendChild(card);
    }

    /* ---- 证据区 ---- */
    var ev = result.evidence || [];
    if (ev.length > 0) {
      var det = document.createElement('details');
      det.className = 'evidence';

      var sum = document.createElement('summary');
      sum.textContent = '来源与依据 · ' + ev.length + ' 条';
      det.appendChild(sum);

      ev.forEach(function (e) {
        var row = document.createElement('div');
        row.className = 'ev-row';

        var badge = document.createElement('span');
        badge.className = 'ev-grade g-' + (e.grade || 'none');
        badge.textContent = GRADE_LABEL[e.grade] || e.grade || '?';
        row.appendChild(badge);

        var label = document.createElement('span');
        label.textContent = e.label + (typeof e.count === 'number' ? '（' + e.count + ' 条）' : '');
        row.appendChild(label);

        if (e.quote) {
          var q = document.createElement('div');
          q.className = 'ev-quote';
          q.textContent = e.quote;
          row.appendChild(q);
        }
        if (e.ref) {
          var r = document.createElement('div');
          r.className = 'ev-ref';
          r.textContent = e.ref;
          row.appendChild(r);
        }
        det.appendChild(row);
      });

      box.appendChild(det);
    }

    /* ---- 局限区 ---- */
    var lim = result.limits || {};
    var gaps = lim.gaps || [];
    var caveats = lim.caveats || [];
    if (lim.freshness || gaps.length || caveats.length) {
      var ld = document.createElement('details');
      ld.className = 'evidence';
      var ls = document.createElement('summary');
      ls.textContent = '已知局限';
      ld.appendChild(ls);

      if (lim.freshness) {
        var f = document.createElement('div');
        f.className = 'ev-row';
        f.textContent = '数据时间：' + lim.freshness;
        ld.appendChild(f);
      }
      gaps.forEach(function (g) {
        var d = document.createElement('div');
        d.className = 'ev-row';
        d.textContent = '未覆盖：' + g;
        ld.appendChild(d);
      });
      caveats.forEach(function (c) {
        var d = document.createElement('div');
        d.className = 'ev-row';
        d.textContent = '注意：' + c;
        ld.appendChild(d);
      });
      box.appendChild(ld);
    }

    /* ---- 元信息 ---- */
    var meta = document.createElement('div');
    meta.className = 'meta-line';

    var conf = typeof result.confidence === 'number' ? result.confidence : 0;
    var confSpan = document.createElement('span');
    confSpan.textContent = '置信 ' + Math.round(conf * 100) + '%';
    if (conf < 0.6) confSpan.className = 'warn';
    meta.appendChild(confSpan);

    if (typeof result.elapsedMs === 'number') {
      var t = document.createElement('span');
      t.textContent = result.elapsedMs + 'ms';
      meta.appendChild(t);
    }
    if (capId) {
      var c = document.createElement('span');
      c.textContent = '能力 ' + capId;
      meta.appendChild(c);
    }
    if (conf < 0.6) {
      var w = document.createElement('span');
      w.className = 'warn';
      w.textContent = '⚠ 建议自行复核';
      meta.appendChild(w);
    }
    box.appendChild(meta);

    /* ---- 路由注记（折起） ---- */
    if (notes && notes.length) {
      var nd = document.createElement('details');
      nd.className = 'evidence';
      var ns = document.createElement('summary');
      ns.textContent = '路由过程';
      nd.appendChild(ns);
      notes.forEach(function (n) {
        var d = document.createElement('div');
        d.className = 'ev-row';
        d.textContent = n;
        nd.appendChild(d);
      });
      box.appendChild(nd);
    }

    transcript.appendChild(box);
    transcript.scrollTop = transcript.scrollHeight;
  }

  function setBadge(route) {
    var map = {
      fast: '快路径',
      kernel: '已调用工具',
      model: '模型作答',
      fallback: '未命中'
    };
    routeBadge.className = 'badge ' + route;
    routeBadge.textContent = map[route] || route;
    routeBadge.classList.remove('hidden');
  }

  /* ---------- 提问 ---------- */
  function ask(text) {
    if (busy) return;
    var q = String(text || '').trim();
    if (!q) return;

    addMessage('user', q);
    input.value = '';
    busy = true;
    setState('thinking');
    hideSpeech();
    var typing = addTyping();

    api.handle(q).then(function (res) {
      typing.remove();
      busy = false;

      if (!res || !res.ok) {
        setState('error');
        addMessage('bot', '调用失败：' + ((res && res.error) || '未知错误'));
        setTimeout(function () { setState('idle'); }, 1800);
        return;
      }

      var data = res.data;
      renderResult(data.route, data.capabilityId, data.result, data.notes);
      setBadge(data.route);

      var conf = data.result.confidence || 0;
      setState(conf < 0.4 || data.route === 'fallback' ? 'error' : 'done');
      setTimeout(function () { setState('idle'); }, 1500);
    }).catch(function (err) {
      typing.remove();
      busy = false;
      setState('error');
      addMessage('bot', '异常：' + err.message);
      setTimeout(function () { setState('idle'); }, 1800);
    });
  }

  /* ---------- 状态面板 ---------- */
  function refreshStatus() {
    return api.status().then(function (res) {
      if (!res || !res.ok) return;
      var s = res.data;
      var html = '';

      html += '<h4>模型</h4>';
      html += s.llmConfigured
        ? '<div class="cap">已连接 <b>' + (s.llmModel || '未命名') + '</b>' +
          '<span class="tag">在线</span>' +
          '<br><span class="muted">' + (s.llmBaseURL || '') + '</span></div>'
        : '<div class="cap">未配置模型 <span class="tag slow">离线</span>' +
          '<br><span class="muted">只能认固定说法；配置后即可自由对话</span></div>';

      html += '<h4>能力（' + s.capabilities.length + '）</h4>';
      s.capabilities.forEach(function (c) {
        html += '<div class="cap"><b>' + c.name + '</b>' +
          '<span class="tag' + (c.fast ? '' : ' slow') + '">' + (c.fast ? '快路径' : '需理解') + '</span>' +
          '<br><span class="muted">' + c.description + '</span></div>';
      });

      html += '<h4>记忆</h4>';
      var st = s.memoryStats || {};
      var parts = [];
      if (st.fact) parts.push('事实 ' + st.fact);
      if (st.preference) parts.push('偏好 ' + st.preference);
      if (st.decision) parts.push('决策 ' + st.decision);
      if (st.pitfall) parts.push('陷阱 ' + st.pitfall);
      html += '<div class="cap">' + (parts.length ? parts.join(' · ') : '还没有记忆') +
        '<br><span class="muted">' + s.homeDir + '</span></div>';

      html += '<h4>唤起</h4>';
      html += '<div class="cap">双击 <b>Ctrl</b> 或按 <b>Alt+Space</b>' +
        '<br><span class="muted">Esc 收起</span></div>';

      statusPane.innerHTML = html;
    });
  }

  /* ---------- 事件绑定 ---------- */

  // 拖动面板：拖头部（不是小葫芦本体的点击）
  panelHead.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    // 避开按钮
    if (e.target.closest('button')) return;
    e.preventDefault();

    // 用 movementX/Y 累加 —— screenX 是物理像素、setPosition 要 DIP，
    // 直接相减在 HiDPI 下会让窗口飞走（踩过这个坑）。
    var moved = false;
    var accX = 0;
    var accY = 0;
    dragging = true;

    function onMove(ev) {
      accX += ev.movementX || 0;
      accY += ev.movementY || 0;
      if (!moved && (Math.abs(accX) > 3 || Math.abs(accY) > 3)) moved = true;
      if (moved) {
        api.dragBy(accX, accY);
        accX = 0;
        accY = 0;
      }
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      dragging = false;
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  document.addEventListener('dragstart', function (e) { e.preventDefault(); });

  composer.addEventListener('submit', function (e) {
    e.preventDefault();
    ask(input.value);
  });

  btnHide.addEventListener('click', requestHide);

  /* ---------- 展开 / 收起 ----------
     小屏（工作区 1280x680）上紧凑面板读长回答太挤，
     而放大默认尺寸会占满屏高 —— 所以做成按需展开。 */
  if (btnExpand) {
    btnExpand.addEventListener('click', function () { toggleExpand(); });
  }

  function toggleExpand() {
    var next = !document.body.classList.contains('expanded');
    document.body.classList.toggle('expanded', next);
    if (api.setExpanded) {
      try { api.setExpanded(next); } catch (_) { /* 忽略 */ }
    }
    // 展开后把光标放回输入框，方便继续追问
    setTimeout(function () {
      if (next && input) input.focus();
      scrollToEnd();
    }, 60);
  }

  /** 主进程序列的展开状态（比如收起时自动复位） */
  if (api.onExpanded) {
    api.onExpanded(function (v) {
      document.body.classList.toggle('expanded', !!v);
    });
  }

  btnStatus.addEventListener('click', function () {
    statusPane.classList.toggle('hidden');
    if (!statusPane.classList.contains('hidden')) refreshStatus().catch(function () {});
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      // 展开态下 Esc 先收起展开，而不是直接关面板 —— 避免误关
      if (document.body.classList.contains('expanded')) {
        toggleExpand();
        return;
      }
      requestHide();
      return;
    }
    // Ctrl+E 展开/收起（Raycast 风格的快捷键）
    if ((e.ctrlKey || e.metaKey) && (e.key === 'e' || e.key === 'E')) {
      e.preventDefault();
      toggleExpand();
    }
  });

  // 主进程指令
  if (api.onOpenPanel) api.onOpenPanel(function () { onShown(); });
  if (api.onHidePanel) api.onHidePanel(function () { hideSpeech(); });
  if (api.onAsk) api.onAsk(function (t) { ask(t); });

  /* ---------- 就绪 ---------- */
  try { api.ready(); } catch (_) { /* 忽略 */ }

  setState('idle');
})();
