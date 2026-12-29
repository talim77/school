(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var currentEntries = [];

  function populateSpecialties(specs) {
    var sel = document.getElementById('dirSpecialtyFilter');
    var prev = sel.value || 'all';
    S.clearNode(sel);
    var allOpt = S.el('option', '', 'All Specialties');
    allOpt.value = 'all';
    sel.appendChild(allOpt);
    (specs || []).forEach(function (sp) {
      var o = S.el('option', '', sp);
      o.value = sp;
      if (sp === prev) o.selected = true;
      sel.appendChild(o);
    });
  }

  function renderDirectory(entries) {
    var grid = document.getElementById('directoryGrid');
    S.clearNode(grid);
    if (!entries || entries.length === 0) {
      grid.appendChild(S.el('div', 'col-span-full bg-white dark:bg-slate-900 rounded-xl p-8 text-center text-sm text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800', 'No teachers or staff match your current filter.'));
      return;
    }

    entries.forEach(function (u) {
      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-xl p-5 shadow-sm border border-outline-variant/30 dark:border-slate-800 flex flex-col justify-between gap-4');

      var top = S.el('div', 'space-y-3');
      var header = S.el('div', 'flex items-start justify-between gap-3');
      var idBox = S.el('div', 'flex items-center gap-3 min-w-0');
      var parts = (u.name || 'U').trim().split(/\s+/);
      var init = ((parts[0] && parts[0][0]) || '') + ((parts[1] && parts[1][0]) || '');
      var avatarBg = u.role === 'admin' ? 'bg-rose-700' : (u.role === 'staff' ? 'bg-emerald-700' : 'bg-primary');
      idBox.appendChild(S.el('div', 'w-10 h-10 rounded-xl text-white text-xs font-bold flex items-center justify-center shrink-0 ' + avatarBg, (init || 'U').toUpperCase()));
      var titleBox = S.el('div', 'min-w-0');
      titleBox.appendChild(S.el('h2', 'text-sm font-bold text-on-surface dark:text-white truncate', u.name));
      titleBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400 truncate', u.designation));
      idBox.appendChild(titleBox);
      header.appendChild(idBox);

      header.appendChild(S.el('span', 'px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-surface-container dark:bg-slate-800 text-on-surface dark:text-slate-200 shrink-0', u.empId));
      top.appendChild(header);

      var meta = S.el('div', 'flex flex-wrap gap-1.5 text-[11px]');
      var roleLabel = u.role === 'admin' ? 'Principal' : (u.role === 'staff' ? 'Office Staff' : 'Teacher');
      meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-primary-container/60 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed', roleLabel));
      if (u.specialtySubject) {
        meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-indigo-50 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200', u.specialtySubject));
      }
      if (u.homeroomClass) {
        meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', 'Class Teacher: ' + u.homeroomClass));
      }
      if (u.role === 'teacher') {
        meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-300 tabular-nums', u.sessionLoad + ' Period(s)'));
      }
      top.appendChild(meta);

      if (u.assignedClasses && u.assignedClasses.length > 0) {
        var clsWrap = S.el('div', 'text-xs text-on-surface-variant dark:text-slate-400');
        clsWrap.appendChild(S.el('span', 'font-semibold text-on-surface dark:text-slate-300', 'Assigned Classes: '));
        clsWrap.appendChild(document.createTextNode(u.assignedClasses.join(', ')));
        top.appendChild(clsWrap);
      }
      card.appendChild(top);

      var foot = S.el('div', 'pt-3 border-t border-outline-variant/25 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-on-surface-variant dark:text-slate-400');
      foot.appendChild(S.el('span', 'truncate', u.email));
      var statusCls = u.isActivated
        ? 'text-emerald-700 dark:text-emerald-400 font-semibold shrink-0'
        : 'text-amber-700 dark:text-amber-400 font-semibold shrink-0';
      foot.appendChild(S.el('span', statusCls, u.isActivated ? 'Activated' : 'Invite Pending'));
      card.appendChild(foot);

      grid.appendChild(card);
    });
  }

  async function loadDirectory() {
    var role = document.getElementById('dirRoleFilter').value || 'all';
    var specialty = document.getElementById('dirSpecialtyFilter').value || 'all';
    var q = (document.getElementById('dirSearchInput').value || '').trim();
    try {
      var res = await App.api('/api/directory?role=' + encodeURIComponent(role) + '&specialty=' + encodeURIComponent(specialty) + '&q=' + encodeURIComponent(q));
      currentEntries = res.entries || [];
      document.getElementById('dirKpiTotal').textContent = String(res.counts?.total || 0);
      document.getElementById('dirKpiTeachers').textContent = String(res.counts?.teachers || 0);
      document.getElementById('dirKpiStaff').textContent = String(res.counts?.staff || 0);
      document.getElementById('dirKpiHomerooms').textContent = (res.counts?.homeroomAssigned || 0) + ' / ' + (res.counts?.totalClasses || 0);
      document.getElementById('manageRolesBtn').classList.toggle('hidden', !res.canManageRoles);

      if (document.getElementById('dirSpecialtyFilter').options.length <= 1) {
        populateSpecialties(res.specialties);
      }
      renderDirectory(currentEntries);
    } catch (err) {
      if (err && err.status === 403 && App.state.user && App.state.user.role === 'staff') {
        App.showToast('You do not have permission to view Employee Directory.', true);
        window.location.href = App.url('/staff-dashboard.html');
        return;
      }
      App.showToast(err.message, true);
    }
  }

  function exportCsv() {
    var rows = [['EMP ID', 'Name', 'Role', 'Designation', 'Subject Specialty', 'Homeroom Class', 'Assigned Classes', 'Email', 'Activated']];
    currentEntries.forEach(function (u) {
      rows.push([u.empId, u.name, u.role, u.designation, u.specialtySubject, u.homeroomClass, (u.assignedClasses || []).join('; '), u.email, u.isActivated ? 'Yes' : 'Pending']);
    });
    var csv = rows.map(function (r) {
      return r.map(function (c) {
        var v = String(c == null ? '' : c);
        if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
        return '"' + v.replace(/"/g, '""') + '"';
      }).join(',');
    }).join('\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'VidyaOS_Directory_' + App.state.academicYear + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function boot() {
    var state = await App.initProtectedPage('directory', ['admin', 'staff']);
    if (!state) return;

    var timer = null;
    document.getElementById('dirSearchInput').addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(loadDirectory, 180);
    });
    document.getElementById('dirRoleFilter').addEventListener('change', loadDirectory);
    document.getElementById('dirSpecialtyFilter').addEventListener('change', loadDirectory);
    document.getElementById('exportDirCsvBtn').addEventListener('click', exportCsv);

    await loadDirectory();
  }

  boot();
})();
