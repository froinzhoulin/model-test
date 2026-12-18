(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var list = $('taskset-list'), countNote = $('tasksets-count'), detailHost = $('taskset-detail');
  var message = $('tasksets-message'), dialog = $('taskset-import-dialog'), form = $('taskset-import-form');
  var dimensionNames = { reasoning: '推理与数学', instruction: '指令遵循', coding: '编码能力', context: '长上下文', tools: '工具调用' };
  var difficultyNames = { 1: '基础', 2: '中等', 3: '困难' };
  var sets = [], selectedId = '', detail = null, activeDimension = '', listRequest = 0, detailRequest = 0;

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function setMessage(text, isError) {
    message.hidden = !text;
    message.textContent = text || '';
    message.classList.toggle('error', Boolean(isError));
  }
  function formatDate(value) {
    var date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '';
  }
  function readJson(response) {
    return response.json().then(function (data) {
      if (!response.ok) throw Error(data.error || '请求失败');
      return data;
    });
  }

  function renderList() {
    if (!sets.length) {
      list.innerHTML = '<div class="empty">还没有可用题集。</div>';
      return;
    }
    list.innerHTML = sets.map(function (set) {
      var dims = Object.keys(dimensionNames).filter(function (dim) { return set.byDimension[dim]; })
        .map(function (dim) { return dimensionNames[dim] + ' ' + set.byDimension[dim]; }).join(' · ');
      return '<button type="button" class="taskset-item" data-set-id="' + esc(set.id) + '"' +
        (set.id === selectedId ? ' aria-current="true"' : '') + '>' +
        '<span class="taskset-item-head"><strong>' + esc(set.name) + '</strong>' +
        '<span class="status-badge ' + (set.builtin ? 'info' : 'warning') + '">' + (set.builtin ? '内置' : '导入') + '</span></span>' +
        '<span class="taskset-item-desc">' + esc(set.description || '暂无说明') + '</span>' +
        '<span class="taskset-item-meta">' + set.taskCount + ' 道题 · 版本 ' + esc(set.version) + '</span>' +
        (dims ? '<span class="taskset-item-dims">' + esc(dims) + '</span>' : '') +
        '</button>';
    }).join('');
  }

  function renderEmpty(title, text) {
    detailHost.innerHTML = '<div class="panel empty" id="taskset-empty"><span data-icon="tasksets"></span><h2>' +
      esc(title) + '</h2><p>' + esc(text) + '</p></div>';
    var icon = detailHost.querySelector('[data-icon]');
    if (icon && window.Admin && window.Admin.icon) icon.innerHTML = window.Admin.icon('tasksets');
  }

  function gradingSummary(grading) {
    if (!grading || grading.type === 'builtin') return '使用内置自动判定器与离线参考实现。';
    if (grading.type === 'exact') {
      return '输出与预期答案完全一致' + (grading.fromAnswerLine ? '（从「答案：」行提取答案）' : '') +
        (grading.ignoreCase ? '，忽略大小写' : '') + (grading.ignoreWhitespace === false ? '' : '，忽略多余空白') + '。';
    }
    if (grading.type === 'oneOf') {
      return '输出命中以下任一答案：' + grading.expected.join('、') + (grading.fromAnswerLine ? '（从「答案：」行提取）' : '') + '。';
    }
    if (grading.type === 'contains') {
      var needles = Array.isArray(grading.expected) ? grading.expected : [grading.expected];
      return '输出需要包含关键词：' + needles.join('、') + (grading.ignoreCase ? '（忽略大小写）' : '') + '。';
    }
    if (grading.type === 'regex') return '输出需要匹配正则表达式：/' + grading.pattern + '/' + (grading.flags || '');
    if (grading.type === 'json') return '输出需要是有效 JSON，且结构与预期值完全一致。';
    if (grading.type === 'number') {
      return '提取输出中的最后一个数字，与预期 ' + grading.expected + ' 的误差不超过 ' + (grading.tolerance == null ? 1e-6 : grading.tolerance) + '。';
    }
    return '';
  }

  function renderTask(task, index) {
    var stars = '★'.repeat(task.difficulty) + '☆'.repeat(3 - task.difficulty);
    var tags = [
      '<span class="task-id">' + esc(task.id) + '</span>',
      '<span>' + esc(task.dimensionLabel || dimensionNames[task.dimension] || task.dimension) + '</span>',
      '<span>难度 ' + esc(stars) + ' ' + esc(difficultyNames[task.difficulty] || '') + '</span>'
    ];
    if (task.seeded) tags.push('<span class="status-badge info">按版本号变化</span>');
    if (task.executionRuntime === 'python') tags.push('<span class="status-badge info">Python 沙箱</span>');
    if (task.version) tags.push('<span>版本 ' + esc(task.version) + '</span>');
    if (task.subAbility) tags.push('<span>子能力 ' + esc(task.subAbility) + '</span>');

    var body = [];
    body.push('<div class="task-meta">' + tags.join('') + '</div>');
    if (task.difficultyBasis) body.push('<p class="task-note"><b>难度依据：</b>' + esc(task.difficultyBasis) + '</p>');
    if (task.prompt || task.messages) {
      body.push('<div class="task-field"><span class="task-label">题目提示词</span><pre class="task-pre">' +
        esc(task.prompt || '（使用下方多轮消息作为输入）') + '</pre></div>');
    }
    if (task.system) {
      body.push('<div class="task-field"><span class="task-label">系统提示词</span><pre class="task-pre">' + esc(task.system) + '</pre></div>');
    }
    if (task.messages && task.messages.length) {
      body.push('<div class="task-field"><span class="task-label">多轮消息</span><pre class="task-pre">' +
        esc(JSON.stringify(task.messages, null, 2)) + '</pre></div>');
    }
    if (task.tools && task.tools.length) {
      var tools = task.tools.map(function (tool) {
        return '<div class="task-tool"><b>' + esc(tool.name) + '</b>' +
          (tool.description ? '<p>' + esc(tool.description) + '</p>' : '') +
          (tool.parameters ? '<pre class="task-pre">' + esc(JSON.stringify(tool.parameters, null, 2)) + '</pre>' : '') + '</div>';
      }).join('');
      body.push('<div class="task-field"><span class="task-label">可用工具' +
        (task.maxToolRounds ? '（最多 ' + task.maxToolRounds + ' 轮）' : '') + '</span>' + tools + '</div>');
    }
    body.push('<div class="task-field"><span class="task-label">判定方式</span><p class="task-grading-summary">' +
      esc(gradingSummary(task.grading)) + '</p>' +
      (task.grading && task.grading.type !== 'builtin'
        ? '<details class="task-rule"><summary>判定规则 JSON</summary><pre class="task-pre">' + esc(JSON.stringify(task.grading, null, 2)) + '</pre></details>'
        : '') + '</div>');
    if (task.sampleAnswer) {
      body.push('<details class="task-sample"><summary>示例答案 / 参考输出</summary><pre class="task-pre">' +
        esc(task.sampleAnswer) + '</pre></details>');
    }
    return '<details class="task-card" data-dimension="' + esc(task.dimension) + '">' +
      '<summary><span class="task-index">' + String(index + 1).padStart(2, '0') + '</span>' +
      '<span class="task-title"><strong>' + esc(task.title) + '</strong><small>' + esc(task.id) + '</small></span>' +
      '<span class="task-summary-tag">' + esc(task.dimensionLabel || dimensionNames[task.dimension] || task.dimension) + '</span>' +
      '<span class="task-summary-difficulty" title="难度 ' + esc(difficultyNames[task.difficulty] || '') + '">' + esc(stars) + '</span></summary>' +
      '<div class="task-body">' + body.join('') + '</div></details>';
  }

  function renderDetail() {
    if (!detail) return;
    var tasks = detail.tasks || [];
    var counts = {};
    tasks.forEach(function (task) { counts[task.dimension] = (counts[task.dimension] || 0) + 1; });
    var filters = [{ id: '', label: '全部', count: tasks.length }].concat(Object.keys(dimensionNames).map(function (dim) {
      return { id: dim, label: dimensionNames[dim], count: counts[dim] || 0 };
    }).filter(function (item) { return item.count > 0; }));
    var visible = activeDimension ? tasks.filter(function (task) { return task.dimension === activeDimension; }) : tasks;
    var meta = ['共 <b>' + detail.taskCount + '</b> 道题'];
    if (detail.builtin) meta.push('题目版本号 ' + esc(detail.seed));
    else if (detail.updatedAt) meta.push('导入时间 ' + esc(formatDate(detail.updatedAt)));
    detailHost.innerHTML =
      '<header class="panel taskset-head">' +
        '<div class="taskset-head-row"><div>' +
          '<span class="taskset-kicker">' + (detail.builtin ? '内置题集' : '导入题集') + ' · 编号 ' + esc(detail.id) + ' · 版本 ' + esc(detail.version) + '</span>' +
          '<h2>' + esc(detail.name) + '</h2>' +
          '<p class="taskset-desc">' + esc(detail.description || '暂无说明') + '</p>' +
        '</div>' +
        (detail.builtin ? '' : '<button class="btn btn-sm btn-text btn-danger" type="button" id="taskset-delete">删除题集</button>') +
        '</div>' +
        '<div class="taskset-meta-row">' + meta.map(function (item) { return '<span>' + item + '</span>'; }).join('') + '</div>' +
      '</header>' +
      '<div class="panel taskset-toolbar">' +
        '<div class="taskset-filters" role="group" aria-label="按能力筛选">' +
          filters.map(function (item) {
            return '<button type="button" class="taskset-filter" data-filter="' + esc(item.id) + '" aria-pressed="' +
              (item.id === activeDimension ? 'true' : 'false') + '">' + esc(item.label) + ' ' + item.count + '</button>';
          }).join('') +
        '</div>' +
        '<div class="taskset-toolbar-actions">' +
          '<button class="btn btn-sm" type="button" id="taskset-expand">展开全部</button>' +
          '<button class="btn btn-sm" type="button" id="taskset-collapse">收起全部</button>' +
        '</div>' +
      '</div>' +
      '<div class="taskset-tasks">' + visible.map(function (task, index) {
        var originalIndex = tasks.indexOf(task);
        return renderTask(task, originalIndex >= 0 ? originalIndex : index);
      }).join('') + '</div>';
  }

  function selectSet(id) {
    selectedId = id;
    activeDimension = '';
    renderList();
    var token = ++detailRequest;
    detail = null;
    detailHost.innerHTML = '<div class="panel empty">正在读取题集内容…</div>';
    return fetch('/api/task-sets/' + encodeURIComponent(id)).then(readJson).then(function (data) {
      if (token !== detailRequest || selectedId !== id) return;
      detail = data.set;
      renderDetail();
    }).catch(function (error) {
      if (token !== detailRequest) return;
      detailHost.innerHTML = '<div class="panel empty"><h2>题集内容读取失败</h2><p>' + esc(error.message) +
        '</p><button class="btn btn-sm" type="button" data-detail-retry="' + esc(id) + '">重试读取</button></div>';
    });
  }

  function loadSets(preferred) {
    var token = ++listRequest;
    countNote.textContent = '正在读取题集…';
    return fetch('/api/task-sets').then(readJson).then(function (data) {
      if (token !== listRequest) return;
      sets = data.sets || [];
      countNote.textContent = '共 ' + sets.length + ' 套题集';
      var wanted = preferred || selectedId;
      if (!sets.some(function (set) { return set.id === wanted; })) wanted = sets.length ? sets[0].id : '';
      if (!sets.length) {
        selectedId = ''; detail = null;
        renderList();
        renderEmpty('还没有题集', '可以导入一份 JSON 题集。');
        return;
      }
      return selectSet(wanted);
    }).catch(function (error) {
      if (token !== listRequest) return;
      countNote.textContent = '题集读取失败';
      list.innerHTML = '<div class="empty">暂时无法读取题集。<br><button class="btn btn-sm" type="button" data-list-retry>重试读取</button></div>';
      if (!detail) renderEmpty('题集读取失败', error.message);
    });
  }

  function deleteSelected() {
    if (!detail || detail.builtin) return;
    var name = detail.name, id = detail.id;
    if (!window.confirm('删除题集「' + name + '」？此操作不能撤销。')) return;
    fetch('/api/task-sets/' + encodeURIComponent(id), { method: 'DELETE' }).then(readJson).then(function () {
      selectedId = ''; detail = null;
      setMessage('题集「' + name + '」已删除。');
      window.dispatchEvent(new CustomEvent('task-sets-changed'));
      return loadSets('');
    }).catch(function (error) { setMessage(error.message, true); });
  }

  var sampleDocument = {
    name: '我的示例题集',
    description: '演示导入题集的格式，可删除后换成自己的题目。',
    version: '1.0',
    tasks: [
      {
        id: 'demo-001',
        dimension: 'reasoning',
        title: '简单加减计算',
        difficulty: 1,
        prompt: '计算 128 + 256 的结果。请最后一行输出「答案：结果」。',
        grading: { type: 'exact', expected: '384', fromAnswerLine: true }
      },
      {
        id: 'demo-002',
        dimension: 'instruction',
        title: '严格 JSON 输出',
        difficulty: 2,
        prompt: '只输出一个 JSON 对象，包含 ok（布尔值 true）与 items（数组 [1, 2, 3]）。',
        grading: { type: 'json', expected: { ok: true, items: [1, 2, 3] } }
      },
      {
        id: 'demo-003',
        dimension: 'coding',
        title: '写一个加倍函数',
        difficulty: 2,
        prompt: '用 JavaScript 实现函数 double(x)，返回 x 的两倍。只输出代码。',
        grading: { type: 'regex', pattern: 'function\\s+double\\s*\\(', flags: 'i' },
        sampleAnswer: 'function double(x) { return x * 2 }'
      }
    ]
  };

  function openImport() {
    form.reset();
    $('taskset-import-msg').textContent = '';
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    $('taskset-json').focus();
  }
  function closeImport() {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  $('taskset-import-open').addEventListener('click', openImport);
  $('taskset-import-close').addEventListener('click', closeImport);
  $('taskset-file').addEventListener('change', function () {
    var file = this.files && this.files[0];
    if (!file) return;
    if (file.size > 5_000_000) {
      $('taskset-import-msg').textContent = '题集文件不能超过 5 MB。';
      this.value = '';
      return;
    }
    file.text().then(function (text) {
      $('taskset-json').value = text;
      $('taskset-import-msg').textContent = '';
    }).catch(function () { $('taskset-import-msg').textContent = '无法读取所选文件，请重试或直接粘贴 JSON。'; });
  });
  $('taskset-template').addEventListener('click', function () {
    var blob = new Blob([JSON.stringify(sampleDocument, null, 2) + '\n'], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = '题集导入模板.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var raw = $('taskset-json').value.trim();
    var msg = $('taskset-import-msg'), submit = $('taskset-import-submit');
    if (!raw) { msg.textContent = '请选择题集文件，或粘贴题集 JSON 内容。'; return; }
    var documentValue;
    try { documentValue = JSON.parse(raw); }
    catch (error) { msg.textContent = 'JSON 解析失败：' + error.message; return; }
    msg.textContent = '';
    submit.disabled = true;
    fetch('/api/task-sets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(documentValue)
    }).then(readJson).then(function (data) {
      closeImport();
      setMessage('已导入题集「' + data.set.name + '」，可以在新建测试时选择它。');
      window.dispatchEvent(new CustomEvent('task-sets-changed'));
      return loadSets(data.set.id);
    }).catch(function (error) {
      msg.textContent = error.message;
    }).finally(function () { submit.disabled = false; });
  });

  list.addEventListener('click', function (event) {
    var retry = event.target.closest('[data-list-retry]');
    if (retry) { loadSets(selectedId); return; }
    var item = event.target.closest('[data-set-id]');
    if (item && item.dataset.setId !== selectedId) selectSet(item.dataset.setId);
  });
  detailHost.addEventListener('click', function (event) {
    var filter = event.target.closest('[data-filter]');
    if (filter) { activeDimension = filter.dataset.filter || ''; renderDetail(); return; }
    if (event.target.closest('#taskset-expand')) {
      Array.prototype.forEach.call(detailHost.querySelectorAll('details.task-card'), function (el) { el.open = true; });
      return;
    }
    if (event.target.closest('#taskset-collapse')) {
      Array.prototype.forEach.call(detailHost.querySelectorAll('details.task-card'), function (el) { el.open = false; });
      return;
    }
    if (event.target.closest('#taskset-delete')) { deleteSelected(); return; }
    var retry = event.target.closest('[data-detail-retry]');
    if (retry) selectSet(retry.dataset.detailRetry);
  });

  $('taskset-schema-example').textContent = JSON.stringify(sampleDocument, null, 2);
  window.Admin.onView('tasksets', function () { loadSets(); });
})();
