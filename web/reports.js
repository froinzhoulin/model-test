(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var list = $('report-list'), host = $('report-host'), download = $('report-download');
  var moreButton = $('reports-more'), countNote = $('reports-count');
  var currentTitle = $('report-current-title'), currentMeta = $('report-current-meta');
  var frame = null;
  var runs = [], page = 0, pages = 1, total = 0, request = 0, retryReset;
  var initialized = false, currentId = '';

  function hasRunParam() { return new URLSearchParams(location.search).has('run'); }
  function requested() {
    var id = new URLSearchParams(location.search).get('run');
    return id && /^\d{8}-\d{6}(?:-\d+)?$/.test(id) ? id : '';
  }
  function reportUrl(id) { return '/runs/' + encodeURIComponent(id) + '/report.html'; }
  function runDate(run) {
    var date = new Date(run.startedAt);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : run.runId;
  }
  function scoreText(score) { return Number.isFinite(score) ? (score * 100).toFixed(1) + '%' : '—'; }

  // 报告自带样式，单独下载也可阅读。旧版报告只在浏览时应用当前配色。
  function syncTheme() {
    var doc = frame && frame.contentDocument;
    if (!doc) return;
    var root = doc.documentElement;
    root.dataset.embedded = 'true';
    ['theme', 'accent'].forEach(function (key) {
      var value = document.documentElement.dataset[key];
      if (value) root.dataset[key] = value;
      else delete root.dataset[key];
    });
  }
  window.addEventListener('app-theme-change', syncTheme);
  window.addEventListener('app-accent-change', syncTheme);

  function markActive(id) {
    currentId = id;
    Array.prototype.forEach.call(list.querySelectorAll('.report-item'), function (item) {
      if (item.dataset.run === id) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    var run = runs.find(function (item) { return item.runId === id; });
    if (run) {
      currentTitle.textContent = runDate(run) + ' · ' + window.testProfileName(run.profile) + ' · ' + run.tasks + ' 题 × ' + run.repeat + ' 次';
      currentMeta.textContent = run.runId;
    } else {
      currentTitle.textContent = '测试报告';
      currentMeta.textContent = '';
    }
  }

  function empty(title, message, canSwitch) {
    frame = null;
    host.replaceChildren();
    download.hidden = true;
    download.removeAttribute('href');
    $('reports-empty').hidden = false;
    $('reports-empty-title').textContent = title;
    $('reports-empty-message').textContent = message;
    $('report-latest').hidden = !canSwitch;
  }

  function renderList() {
    list.replaceChildren();
    if (!runs.length) {
      var placeholder = document.createElement('li');
      placeholder.className = 'report-list-empty';
      placeholder.textContent = '还没有测试报告';
      list.appendChild(placeholder);
      return;
    }
    runs.forEach(function (run) {
      var li = document.createElement('li');
      var link = document.createElement('a');
      link.className = 'report-item';
      link.href = '/reports?run=' + encodeURIComponent(run.runId);
      link.dataset.run = run.runId;
      if (run.runId === currentId) link.setAttribute('aria-current', 'page');

      var head = document.createElement('div');
      head.className = 'report-item-head';
      var title = document.createElement('span');
      title.className = 'report-item-title';
      title.textContent = runDate(run);
      head.appendChild(title);
      if (run.mock) {
        var badge = document.createElement('span');
        badge.className = 'status-badge warning';
        badge.textContent = '模拟';
        head.appendChild(badge);
      }
      link.appendChild(head);

      var sub = document.createElement('div');
      sub.className = 'report-item-sub';
      var profile = document.createElement('span');
      profile.textContent = window.testProfileName(run.profile);
      var detail = document.createElement('span');
      detail.textContent = run.tasks + ' 题 × ' + run.repeat + ' 次';
      sub.append(profile, detail);
      link.appendChild(sub);

      if (run.models && run.models.length) {
        var models = document.createElement('div');
        models.className = 'report-item-models';
        run.models.slice(0, 3).forEach(function (model) {
          var row = document.createElement('div');
          row.className = 'report-item-model';
          var name = document.createElement('span');
          name.textContent = model.label || model.id || '';
          var score = document.createElement('b');
          score.textContent = scoreText(model.score);
          row.append(name, score);
          models.appendChild(row);
        });
        if (run.models.length > 3) {
          var extra = document.createElement('div');
          extra.className = 'report-item-model-note';
          extra.textContent = '另有 ' + (run.models.length - 3) + ' 个模型';
          models.appendChild(extra);
        }
        link.appendChild(models);
      }
      li.appendChild(link);
      list.appendChild(li);
    });
  }

  function show(run) {
    markActive(run.runId);
    if (frame && frame.dataset.run === run.runId) return;
    $('reports-empty').hidden = true;
    download.hidden = true;
    var url = reportUrl(run.runId);
    var next = document.createElement('iframe');
    next.title = '测试报告 · ' + run.runId;
    next.dataset.run = run.runId;
    next.addEventListener('load', function () {
      if (frame !== next) return;
      var doc = next.contentDocument;
      if (!doc || !doc.getElementById('report-data')) {
        empty('无法打开这份报告', '请刷新页面，或选择另一次测试。', false);
        return;
      }
      if (!doc.querySelector('style[data-report-theme]')) {
        ['/assets/theme.css', '/assets/report.css'].forEach(function (href) {
          var link = doc.createElement('link');
          link.rel = 'stylesheet';
          link.href = href;
          doc.head.appendChild(link);
        });
      }
      syncTheme();
      download.href = url;
      download.download = '测试报告-' + run.runId + '.html';
      download.hidden = false;
    });
    frame = next;
    next.src = url;
    host.replaceChildren(next);
  }

  function applyRequested() {
    var id = requested();
    if (hasRunParam() && !id) {
      markActive('');
      empty('找不到这份报告', '这次测试可能还没结束，或报告已移除。', runs.length > 0);
      return;
    }
    var match = id ? runs.find(function (run) { return run.runId === id; }) : runs[0];
    if (id && !match) {
      markActive('');
      empty('找不到这份报告', '这次测试可能还没结束，或报告已移除。', runs.length > 0);
    } else if (!match) {
      markActive('');
      empty('还没有测试报告', '完成一次测试后，就能在这里查看结果。', false);
    } else {
      show(match);
    }
  }

  function load(reset) {
    var token = ++request;
    var target = reset ? 1 : page + 1;
    moreButton.disabled = true;
    countNote.textContent = '正在读取报告列表…';
    var selected = requested() || currentId;
    return fetch('/api/runs?pageSize=20&page=' + target + '&reportsOnly=1&selected=' + encodeURIComponent(selected)).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok) throw Error(data.error || '报告列表读取失败');
        return data;
      });
    }).then(function (data) {
      if (token !== request) return;
      var byId = new Map();
      var retained = reset ? (data.selectedRuns || []) : runs;
      retained.forEach(function (run) { byId.set(run.runId, run); });
      data.runs.forEach(function (run) { byId.set(run.runId, run); });
      runs = Array.from(byId.values()).sort(function (a, b) { return b.runId.localeCompare(a.runId, undefined, { numeric: true }); });
      if (!data.total) runs = [];
      page = data.page; pages = data.pages; total = data.total;
      retryReset = undefined;
      initialized = true;
      moreButton.textContent = '加载更早记录';
      moreButton.hidden = page >= pages;
      countNote.textContent = '已加载 ' + runs.length + ' / ' + total + ' 份报告';
      renderList();
      if (reset) applyRequested();
      else markActive(currentId);
    }).catch(function () {
      if (token !== request) return;
      countNote.textContent = '暂时无法读取报告列表，请重试。';
      if (!runs.length) empty('报告列表读取失败', '请检查本地服务是否仍在运行，然后重试。', false);
      retryReset = reset;
      moreButton.textContent = '重试读取';
      moreButton.hidden = false;
    }).finally(function () {
      if (token !== request) return;
      moreButton.disabled = false;
    });
  }

  moreButton.addEventListener('click', function () {
    load(retryReset === undefined ? page === 0 : retryReset);
  });

  window.Admin.onView('reports', function (force) {
    if (force || !initialized) { load(true); return; }
    var id = requested();
    if (id && !runs.some(function (run) { return run.runId === id; })) { load(true); return; }
    applyRequested();
  });
})();
