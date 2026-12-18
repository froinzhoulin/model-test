(function () {
  window.testProfileName = function (id) {
    var names = { full: '日常测试', quick: '快速检查', challenge: '难题挑战', project: '修复程序', holdout: '换一组题', business: '业务测试' };
    if (Object.hasOwn(names, id)) return names[id];
    return typeof id === 'string' && id.indexOf('custom:') === 0 ? '自定义题集' : '自选题目';
  };
  function runTitle(run) {
    var date = new Date(run.startedAt);
    var time = Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : run.runId;
    var who = run.models.length === 1 && run.models[0].label ? run.models[0].label : run.models.length + ' 个模型';
    return time + ' · ' + window.testProfileName(run.profile) + ' · ' + who + (run.mock ? ' · 模拟' : '');
  }
  // 分页加载下拉选项，刷新列表时保留已选的较早记录。
  window.createRunPicker = function (options) {
    var runs = [], page = 0, pages = 1, request = 0, retryReset;
    var button = document.getElementById(options.more);
    var note = document.getElementById(options.note);
    var selects = options.selects.map(function (id) { return document.getElementById(id); });
    function load(reset) {
      var token = ++request;
      var target = reset ? 1 : page + 1;
      button.disabled = true;
      selects.forEach(function (el) { el.disabled = true; });
      note.textContent = '正在读取测试记录…';
      var selected = options.requested ? [options.requested()].filter(Boolean) : selects.map(function (el) { return el.value; }).filter(Boolean);
      var filter = options.reportsOnly ? '&reportsOnly=1' : '';
      return fetch('/api/runs?pageSize=50&page=' + target + filter + '&selected=' + encodeURIComponent(selected.join(','))).then(function (r) {
        return r.json().then(function (data) { if (!r.ok) throw Error(data.error || '历史记录读取失败'); return data; });
      }).then(function (data) {
        if (token !== request) return;
        var previous = selects.map(function (el) { return el.value; });
        var retained = reset ? (data.selectedRuns || []) : runs;
        var byId = new Map(retained.map(function (run) { return [run.runId, run]; }));
        data.runs.forEach(function (run) { byId.set(run.runId, run); });
        runs = Array.from(byId.values()).sort(function (a, b) { return b.runId.localeCompare(a.runId, undefined, { numeric: true }); });
        // 已没有任何记录时，不保留被清理的旧选项。
        if (!data.total) runs = [];
        page = data.page; pages = data.pages;
        retryReset = undefined;
        button.textContent = '加载更早记录';
        selects.forEach(function (el, index) {
          el.replaceChildren();
          runs.forEach(function (run) { el.add(new Option(runTitle(run), run.runId)); });
          var wanted = options.requested ? selected[0] : previous[index];
          el.value = runs.some(function (r) { return r.runId === wanted; }) ? wanted
            : (runs[options.defaults?.[index] || 0] || runs[0])?.runId || '';
        });
        button.hidden = page >= pages;
        note.textContent = '已加载 ' + runs.length + ' / ' + data.total + ' 条记录';
        options.loaded(runs, previous);
      }).catch(function (error) {
        if (token !== request) return;
        note.textContent = '暂时无法读取测试记录，请重试。';
        if (options.failed) options.failed();
        retryReset = reset;
        button.textContent = '重试读取';
        button.hidden = false;
      }).finally(function () {
        if (token !== request) return;
        button.disabled = false;
        selects.forEach(function (el) { el.disabled = !runs.length; });
      });
    }
    button.addEventListener('click', function () { return load(retryReset === undefined ? page === 0 : retryReset); });
    return { refresh: function () { return load(true); } };
  };
})();
