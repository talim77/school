(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var latestSummary = null;

  function renderStageChart(series) {
    var container = document.getElementById('stageChartBars');
    S.clearNode(container);
    var maxVal = 50;
    (series || []).forEach(function (pt) {
      if (pt.enrolled > maxVal) maxVal = pt.enrolled;
      if (pt.capacity > maxVal) maxVal = pt.capacity;
    });

    (series || []).forEach(function (pt) {
      var col = S.el('div', 'flex-1 flex flex-col items-center gap-2 justify-end min-w-0');
      var bars = S.el('div', 'w-full h-40 flex items-end justify-center gap-1.5');
      var enrolledPx = Math.max(8, Math.round((pt.enrolled / maxVal) * 150));
      var capacityPx = Math.max(8, Math.round((pt.capacity / maxVal) * 150));

      var barA = S.el('div', 'w-4 sm:w-7 bg-primary rounded-t transition-all');
      barA.style.height = enrolledPx + 'px';
      barA.title = pt.stage + ' Enrolled: ' + pt.enrolled + ' students (' + pt.classCount + ' classes)';

      var barB = S.el('div', 'w-4 sm:w-7 bg-primary-container rounded-t transition-all');
      barB.style.height = capacityPx + 'px';
      barB.title = pt.stage + ' Capacity: ' + pt.capacity + ' seats';

      bars.appendChild(barA);
      bars.appendChild(barB);
      col.appendChild(bars);
      col.appendChild(S.el('span', 'text-[11px] font-medium text-on-surface-variant dark:text-slate-400 text-center truncate w-full', pt.stage));
      container.appendChild(col);
    });
  }

  function renderApprovals(items, isAdmin) {
    var listEl = document.getElementById('approvalsList');
    var badgeEl = document.getElementById('approvalsBadge');
    S.clearNode(listEl);

    var list = items || [];
    badgeEl.textContent = list.length + ' Pending';

    if (list.length === 0) {
      listEl.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400 py-4 text-center', 'All approval requests are cleared.'));
      return;
    }

    list.forEach(function (item) {
      var card = S.el('div', 'p-3.5 rounded-lg bg-surface-container-low dark:bg-slate-800/60 border border-outline-variant/30 dark:border-slate-700');
      card.appendChild(S.el('span', 'inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-primary-container text-on-primary-container mb-1.5', item.badge_label));
      card.appendChild(S.el('h4', 'text-sm font-semibold text-on-surface dark:text-white', item.title));
      card.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-300 mt-0.5', item.subtitle));

      if (isAdmin) {
        var actions = S.el('div', 'mt-3 flex items-center gap-2');
        var approveBtn = S.el('button', 'flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold bg-primary text-white hover:bg-primary-dim transition-colors', 'Approve');
        approveBtn.type = 'button';
        approveBtn.addEventListener('click', function () { decideApproval(item.id, 'Approved'); });

        var rejectBtn = S.el('button', 'flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 text-error dark:text-rose-300 border border-error/40 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors', 'Reject');
        rejectBtn.type = 'button';
        rejectBtn.addEventListener('click', function () { decideApproval(item.id, 'Rejected'); });

        actions.appendChild(approveBtn);
        actions.appendChild(rejectBtn);
        card.appendChild(actions);
      }
      listEl.appendChild(card);
    });
  }

  async function decideApproval(id, decision) {
    try {
      await App.api('/api/approvals/' + encodeURIComponent(id) + '/decision', {
        method: 'POST',
        body: { decision: decision }
      });
      App.showToast('Request marked ' + decision + '.');
      await loadSummary();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function renderClassSummary(rows) {
    var tbody = document.getElementById('classSummaryBody');
    S.clearNode(tbody);
    (rows || []).forEach(function (r) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/60 dark:hover:bg-slate-800/40');
      var th = S.el('th', 'py-3 pr-4 font-semibold text-on-surface dark:text-white', r.className);
      th.scope = 'row';
      tr.appendChild(th);
      tr.appendChild(S.el('td', 'py-3 px-3 text-right text-on-surface-variant dark:text-slate-300 tabular-nums', r.totalStudents));
      tr.appendChild(S.el('td', 'py-3 px-3 text-right font-medium text-emerald-700 dark:text-emerald-400 tabular-nums', r.present));
      tr.appendChild(S.el('td', 'py-3 px-3 text-right font-medium text-rose-700 dark:text-rose-400 tabular-nums', r.absent));

      var rateTd = S.el('td', 'py-3 pl-3 text-right');
      var pctText = r.attendancePct === null || r.attendancePct === undefined ? 'Unmarked' : (r.attendancePct + '%');
      var badgeCls = r.attendancePct === null || r.attendancePct === undefined
        ? 'px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
        : 'px-2 py-0.5 rounded-full text-xs font-semibold bg-secondary-container text-on-secondary-container tabular-nums';
      rateTd.appendChild(S.el('span', badgeCls, pctText));
      tr.appendChild(rateTd);
      tbody.appendChild(tr);
    });
  }

  function renderAuditLogs(logs, isAdmin) {
    var listEl = document.getElementById('auditList');
    S.clearNode(listEl);
    if (!isAdmin) {
      listEl.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400 py-4', 'Audit logs are restricted to Principal (Admin) accounts.'));
      return;
    }
    (logs || []).forEach(function (log) {
      var row = S.el('div', 'flex items-start gap-3 p-2.5 rounded-lg bg-surface-container-low/60 dark:bg-slate-800/40');
      var badge = S.el('span', 'px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-primary-container/60 text-on-primary-container shrink-0 mt-0.5', log.action);
      var body = S.el('div', 'min-w-0 flex-1');
      body.appendChild(S.el('p', 'text-xs font-semibold text-on-surface dark:text-white', log.target + (log.details ? ' — ' + log.details : '')));
      body.appendChild(S.el('p', 'text-[11px] text-on-surface-variant dark:text-slate-400 mt-0.5', log.actor_name + ' (' + log.actor_emp_id + ') · ' + log.created_at));
      row.appendChild(badge);
      row.appendChild(body);
      listEl.appendChild(row);
    });
  }

  function renderSummary(data, user) {
    latestSummary = data;
    document.getElementById('dashDateSub').textContent = 'Real-time institutional overview · ' + data.today + ' · AY ' + data.academicYear;
    document.getElementById('kpiStudents').textContent = Number(data.kpis.totalStudents).toLocaleString('en-IN');
    document.getElementById('kpiStudentsSub').textContent = data.kpis.newAdmissions + ' new admissions · ' + (data.kpis.totalClasses || 0) + ' classes · ' + (data.kpis.totalTeachers || 0) + ' teachers';
    document.getElementById('kpiAttendance').textContent = data.kpis.todayAttendancePct === null || data.kpis.todayAttendancePct === undefined ? '—' : (data.kpis.todayAttendancePct + '%');
    document.getElementById('kpiFeeToday').textContent = S.formatINR(data.kpis.todayFeeCollection);
    document.getElementById('kpiPendingDues').textContent = 'Pending School Dues ' + S.formatINR(data.kpis.pendingDues);
    document.getElementById('kpiApprovals').textContent = String(data.kpis.pendingApprovals);

    renderStageChart(data.stageSeries);
    renderApprovals(data.approvals, user.role === 'admin');
    renderClassSummary(data.classSummary);
    renderAuditLogs(data.recentAudit, user.role === 'admin');
  }

  async function loadSummary() {
    var user = App.state.user;
    try {
      var data = await App.api('/api/dashboard/summary');
      await ODB.setCache('dashboard_summary_' + App.state.academicYear, data);
      renderSummary(data, user);
    } catch (err) {
      if (err && err.status === 403 && user && user.role === 'staff') {
        window.location.href = App.url('/staff-dashboard.html');
        return;
      }
      var cached = await ODB.getCache('dashboard_summary_' + App.state.academicYear);
      if (cached) {
        renderSummary(cached, user);
        App.showToast('Showing offline cached dashboard snapshot.');
      } else {
        App.showToast(err.message, true);
      }
    }
  }

  function csvCell(val) {
    var s = String(val == null ? '' : val);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function exportCsvReport() {
    if (!latestSummary) return;
    var lines = ['Class,Total Students,Present,Absent,Attendance %'];
    (latestSummary.classSummary || []).forEach(function (r) {
      var pct = r.attendancePct === null || r.attendancePct === undefined ? 'Unmarked' : (r.attendancePct + '%');
      lines.push([csvCell(r.className), r.totalStudents, r.present, r.absent, csvCell(pct)].join(','));
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'VidyaOS_Daily_Report_' + (latestSummary.today || 'today').replace(/\//g, '-') + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function boot() {
    var state = await App.initProtectedPage('dashboard', ['admin']);
    if (!state) return;
    if (state.user.role !== 'admin') {
      var cta = document.getElementById('manageRolesCta');
      if (cta) cta.classList.add('hidden');
      var attLink = document.getElementById('openAttendanceLink');
      if (attLink) attLink.classList.add('hidden');
    }
    document.getElementById('exportReportBtn').addEventListener('click', exportCsvReport);
    window.addEventListener('vidyaos:synced', loadSummary);
    await loadSummary();
  }

  boot();
})();
