(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var activeTab = 'Pending';
  var cachedApprovals = [];
  var cachedLogs = [];

  function escapeCsvCell(val) {
    var str = String(val == null ? '' : val);
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return '"' + str.replace(/"/g, '""') + '"';
  }

  function renderApprovals() {
    var grid = document.getElementById('approvalCardsGrid');
    var q = (document.getElementById('approvalSearchInput').value || '').trim().toLowerCase();
    S.clearNode(grid);

    var filtered = cachedApprovals.filter(function (item) {
      if (activeTab === 'Pending' && item.status !== 'Pending') return false;
      if (activeTab === 'History' && item.status === 'Pending') return false;
      if (!q) return true;
      return (item.title + ' ' + item.subtitle + ' ' + item.badge_label + ' ' + item.requester_name + ' ' + item.requester_emp_id).toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      var empty = S.el('div', 'col-span-full bg-white dark:bg-slate-900 rounded-xl p-6 text-center text-xs text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800',
        activeTab === 'Pending' ? 'All pending approval requests are cleared.' : 'No historical decisions found.');
      grid.appendChild(empty);
      return;
    }

    filtered.forEach(function (item) {
      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-xl p-4 shadow-sm border border-outline-variant/40 dark:border-slate-800 flex flex-col justify-between gap-4');

      var top = S.el('div', 'space-y-2');
      var metaRow = S.el('div', 'flex items-center justify-between gap-2');
      var badgeClass = item.type === 'discount'
        ? 'bg-tertiary-container text-on-tertiary-container'
        : (item.type === 'attendance_unlock' ? 'bg-primary-container text-on-primary-container' : 'bg-secondary-container text-on-secondary-container');
      metaRow.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold ' + badgeClass, item.badge_label));
      metaRow.appendChild(S.el('span', 'text-xs text-on-surface-variant dark:text-slate-400', item.created_at));
      top.appendChild(metaRow);

      top.appendChild(S.el('h3', 'text-sm font-bold font-headline text-on-surface dark:text-white', item.title));
      top.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-300 leading-relaxed', item.subtitle));
      card.appendChild(top);

      var footer = S.el('div', 'flex items-center justify-between gap-3 pt-3 border-t border-outline-variant/25 dark:border-slate-800');
      footer.appendChild(S.el('span', 'text-xs text-on-surface-variant dark:text-slate-400 truncate', 'Requester: ' + item.requester_name + ' (' + item.requester_emp_id + ')'));

      if (item.status === 'Pending') {
        var actions = S.el('div', 'flex items-center gap-2 shrink-0');
        var rejectBtn = S.el('button', 'px-3 py-1.5 rounded-lg text-xs font-semibold border border-error/40 text-error dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30', 'Reject');
        rejectBtn.type = 'button';
        rejectBtn.addEventListener('click', function () { decide(item.id, 'Rejected'); });

        var approveBtn = S.el('button', 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-primary text-white hover:bg-primary-dim', 'Approve');
        approveBtn.type = 'button';
        approveBtn.addEventListener('click', function () { decide(item.id, 'Approved'); });

        actions.appendChild(rejectBtn);
        actions.appendChild(approveBtn);
        footer.appendChild(actions);
      } else {
        var statusClass = item.status === 'Approved'
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
          : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200';
        footer.appendChild(S.el('span', 'px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 ' + statusClass, item.status + (item.decided_by ? ' · ' + item.decided_by : '')));
      }

      card.appendChild(footer);
      grid.appendChild(card);
    });
  }

  function renderAuditLogs() {
    var tbody = document.getElementById('auditTableBody');
    S.clearNode(tbody);

    if (!cachedLogs || cachedLogs.length === 0) {
      var emptyTr = document.createElement('tr');
      var emptyTd = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No audit log entries match the current filter.');
      emptyTd.colSpan = 6;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      return;
    }

    cachedLogs.forEach(function (log) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40 transition-colors');
      tr.appendChild(S.el('td', 'py-3 px-4 font-mono whitespace-nowrap text-on-surface-variant dark:text-slate-400', log.created_at));

      var th = S.el('th', 'py-3 px-4 font-semibold whitespace-nowrap text-on-surface dark:text-white', log.actor_name + ' (' + log.actor_emp_id + ')');
      th.scope = 'row';
      tr.appendChild(th);

      var roleTd = S.el('td', 'py-3 px-4 whitespace-nowrap');
      var roleLabel = log.actor_role === 'admin' ? 'Principal' : (log.actor_role === 'staff' ? 'Staff' : 'Teacher');
      roleTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-secondary-container text-on-secondary-container', roleLabel));
      tr.appendChild(roleTd);

      var actTd = S.el('td', 'py-3 px-4 whitespace-nowrap');
      actTd.appendChild(S.el('code', 'px-2 py-0.5 rounded bg-surface-container dark:bg-slate-800 text-primary dark:text-primary-fixed font-mono font-semibold', log.action));
      tr.appendChild(actTd);

      tr.appendChild(S.el('td', 'py-3 px-4 whitespace-nowrap font-medium text-on-surface dark:text-slate-200', log.target));
      tr.appendChild(S.el('td', 'py-3 px-4 text-on-surface-variant dark:text-slate-300', log.details));
      tbody.appendChild(tr);
    });
  }

  async function decide(id, decision) {
    try {
      await App.api('/api/approvals/' + encodeURIComponent(id) + '/decision', {
        method: 'POST',
        body: { decision: decision }
      });
      App.showToast('Request marked ' + decision + '.');
      await Promise.all([loadApprovals(), loadAuditLogs()]);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function loadApprovals() {
    try {
      var res = await App.api('/api/approvals?status=All');
      cachedApprovals = res.approvals || [];
      document.getElementById('pendingCountTab').textContent = String(res.pendingCount || 0);
      await ODB.setCache('approvals_all', cachedApprovals);
    } catch (err) {
      if (!navigator.onLine) {
        cachedApprovals = (await ODB.getCache('approvals_all')) || [];
        document.getElementById('pendingCountTab').textContent = String(cachedApprovals.filter(function (a) { return a.status === 'Pending'; }).length);
      } else {
        App.showToast(err.message, true);
      }
    }
    renderApprovals();
  }

  async function loadAuditLogs() {
    var q = (document.getElementById('auditSearchInput').value || '').trim();
    var category = document.getElementById('auditCategorySelect').value || 'all';
    try {
      var res = await App.api('/api/audit-logs?category=' + encodeURIComponent(category) + '&q=' + encodeURIComponent(q));
      cachedLogs = res.logs || [];
      if (!q && category === 'all') {
        await ODB.setCache('audit_logs_all', cachedLogs);
      }
    } catch (err) {
      if (!navigator.onLine) {
        cachedLogs = (await ODB.getCache('audit_logs_all')) || [];
      } else {
        App.showToast(err.message, true);
      }
    }
    renderAuditLogs();
  }

  function exportAuditCsv() {
    var rows = [['Date', 'Actor Name', 'EMP ID', 'Role', 'Action', 'Target', 'Details']];
    (cachedLogs || []).forEach(function (l) {
      rows.push([l.created_at, l.actor_name, l.actor_emp_id, l.actor_role, l.action, l.target, l.details]);
    });
    var csv = rows.map(function (r) { return r.map(escapeCsvCell).join(','); }).join('\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'VidyaOS_Immutable_Audit_Logs.csv';
    a.click();
    URL.revokeObjectURL(a.href);
    App.showToast('Audit log CSV downloaded.');
  }

  async function init() {
    var session = await App.initProtectedPage('approvals', ['admin']);
    if (!session) return;

    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeTab = btn.dataset.tab || 'Pending';
        document.getElementById('queueHeading').textContent = activeTab === 'Pending' ? 'Pending Approval Queue' : 'Approval Decision History';
        document.querySelectorAll('.tab-btn').forEach(function (b) {
          var active = b === btn;
          b.setAttribute('aria-selected', String(active));
          b.className = active
            ? 'tab-btn px-3 py-1.5 rounded-md text-xs font-semibold bg-white dark:bg-primary text-primary dark:text-white shadow-sm'
            : 'tab-btn px-3 py-1.5 rounded-md text-xs font-medium text-on-surface-variant dark:text-slate-300';
        });
        renderApprovals();
      });
    });

    document.getElementById('approvalSearchInput').addEventListener('input', renderApprovals);
    document.getElementById('auditSearchInput').addEventListener('input', loadAuditLogs);
    document.getElementById('auditCategorySelect').addEventListener('change', loadAuditLogs);
    document.getElementById('exportAuditCsvBtn').addEventListener('click', exportAuditCsv);

    await Promise.all([loadApprovals(), loadAuditLogs()]);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
