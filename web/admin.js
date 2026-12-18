(function () {
  'use strict';
  var pages = {
    overview: ['测试概览', '查看已添加的模型、可测的题目和最近的测试结果。'],
    models: ['模型管理', '添加模型、检查连接，填写服务商的价格。'],
    tasksets: ['题集管理', '查看内置和导入的测试题集，阅读每道题的具体内容，或导入自己的题集。'],
    experiment: ['新建测试', '选好模型和题目，设置每道题要回答几次。'],
    activity: ['测试进度', '查看答题过程和得分。测试结束后，可在这里打开报告。'],
    reports: ['测试报告', '每次测试保存一份报告。从报告列表选择一次测试，查看得分和每道题的回答。'],
    history: ['测试记录', '查找以前的测试、查看报告，或用相同的设置再测一次。'],
    selection: ['挑选模型', '按你的使用需求，比较答题表现、稳定性、速度和费用。'],
    compare: ['对比两次测试', '查看同一个模型在哪些题上进步或退步了。']
  };
  var paths = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    models: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    tasksets: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
    experiment: '<path d="M9 3h6M10 3v6l-6 10a1.4 1.4 0 0 0 1.2 2h13.6a1.4 1.4 0 0 0 1.2-2L14 9V3M8 14h8"/><path d="M10 18h.01M14 16h.01"/>',
    activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    reports: '<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10zM13 3v7h7M8 17v-3m4 3v-5m4 5v-2"/>',
    history: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4m8-4v4M4 9h16M8 13h8m-8 4h5"/>',
    selection: '<path d="M4 20V10m8 10V4m8 16v-7M2 20h20"/>',
    compare: '<path d="M5 3v12a4 4 0 0 0 4 4h9M15 16l3 3-3 3M19 3v6a4 4 0 0 1-4 4H9"/><circle cx="5" cy="3" r="1"/><circle cx="19" cy="3" r="1"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    collapse: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m7-11-3 3 3 3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7.5h.01m0 9.5h.01m4-9.5h5m-5 9.5h5"/>',
    lab: '<path d="m12 3 9 5-9 5-9-5 9-5Z" stroke="#fff" stroke-width="2"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5" stroke="#fff" stroke-width="1.9" opacity=".88"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>'
  };
  function icon(name) { return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || paths.overview) + '</svg>'; }
  function navItem(id, href) {
    return '<a class="nav-item" data-nav="' + id + '" href="' + href + '" title="' + pages[id][0] + '">' + icon(id) + '<span class="nav-label">' + pages[id][0] + '</span>' + (id === 'activity' ? '<span class="nav-count" id="nav-running-count" hidden>1</span>' : '') + '</a>';
  }
  var viewHandlers = {};
  var activeView = null;
  var viewScroll = {};
  var main = document.querySelector('main');
  if (!main) return;
  main.classList.add('app-content');
  main.id = 'main-content';
  main.tabIndex = -1;
  var mainArea = document.createElement('div');
  mainArea.className = 'main-area';
  main.parentNode.insertBefore(mainArea, main);
  mainArea.innerHTML = '<header class="app-topbar"><div class="topbar-left"><button class="icon-button" id="nav-menu" type="button" aria-label="展开导航" aria-controls="app-sidebar" aria-expanded="false">' + icon('menu') + '</button><span class="breadcrumb">工作空间 <span>/</span> <b id="breadcrumb-page">测试概览</b></span></div>' +
    '<div class="topbar-right">' +
      '<div class="theme-dock" role="group" aria-label="主题与配色">' +
        '<div class="accent-dots" role="group" aria-label="微光主色">' +
          '<button type="button" class="accent-dot" data-accent-pick="indigo" title="星云蓝紫" aria-label="星云蓝紫"></button>' +
          '<button type="button" class="accent-dot" data-accent-pick="emerald" title="极光青翠" aria-label="极光青翠"></button>' +
          '<button type="button" class="accent-dot" data-accent-pick="violet" title="紫晶幻彩" aria-label="紫晶幻彩"></button>' +
        '</div>' +
        '<button type="button" class="icon-button theme-toggle" id="theme-toggle" title="切换浅色/深色模式" aria-label="切换浅色或深色模式">' + icon('moon') + '</button>' +
      '</div>' +
      '<span class="environment-tag">' + icon('server') + '在本机运行</span>' +
      '<a class="service-status" href="/#activity"><i class="dot off" id="statusdot"></i><span id="statuslabel">就绪</span></a>' +
    '</div></header>';
  mainArea.appendChild(main);
  document.body.insertAdjacentHTML('afterbegin',
    '<div class="ambient-orb ambient-orb-1" aria-hidden="true"></div>' +
    '<div class="ambient-orb ambient-orb-2" aria-hidden="true"></div>' +
    '<a class="skip-link" href="#main-content">跳到主内容</a>' +
    '<aside class="sidebar" id="app-sidebar" aria-label="主导航"><a class="brand" href="/#overview" aria-label="模型测试系统，返回测试概览"><span class="brand-icon">' + icon('lab') + '</span><span class="brand-copy"><b>模型测试系统</b><small>Model Test Lab</small></span></a>' +
    '<nav><p class="nav-group">测试工作区</p>' + navItem('overview', '/#overview') + navItem('models', '/#models') + navItem('tasksets', '/#tasksets') + navItem('experiment', '/#experiment') + navItem('activity', '/#activity') + navItem('reports', '/reports') + navItem('history', '/#history') +
    '<p class="nav-group">选择与对比</p>' + navItem('selection', '/selection') + navItem('compare', '/compare') + '</nav>' +
    '<div class="sidebar-bottom"><div class="local-status"><span class="local-icon">' + icon('folder') + '</span><span class="nav-label"><b>本机存储</b><small>报告保存在本机</small></span></div><button id="nav-collapse" class="nav-collapse" type="button" aria-label="折叠或展开侧边栏">' + icon('collapse') + '<span class="nav-label">收起导航</span></button></div></aside>' +
    '<button class="nav-backdrop" id="nav-backdrop" type="button" aria-label="关闭导航" hidden></button>');

  // Dual-axis theming: Appearance Mode (light/dark) x Ambient Accent (indigo/emerald/violet)
  var rootEl = document.documentElement;
  var themeToggle = document.getElementById('theme-toggle');
  var accentButtons = Array.from(document.querySelectorAll('[data-accent-pick]'));
  function resolvedTheme() {
    if (rootEl.dataset.theme === 'dark' || rootEl.dataset.theme === 'light') return rootEl.dataset.theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function syncThemeUI() {
    var mode = resolvedTheme();
    var accent = rootEl.dataset.accent || 'indigo';
    if (themeToggle) {
      themeToggle.innerHTML = icon(mode === 'dark' ? 'sun' : 'moon');
      themeToggle.title = mode === 'dark' ? '切换到浅色毛玻璃' : '切换到深色微光';
      themeToggle.setAttribute('aria-pressed', String(mode === 'dark'));
    }
    accentButtons.forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.accentPick === accent));
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? '#080a0f' : '#e8edf5');
  }
  function setTheme(mode) {
    if (mode !== 'light' && mode !== 'dark') return;
    rootEl.dataset.theme = mode;
    try { localStorage.setItem('model-test-theme', mode); } catch {}
    syncThemeUI();
    window.dispatchEvent(new CustomEvent('app-theme-change', { detail: { theme: mode } }));
  }
  function setAccent(accent) {
    if (accent !== 'indigo' && accent !== 'emerald' && accent !== 'violet') return;
    rootEl.dataset.accent = accent;
    try { localStorage.setItem('model-test-accent', accent); } catch {}
    syncThemeUI();
    window.dispatchEvent(new CustomEvent('app-accent-change', { detail: { accent: accent } }));
  }
  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      setTheme(resolvedTheme() === 'dark' ? 'light' : 'dark');
    });
  }
  accentButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { setAccent(btn.dataset.accentPick); });
  });
  syncThemeUI();

  var menu = document.getElementById('nav-menu');
  var backdrop = document.getElementById('nav-backdrop');
  var sidebar = document.getElementById('app-sidebar');
  function mobile() { return window.matchMedia('(max-width: 900px)').matches; }
  function syncNavButton() {
    var expanded = mobile() ? document.body.classList.contains('nav-open') : !document.body.classList.contains('nav-compact');
    document.getElementById('nav-collapse').setAttribute('title', mobile() ? '关闭导航' : expanded ? '收起导航' : '展开导航');
    menu.setAttribute('aria-expanded', String(expanded));
    menu.setAttribute('aria-label', mobile() ? (expanded ? '关闭导航' : '展开导航') : (expanded ? '折叠侧边栏' : '展开侧边栏'));
  }
  function closeNav(restoreFocus) {
    document.body.classList.remove('nav-open'); backdrop.hidden = true; menu.setAttribute('aria-expanded', 'false');
    sidebar.inert = mobile();
    syncNavButton();
    if (restoreFocus) menu.focus();
  }
  function toggleNav() {
    if (mobile()) {
      var opened = document.body.classList.toggle('nav-open'); backdrop.hidden = !opened;
      sidebar.inert = !opened;
      menu.setAttribute('aria-expanded', String(opened));
      if (opened) document.querySelector('.nav-item[aria-current="page"]')?.focus();
    } else {
      document.body.classList.toggle('nav-compact');
      try { localStorage.setItem('model-test-nav-compact', String(document.body.classList.contains('nav-compact'))); } catch {}
    }
    syncNavButton();
  }
  try { if (localStorage.getItem('model-test-nav-compact') === 'true') document.body.classList.add('nav-compact'); } catch {}
  menu.addEventListener('click', toggleNav);
  document.getElementById('nav-collapse').addEventListener('click', toggleNav);
  backdrop.addEventListener('click', function () { closeNav(true); });
  document.addEventListener('keydown', function (event) {
    if (!document.body.classList.contains('nav-open')) return;
    if (event.key === 'Escape') closeNav(true);
    if (event.key === 'Tab') {
      var focusable = Array.from(document.querySelectorAll('#app-sidebar a, #app-sidebar button'));
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener('resize', function () {
    if (!mobile()) closeNav(false);
    else { sidebar.inert = !document.body.classList.contains('nav-open'); syncNavButton(); }
  });

  function viewForUrl(url) {
    if (url.origin !== location.origin) return null;
    if (url.pathname === '/reports') return 'reports';
    if (url.search) return null;
    if (url.pathname === '/selection') return 'selection';
    if (url.pathname === '/compare') return 'compare';
    if (url.pathname !== '/' && url.pathname !== '/index.html') return null;
    var id = url.hash.slice(1) || 'overview';
    return Object.hasOwn(pages, id) ? id : null;
  }

  var activeReport = '';
  function route(focus) {
    var id = viewForUrl(new URL(location.href)) || 'overview';
    var report = id === 'reports' ? location.search : '';
    var changed = id !== activeView || report !== activeReport;
    activeReport = report;
    if (activeView && changed) viewScroll[activeView] = window.scrollY;
    activeView = id;
    main.querySelectorAll('[data-view]').forEach(function (view) { view.hidden = view.dataset.view !== id; });
    document.querySelectorAll('[data-nav]').forEach(function (link) {
      if (link.dataset.nav === id) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    });
    document.getElementById('breadcrumb-page').textContent = pages[id][0];
    var title = document.getElementById('page-title'), description = document.getElementById('page-description');
    if (title) title.textContent = pages[id][0];
    if (description) description.textContent = pages[id][1];
    var newTest = document.getElementById('header-new-test');
    if (newTest) newTest.hidden = id === 'experiment';
    document.title = pages[id][0] + ' · 模型测试系统';
    document.body.dataset.activeView = id;
    if (changed) document.getElementById('page-symbol').innerHTML = icon(id);
    closeNav(false);
    if (changed && focus) window.scrollTo(0, viewScroll[id] || 0);
    if (focus && title) title.focus({ preventScroll: true });
    if (changed && viewHandlers[id]) viewHandlers[id]();
  }

  function navigate(url) {
    if (viewForUrl(url) !== activeView || url.search !== location.search) {
      history.pushState(null, '', url.pathname + url.search + url.hash);
      route(true);
    } else {
      closeNav(false);
      document.getElementById('page-title')?.focus({ preventScroll: true });
    }
  }

  // Update the view synchronously before the browser paints; do not follow
  // native anchor jumps or recreate the document for analysis pages.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || link.target && link.target !== '_self') return;
    var url = new URL(link.href, location.href);
    if (url.hash === '#main-content' || !viewForUrl(url)) return;
    event.preventDefault();
    navigate(url);
  });
  window.addEventListener('popstate', function () { route(true); });
  window.addEventListener('hashchange', function () { if (location.hash !== '#main-content') route(true); });
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.Admin = {
    icon: icon,
    navigate: function (id) {
      if (Object.hasOwn(pages, id)) navigate(new URL(id === 'selection' || id === 'compare' || id === 'reports' ? '/' + id : '/#' + id, location.origin));
    },
    showReport: function (runId) {
      navigate(new URL('/reports?run=' + encodeURIComponent(runId), location.origin));
    },
    onView: function (id, handler) {
      viewHandlers[id] = handler;
      if (id === activeView) handler();
    },
    refreshView: function () { if (viewHandlers[activeView]) viewHandlers[activeView](true); },
    setRunState: function (run) {
      var running = run.status === 'running';
      document.getElementById('nav-running-count').hidden = !running;
      document.getElementById('statusdot').className = 'dot ' + (running ? 'on' : run.status === 'error' ? 'error' : 'off');
      document.getElementById('statuslabel').textContent = running ? '测试中' : run.status === 'error' ? '测试失败' : '可以测试';
    }
  };
  document.querySelectorAll('[data-icon]').forEach(function (el) { el.innerHTML = icon(el.dataset.icon); });
  route(false);
})();
