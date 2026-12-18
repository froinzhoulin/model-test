(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var list = $('taskset-list'), countNote = $('tasksets-count'), detailHost = $('taskset-detail');
  var message = $('tasksets-message'), dialog = $('taskset-import-dialog'), form = $('taskset-import-form');
  var createDialog = $('taskset-create-dialog'), createForm = $('taskset-create-form');
  var taskDialog = $('task-editor-dialog'), taskForm = $('task-editor-form');
  var dimensionNames = { reasoning: '推理与数学', instruction: '指令遵循', coding: '编码能力', context: '长上下文', tools: '工具调用' };
  var difficultyNames = { 1: '基础', 2: '中等', 3: '困难' };
  var sets = [], selectedId = '', detail = null, activeDimension = '', editingTaskId = '';
  var listRequest = 0, detailRequest = 0;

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
  function openDialog(el) {
    if (typeof el.showModal === 'function') el.showModal();
    else el.setAttribute('open', '');
  }
  function closeDialog(el) {
    if (typeof el.close === 'function') el.close();
    else el.removeAttribute('open');
  }
  function newEvent(name) { return new CustomEvent(name); }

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
        '<span class="status-badge ' + (set.builtin ? 'info' : 'warning') + '">' + (set.builtin ? '内置' : '自定义') + '</span></span>' +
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

  function renderTask(task, index, total, editable) {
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
    if (task.timeoutMs) tags.push('<span>超时 ' + esc(task.timeoutMs) + 'ms</span>');

    var actions = editable
      ? '<span class="task-card-actions">' +
          '<button type="button" class="task-action" data-move-task="up" data-task-id="' + esc(task.id) + '"' +
            (index === 0 ? ' disabled' : '') + ' title="上移题目" aria-label="上移题目">↑</button>' +
          '<button type="button" class="task-action" data-move-task="down" data-task-id="' + esc(task.id) + '"' +
            (index === total - 1 ? ' disabled' : '') + ' title="下移题目" aria-label="下移题目">↓</button>' +
          '<button type="button" class="task-action" data-edit-task="' + esc(task.id) + '" title="编辑题目" aria-label="编辑题目">编辑</button>' +
          '<button type="button" class="task-action danger" data-delete-task="' + esc(task.id) + '" title="删除题目" aria-label="删除题目">删除</button>' +
        '</span>'
      : '';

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
    if (task.sampleAnswer || task.mockSample) {
      body.push('<details class="task-sample"><summary>' + (task.sampleAnswer ? '示例答案 / 参考输出' : '自动生成的 Mock 参考输出') +
        '</summary><pre class="task-pre">' + esc(task.sampleAnswer || task.mockSample) + '</pre></details>');
    }
    return '<details class="task-card" data-dimension="' + esc(task.dimension) + '">' +
      '<summary><span class="task-index">' + String(index + 1).padStart(2, '0') + '</span>' +
      '<span class="task-title"><strong>' + esc(task.title) + '</strong><small>' + esc(task.id) + '</small></span>' +
      '<span class="task-summary-tag">' + esc(task.dimensionLabel || dimensionNames[task.dimension] || task.dimension) + '</span>' +
      '<span class="task-summary-difficulty" title="难度 ' + esc(difficultyNames[task.difficulty] || '') + '">' + esc(stars) + '</span>' +
      actions + '</summary>' +
      '<div class="task-body">' + body.join('') + '</div></details>';
  }

  function renderDetail() {
    if (!detail) return;
    var editable = !detail.builtin;
    var tasks = detail.tasks || [];
    var counts = {};
    tasks.forEach(function (task) { counts[task.dimension] = (counts[task.dimension] || 0) + 1; });
    var filters = [{ id: '', label: '全部', count: tasks.length }].concat(Object.keys(dimensionNames).map(function (dim) {
      return { id: dim, label: dimensionNames[dim], count: counts[dim] || 0 };
    }).filter(function (item) { return item.count > 0; }));
    var visible = activeDimension ? tasks.filter(function (task) { return task.dimension === activeDimension; }) : tasks;
    var meta = ['共 <b>' + detail.taskCount + '</b> 道题'];
    if (detail.builtin) meta.push('题目版本号 ' + esc(detail.seed));
    else if (detail.updatedAt) meta.push('最近修改 ' + esc(formatDate(detail.updatedAt)));
    var headerActions = editable
      ? '<div class="taskset-head-actions">' +
          '<button class="btn btn-primary btn-sm" type="button" data-add-task><span data-icon="plus"></span>添加题目</button>' +
          '<button class="btn btn-sm btn-text btn-danger" type="button" id="taskset-delete">删除题集</button>' +
        '</div>'
      : '';
    var emptyTasks = '<div class="panel empty taskset-empty-tasks"><h3>' + (tasks.length ? '这个类别还没有题目' : '还没有题目') + '</h3>' +
      '<p>' + (tasks.length ? '请选择其他类别查看题目。' : (editable ? '点击「添加题目」创建第一道题。' : '这套题集暂时没有题目。')) + '</p>' +
      (editable && !tasks.length ? '<button class="btn btn-primary btn-sm" type="button" data-add-task>添加题目</button>' : '') + '</div>';
    detailHost.innerHTML =
      '<header class="panel taskset-head">' +
        '<div class="taskset-head-row"><div>' +
          '<span class="taskset-kicker">' + (detail.builtin ? '内置题集' : '自定义题集') + ' · 编号 ' + esc(detail.id) + ' · 版本 ' + esc(detail.version) + '</span>' +
          '<h2>' + esc(detail.name) + '</h2>' +
          '<p class="taskset-desc">' + esc(detail.description || '暂无说明') + '</p>' +
        '</div>' + headerActions + '</div>' +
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
      '<div class="taskset-tasks">' + (visible.length ? visible.map(function (task, index) {
        var originalIndex = tasks.indexOf(task);
        return renderTask(task, originalIndex >= 0 ? originalIndex : index, tasks.length, editable);
      }).join('') : emptyTasks) + '</div>';
  }

  function applyDetail(set) {
    detail = set;
    selectedId = set.id;
    if (activeDimension && !(set.tasks || []).some(function (task) { return task.dimension === activeDimension; })) activeDimension = '';
    var summary = {};
    Object.keys(set).forEach(function (key) { if (key !== 'tasks') summary[key] = set[key]; });
    var index = sets.findIndex(function (item) { return item.id === set.id; });
    if (index >= 0) sets[index] = summary; else sets.push(summary);
    countNote.textContent = '共 ' + sets.length + ' 套题集';
    renderList();
    renderDetail();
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
        renderEmpty('还没有题集', '可以新建或导入一份题集。');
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
      window.dispatchEvent(newEvent('task-sets-changed'));
      return loadSets('');
    }).catch(function (error) { setMessage(error.message, true); });
  }

  /* ---------------- 题目编辑 ---------------- */
  function nextTaskId() {
    var used = {};
    ((detail && detail.tasks) || []).forEach(function (task) { used[task.id] = true; });
    for (var i = 1; i < 10000; i++) {
      var id = 'task-' + String(i).padStart(3, '0');
      if (!used[id]) return id;
    }
    return 'task-' + Date.now();
  }
  function syncGraderFields() {
    var type = $('task-grading-type').value;
    Array.prototype.forEach.call(document.querySelectorAll('[data-grader-group]'), function (group) {
      group.hidden = group.dataset.graderGroup !== type;
    });
  }
  function openTaskEditor(task) {
    if (!detail || detail.builtin) return;
    taskForm.reset();
    $('task-editor-msg').textContent = '';
    if (task) {
      editingTaskId = task.id;
      $('task-editor-title').textContent = '编辑题目';
      $('task-editor-submit').textContent = '保存修改';
      $('task-id').value = task.id;
      $('task-dimension').value = task.dimension;
      $('task-difficulty').value = String(task.difficulty);
      $('task-title').value = task.title;
      $('task-prompt').value = task.prompt || '';
      $('task-system').value = task.system || '';
      $('task-sample').value = task.sampleAnswer || '';
      $('task-subability').value = task.subAbility || '';
      $('task-difficulty-basis').value = task.difficultyBasis || '';
      $('task-version').value = task.version || '';
      $('task-timeout').value = task.timeoutMs == null ? '' : task.timeoutMs;
      var grading = task.grading && task.grading.type !== 'builtin' ? task.grading : { type: 'exact', expected: '' };
      $('task-grading-type').value = grading.type;
      if (grading.type === 'exact') {
        $('task-exact-expected').value = grading.expected || '';
        $('task-exact-answer').checked = Boolean(grading.fromAnswerLine);
        $('task-exact-case').checked = Boolean(grading.ignoreCase);
        $('task-exact-ws').checked = grading.ignoreWhitespace !== false;
      } else if (grading.type === 'oneOf') {
        $('task-oneof-expected').value = (grading.expected || []).join('\n');
        $('task-oneof-answer').checked = Boolean(grading.fromAnswerLine);
        $('task-oneof-case').checked = Boolean(grading.ignoreCase);
        $('task-oneof-ws').checked = grading.ignoreWhitespace !== false;
      } else if (grading.type === 'contains') {
        $('task-contains-expected').value = (Array.isArray(grading.expected) ? grading.expected : [grading.expected || '']).join('\n');
        $('task-contains-answer').checked = Boolean(grading.fromAnswerLine);
        $('task-contains-case').checked = Boolean(grading.ignoreCase);
      } else if (grading.type === 'regex') {
        $('task-regex-pattern').value = grading.pattern || '';
        $('task-regex-flags').value = grading.flags || '';
      } else if (grading.type === 'json') {
        $('task-json-expected').value = JSON.stringify(grading.expected, null, 2);
      } else if (grading.type === 'number') {
        $('task-number-expected').value = grading.expected;
        $('task-number-tolerance').value = grading.tolerance == null ? '' : grading.tolerance;
        $('task-number-answer').checked = Boolean(grading.fromAnswerLine);
      }
    } else {
      editingTaskId = '';
      $('task-editor-title').textContent = '添加题目';
      $('task-editor-submit').textContent = '添加题目';
      $('task-id').value = nextTaskId();
      $('task-dimension').value = activeDimension || 'reasoning';
      $('task-difficulty').value = '2';
      $('task-grading-type').value = 'exact';
    }
    syncGraderFields();
    openDialog(taskDialog);
    $('task-title').focus();
  }
  function closeTaskEditor() { closeDialog(taskDialog); }

  function linesOf(id) {
    return $(id).value.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
  }
  function readTaskEditor() {
    var id = $('task-id').value.trim();
    var title = $('task-title').value.trim();
    var prompt = $('task-prompt').value.trim();
    if (!id) throw Error('请填写题目编号。');
    if (!title) throw Error('请填写标题。');
    if (!prompt) throw Error('请填写题目提示词。');
    var task = {
      id: id,
      dimension: $('task-dimension').value,
      title: title,
      difficulty: Number($('task-difficulty').value),
      prompt: prompt
    };
    var optional = [
      ['system', 'task-system'], ['sampleAnswer', 'task-sample'], ['subAbility', 'task-subability'],
      ['difficultyBasis', 'task-difficulty-basis'], ['version', 'task-version']
    ];
    optional.forEach(function (pair) {
      var value = $(pair[1]).value.trim();
      if (value) task[pair[0]] = value;
    });
    var timeout = $('task-timeout').value.trim();
    if (timeout) task.timeoutMs = Number(timeout);
    var type = $('task-grading-type').value;
    if (type === 'exact') {
      task.grading = {
        type: 'exact', expected: $('task-exact-expected').value,
        fromAnswerLine: $('task-exact-answer').checked,
        ignoreCase: $('task-exact-case').checked,
        ignoreWhitespace: $('task-exact-ws').checked
      };
    } else if (type === 'oneOf') {
      var options = linesOf('task-oneof-expected');
      if (!options.length) throw Error('请至少填写一个可接受答案。');
      task.grading = {
        type: 'oneOf', expected: options,
        fromAnswerLine: $('task-oneof-answer').checked,
        ignoreCase: $('task-oneof-case').checked,
        ignoreWhitespace: $('task-oneof-ws').checked
      };
    } else if (type === 'contains') {
      var needles = linesOf('task-contains-expected');
      if (!needles.length) throw Error('请至少填写一个必须包含的关键词。');
      task.grading = {
        type: 'contains', expected: needles.length === 1 ? needles[0] : needles,
        fromAnswerLine: $('task-contains-answer').checked,
        ignoreCase: $('task-contains-case').checked
      };
    } else if (type === 'regex') {
      var pattern = $('task-regex-pattern').value.trim();
      if (!pattern) throw Error('请填写正则表达式模式。');
      var flags = $('task-regex-flags').value.trim();
      task.grading = { type: 'regex', pattern: pattern };
      if (flags) task.grading.flags = flags;
    } else if (type === 'json') {
      var rawJson = $('task-json-expected').value.trim();
      if (!rawJson) throw Error('请填写预期 JSON。');
      try { task.grading = { type: 'json', expected: JSON.parse(rawJson) }; }
      catch (error) { throw Error('预期 JSON 格式错误：' + error.message); }
    } else if (type === 'number') {
      var expectedText = $('task-number-expected').value.trim();
      if (!expectedText) throw Error('请填写预期数字。');
      var expected = Number(expectedText);
      if (!Number.isFinite(expected)) throw Error('预期数字必须是有效数字。');
      task.grading = { type: 'number', expected: expected, fromAnswerLine: $('task-number-answer').checked };
      var toleranceText = $('task-number-tolerance').value.trim();
      if (toleranceText) {
        var tolerance = Number(toleranceText);
        if (!Number.isFinite(tolerance) || tolerance < 0) throw Error('允许误差必须是不小于 0 的数字。');
        task.grading.tolerance = tolerance;
      }
    }
    return task;
  }

  function deleteTask(taskId) {
    if (!detail || detail.builtin) return;
    var task = (detail.tasks || []).find(function (item) { return item.id === taskId; });
    if (!task) return;
    if (!window.confirm('删除题目「' + task.title + '」？')) return;
    var setId = detail.id;
    fetch('/api/task-sets/' + encodeURIComponent(setId) + '/tasks/' + encodeURIComponent(taskId), { method: 'DELETE' })
      .then(readJson).then(function (data) {
        applyDetail(data.set);
        setMessage('题目「' + task.title + '」已删除。');
        window.dispatchEvent(newEvent('task-sets-changed'));
      }).catch(function (error) { setMessage(error.message, true); });
  }
  function moveTask(taskId, direction) {
    if (!detail || detail.builtin) return;
    var tasks = (detail.tasks || []).slice();
    var index = tasks.findIndex(function (task) { return task.id === taskId; });
    var target = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || target < 0 || target >= tasks.length) return;
    var swapped = tasks[index]; tasks[index] = tasks[target]; tasks[target] = swapped;
    var taskIds = tasks.map(function (task) { return task.id; });
    fetch('/api/task-sets/' + encodeURIComponent(detail.id) + '/order', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ taskIds: taskIds })
    }).then(readJson).then(function (data) {
      applyDetail(data.set);
      setMessage('已调整题目顺序。');
    }).catch(function (error) { setMessage(error.message, true); });
  }

  /* ---------------- 导入与新建 ---------------- */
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
    openDialog(dialog);
    $('taskset-json').focus();
  }
  function closeImport() { closeDialog(dialog); }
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
      setMessage('已导入题集「' + data.set.name + '」，可以继续添加或调整题目。');
      window.dispatchEvent(newEvent('task-sets-changed'));
      return loadSets(data.set.id);
    }).catch(function (error) {
      msg.textContent = error.message;
    }).finally(function () { submit.disabled = false; });
  });

  function openCreate() {
    createForm.reset();
    $('taskset-create-msg').textContent = '';
    openDialog(createDialog);
    $('taskset-create-name').focus();
  }
  function closeCreate() { closeDialog(createDialog); }
  $('taskset-create-open').addEventListener('click', openCreate);
  $('taskset-create-close').addEventListener('click', closeCreate);
  $('taskset-create-cancel').addEventListener('click', closeCreate);
  createForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var name = $('taskset-create-name').value.trim();
    var msg = $('taskset-create-msg'), submit = $('taskset-create-submit');
    if (!name) { msg.textContent = '请填写题集名称。'; return; }
    var body = { name: name, tasks: [] };
    var description = $('taskset-create-desc').value.trim();
    if (description) body.description = description;
    var version = $('taskset-create-version').value.trim();
    if (version) body.version = version;
    msg.textContent = '';
    submit.disabled = true;
    fetch('/api/task-sets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(readJson).then(function (data) {
      closeCreate();
      setMessage('已创建题集「' + data.set.name + '」，现在可以添加题目。');
      window.dispatchEvent(newEvent('task-sets-changed'));
      return loadSets(data.set.id).then(function () {
        if (detail && detail.id === data.set.id) openTaskEditor(null);
      });
    }).catch(function (error) {
      msg.textContent = error.message;
    }).finally(function () { submit.disabled = false; });
  });

  $('task-editor-close').addEventListener('click', closeTaskEditor);
  $('task-editor-cancel').addEventListener('click', closeTaskEditor);
  $('task-grading-type').addEventListener('change', syncGraderFields);
  taskForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!detail || detail.builtin) return;
    var msg = $('task-editor-msg'), submit = $('task-editor-submit');
    var task;
    try { task = readTaskEditor(); }
    catch (error) { msg.textContent = error.message; return; }
    msg.textContent = '';
    var editing = editingTaskId;
    var setId = detail.id;
    var url = '/api/task-sets/' + encodeURIComponent(setId) + '/tasks' + (editing ? '/' + encodeURIComponent(editing) : '');
    submit.disabled = true;
    fetch(url, {
      method: editing ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(task)
    }).then(readJson).then(function (data) {
      closeTaskEditor();
      activeDimension = '';
      applyDetail(data.set);
      setMessage((editing ? '已保存题目「' : '已添加题目「') + task.title + '」。');
      window.dispatchEvent(newEvent('task-sets-changed'));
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
    var target = event.target;
    if (!target || !target.closest) return;
    var move = target.closest('[data-move-task]');
    if (move) {
      event.preventDefault(); event.stopPropagation();
      moveTask(move.dataset.taskId, move.dataset.moveTask);
      return;
    }
    var edit = target.closest('[data-edit-task]');
    if (edit) {
      event.preventDefault(); event.stopPropagation();
      var task = ((detail && detail.tasks) || []).find(function (item) { return item.id === edit.dataset.editTask; });
      if (task) openTaskEditor(task);
      return;
    }
    var remove = target.closest('[data-delete-task]');
    if (remove) {
      event.preventDefault(); event.stopPropagation();
      deleteTask(remove.dataset.deleteTask);
      return;
    }
    if (target.closest('[data-add-task]')) { openTaskEditor(null); return; }
    var filter = target.closest('[data-filter]');
    if (filter) { activeDimension = filter.dataset.filter || ''; renderDetail(); return; }
    if (target.closest('#taskset-expand')) {
      Array.prototype.forEach.call(detailHost.querySelectorAll('details.task-card'), function (el) { el.open = true; });
      return;
    }
    if (target.closest('#taskset-collapse')) {
      Array.prototype.forEach.call(detailHost.querySelectorAll('details.task-card'), function (el) { el.open = false; });
      return;
    }
    if (target.closest('#taskset-delete')) { deleteSelected(); return; }
    var retry = target.closest('[data-detail-retry]');
    if (retry) selectSet(retry.dataset.detailRetry);
  });

  $('taskset-schema-example').textContent = JSON.stringify(sampleDocument, null, 2);
  window.Admin.onView('tasksets', function () { loadSets(); });
})();
