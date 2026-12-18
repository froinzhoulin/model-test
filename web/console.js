(function () {
  var state = null;
  var editingId = null;
  var pollTimer = null;
  var isRunning = false;
  var isStarting = false;
  var historyRuns = [];
  var historyPage = 1, historyPages = 1, historyRequest = 0, overviewRequest = 0, historySearchTimer;
  var presets = [], presetBusy = false, presetsRequest = 0, draftReady = false, appliedPlan = false;
  var planTaskIds, planWarnings = [], planAction = 0;
  var planFields = { profile: 'r-profile', repeat: 'r-repeat', concurrency: 'r-conc', temperature: 'r-temp',
    seed: 'r-seed', seeds: 'r-seeds', maxTokens: 'r-tokens', maxRetries: 'r-retries',
    requestTimeoutMs: 'r-request-timeout', taskTimeoutMs: 'r-task-timeout',
    providerConcurrency: 'r-provider-conc', maxCost: 'r-maxcost' };
  var formReturnFocus = null;
  var logRunId = '', logEvents = [], logSeq = 0, logCount = 0, logRenderKey = '', logGap = false;
  var pollInFlight = false;

  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var abilityNames = { reasoning: '推理与数学', instruction: '按要求回答', coding: '写代码', context: '阅读长文', tools: '使用工具' };
  function modelName(id) {
    return state?.models.find(function (m) { return m.id === id; })?.label || id;
  }
  function reportPage(id) { return '/reports?run=' + encodeURIComponent(id); }
  function explain(message) {
    var msg = String(message || '');
    if (/401|403|密钥|apiKey|API key|环境变量/i.test(msg)) return '无法使用此密钥，请检查密钥和服务地址。';
    if (/429|限流/.test(msg)) return '现在使用的人太多，请稍后再试。';
    if (/超时|timeout/i.test(msg)) return '等待时间过长，请稍后再试或调长等待时间。';
    if (/币种|货币/.test(msg)) return '请为所有模型选择同一种货币。';
    if (/未配置单价/.test(msg)) return '限制费用前，请先在模型管理里填写每个模型的价格。';
    if (/预算达到|费用上限|超出请求上限/.test(msg)) return '已达到费用或回答长度限制，请在报告中查看详情。';
    if (/取消|待续跑/.test(msg)) return '测试已停止，已完成的回答会保留。';
    if (/网络|fetch|ECONN|HTTP|ENOTFOUND/i.test(msg)) return '连接失败，请检查服务地址和网络后重试。';
    return msg.replace(/评测/g, '测试').replace(/并发/g, '同时作答数').replace(/采样/g, '回答')
      .replace(/种子/g, '题目版本号').replace(/温度/g, '回答变化程度').replace(/维度/g, '题目类别')
      .replace(/供应商/g, '服务商').replace(/端点|baseUrl/g, '服务地址').replace(/参数/g, '设置');
  }
  function api(path, method, body) {
    var opts = { method: method || 'GET', headers: {} };
    if (body !== undefined) {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(explain(j.error || ('HTTP ' + r.status)));
        return j;
      });
    });
  }

  /* ---------------- 渲染：模型列表 ---------------- */
  function renderModels(models) {
    var configured = models.filter(function (m) { return m.provider === 'mock' || m.provider === 'ollama' || m.keySource === 'inline' || m.keySource === 'env'; }).length;
    $('overview-model-count').textContent = models.length;
    $('overview-model-note').textContent = configured + ' 个已设置好' + (configured < models.length ? '，' + (models.length - configured) + ' 个待设置' : '');
    drawModelRows(models);
    renderRunModels(models);
  }

  function drawModelRows(models) {
    var list = $('model-list');
    var query = $('model-search').value.trim().toLowerCase();
    var provider = $('model-provider-filter').value;
    var visible = models.filter(function (m) {
      return (!provider || m.provider === provider) && (!query || [m.label, m.id, m.model, m.baseUrl].join(' ').toLowerCase().includes(query));
    });
    $('modelcount').textContent = visible.length + ' / ' + models.length + ' 个模型';
    if (!visible.length) {
      list.innerHTML = '<tr><td colspan="5"><div class="empty">' + (models.length ? '没有匹配的模型，请调整名称或服务商。' : '还没有添加模型，点击右上角「添加模型」开始。') + '</div></td></tr>';
      return;
    }
    list.innerHTML = visible.map(function (m) {
      var usable = m.provider === 'mock' || m.provider === 'ollama' || m.keySource === 'inline' || m.keySource === 'env';
      var keyText = m.provider === 'mock' || m.provider === 'ollama' ? '无需密钥' : m.keySource === 'none' ? '未填写密钥'
        : m.keySource === 'env-missing' ? '请检查密钥来源' + esc(m.keyHint)
        : (m.keySource === 'env' ? '密钥来自本机设置 ' + esc(m.keyHint) : '密钥已保存 ' + esc(m.keyHint));
      var protocol = { openai: 'OpenAI 等', anthropic: 'Anthropic', ollama: 'Ollama', mock: '模拟模型' }[m.provider] || m.provider;
      return '<tr><td><div class="model-identity"><span class="model-avatar" aria-hidden="true">' + esc((m.label || m.model).slice(0, 1).toUpperCase()) + '</span><div><strong>' + esc(m.label) + '</strong><small>' + esc(m.id) + '</small></div></div><div class="probe" data-probe="' + esc(m.id) + '"></div></td>' +
        '<td><span class="status-badge neutral">' + esc(protocol) + '</span></td>' +
        '<td><strong>' + esc(m.model) + '</strong><small class="endpoint">' + esc(m.baseUrl || (m.provider === 'mock' ? '离线自测' : '默认地址')) + '</small></td>' +
        '<td><span class="status-badge' + (usable ? '' : ' warning') + '">' + (usable ? '已设置好' : '待设置') + '</span><small>' + keyText + '</small></td>' +
        '<td><div class="row-actions"><button class="btn btn-sm btn-text" data-act="edit" data-id="' + esc(m.id) + '">编辑</button><button class="btn btn-sm btn-text" data-act="test" data-id="' + esc(m.id) + '">检查连接</button><button class="btn btn-sm btn-text btn-danger" data-act="del" data-id="' + esc(m.id) + '">删除</button></div></td></tr>';
    }).join('');
  }
  $('model-search').addEventListener('input', function () { if (state) drawModelRows(state.models); });
  $('model-provider-filter').addEventListener('change', function () { if (state) drawModelRows(state.models); });

  /* ---------------- 渲染：运行区 ---------------- */
  var selected = Object.create(null);

  function renderRunModels(models) {
    var box = $('run-models');
    if (!models.length) {
      box.innerHTML = '<span class="note">暂无模型，<a href="/#models">前往模型管理添加</a>。</span>';
      updateEstimate();
      return;
    }
    box.innerHTML = models.map(function (m) {
      if (!(m.id in selected)) selected[m.id] = !appliedPlan;
      return '<label class="check"><input type="checkbox" data-model="' + esc(m.id) + '"' +
        (selected[m.id] ? ' checked' : '') + '>' + esc(m.label) + '</label>';
    }).join('');
    updateEstimate();
  }

  function renderDims(dims) {
    $('run-dims').innerHTML = dims.map(function (d) {
      return '<label class="check"><input type="checkbox" data-dim="' + esc(d.id) + '" checked>' + esc(abilityNames[d.id] || d.label) + '</label>';
    }).join('');
    updateEstimate();
  }

  function picked(selector, attr) {
    return Array.prototype.slice.call(document.querySelectorAll(selector))
      .filter(function (el) { return el.checked; })
      .map(function (el) { return el.getAttribute(attr); });
  }

  function missingModels() {
    return Object.keys(selected).filter(function (id) { return selected[id] && !state.models.some(function (m) { return m.id === id; }); });
  }

  function planNotice() {
    var missing = missingModels();
    var notes = planWarnings.concat(missing.length ? ['以下模型已被删除，请移除后重新选择：' + missing.join('、')] : []);
    $('plan-notice').hidden = !notes.length;
    $('plan-notice-text').textContent = notes.join(' ');
    $('plan-drop-missing').hidden = !missing.length;
    $('task-scope').hidden = !planTaskIds;
    $('task-scope-text').textContent = planTaskIds ? '沿用指定题目：' + planTaskIds.join('、') : '';
  }

  function readPlan() {
    var plan = { modelIds: Object.keys(selected).filter(function (id) { return selected[id]; }), dimensions: picked('input[data-dim]', 'data-dim') };
    Object.keys(planFields).forEach(function (key) {
      var value = $(planFields[key]).value.trim();
      if (key === 'profile') plan[key] = value;
      else if (key === 'seeds') { if (value) plan.seeds = value.split(',').map(function (s) { return Number(s.trim()); }); }
      else if (value) plan[key] = Number(value) * (key.endsWith('TimeoutMs') ? 1000 : 1);
    });
    if (planTaskIds) plan.taskIds = planTaskIds.slice();
    return plan;
  }

  function planError() {
    if (!state) return '正在读取设置';
    if (missingModels().length) return '请先处理已删除的模型';
    if (!picked('input[data-model]', 'data-model').length || !picked('input[data-dim]', 'data-dim').length) return '请至少选择一个模型和一类题目';
    var required = ['r-repeat', 'r-conc', 'r-seed'];
    var invalid = Object.values(planFields).find(function (id) { return !$(id).checkValidity() || (required.includes(id) && !$(id).value.trim()); });
    if (invalid) return '请检查「' + document.querySelector('label[for="' + invalid + '"]').textContent + '」的数值范围';
    var seedText = $('r-seeds').value.trim();
    if (seedText) {
      var parts = seedText.split(','), seeds = parts.map(function (s) { return Number(s.trim()); });
      if (parts.some(function (s) { return !s.trim(); }) || seeds.length > 10 || !seeds.every(Number.isSafeInteger) || new Set(seeds).size !== seeds.length) return '版本号要用不同的整数，最多 10 个';
    }
    if (!Number.isSafeInteger(Number($('r-seed').value))) return '请填写较短的整数作为题目版本号';
    return '';
  }

  function draftKey() { return 'model-test-plan-v1:' + state.configPath; }
  function saveDraft() {
    if (!draftReady || !state) return;
    var fields = {};
    Object.values(planFields).forEach(function (id) { fields[id] = $(id).value; });
    try {
      localStorage.setItem(draftKey(), JSON.stringify({ version: 1, fields: fields,
        modelIds: Object.keys(selected).filter(function (id) { return selected[id]; }),
        dimensions: picked('input[data-dim]', 'data-dim'), taskIds: planTaskIds }));
      $('draft-status').textContent = '草稿已自动保存到当前浏览器。';
    } catch { $('draft-status').textContent = '当前浏览器无法保存草稿，请将设置保存为模板。'; }
  }

  function applyPlan(plan, fields) {
    appliedPlan = true;
    selected = Object.create(null);
    (plan.modelIds || []).forEach(function (id) { selected[id] = true; });
    planTaskIds = plan.taskIds?.length ? plan.taskIds.slice() : undefined;
    Object.keys(planFields).forEach(function (key) {
      var id = planFields[key], value = plan[key];
      $(id).value = fields && typeof fields[id] === 'string' ? fields[id]
        : key === 'seeds' ? (value || []).join(',')
        : value === undefined ? '' : key.endsWith('TimeoutMs') ? value / 1000 : value;
      if (key === 'profile' && !$(id).value) $(id).value = 'full';
      if (['maxTokens', 'temperature', 'maxRetries', 'requestTimeoutMs', 'taskTimeoutMs'].includes(key)) $(id).placeholder = '使用默认设置';
    });
    renderRunModels(state.models);
    document.querySelectorAll('input[data-dim]').forEach(function (el) { el.checked = !plan.dimensions || plan.dimensions.includes(el.dataset.dim); });
    $('r-profile').dispatchEvent(new Event('change'));
    updateEstimate();
    saveDraft();
  }

  function initializeDraft() {
    if (draftReady) return;
    draftReady = true;
    try {
      var draft = JSON.parse(localStorage.getItem(draftKey()) || 'null');
      if (!draft) return;
      if (draft.version !== 1 || !draft.fields || !Array.isArray(draft.modelIds) || !Array.isArray(draft.dimensions) ||
          [draft.modelIds, draft.dimensions, draft.taskIds || []].some(function (list) { return !Array.isArray(list) || list.some(function (v) { return typeof v !== 'string'; }); })) throw Error('草稿格式不兼容');
      applyPlan(draft, draft.fields);
      $('draft-status').textContent = '已恢复上次编辑的测试草稿。';
    } catch { $('draft-status').textContent = '上次草稿无法恢复，当前使用默认设置。'; }
  }

  function renderPresets(preferred) {
    var current = preferred === undefined ? $('preset-select').value : preferred;
    $('preset-select').innerHTML = '<option value="">选择模板…</option>' + presets.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join('');
    $('preset-select').value = presets.some(function (p) { return p.id === current; }) ? current : '';
    presetButtons();
  }
  function presetButtons() {
    var chosen = !!$('preset-select').value;
    ['preset-load', 'preset-delete', 'preset-update'].forEach(function (id) { $(id).disabled = presetBusy || !chosen; });
    $('preset-save').disabled = presetBusy || !state;
    $('preset-select').disabled = presetBusy;
  }
  function loadPresets() {
    if (presetBusy) return Promise.resolve();
    var request = ++presetsRequest;
    return api('/api/presets').then(function (data) {
      if (request !== presetsRequest) return;
      presets = data.presets; renderPresets();
    }).catch(function (error) { if (request === presetsRequest) $('preset-message').textContent = '模板读取失败：' + error.message; });
  }
  $('preset-select').addEventListener('change', function () {
    var preset = presets.find(function (p) { return p.id === $('preset-select').value; });
    $('preset-name').value = preset ? preset.name : '';
    presetButtons();
  });
  $('preset-load').addEventListener('click', function () {
    var preset = presets.find(function (p) { return p.id === $('preset-select').value; });
    if (!preset || !state) return;
    planAction++; planWarnings = []; applyPlan(preset.plan);
    $('preset-message').textContent = '已加载「' + preset.name + '」，确认设置后可开始测试。';
  });
  function savePreset(update) {
    if (presetBusy) return;
    var error = planError(), name = $('preset-name').value.trim(), id = $('preset-select').value;
    if (error || !name || update && !id) { $('preset-message').textContent = error || '请填写模板名称并选择要更新的模板。'; return; }
    presetBusy = true; presetsRequest++; presetButtons();
    api(update ? '/api/presets/' + encodeURIComponent(id) : '/api/presets', update ? 'PUT' : 'POST', { name: name, plan: readPlan() }).then(function (data) {
      presets = data.presets; renderPresets(data.preset.id);
      $('preset-message').textContent = '已' + (update ? '更新' : '保存') + '模板「' + data.preset.name + '」。';
    }).catch(function (e) { $('preset-message').textContent = e.message; }).finally(function () { presetBusy = false; presetButtons(); });
  }
  $('preset-save').addEventListener('click', function () { savePreset(false); });
  $('preset-update').addEventListener('click', function () { savePreset(true); });
  $('preset-delete').addEventListener('click', function () {
    var preset = presets.find(function (p) { return p.id === $('preset-select').value; });
    if (!preset || presetBusy || !confirm('删除模板「' + preset.name + '」？')) return;
    presetBusy = true; presetsRequest++; presetButtons();
    api('/api/presets/' + encodeURIComponent(preset.id), 'DELETE').then(function (data) {
      presets = data.presets; renderPresets(''); $('preset-name').value = '';
      $('preset-message').textContent = '模板已删除。';
    }).catch(function (e) { $('preset-message').textContent = e.message; }).finally(function () { presetBusy = false; presetButtons(); });
  });
  $('draft-reset').addEventListener('click', function () {
    if (!state) return;
    planAction++; planWarnings = [];
    applyPlan({ modelIds: state.models.map(function (m) { return m.id; }), profile: 'full', repeat: 3, concurrency: 3,
      temperature: 0, seed: 20260101, maxTokens: 8192, maxRetries: 1, requestTimeoutMs: 60000, taskTimeoutMs: 180000 });
    $('preset-select').value = ''; $('preset-name').value = ''; presetButtons();
    $('draft-status').textContent = '已重置为默认测试设置，并保存新草稿。';
  });
  $('plan-drop-missing').addEventListener('click', function () { missingModels().forEach(function (id) { delete selected[id]; }); updateEstimate(); saveDraft(); });
  $('task-scope-clear').addEventListener('click', function () { planTaskIds = undefined; updateEstimate(); saveDraft(); });

  function updateEstimate() {
    if (!state) return;
    planNotice();
    var models = picked('input[data-model]', 'data-model');
    var dims = picked('input[data-dim]', 'data-dim');
    var perModel = 0;
    var profile = state.tasks.profiles[$('r-profile').value];
    if (!profile) {
      $('taskcount').textContent = '—';
      $('plan-profile').textContent = '—';
      $('plan-models').textContent = '—';
      $('plan-tasks').textContent = '—';
      $('plan-repeat').textContent = '—';
      $('plan-samples').textContent = '—';
      $('estimate').textContent = '请选择一个可用的题集。';
      $('run-btn').disabled = true;
      return;
    }
    var byDim = profile.byDimension;
    var labels = { reasoning: '推理与数学', instruction: '指令遵循', coding: '编码能力', context: '长上下文', tools: '工具调用' };
    var seedText=$('r-seeds').value.trim();
    var seeds=seedText?seedText.split(',').map(function(s){return Number(s.trim());}):[];
    var valid=!seedText||(seeds.length<=10&&seeds.every(Number.isSafeInteger)&&new Set(seeds).size===seeds.length);
    dims.forEach(function (d) { perModel += (byDim[labels[d]] || 0)+Math.max(0,seeds.length-1)*(profile.seededByDimension[labels[d]]||0); });
    if (planTaskIds) perModel = dims.reduce(function (total, dim) {
      var tasks = (profile.catalog || []).filter(function (t) { return t.dimension === dim && planTaskIds.includes(t.id); });
      if ($('r-profile').value === 'quick') tasks = tasks.slice(0, 2);
      return total + tasks.reduce(function (n, t) { return n + 1 + (t.seeded ? Math.max(0, seeds.length - 1) : 0); }, 0);
    }, 0);
    var repeat = Number($('r-repeat').value);
    var validRepeat = Number.isSafeInteger(repeat) && repeat >= 1 && repeat <= 100;
    var calls = valid && validRepeat ? models.length * perModel * repeat : 0;
    $('taskcount').textContent = valid ? perModel + ' 道题' : '—';
    $('plan-profile').textContent = $('r-profile').selectedOptions[0].textContent.split(' · ')[0];
    $('plan-models').textContent = models.length + ' 个';
    $('plan-tasks').textContent = valid ? perModel + ' 题' : '—';
    $('plan-repeat').textContent = validRepeat ? repeat + ' 次' : '—';
    $('plan-samples').textContent = valid && validRepeat ? calls.toLocaleString('zh-CN') : '—';
    var error = planError();
    if (error || !valid || !validRepeat) {
      $('estimate').textContent = error || '请检查回答次数和题目版本';
      $('run-btn').disabled = true;
      return;
    }
    $('estimate').textContent = calls ? models.length + ' 个模型 × ' + perModel + ' 道题 × ' + repeat + ' 次' : '所选类别没有题目，请换一类试试。';
    $('run-btn').disabled = calls === 0 || isRunning || isStarting;
  }

  /* ---------------- 运行状态 ---------------- */
  function stepTitle(event) {
    if (event.kind === 'attempt_end') {
      if (event.error) return '本次作答未完成';
      return (event.passed ? '通过' : '未通过') + ' · 得分 ' + Math.round(event.score * 100) + '%';
    }
    return ({
      attempt_start: '开始答题', model_start: '等待模型回答', model_end: '已收到回答',
      http_end: event.error ? '连接未成功' : '已收到服务商回复',
      tool_start: '开始使用工具', tool_end: event.error ? '工具使用失败' : '已收到工具结果',
      reasoning: '模型的思考过程', grader_start: '正在检查答案', error: '遇到问题'
    })[event.kind] || '答题进度';
  }

  function renderLogs(run) {
    if (run) {
      if (logRunId !== run.runId) {
        logRunId = run.runId || ''; logEvents = []; logSeq = 0; logGap = false; logRenderKey = '';
        $('log-model').innerHTML = '<option value="">全部模型</option>';
      }
      (run.events || []).forEach(function (event) {
        if (event.seq <= logSeq) return;
        if (event.seq > logSeq + 1) logGap = true;
        logEvents.push(event); logSeq = event.seq;
        if (!Array.from($('log-model').options).some(function (option) { return option.value === event.modelId; })) {
          var option = document.createElement('option'); option.value = event.modelId; option.textContent = modelName(event.modelId);
          $('log-model').appendChild(option);
        }
      });
      logCount = run.eventCount || 0;
      if (logEvents.length > 500) logEvents = logEvents.slice(-500);
      $('log-download').hidden = !run.logUrl || !logCount;
      if (run.logUrl) $('log-download').href = run.logUrl;
    }
    var model = $('log-model').value, kind = $('log-kind').value;
    var key = [logRunId, logSeq, model, kind, logCount].join('|');
    if (key === logRenderKey) return;
    logRenderKey = key;
    var list = $('log-events'), top = list.scrollTop;
    var follow = list.scrollHeight - top - list.clientHeight < 50;
    var expanded = new Set(Array.from(list.querySelectorAll('details[open]')).map(function (el) { return el.getAttribute('data-seq'); }));
    var visible = logEvents.filter(function (e) {
      return (!model || e.modelId === model) && (!kind || (kind === 'tool' ? e.kind.indexOf('tool_') === 0 : kind === 'error' ? e.error || e.kind === 'error' || e.passed === false : e.kind === 'reasoning'));
    });
    $('log-count').textContent = '已记录 ' + logCount + ' 条 · 当前显示 ' + visible.length + ' 条' +
      (logGap || logCount > logEvents.length ? ' · 可下载完整记录查看更早的内容' : '');
    list.innerHTML = visible.map(function (e) {
      var time = new Date(e.at).toLocaleTimeString('zh-CN', {hour12:false});
      var meta = time + ' · ' + modelName(e.modelId) + ' · ' + (e.taskTitle || e.taskId) + ' · 第 ' + e.attempt + '/' + e.attempts + ' 次回答' + (e.round ? ' · 第 ' + e.round + ' 轮' : '');
      var detail = '<div class="log-detail"><div>' + esc(e.taskTitle) + '</div>';
      if (e.callId) detail += '<div class="hint">步骤编号 ' + esc(e.callId) + '</div>';
      if (e.arguments !== undefined) detail += '<b>发送给工具的内容</b><pre>' + esc(e.arguments) + '</pre>';
      if (e.content && ['reasoning', 'tool_end', 'model_end'].includes(e.kind)) detail += '<b>' + (e.kind === 'reasoning' ? '模型给出的思考过程' : e.kind === 'tool_end' ? '工具的回答' : e.kind === 'model_end' ? '模型的回答' : '详情') + '</b><pre>' + esc(e.content) + '</pre>';
      if (e.error) detail += '<b>错误信息</b><pre>' + esc(explain(e.error)) + '</pre>';
      if (e.usage) detail += '<div class="hint">计费用量 · 提问 ' + esc(e.usage.promptTokens == null ? '未知' : e.usage.promptTokens) + ' / 回答 ' + esc(e.usage.completionTokens == null ? '未知' : e.usage.completionTokens) + '</div>';
      if (e.truncated) detail += '<p class="hint">这条内容过长，只保留了前面的部分。</p>';
      return '<details class="log-event' + (e.error || e.passed === false ? ' is-error' : e.kind.indexOf('tool_') === 0 ? ' is-tool' : '') + '" data-seq="' + e.seq + '"' + (expanded.has(String(e.seq)) ? ' open' : '') + '><summary><span class="log-meta">' + esc(meta) + '</span><span class="log-title">' + esc(stepTitle(e)) + '</span>' + (e.durationMs === undefined ? '' : ' · ' + (e.durationMs / 1000).toFixed(2) + 's') + '</summary>' + detail + '</div></details>';
    }).join('') || '<p class="hint">' + (kind || model ? '当前筛选没有记录。' : '测试准备中，稍后会显示答题过程…') + '</p>';
    list.scrollTop = follow ? list.scrollHeight : top;
  }

  $('log-model').addEventListener('change', function () { renderLogs(); });
  $('log-kind').addEventListener('change', function () { renderLogs(); });

  function renderRun(run) {
    var running = run.status === 'running';
    isRunning = running;
    $('stop-btn').hidden = !running;
    window.Admin.setRunState(run);
    $('overview-run-state').textContent = running ? '测试中' : run.status === 'error' ? '测试失败' : run.status === 'done' ? (run.stopped ? '已停止' : '已完成') : '空闲';
    $('overview-run-state').dataset.state = run.stopped ? 'stopped' : run.status;
    $('overview-run-link').href = run.reportUrl ? reportPage(run.runId) : run.status === 'idle' ? '/#experiment' : '/#activity';
    $('overview-run-link').textContent = run.reportUrl ? '查看本次报告' : run.status === 'idle' ? '新建一次测试' : '查看答题进度';
    $('activity-empty').hidden = run.status !== 'idle';
    $('activity-panel').hidden = run.status === 'idle';
    $('active-run-title').textContent = running ? '正在测试' : run.status === 'error' ? '测试未能完成' : run.stopped ? '测试已停止' : '测试已完成';
    $('active-run-id').textContent = run.runId || '正在准备测试';

    if (run.status === 'idle') {
      $('progress').hidden = true;
      updateEstimate();
      return;
    }

    $('progress').hidden = false;
    renderLogs(run);
    var pct = run.total ? Math.round((run.done / run.total) * 100) : 0;
    $('bar').style.width = pct + '%';
    $('prog-text').textContent = run.done + ' / ' + run.total + '（' + pct + '%）';
    $('prog-time').textContent = ((run.elapsedMs || 0) / 1000).toFixed(1) + 's';
    if (run.cost) {
      var costText = '已用约 ' + Number(run.cost.spent).toFixed(6) + ' ' + run.cost.currency +
        ' · 正在作答的预计花费 ' + Number(run.cost.reserved).toFixed(6) +
        ' · 上限 ' + Number(run.cost.maxCost).toFixed(6);
      if (run.cost.unknownChargedCost > 0) costText += ' · 其中按最高价格估算的部分为 ' + Number(run.cost.unknownChargedCost).toFixed(6);
      $('run-cost').textContent = costText;
      $('run-cost').hidden = false;
    } else {
      $('run-cost').hidden = true;
    }

    $('feed').innerHTML = (run.recent || []).slice().reverse().map(function (r) {
      var cls = r.error ? 'err' : (r.passed ? 'pass' : 'fail');
      var mark = cls === 'err' ? '!' : (r.passed ? '✓' : '○');
      return '<li><span class="st ' + cls + '">' + mark + '</span>' +
        '<span class="tid">' + esc(r.taskId) + '</span>' +
        '<span class="tid" style="width:110px">' + esc(modelName(r.modelId)) + '</span>' +
        '<span class="det">' + (r.error ? '未能完成' : r.passed ? '通过' : '未通过') + '</span></li>';
    }).join('');

    if (run.error) {
      $('run-error').hidden = false;
      $('run-error').textContent = run.error ? explain(run.error) : '';
    }

    if (run.status === 'done' && run.summary) {
      $('summary').hidden = false;
      $('run-report').hidden = !run.reportUrl;
      if (run.reportUrl) $('run-report').href = reportPage(run.runId);
      $('run-report').textContent = run.summary.length > 1 ? '查看模型对比报告' : '查看测试报告';
      $('sum-body').innerHTML = run.summary.map(function (s) {
        return '<tr><td>' + esc(modelName(s.modelId)) + '</td>' +
          '<td class="num"><span class="score">' + (s.score * 100).toFixed(1) + '</span>%</td>' +
          '<td class="num">' + s.passed + ' / ' + s.total + '</td></tr>';
      }).join('');
      $('files').innerHTML = (run.files || []).filter(function (f) {
        return f.url.endsWith('/analysis.json');
      }).map(function (f) { return '<a href="' + esc(f.url) + '" download>下载得分数据</a>'; }).join('');
      if (run.stopped) {
        $('run-error').hidden = false;
        $('run-error').textContent = run.error ? explain(run.error) : '' || '测试已停止，报告中保留了已完成的回答。';
      }
    } else {
      $('summary').hidden = true;
    }
    updateEstimate();
  }

  function poll() {
    if (pollInFlight) return;
    pollInFlight = true;
    api('/api/run?after=' + logSeq + '&runId=' + encodeURIComponent(logRunId)).then(function (run) {
      renderRun(run);
      if (run.status !== 'running' && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
        refreshState().then(function () {
          renderRun(run);
          if (document.body.dataset.activeView === 'reports') window.Admin.refreshView();
        });
      }
    }).catch(function () { /* 忽略轮询抖动 */ }).finally(function () { pollInFlight = false; });
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(poll, 700);
    poll();
  }

  /* ---------------- 数据加载 ---------------- */
  function renderProfileOptions() {
    var select = $('r-profile'), current = select.value;
    var group = $('custom-profiles');
    if (!group) {
      group = document.createElement('optgroup');
      group.id = 'custom-profiles';
      group.label = '导入的题集';
      select.appendChild(group);
    }
    var custom = ((state && state.taskSets) || []).filter(function (set) { return !set.builtin; });
    group.replaceChildren();
    custom.forEach(function (set) {
      var option = document.createElement('option');
      option.value = set.profile;
      option.textContent = set.name + ' · 自定义题集';
      group.appendChild(option);
    });
    if (!custom.length) group.remove();
    else if (!group.parentNode) select.appendChild(group);
    var values = Array.from(select.options).map(function (option) { return option.value; });
    select.value = values.indexOf(current) >= 0 ? current : 'full';
  }

  function refreshState() {
    return api('/api/state').then(function (s) {
      state = s;
      $('cfgpath2').textContent = s.configPath;
      $('taskcount').textContent = s.tasks.total + ' 道题 · ' + s.dimensions.length + ' 个维度';
      $('suite-total').textContent = s.tasks.total;
      $('suite-seeded').textContent = s.tasks.seeded;
      $('suite-applied').textContent = s.tasks.applied;
      var dimensionMax = Math.max(1, ...s.dimensions.map(function (d) { return s.tasks.byDimension[d.label] || 0; }));
      $('dimension-overview').innerHTML = s.dimensions.map(function (d) {
        var count = s.tasks.byDimension[d.label] || 0;
        return '<div class="dimension-row"><div class="dimension-label"><span>' + esc(abilityNames[d.id] || d.label) + '</span><span>' + count + ' 题</span></div><div class="dimension-track"><i style="width:' + (count / dimensionMax * 100) + '%"></i></div></div>';
      }).join('');
      renderModels(s.models);
      if (!$('run-dims').children.length) renderDims(s.dimensions);
      renderProfileOptions();
      initializeDraft();
      if (draftReady) updateEstimate();
      loadHistory();
      loadOverview();
      loadPresets();
      if (s.active && s.active.status === 'running') startPolling();
    });
  }

  function loadHistory() {
    clearTimeout(historySearchTimer);
    var request = ++historyRequest;
    var params = new URLSearchParams({ page: historyPage, pageSize: $('history-page-size').value,
      q: $('history-search').value.trim(), source: $('history-source').value, model: $('history-model').value,
      from: $('history-from').value, to: $('history-to').value });
    $('history-list').setAttribute('aria-busy', 'true');
    $('history-prev').disabled = $('history-next').disabled = true;
    return api('/api/runs?' + params).then(function (data) {
      if (request !== historyRequest) return;
      historyRuns = data.runs;
      historyPage = data.page; historyPages = data.pages;
      var model = $('history-model').value;
      $('history-model').innerHTML = '<option value="">全部模型</option>' + data.models.map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>'; }).join('');
      if (model && !data.models.some(function (m) { return m.id === model; })) $('history-model').add(new Option(model + '（无剩余记录）', model));
      $('history-model').value = model;
      $('history-count').textContent = data.total ? '共 ' + data.total + ' 条 · 显示 ' + ((data.page - 1) * data.pageSize + 1) + '–' + ((data.page - 1) * data.pageSize + data.runs.length) + ' 条' : '没有匹配的记录';
      $('history-page').textContent = data.page + ' / ' + data.pages;
      $('history-list').innerHTML = historyTable(historyRuns, false, data.allTotal);
      $('history-message').hidden = true;
    }).catch(function (e) {
      if (request !== historyRequest) return;
      $('history-message').hidden = false;
      $('history-message').textContent = '读取失败：' + e.message + '。请调整筛选或刷新重试。';
      $('history-list').innerHTML = '<div class="empty">暂时无法显示当前查询结果。</div>';
      $('history-count').textContent = '查询失败';
    }).finally(function () {
      if (request !== historyRequest) return;
      $('history-list').setAttribute('aria-busy', 'false');
      $('history-prev').disabled = historyPage <= 1;
      $('history-next').disabled = historyPage >= historyPages;
    });
  }

  function loadOverview() {
    var request = ++overviewRequest;
    return api('/api/runs?pageSize=5').then(function (data) {
      if (request !== overviewRequest) return;
      $('overview-run-count').textContent = data.total;
      $('overview-history').innerHTML = historyTable(data.runs, true, data.total);
    }).catch(function () { if (request === overviewRequest) $('overview-history').innerHTML = '<div class="empty">历史记录读取失败，请刷新重试。</div>'; });
  }

  function historyTable(runs, compact, total) {
    if (!runs.length) return '<div class="empty">' + (total ? '没有匹配的测试记录，请调整搜索或数据筛选。' : '还没有测试记录。<br><a class="btn btn-primary" style="margin-top:16px" href="/#experiment">创建第一次测试</a>') + '</div>';
    return '<table class="' + (compact ? 'dashboard-table' : 'history-table') + '"><thead><tr><th>测试时间和编号</th><th>测试方案</th><th>模型表现</th>' + (compact ? '' : '<th>数据类型</th>') + '<th>操作</th></tr></thead><tbody>' + runs.map(function (run) {
      var title = new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false });
      var models = (run.models || []).map(function (m) { return '<span><b>' + esc(m.label) + '</b><em>' + (Number.isFinite(m.score) ? (m.score * 100).toFixed(1) + '%' : '—') + '</em></span>'; }).join('');
      var mock = '<span class="status-badge ' + (run.mock ? 'warning' : 'info') + '">' + (run.mock ? '含模拟数据' : '实测数据') + '</span>';
      var seedText = run.seeds ? run.seeds.join(', ') : run.seed;
      return '<tr><td><strong>' + esc(title) + '</strong><small class="table-id">' + esc(run.runId) + '</small></td>' +
        '<td><strong>' + esc(window.testProfileName(run.profile)) + '</strong><small>' + esc(run.tasks) + ' 题 × ' + esc(run.repeat) + ' 次回答</small>' + (compact ? (run.mock ? '<small>' + mock + '</small>' : '') : '<small>题目版本 ' + esc(seedText) + '</small>') + '</td>' +
        '<td><div class="table-models">' + models + '</div></td>' + (compact ? '' : '<td>' + mock + '</td>') +
        '<td><div class="row-actions">' + (run.reportUrl ? '<a class="btn btn-sm btn-text" href="' + esc(reportPage(run.runId)) + '">查看报告</a>' : '<span class="note">报告未生成</span>') +
        (!compact && run.logUrl ? '<a class="btn btn-sm btn-text" href="' + esc(run.logUrl) + '" download>下载过程记录</a>' : '') +
        '<button class="btn btn-sm btn-text" type="button" data-clone-run="' + esc(run.runId) + '">用相同设置再测</button></div></td></tr>';
    }).join('') + '</tbody></table>';
  }

  $('history-search').addEventListener('input', function () { historyPage = 1; historyRequest++; clearTimeout(historySearchTimer); historySearchTimer = setTimeout(loadHistory, 250); });
  ['history-source', 'history-model', 'history-from', 'history-to', 'history-page-size'].forEach(function (id) {
    $(id).addEventListener('change', function () { historyPage = 1; loadHistory(); });
  });
  $('history-prev').addEventListener('click', function () { if (historyPage > 1) { historyPage--; loadHistory(); } });
  $('history-next').addEventListener('click', function () { if (historyPage < historyPages) { historyPage++; loadHistory(); } });
  $('history-reset').addEventListener('click', function () {
    ['history-search', 'history-source', 'history-model', 'history-from', 'history-to'].forEach(function (id) { $(id).value = ''; });
    historyPage = 1; loadHistory();
  });
  function cloneRun(event) {
    var button = event.target.closest('[data-clone-run]');
    if (!button || !state) return;
    var request = ++planAction;
    button.disabled = true;
    api('/api/runs/' + encodeURIComponent(button.dataset.cloneRun) + '/plan').then(function (data) {
      if (request !== planAction) return;
      planWarnings = (data.warnings || []).map(explain); applyPlan(data.plan);
      $('preset-select').value = ''; $('preset-name').value = ''; presetButtons();
      $('preset-message').textContent = '已复制测试 ' + button.dataset.cloneRun + '，可修改设置或保存为模板。';
      window.Admin.navigate('experiment');
    }).catch(function (e) {
      if (request !== planAction) return;
      $('run-error').hidden = false; $('run-error').textContent = e.message;
    }).finally(function () { button.disabled = false; });
  }
  $('history-list').addEventListener('click', cloneRun);
  $('overview-history').addEventListener('click', cloneRun);
  window.Admin.onView('history', function () { if (state) loadHistory(); });

  /* ---------------- 表单 ---------------- */
  var BASE = {};

  function applyProviderDefaults() {
    var p = $('f-provider').value;
    if (!editingId) $('f-baseurl').value = BASE[p] || '';
    clearModelPicker();
    updateKeyHint();
  }

  function updateKeyHint() {
    var p = $('f-provider').value;
    $('apikey-hint').innerHTML = p === 'ollama' || p === 'mock'
      ? '这个模型不需要密钥'
      : '由服务商提供。编辑时留空会保留原密钥。';
  }

  function clearModelPicker() {
    $('model-picker').hidden = true;
    $('model-picker').innerHTML = '<option value="">选择已加载的模型…</option>';
    $('discover-hint').textContent = '点击「获取列表」可以从服务商提供的模型中选择。';
  }

  function openForm(model) {
    formReturnFocus = document.activeElement;
    editingId = model ? model.id : null;
    $('form-title').textContent = model ? ('编辑：' + model.label) : '添加模型';
    $('f-provider').value = model ? model.provider : 'openai';
    $('f-baseurl').value = model ? (model.baseUrl || '') : (BASE.openai || '');
    $('f-apikey').value = '';
    $('f-apikey').placeholder = model && model.keySource !== 'none' ? '（已保存，留空不修改）' : 'sk-...';
    $('f-model').value = model ? model.model : '';
    clearModelPicker();
    updateKeyHint();
    $('f-label').value = model ? model.label : '';
    $('f-price-in').value=model&&model.pricing?model.pricing.inputPerMillion:'';
    $('f-price-out').value=model&&model.pricing?model.pricing.outputPerMillion:'';
    $('f-price-cached').value=model&&model.pricing&&model.pricing.cachedInputPerMillion!==undefined?model.pricing.cachedInputPerMillion:'';
    $('f-currency').value=model&&model.pricing?model.pricing.currency:'USD';
    $('form-msg').textContent = '';
    $('test-msg').textContent = '';
    $('model-form').hidden = false;
    if (!$('model-dialog').open) $('model-dialog').showModal();
    $('f-baseurl').focus();
  }

  function closeForm() {
    editingId = null;
    $('f-apikey').value = '';
    $('model-form').hidden = true;
    $('form-msg').textContent = '';
    $('test-msg').textContent = '';
    $('model-dialog').close();
    if (formReturnFocus && formReturnFocus.isConnected) formReturnFocus.focus();
  }

  function formPayload() {
    var payload = {
      provider: $('f-provider').value,
      baseUrl: $('f-baseurl').value.trim(),
      model: $('f-model').value.trim(),
      pricing: $('f-price-in').value!==''&&$('f-price-out').value!==''?{currency:$('f-currency').value,inputPerMillion:Number($('f-price-in').value),outputPerMillion:Number($('f-price-out').value),...($('f-price-cached').value!==''?{cachedInputPerMillion:Number($('f-price-cached').value)}:{})}:null,
      label: $('f-label').value.trim()
    };
    var key = $('f-apikey').value.trim();
    if (key) payload.apiKey = key;
    return payload;
  }

  /* ---------------- 事件 ---------------- */
  $('add-btn').addEventListener('click', function () { openForm(null); });
  $('cancel-btn').addEventListener('click', closeForm);
  $('form-close').addEventListener('click', closeForm);
  $('model-dialog').addEventListener('cancel', function (event) { event.preventDefault(); closeForm(); });
  $('f-provider').addEventListener('change', applyProviderDefaults);
  $('f-baseurl').addEventListener('input', clearModelPicker);
  $('f-apikey').addEventListener('input', clearModelPicker);
  $('f-model').addEventListener('input', function () { $('model-picker').value = this.value; });
  $('model-picker').addEventListener('change', function () {
    if (this.value) $('f-model').value = this.value;
  });

  $('model-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var payload = formPayload();
    if (!payload.model) { $('form-msg').className = 'msg err'; $('form-msg').textContent = '请填写模型名'; return; }
    var req = editingId
      ? api('/api/models/' + encodeURIComponent(editingId), 'PUT', payload)
      : api('/api/models', 'POST', payload);
    req.then(function (r) {
      closeForm();
      state.models = r.models;
      renderModels(r.models);
    }).catch(function (e) {
      $('form-msg').className = 'msg err';
      $('form-msg').textContent = e.message;
    });
  });

  $('test-btn').addEventListener('click', function () {
    var payload = formPayload();
    if (!payload.model) { $('test-msg').className = 'msg err'; $('test-msg').textContent = '请填写模型名'; return; }
    if (editingId) payload.id = editingId;
    $('test-msg').className = 'msg';
    $('test-msg').textContent = '正在检查连接…';
    api('/api/probe', 'POST', payload).then(function (r) {
      $('test-msg').className = 'msg ' + (r.ok ? 'ok' : 'err');
      $('test-msg').textContent = r.ok
        ? ('✓ 可用 · ' + r.latencyMs + 'ms · 返回：' + r.sample)
        : ('✗ ' + explain(r.error));
    }).catch(function (e) {
      $('test-msg').className = 'msg err';
      $('test-msg').textContent = e.message;
    });
  });

  $('discover-btn').addEventListener('click', function () {
    var payload = formPayload();
    if (editingId) payload.id = editingId;
    $('model-picker').hidden = true;
    $('discover-hint').textContent = '正在读取…';
    api('/api/discover', 'POST', payload).then(function (r) {
      if (r.error) { $('discover-hint').textContent = '读取失败：' + explain(r.error); return; }
      if (!r.models.length) { $('discover-hint').textContent = '服务商没有提供可选模型'; return; }
      var picker = $('model-picker');
      picker.innerHTML = '<option value="">选择已加载的模型…</option>' + r.models.map(function (m) {
        return '<option value="' + esc(m) + '">' + esc(m) + '</option>';
      }).join('');
      picker.hidden = false;
      picker.value = r.models.indexOf($('f-model').value) >= 0 ? $('f-model').value : '';
      $('discover-hint').textContent = '读取到 ' + r.models.length + ' 个模型；打开上方列表可查看全部，也可手动输入';
    }).catch(function (e) {
      $('discover-hint').textContent = '读取失败：' + e.message;
    });
  });

  $('model-list').addEventListener('click', function (ev) {
    var btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var act = btn.getAttribute('data-act');
    var model = (state.models || []).filter(function (m) { return m.id === id; })[0];

    if (act === 'edit') { openForm(model); return; }

    if (act === 'del') {
      if (!confirm('删除模型「' + model.label + '」？')) return;
      api('/api/models/' + encodeURIComponent(id), 'DELETE').then(function (r) {
        state.models = r.models;
        renderModels(r.models);
      });
      return;
    }

    if (act === 'test') {
      var slot = document.querySelector('[data-probe="' + id + '"]');
      if (slot) { slot.className = 'probe'; slot.textContent = '正在检查连接…'; }
      api('/api/probe', 'POST', { id: id, provider: model.provider, model: model.model, baseUrl: model.baseUrl })
        .then(function (r) {
          if (!slot) return;
          slot.className = 'probe ' + (r.ok ? 'ok' : 'err');
          slot.textContent = r.ok ? ('✓ 可用 · ' + r.latencyMs + 'ms · ' + r.sample) : ('✗ ' + explain(r.error));
        });
    }
  });

  $('run-models').addEventListener('change', function (ev) {
    if (ev.target.matches('input[data-model]')) {
      selected[ev.target.getAttribute('data-model')] = ev.target.checked;
      updateEstimate();
    }
  });
  $('run-dims').addEventListener('change', updateEstimate);
  $('r-profile').addEventListener('change', function () {
    var hints = {
      project: '让模型在一个小程序里找出并修复错误。此方案只测试写代码。',
      holdout: '用一组不同于日常测试的题，看看换个场景后模型表现如何。',
      business: '用模拟的合同、账单、审批和付款场景测试模型，不会真的付款。',
      full: '先做一轮日常测试，了解模型擅长哪些题。',
      quick: '每类只做两道题，适合先试一试。',
      challenge: '用更难的题，看看模型能否兼顾多个要求、处理例外情况。'
    };
    var value = this.value;
    if (value.indexOf('custom:') === 0) {
      var set = ((state && state.taskSets) || []).find(function (item) { return item.profile === value; });
      $('profile-hint').textContent = set ? '使用自定义题集「' + set.name + '」，共 ' + set.taskCount + ' 道题。' : '请选择题集。';
    } else {
      $('profile-hint').textContent = hints[value] || '';
    }
    updateEstimate();
  });
  $('experiment').addEventListener('input', function (event) {
    if (Object.values(planFields).includes(event.target.id) || event.target.matches('input[data-dim],input[data-model]')) {
      if (event.target.dataset.model) selected[event.target.dataset.model] = event.target.checked;
      planAction++; updateEstimate(); saveDraft();
    }
  });
  $('r-profile').addEventListener('change', function () { saveDraft(); });
  window.addEventListener('task-sets-changed', function () { if (state) refreshState().catch(function () {}); });

  $('run-btn').addEventListener('click', function () {
    if (isRunning || isStarting) return;
    var error = planError();
    if (error) { $('run-error').hidden = false; $('run-error').textContent = error; return; }
    isStarting = true;
    var body = readPlan();
    body.requestId = crypto.randomUUID();
    saveDraft();
    $('run-btn').disabled = true;
    $('run-error').hidden = true;
    $('summary').hidden = true;
    $('feed').innerHTML = '';
    api('/api/preflight', 'POST', body).then(function (check) {
      var text = check.samples + ' 次回答。';
      var est = check.costEstimate;
      if (est) {
        if (est.priced && est.currency) text += ' 粗估费用 ' + est.currency + ' ' + Number(est.totalEstimatedCost).toFixed(4) + '（按最长回答估算 ' + est.currency + ' ' + Number(est.totalUpperBoundCost).toFixed(4) + '）。';
        else text += ' 缺少模型价格或使用的货币不同，暂时无法估算费用。';
        if (est.budget) text += ' 费用上限 ' + est.budget.currency + ' ' + esc(String(est.budget.maxCost)) + '。';
      }
      $('preflight-status').textContent = text + ((check.warnings && check.warnings.length) ? check.warnings.map(explain).join(' ') : '开始前的检查已通过');
      return api('/api/run', 'POST', body);
    }).then(function () {
      isStarting = false;
      isRunning = true;
      window.Admin.navigate('activity');
      startPolling();
    }).catch(function (e) {
      isStarting = false;
      updateEstimate();
      $('run-error').hidden = false;
      $('run-error').textContent = e.message;
    });
  });

  $('stop-btn').addEventListener('click', function () {
    api('/api/run/stop', 'POST', {}).catch(function (e) {
      $('run-error').hidden = false;
      $('run-error').textContent = e.message;
    });
  });

  $('refresh').addEventListener('click', function () {
    $('run-error').hidden = true;
    window.Admin.refreshView();
    refreshState().then(function () { return api('/api/run'); }).then(renderRun).catch(function (e) {
      $('run-error').hidden = false;
      $('run-error').textContent = '无法刷新数据：' + e.message;
    });
  });

  /* ---------------- 启动 ---------------- */
  refreshState().then(function () {
    BASE = state.baseUrls || {};
    $('f-baseurl').value = BASE.openai || '';
    return api('/api/run').then(function (run) {
      renderRun(run);
      if (run.status === 'running') startPolling();
    });
  }).catch(function (e) {
    $('run-error').hidden = false;
    $('run-error').textContent = '无法连接服务：' + e.message;
  });
})();
