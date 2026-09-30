/* ============================================================
   小葫芦 · 富渲染
   把结构化数据画成卡片：天气、新闻列表。
   没有 data 时退化为纯文本 —— 永远不能因为渲染失败而丢内容。
   ============================================================ */

(function (global) {
  'use strict';

  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text !== undefined) d.textContent = text;
    return d;
  }

  /** 天气卡片 */
  function renderWeather(data) {
    if (!data || !data.current || !Array.isArray(data.forecast)) return null;

    var card = el('div', 'card weather');
    var cur = data.current;

    // 头部：城市 + 当前
    var head = el('div', 'w-head');
    var left = el('div', 'w-now');
    left.appendChild(el('div', 'w-emoji', cur.emoji || '🌡️'));
    var tmp = el('div', 'w-temp');
    tmp.appendChild(el('span', 'w-temp-num', String(Math.round(cur.temp))));
    tmp.appendChild(el('span', 'w-temp-unit', '°C'));
    left.appendChild(tmp);
    head.appendChild(left);

    var right = el('div', 'w-meta');
    right.appendChild(el('div', 'w-city', data.city || ''));
    right.appendChild(el('div', 'w-desc', cur.desc || ''));
    var chips = el('div', 'w-chips');
    [['体感 ' + Math.round(cur.feels) + '°', ''],
     ['湿度 ' + Math.round(cur.humidity) + '%', ''],
     ['风 ' + Math.round(cur.wind) + 'km/h', '']].forEach(function (pair) {
      chips.appendChild(el('span', 'chip', pair[0]));
    });
    right.appendChild(chips);
    head.appendChild(right);
    card.appendChild(head);

    // 预报条
    var strip = el('div', 'w-strip');
    data.forecast.slice(0, 7).forEach(function (f, i) {
      var col = el('div', 'w-day');
      col.appendChild(el('div', 'w-day-name', i === 0 ? '今天' : (f.weekday || '')));
      col.appendChild(el('div', 'w-day-emoji', f.emoji || ''));
      var temps = el('div', 'w-day-temps');
      temps.appendChild(el('span', 'w-hi', Math.round(f.max) + '°'));
      temps.appendChild(el('span', 'w-lo', Math.round(f.min) + '°'));
      col.appendChild(temps);
      if (typeof f.pop === 'number' && f.pop > 0) {
        col.appendChild(el('div', 'w-pop', f.pop + '%'));
      }
      // 温度条（相对跨度）
      var allMax = Math.max.apply(null, data.forecast.map(function (x) { return x.max; }));
      var allMin = Math.min.apply(null, data.forecast.map(function (x) { return x.min; }));
      var span = Math.max(1, allMax - allMin);
      var bar = el('div', 'w-bar');
      var fill = el('div', 'w-bar-fill');
      var leftPct = ((f.min - allMin) / span) * 100;
      var widthPct = Math.max(8, ((f.max - f.min) / span) * 100);
      fill.style.left = leftPct + '%';
      fill.style.width = widthPct + '%';
      bar.appendChild(fill);
      col.appendChild(bar);
      strip.appendChild(col);
    });
    card.appendChild(strip);

    return card;
  }

  /** 新闻列表卡片 */
  function renderNews(data) {
    if (!data || !Array.isArray(data.items) || data.items.length === 0) return null;

    var card = el('div', 'card news');
    card.appendChild(el('div', 'n-title', '为你聚合 ' + (data.totalFetched || data.items.length) + ' 条'));

    data.items.slice(0, 8).forEach(function (it, i) {
      var row = el('div', 'n-item');
      row.appendChild(el('div', 'n-idx', String(i + 1)));
      var body = el('div', 'n-body');
      var t = el('div', 'n-head', it.title || '(无标题)');
      body.appendChild(t);
      var metaBits = [];
      if (it.source) metaBits.push(it.source);
      if (it.summary) metaBits.push(it.summary);
      if (metaBits.length) body.appendChild(el('div', 'n-meta', metaBits.join(' · ')));
      if (it.link) {
        var a = el('a', 'n-link', '打开原文');
        a.href = it.link;
        a.title = it.link;
        body.appendChild(a);
      }
      row.appendChild(body);
      card.appendChild(row);
    });
    return card;
  }

  /**
   * 结果列表卡片 —— 网页搜索与本地文件共用。
   *
   * ⚠ 踩过的坑：本地文件能力复用了 `hits` 这个字段名，但每条的结构不同 ——
   * 网页搜索是 { title, url, snippet }，本地文件是 { name, path, size, modified }。
   * 原代码只读 title/url，于是本地文件的卡片**只剩序号、标题全空**（真实缺陷）。
   * 现在两种字段都认：title||name、url||path。
   */
  function renderSearch(data) {
    if (!data || !Array.isArray(data.hits) || data.hits.length === 0) return null;

    // 区分来源：有 path/name 字段的是本地文件
    var isLocal = data.hits.some(function (h) { return h && (h.path || h.name); });

    var card = el('div', 'card news');
    var q = data.query ? '「' + data.query + '」' : '';
    var src = isLocal ? '本地文件' : (data.engine || '');
    var head = [q, src].filter(Boolean).join(' · ');
    card.appendChild(el('div', 'n-title', head + ' 找到 ' + (data.total || data.hits.length) + ' 条'));

    data.hits.slice(0, 6).forEach(function (h, i) {
      var row = el('div', 'n-item');
      row.appendChild(el('div', 'n-idx', String(i + 1)));

      var body = el('div', 'n-body');
      // 标题：网页用 title，本地文件用 name（兜底用路径末段）
      var title = h.title || h.name || String(h.path || '').split(/[\\/]/).pop() || '(无标题)';
      body.appendChild(el('div', 'n-head', title));

      if (isLocal) {
        // 本地文件：显示所在目录 + 大小/时间
        if (h.dir) {
          var dir = el('div', 'n-dir', h.dir);
          dir.title = h.path || '';
          body.appendChild(dir);
        }
        var meta = [];
        if (typeof h.size === 'number') meta.push(humanSize(h.size));
        if (h.modified) meta.push(h.modified);
        if (meta.length) body.appendChild(el('div', 'n-meta', meta.join(' · ')));
      } else if (h.url) {
        var a = el('a', 'n-link', h.url);
        a.href = h.url;
        body.appendChild(a);
      }

      row.appendChild(body);
      card.appendChild(row);
    });

    if (isLocal) {
      card.appendChild(el('div', 'n-hint', '在浏览器详报里可以看全部结果'));
    }
    return card;
  }

  function humanSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  /** 时间卡片 */
  function renderTime(data) {
    if (!data || !data.local) return null;
    var card = el('div', 'card clock');
    var big = el('div', 'c-time');
    var parts = String(data.local).split(' ');
    big.appendChild(el('span', 'c-hm', parts[1] || ''));
    big.appendChild(el('span', 'c-wd', data.weekday || ''));
    card.appendChild(big);
    card.appendChild(el('div', 'c-date', parts[0] || ''));
    return card;
  }

  /**
   * 主入口：根据能力 id 与数据结构挑渲染器。
   * 返回 null 表示"没有合适的富渲染"，调用方回退到纯文本。
   */
  function render(capabilityId, data) {
    try {
      if (!data) return null;

      // 多工具返回时 data 是数组，逐个尝试第一个能渲染的
      if (Array.isArray(data) && data.length && data[0] && data[0].capability) {
        for (var i = 0; i < data.length; i++) {
          var r = render(data[i].capability, data[i].data);
          if (r) return r;
        }
        return null;
      }

      if (capabilityId === 'weather') return renderWeather(data);
      if (capabilityId === 'news') return renderNews(data);
      if (capabilityId === 'web-search' || capabilityId === 'web_search') return renderSearch(data);
      if (capabilityId === 'time') return renderTime(data);

      // 未标明能力时按结构猜
      if (data.current && data.forecast) return renderWeather(data);
      if (data.items && data.totalFetched !== undefined) return renderNews(data);
      if (data.hits && data.query) return renderSearch(data);
      return null;
    } catch (e) {
      // 渲染失败绝不能影响主流程
      return null;
    }
  }

  global.XiaohuluRich = { render: render };
})(window);
