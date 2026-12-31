(function (global) {
  'use strict';

  var S = global.VidyaSecurity;
  var ODB = global.VidyaOfflineDB;

  var BASE_PATH = '';
  try {
    var currentScript = document.currentScript;
    if (currentScript && currentScript.src) {
      BASE_PATH = new URL(currentScript.src).pathname.replace(/\/js\/app-shell\.js$/, '');
    }
  } catch (e) {}

  function appUrl(path) {
    if (!path) return BASE_PATH || '/';
    if (path.startsWith('#') || /^https?:\/\//i.test(path)) return path;
    if (BASE_PATH && (path === BASE_PATH || path.startsWith(BASE_PATH + '/'))) return path;
    return BASE_PATH + (path.startsWith('/') ? path : '/' + path);
  }

  var sessionState = {
    csrfToken: '',
    user: null,
    allowedPages: null,
    academicYear: '2026-27',
    schoolName: 'VidyaOS School ERP',
    affiliation: 'CBSE · Affiliation',
    academicYears: []
  };

  var ICONS = {
    dashboard: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
    roles: 'M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z',
    fees: 'M20 4H4c-1.11 0-1.99.89-1.99 2L2 18c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V6c0-1.11-.89-2-2-2zm0 14H4v-6h16v6zm0-10H4V6h16v2z',
    attendance: 'M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM9.5 17l-3.5-3.5 1.41-1.41L9.5 14.17l7.09-7.09L18 8.5 9.5 17z',
    academic: 'M12 3L1 9l11 6 9-4.91V17h2V9L12 3zm0 13L5 12.18v3.82L12 20l7-4v-3.82L12 16z',
    approvals: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    notices: 'M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24 1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4zm11.5 3c0-1.33-.58-2.53-1.5-3.35v6.69c.92-.81 1.5-2.01 1.5-3.34z',
    marks: 'M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z',
    students: 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
    audit: 'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
    logout: 'M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z',
    sun: 'M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41l-1.06-1.06zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z',
    moon: 'M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 0 1-4.4 2.26 5.403 5.403 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z',
    lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z',
    profile: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
    settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
    directory: 'M12 5.9c1.16 0 2.1.94 2.1 2.1s-.94 2.1-2.1 2.1S9.9 9.16 9.9 8s.94-2.1 2.1-2.1m0 9c2.97 0 6.1 1.46 6.1 2.1v1.1H5.9V17c0-.64 3.13-2.1 6.1-2.1M12 4C9.79 4 8 5.79 8 8s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm0 9c-2.67 0-8 1.34-8 4v3h16v-3c0-2.66-5.33-4-8-4z',
    timetable: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
    notifications: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
    chevronDown: 'M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z'
  };

  function makeSvgIcon(name, className) {
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', className || 'w-5 h-5 shrink-0');
    var path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', ICONS[name] || ICONS.dashboard);
    svg.appendChild(path);
    return svg;
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(appUrl('/sw.js')).catch(function () {});
    }
  }

  function getRenderedScheme() {
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  }

  function applyColorScheme(target) {
    var meta = document.querySelector('meta[name="color-scheme"]');
    var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var systemScheme = systemDark ? 'dark' : 'light';

    try {
      if (target === systemScheme) {
        localStorage.removeItem('vidyaos_color_scheme');
        if (meta) meta.setAttribute('content', 'light dark');
      } else {
        localStorage.setItem('vidyaos_color_scheme', target);
        if (meta) meta.setAttribute('content', target);
      }
    } catch (e) {}

    document.documentElement.classList.toggle('dark', target === 'dark');
    document.documentElement.classList.toggle('light', target !== 'dark');
    updateThemeToggleIcons();
  }

  function updateThemeToggleIcons() {
    var isDark = getRenderedScheme() === 'dark';
    var btns = document.querySelectorAll('[data-theme-toggle]');
    btns.forEach(function (btn) {
      S.clearNode(btn);
      btn.appendChild(makeSvgIcon(isDark ? 'moon' : 'sun', 'w-5 h-5'));
      btn.setAttribute('aria-pressed', String(isDark));
      btn.setAttribute('title', isDark ? 'Switch to Day Mode' : 'Switch to Night Mode');
    });
  }

  function wireThemeToggles() {
    updateThemeToggleIcons();
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var next = getRenderedScheme() === 'dark' ? 'light' : 'dark';
        applyColorScheme(next);
      });
    });

    window.addEventListener('storage', function (e) {
      if (e.key === 'vidyaos_color_scheme') {
        var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        var resolved = e.newValue === 'dark' || e.newValue === 'light'
          ? e.newValue
          : (systemDark ? 'dark' : 'light');
        document.documentElement.classList.toggle('dark', resolved === 'dark');
        document.documentElement.classList.toggle('light', resolved !== 'dark');
        updateThemeToggleIcons();
      }
    });
  }

  var toastTimer = null;
  function showToast(message, isError) {
    var el = document.getElementById('vidyaToast');
    if (!el) return;
    // Reposition toast to top-right below header so it never occludes bottom-right Save buttons
    el.className = 'fixed top-20 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl bg-slate-900 text-white text-sm font-medium shadow-lg border border-slate-700 max-w-sm';
    S.clearNode(el);
    var dot = S.el('span', 'w-2 h-2 rounded-full shrink-0 ' + (isError ? 'bg-rose-400' : 'bg-emerald-400'));
    var txt = S.el('span', '', message);
    el.appendChild(dot);
    el.appendChild(txt);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }, 3400);
  }

  async function api(url, opts) {
    var options = Object.assign({ method: 'GET', credentials: 'same-origin' }, opts || {});
    var headers = Object.assign({}, options.headers || {});
    if (options.body && typeof options.body !== 'string') {
      options.body = JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(String(options.method).toUpperCase())) {
      if (sessionState.csrfToken) {
        headers['X-CSRF-Token'] = sessionState.csrfToken;
      }
      if (!headers['Content-Type'] && options.body) {
        headers['Content-Type'] = 'application/json';
      }
    }
    options.headers = headers;

    var requestUrl = url.startsWith('/api/') ? appUrl(url) : url;
    var res = await fetch(requestUrl, options);
    var data = {};
    try {
      data = await res.json();
    } catch (e) {}

    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      global.location.href = appUrl('/login.html');
      throw new Error(data.error || 'Session expired');
    }
    if (!res.ok) {
      var err = new Error(data.error || 'Request failed');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  var ADMIN_NAV_GROUPS_STORAGE_KEY = 'vidyaos_admin_nav_groups';

  function loadAdminNavGroupState() {
    try {
      var raw = localStorage.getItem(ADMIN_NAV_GROUPS_STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveAdminNavGroupState(stateMap) {
    try {
      localStorage.setItem(ADMIN_NAV_GROUPS_STORAGE_KEY, JSON.stringify(stateMap));
    } catch (e) {}
  }

  function getAdminNavGroups() {
    return [
      {
        id: 'admissions',
        label: 'Admissions & Fees',
        defaultOpen: true,
        items: [
          { id: 'students', label: 'Admissions & Students', href: appUrl('/students.html'), icon: 'students' },
          { id: 'attendance', label: 'Class Attendance', href: appUrl('/attendance.html'), icon: 'attendance' },
          { id: 'fees', label: 'Fee Due & Collection', href: appUrl('/fees.html'), icon: 'fees' }
        ]
      },
      {
        id: 'academics',
        label: 'Academic Mapping',
        defaultOpen: true,
        items: [
          { id: 'academics-setup', label: 'Classes, Subjects & Sessions', href: appUrl('/academics-setup.html'), icon: 'settings' },
          { id: 'academic', label: 'Teacher Mapping Matrix', href: appUrl('/academic.html'), icon: 'academic' },
          { id: 'directory', label: 'Teachers Directory', href: appUrl('/directory.html'), icon: 'directory' },
          { id: 'roles', label: 'Add / Manage Teachers', href: appUrl('/roles.html'), icon: 'roles' }
        ]
      },
      {
        id: 'results',
        label: 'Results & Marksheet',
        defaultOpen: true,
        items: [
          { id: 'marks', label: 'Marks Fill & Publish', href: appUrl('/marks.html'), icon: 'marks' },
          { id: 'result', label: 'Student Result Portal', href: appUrl('/result.html'), icon: 'audit', alwaysVisible: true }
        ]
      }
    ];
  }

  function filterByAllowedPages(items, allowedPages) {
    if (!Array.isArray(allowedPages)) return items;
    var allowSet = new Set(allowedPages);
    return items.filter(function (item) {
      return Boolean(item.alwaysVisible) || allowSet.has(item.id);
    });
  }

  function getNavItemsForUser(user, allowedPages) {
    if (!user) return [];
    if (user.role === 'admin') {
      var all = [{ id: 'dashboard', label: 'Dashboard', href: appUrl('/dashboard.html'), icon: 'dashboard' }];
      getAdminNavGroups().forEach(function (g) {
        g.items.forEach(function (it) { all.push(it); });
      });
      return filterByAllowedPages(all, allowedPages);
    }
    if (user.role === 'staff') {
      var items = [];
      if (user.permissions?.students?.view) {
        items.push({ id: 'students', label: 'Admissions & Students', href: appUrl('/students.html'), icon: 'students' });
      }
      if (user.permissions?.fees?.view) {
        items.push({ id: 'fees', label: 'Fee Due & Collection', href: appUrl('/fees.html'), icon: 'fees' });
      }
      if (user.permissions?.academic?.view) {
        items.push({ id: 'academics-setup', label: 'Classes, Subjects & Sessions', href: appUrl('/academics-setup.html'), icon: 'settings' });
        items.push({ id: 'academic', label: 'Teacher Mapping Matrix', href: appUrl('/academic.html'), icon: 'academic' });
      }
      if (user.permissions?.students?.view || user.permissions?.academic?.view) {
        items.push({ id: 'directory', label: 'Teachers Directory', href: appUrl('/directory.html'), icon: 'directory' });
      }
      items.push({ id: 'result', label: 'Student Result Portal', href: appUrl('/result.html'), icon: 'audit', alwaysVisible: true });
      return filterByAllowedPages(items, allowedPages);
    }
    if (user.role === 'teacher') {
      var tp = (user.permissions && user.permissions.teacher) || {};
      var myClassItems = [
        { id: 'academic', label: 'Schedule', href: appUrl('/academic.html'), icon: 'timetable' }
      ];
      if (tp.manageAttendance) {
        myClassItems.push({ id: 'attendance', label: 'Attendance', href: appUrl('/attendance.html'), icon: 'attendance' });
      }
      if (tp.viewClassFees || tp.promoteStudents) {
        myClassItems.push({ id: 'students', label: 'Fee Status', href: appUrl('/students.html'), icon: 'fees' });
      }
      myClassItems.push({ id: 'marks', label: 'Mark sheets', href: appUrl('/marks.html'), icon: 'marks' });
      myClassItems.push({ id: 'result', label: 'Student Result Portal', href: appUrl('/result.html'), icon: 'audit', alwaysVisible: true });
      return filterByAllowedPages(myClassItems, allowedPages);
    }
    return [];
  }

  function buildNavLink(item, activePageId, compact) {
    var isActive = item.id === activePageId;
    var a = S.el('a', 'flex items-center gap-3 rounded-lg transition-colors ' + (
      compact ? 'py-2 text-[13px] ' : 'py-2.5 text-sm '
    ) + (
      isActive
        ? 'text-white font-semibold border-l-4 border-primary-fixed pl-3 pr-2 bg-white/15'
        : 'text-indigo-200 pl-4 pr-2 hover:bg-white/10 hover:text-white'
    ));
    a.href = item.href;
    if (isActive) a.setAttribute('aria-current', 'page');
    if (item.planned) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        showToast(item.label + ' — UI scheduled in Batch 2 (API hook ready).');
      });
    }
    a.appendChild(makeSvgIcon(item.icon, compact ? 'w-4 h-4 shrink-0' : 'w-5 h-5 shrink-0'));
    a.appendChild(S.el('span', 'truncate', item.label));
    return a;
  }

  function renderSidebar(activePageId) {
    var navEl = document.getElementById('sidebarNav');
    var roleBadgeEl = document.getElementById('sidebarRoleBadge');
    var schoolEl = document.getElementById('sidebarSchoolName');
    var footerUserEl = document.getElementById('sidebarFooterInfo');
    var user = sessionState.user;

    if (schoolEl) schoolEl.textContent = sessionState.schoolName;
    if (sessionState.schoolName && document.title) {
      var baseTitle = document.title.split('|')[0].trim();
      document.title = baseTitle + ' | ' + sessionState.schoolName;
    }
    if (roleBadgeEl && user) {
      var roleLabel = user.role === 'admin' ? 'Principal (Admin)' : (user.role === 'staff' ? 'Staff Counter' : 'Teacher Portal');
      roleBadgeEl.textContent = roleLabel;
    }
    if (footerUserEl && user) {
      footerUserEl.textContent = user.designation || user.empId;
    }

    if (!navEl) return;
    S.clearNode(navEl);

    if (user && user.role === 'admin') {
      var topItems = filterByAllowedPages(
        [{ id: 'dashboard', label: 'Dashboard', href: appUrl('/dashboard.html'), icon: 'dashboard' }],
        sessionState.allowedPages
      );
      topItems.forEach(function (item) {
        navEl.appendChild(buildNavLink(item, activePageId, false));
      });

      var savedGroups = loadAdminNavGroupState();
      var groups = getAdminNavGroups();

      groups.forEach(function (group) {
        var visibleItems = filterByAllowedPages(group.items, sessionState.allowedPages);
        if (visibleItems.length === 0) return;

        var hasActive = visibleItems.some(function (it) { return it.id === activePageId; });
        var isOpen = hasActive
          ? true
          : (typeof savedGroups[group.id] === 'boolean' ? savedGroups[group.id] : Boolean(group.defaultOpen));

        var section = S.el('div', 'mt-2');
        var panelId = 'adminNavGroup_' + group.id;

        var toggleBtn = S.el('button', 'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[11px] font-semibold uppercase tracking-wider transition-colors ' + (
          hasActive
            ? 'text-white bg-white/10 hover:bg-white/15'
            : 'text-indigo-200/90 hover:text-white hover:bg-white/10'
        ));
        toggleBtn.type = 'button';
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        toggleBtn.setAttribute('aria-controls', panelId);

        var labelSpan = S.el('span', 'truncate text-left', group.label);
        var arrowIcon = makeSvgIcon('chevronDown', 'w-4 h-4 shrink-0 transition-transform duration-200' + (isOpen ? ' rotate-180' : ''));
        toggleBtn.appendChild(labelSpan);
        toggleBtn.appendChild(arrowIcon);

        var listWrap = S.el('div', 'mt-1 ml-1 pl-2 border-l border-white/10 flex flex-col gap-0.5' + (isOpen ? '' : ' hidden'));
        listWrap.id = panelId;

        visibleItems.forEach(function (item) {
          listWrap.appendChild(buildNavLink(item, activePageId, true));
        });

        toggleBtn.addEventListener('click', function () {
          var nextOpen = listWrap.classList.contains('hidden');
          listWrap.classList.toggle('hidden', !nextOpen);
          toggleBtn.setAttribute('aria-expanded', String(nextOpen));
          arrowIcon.classList.toggle('rotate-180', nextOpen);
          var latest = loadAdminNavGroupState();
          latest[group.id] = nextOpen;
          saveAdminNavGroupState(latest);
        });

        section.appendChild(toggleBtn);
        section.appendChild(listWrap);
        navEl.appendChild(section);
      });
    } else if (user && user.role === 'teacher') {
      var tpNav = (user.permissions && user.permissions.teacher) || {};
      var groupItems = [
        { id: 'academic', label: 'Schedule', href: appUrl('/academic.html'), icon: 'timetable' }
      ];
      if (tpNav.manageAttendance) {
        groupItems.push({ id: 'attendance', label: 'Attendance', href: appUrl('/attendance.html'), icon: 'attendance' });
      }
      if (tpNav.viewClassFees || tpNav.promoteStudents) {
        groupItems.push({ id: 'students', label: 'Fee Status', href: appUrl('/students.html'), icon: 'fees' });
      }
      groupItems.push({ id: 'marks', label: 'Mark sheets', href: appUrl('/marks.html'), icon: 'marks' });

      var visibleMyClass = filterByAllowedPages(groupItems, sessionState.allowedPages);
      if (visibleMyClass.length > 0) {
        var tSection = S.el('div', 'mt-1');
        var tPanelId = 'teacherMyClassGroup';
        var tToggle = S.el('button', 'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[11px] font-semibold uppercase tracking-wider text-white bg-white/10 hover:bg-white/15 transition-colors');
        tToggle.type = 'button';
        tToggle.setAttribute('aria-expanded', 'true');
        tToggle.setAttribute('aria-controls', tPanelId);
        tToggle.appendChild(S.el('span', 'truncate text-left', 'My Class'));
        var tArrow = makeSvgIcon('chevronDown', 'w-4 h-4 shrink-0 transition-transform duration-200 rotate-180');
        tToggle.appendChild(tArrow);

        var tList = S.el('div', 'mt-1 ml-1 pl-2 border-l border-white/10 flex flex-col gap-0.5');
        tList.id = tPanelId;
        visibleMyClass.forEach(function (item) {
          tList.appendChild(buildNavLink(item, activePageId, true));
        });

        tToggle.addEventListener('click', function () {
          var nextOpen = tList.classList.contains('hidden');
          tList.classList.toggle('hidden', !nextOpen);
          tToggle.setAttribute('aria-expanded', String(nextOpen));
          tArrow.classList.toggle('rotate-180', nextOpen);
        });

        tSection.appendChild(tToggle);
        tSection.appendChild(tList);
        navEl.appendChild(tSection);
      }

      var divider = S.el('div', 'my-2 border-t border-white/10');
      navEl.appendChild(divider);
      navEl.appendChild(buildNavLink({ id: 'result', label: 'Student Result Portal', href: appUrl('/result.html'), icon: 'audit' }, activePageId, false));
    } else {
      var items = getNavItemsForUser(user, sessionState.allowedPages);
      items.forEach(function (item) {
        navEl.appendChild(buildNavLink(item, activePageId, false));
      });
    }

    // Add convenient Sign Out action at the bottom of the sidebar
    var signOutBtn = S.el('button', 'mt-3 w-full flex items-center gap-3 py-2.5 pl-4 pr-3 rounded-lg text-sm text-rose-200 hover:bg-rose-500/20 hover:text-white transition-colors text-left');
    signOutBtn.type = 'button';
    signOutBtn.appendChild(makeSvgIcon('logout', 'w-5 h-5 shrink-0'));
    signOutBtn.appendChild(S.el('span', 'truncate', 'Sign Out'));
    signOutBtn.addEventListener('click', function () {
      var hdrLogout = document.getElementById('logoutBtn');
      if (hdrLogout) hdrLogout.click();
    });
    navEl.appendChild(signOutBtn);
  }

  async function updateSyncStatusPill() {
    var pill = document.getElementById('syncStatusPill');
    var dot = document.getElementById('syncStatusDot');
    var text = document.getElementById('syncStatusText');
    if (!pill || !text) return;

    var queue = await ODB.getQueue();
    var count = queue.length;
    var online = navigator.onLine;

    if (!online) {
      pill.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200 border border-amber-300/60';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse';
      text.textContent = count > 0
        ? 'Offline Mode · ' + count + ' Queued (Auto-Sync Ready)'
        : 'Offline Mode · Cache Ready';
    } else if (count > 0) {
      pill.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200 border border-amber-300/60 cursor-pointer';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse';
      text.textContent = 'Online · Syncing ' + count + ' Pending';
    } else {
      pill.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      text.textContent = 'Online · Synced';
    }
  }

  var flushInFlight = false;

  function currentOwnerKey() {
    if (!sessionState.user) return '';
    return (sessionState.user.schoolId || 'sch_default') + ':' + sessionState.user.id;
  }

  async function flushOfflineQueue() {
    if (flushInFlight || !navigator.onLine || !sessionState.user) {
      await updateSyncStatusPill();
      return { synced: 0 };
    }
    flushInFlight = true;
    var synced = 0;
    var failed = 0;
    try {
      var myOwner = currentOwnerKey();
      var allQueue = await ODB.getQueue();
      // Strict cross-user isolation: never replay another user's queued mutations!
      var queue = allQueue.filter(function (q) { return q.ownerKey === myOwner; });
      if (queue.length === 0) {
        await updateSyncStatusPill();
        return { synced: 0 };
      }

      var attItems = queue.filter(function (q) { return q.kind === 'attendance_save'; });
      if (attItems.length > 0) {
        try {
          var res = await api('/api/attendance/sync-batch', {
            method: 'POST',
            body: {
              items: attItems.map(function (q) {
                return {
                  queueId: q.queueId,
                  classId: q.payload.classId,
                  date: q.payload.date,
                  deviceId: q.deviceId,
                  entries: q.payload.entries
                };
              })
            }
          });
          for (const r of (res.results || [])) {
            if (r.ok) {
              await ODB.removeQueueItem(r.queueId);
              synced += 1;
            } else {
              failed += 1;
              if (ODB.updateQueueItem) {
                await ODB.updateQueueItem(r.queueId, { lastError: r.error || 'Rejected by server' });
              }
            }
          }
        } catch (e) {}
      }

      var feeItems = queue.filter(function (q) { return q.kind === 'fee_collect'; });
      for (const fq of feeItems) {
        try {
          await api('/api/fees/collect', {
            method: 'POST',
            body: fq.payload
          });
          await ODB.removeQueueItem(fq.queueId);
          synced += 1;
        } catch (e) {
          failed += 1;
          if (ODB.updateQueueItem) {
            await ODB.updateQueueItem(fq.queueId, { lastError: e.message || 'Sync failed (' + (e.status || 'err') + ')' });
          }
        }
      }

      var marksItems = queue.filter(function (q) { return q.kind === 'marks_save'; });
      for (const mq of marksItems) {
        try {
          await api('/api/marks/save', {
            method: 'POST',
            body: mq.payload
          });
          await ODB.removeQueueItem(mq.queueId);
          synced += 1;
        } catch (e) {
          failed += 1;
          if (ODB.updateQueueItem) {
            await ODB.updateQueueItem(mq.queueId, { lastError: e.message || 'Sync failed (' + (e.status || 'err') + ')' });
          }
        }
      }

      await updateSyncStatusPill();
      if (synced > 0) {
        showToast('Synced ' + synced + ' offline item(s) to server.');
        window.dispatchEvent(new CustomEvent('vidyaos:synced', { detail: { synced: synced } }));
      }
      if (failed > 0) {
        showToast(failed + ' queued item(s) need attention. Open Sync Center to review or discard.', 'error');
      }
      return { synced: synced, failed: failed };
    } finally {
      flushInFlight = false;
    }
  }

  function wireHeaderControls() {
    var user = sessionState.user;
    var userBadgeName = document.getElementById('topUserName');
    var userBadgeSub = document.getElementById('topUserSub');
    var userInitials = document.getElementById('topUserInitials');
    if (userBadgeName && user) userBadgeName.textContent = user.name;
    if (userBadgeSub && user) userBadgeSub.textContent = (user.role === 'admin' ? 'Principal' : user.role === 'staff' ? 'Staff' : 'Teacher') + ' · ' + user.empId;
    if (userInitials && user) {
      var parts = user.name.trim().split(/\s+/);
      userInitials.textContent = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'U';
    }

    // Academic Year Selector (Switchable for Admin/Staff, Read-only badge for Teacher)
    var aySelect = document.getElementById('topAcademicYearSelect');
    var ayBadge = document.getElementById('topAcademicYearBadge');
    if (aySelect && sessionState.academicYears.length) {
      S.clearNode(aySelect);
      sessionState.academicYears.forEach(function (y) {
        var opt = S.el('option', '', 'AY ' + y.code);
        opt.value = y.code;
        if (y.code === sessionState.academicYear) opt.selected = true;
        aySelect.appendChild(opt);
      });
      aySelect.addEventListener('change', async function () {
        try {
          await api('/api/auth/session-year', { method: 'POST', body: { academicYear: aySelect.value } });
          sessionState.academicYear = aySelect.value;
          global.location.reload();
        } catch (err) {
          showToast(err.message, true);
          aySelect.value = sessionState.academicYear;
        }
      });
    }
    if (ayBadge) {
      ayBadge.textContent = 'AY ' + sessionState.academicYear;
    }

    // Logout button — clears ALL IndexedDB auth & data caches (zero offline bypass)
    var logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async function () {
        logoutBtn.disabled = true;
        try {
          await api('/api/auth/logout', { method: 'POST', body: {} });
        } catch (e) {}
        if (ODB.clearAllCache) await ODB.clearAllCache();
        global.location.href = appUrl('/login.html');
      });
    }

    // Mobile drawer toggle (focus-safe & invisible when closed)
    var drawerBtn = document.getElementById('mobileMenuBtn');
    var sidebar = document.getElementById('appSidebar');
    var backdrop = document.getElementById('sidebarBackdrop');
    function setDrawer(open) {
      if (!sidebar || !backdrop) return;
      sidebar.classList.toggle('-translate-x-full', !open);
      sidebar.classList.toggle('invisible', !open);
      sidebar.classList.toggle('lg:visible', true);
      backdrop.classList.toggle('hidden', !open);
      if (drawerBtn) {
        drawerBtn.setAttribute('aria-expanded', String(open));
        if (!open) drawerBtn.focus();
      }
    }
    if (sidebar && sidebar.classList.contains('-translate-x-full')) {
      sidebar.classList.add('invisible', 'lg:visible');
    }
    if (drawerBtn && sidebar && backdrop) {
      drawerBtn.addEventListener('click', function () {
        var isClosed = sidebar.classList.contains('-translate-x-full');
        setDrawer(isClosed);
      });
      backdrop.addEventListener('click', function () { setDrawer(false); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          if (!sidebar.classList.contains('-translate-x-full')) setDrawer(false);
          if (searchResults) searchResults.classList.add('hidden');
        }
      });
    }

    // Global Search
    var searchInput = document.getElementById('globalSearchInput');
    var searchResults = document.getElementById('globalSearchResults');
    if (searchInput && searchResults) {
      var debounce = null;
      searchInput.addEventListener('input', function () {
        clearTimeout(debounce);
        var q = searchInput.value.trim();
        if (!q) {
          searchResults.classList.add('hidden');
          S.clearNode(searchResults);
          return;
        }
        debounce = setTimeout(async function () {
          try {
            var res = await api('/api/search?q=' + encodeURIComponent(q));
            S.clearNode(searchResults);
            if (!res.results || res.results.length === 0) {
              searchResults.appendChild(S.el('div', 'px-3 py-2 text-xs text-on-surface-variant', 'No matches found'));
            } else {
              res.results.forEach(function (item) {
                var a = S.el('a', 'block px-3 py-2 hover:bg-surface-container-low dark:hover:bg-white/10 transition-colors');
                a.href = S.sanitizeUrl(item.url) || '#';
                a.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white', item.label));
                a.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-inverse-on-surface', item.type + ' · ' + item.meta));
                searchResults.appendChild(a);
              });
            }
            searchResults.classList.remove('hidden');
          } catch (e) {}
        }, 220);
      });
      document.addEventListener('click', function (e) {
        if (!searchResults.contains(e.target) && e.target !== searchInput) {
          searchResults.classList.add('hidden');
        }
      });
    }

    // Sync pill click
    var syncPill = document.getElementById('syncStatusPill');
    if (syncPill) {
      syncPill.addEventListener('click', function () { flushOfflineQueue(); });
    }
    window.addEventListener('online', function () { flushOfflineQueue(); });
    window.addEventListener('offline', function () { updateSyncStatusPill(); });
    updateSyncStatusPill();
  }

  async function initProtectedPage(activePageId, allowedRoles) {
    registerServiceWorker();
    wireThemeToggles();

    var status = null;
    try {
      status = await api('/api/auth/status');
      if (status.authenticated) {
        await ODB.setCache('last_auth_status', {
          user: status.user,
          allowedPages: status.allowedPages || null,
          schoolId: status.schoolId,
          schoolCode: status.schoolCode,
          academicYear: status.academicYear,
          schoolName: status.schoolName,
          affiliation: status.affiliation,
          academicYears: status.academicYears
        });
      }
    } catch (e) {
      if (!navigator.onLine) {
        var cachedStatus = await ODB.getCache('last_auth_status');
        if (cachedStatus && cachedStatus.user) {
          status = Object.assign({ authenticated: true, csrfToken: '' }, cachedStatus);
        }
      }
    }

    if (!status || !status.authenticated) {
      global.location.href = appUrl('/login.html');
      return null;
    }

    if (allowedRoles && !allowedRoles.includes(status.user.role)) {
      global.location.href = appUrl(status.landingUrl || '/login.html');
      return null;
    }

    if (Array.isArray(status.allowedPages) && activePageId && !status.allowedPages.includes(activePageId)) {
      global.location.href = appUrl(status.landingUrl || '/login.html');
      return null;
    }

    sessionState.csrfToken = status.csrfToken || '';
    sessionState.user = status.user;
    sessionState.allowedPages = Array.isArray(status.allowedPages) ? status.allowedPages : null;
    sessionState.academicYear = status.academicYear || '2026-27';
    sessionState.schoolId = status.schoolId || (status.user && status.user.schoolId) || 'sch_default';
    sessionState.schoolCode = status.schoolCode || (status.user && status.user.schoolCode) || '';
    sessionState.schoolName = status.schoolName || 'VidyaOS School ERP';
    sessionState.affiliation = status.affiliation || 'CBSE · Affiliation';
    sessionState.academicYears = status.academicYears || [];

    renderSidebar(activePageId);
    wireHeaderControls();
    if (navigator.onLine) {
      flushOfflineQueue();
    }
    return sessionState;
  }

  global.VidyaApp = {
    basePath: BASE_PATH,
    url: appUrl,
    state: sessionState,
    api: api,
    showToast: showToast,
    wireThemeToggles: wireThemeToggles,
    registerServiceWorker: registerServiceWorker,
    initProtectedPage: initProtectedPage,
    updateSyncStatusPill: updateSyncStatusPill,
    flushOfflineQueue: flushOfflineQueue,
    makeSvgIcon: makeSvgIcon
  };
})(window);
