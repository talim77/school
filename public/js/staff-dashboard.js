(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  function renderQuickActions(user) {
    var box = document.getElementById('staffQuickActions');
    S.clearNode(box);
    var perms = user.permissions || {};
    var isAdmin = user.role === 'admin';

    if (isAdmin || perms.fees?.collect) {
      var feeA = S.el('a', 'px-3.5 py-2 rounded-lg text-xs font-semibold bg-primary hover:bg-primary-dim text-white shadow-sm', '+ Collect School Fee');
      feeA.href = App.url('/fees.html');
      box.appendChild(feeA);
    }
    if (isAdmin || perms.students?.create) {
      var stuA = S.el('a', 'px-3.5 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 text-on-surface dark:text-slate-200 border border-outline-variant/50 dark:border-slate-700 hover:bg-surface-container-low dark:hover:bg-slate-800', '+ New Admission');
      stuA.href = App.url('/students.html');
      box.appendChild(stuA);
    }
    if (isAdmin || perms.timetable?.view) {
      var ttA = S.el('a', 'px-3.5 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 text-on-surface dark:text-slate-200 border border-outline-variant/50 dark:border-slate-700 hover:bg-surface-container-low dark:hover:bg-slate-800', 'Substitutions Desk');
      ttA.href = App.url('/timetable.html');
      box.appendChild(ttA);
    }
    var allNoticesLink = document.getElementById('staffAllNoticesLink');
    if (allNoticesLink) {
      allNoticesLink.classList.toggle('hidden', !(isAdmin || perms.notices?.view));
    }
  }

  function renderPermissionChips(user) {
    var box = document.getElementById('staffPermissionsChips');
    S.clearNode(box);
    if (user.role === 'admin') {
      box.appendChild(S.el('span', 'px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', 'Principal Preview Mode (Full Access)'));
      return;
    }
    var perms = user.permissions || {};
    var checks = [
      ['Students View', perms.students?.view],
      ['New Admission', perms.students?.create],
      ['Edit Student', perms.students?.edit],
      ['Fees View', perms.fees?.view],
      ['Collect School Fee', perms.fees?.collect],
      ['Request Concession', perms.fees?.requestDiscount],
      ['Academic Matrix View', perms.academic?.view],
      ['Academic Matrix Edit', perms.academic?.edit],
      ['Timetable & Substitutions View', perms.timetable?.view],
      ['Assign Substitutes', perms.timetable?.edit],
      ['Notices Publish', perms.notices?.publish]
    ];
    checks.forEach(function (pair) {
      var cls = pair[1]
        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
        : 'bg-surface-container-low text-on-surface-variant dark:bg-slate-950 dark:text-slate-500 border border-outline-variant/30 dark:border-slate-800 line-through';
      box.appendChild(S.el('span', 'px-2.5 py-1 rounded-full text-[11px] font-semibold ' + cls, pair[0]));
    });
  }

  function renderData(data) {
    var k = data.kpis || {};
    document.getElementById('staffDateSub').textContent = 'AY ' + data.academicYear + ' · Operations Desk (' + data.today + ')';
    document.getElementById('stfKpiFees').textContent = S.formatINR(k.todayFeeTotal || 0);
    document.getElementById('stfKpiFeesSub').textContent = (k.todayReceiptCount || 0) + ' receipt(s) issued today';
    document.getElementById('stfKpiDues').textContent = S.formatINR(k.pendingDues || 0);
    document.getElementById('stfKpiStudents').textContent = Number(k.totalStudents || 0).toLocaleString('en-IN');
    document.getElementById('stfKpiStudentsSub').textContent = (k.newAdmissions || 0) + ' new admissions in AY ' + data.academicYear;
    document.getElementById('stfKpiSubs').textContent = String(k.substitutionsToday || 0);
    document.getElementById('stfKpiSubsSub').textContent = (k.pendingLeavesCount || 0) + ' teacher leave(s) today';

    var recBody = document.getElementById('staffReceiptsBody');
    S.clearNode(recBody);
    if (!data.recentReceipts || data.recentReceipts.length === 0) {
      var trE = document.createElement('tr');
      var tdE = S.el('td', 'p-5 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No receipts available or Fees permission not granted.');
      tdE.colSpan = 4;
      trE.appendChild(tdE);
      recBody.appendChild(trE);
    } else {
      data.recentReceipts.forEach(function (r) {
        var tr = S.el('tr', '');
        var th = S.el('th', 'py-2.5 px-4 font-mono font-semibold text-primary dark:text-primary-fixed whitespace-nowrap', r.receipt_no);
        th.scope = 'row';
        tr.appendChild(th);
        var stuTd = S.el('td', 'py-2.5 px-3');
        stuTd.appendChild(S.el('div', 'font-medium text-on-surface dark:text-white', r.student_name));
        stuTd.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', r.adm_no + ' · ' + r.class_name));
        tr.appendChild(stuTd);
        tr.appendChild(S.el('td', 'py-2.5 px-3 text-on-surface-variant dark:text-slate-300', r.payment_mode));
        tr.appendChild(S.el('td', 'py-2.5 px-4 text-right font-semibold tabular-nums text-on-surface dark:text-white', S.formatINR(r.total_amount)));
        recBody.appendChild(tr);
      });
    }

    var reqList = document.getElementById('staffRequestsList');
    S.clearNode(reqList);
    if (!data.myRequests || data.myRequests.length === 0) {
      reqList.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No approval requests submitted by your counter yet.'));
    } else {
      data.myRequests.forEach(function (reqItem) {
        var card = S.el('div', 'p-3 rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/30 dark:border-slate-800 flex items-center justify-between gap-3');
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white truncate', reqItem.badge_label + ' · ' + reqItem.title));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400 truncate', reqItem.subtitle));
        card.appendChild(left);
        var stCls = reqItem.status === 'Approved'
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
          : (reqItem.status === 'Rejected' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200');
        card.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ' + stCls, reqItem.status));
        reqList.appendChild(card);
      });
    }

    var nList = document.getElementById('staffNoticesList');
    S.clearNode(nList);
    if (!data.notices || data.notices.length === 0) {
      nList.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No recent circulars for staff.'));
    } else {
      data.notices.forEach(function (n) {
        var row = S.el('div', 'p-2.5 rounded-lg bg-surface-container-low/70 dark:bg-slate-950 border border-outline-variant/25 dark:border-slate-800');
        row.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white', n.title));
        row.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400 mt-0.5', n.category + ' · ' + n.created_at));
        nList.appendChild(row);
      });
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('staff-dashboard', ['staff', 'admin']);
    if (!state) return;

    renderQuickActions(state.user);
    renderPermissionChips(state.user);

    if (state.user.role === 'staff' && !state.user.permissions?.fees?.view) {
      document.getElementById('openFeeCounterLink').classList.add('hidden');
    }

    try {
      var data = await App.api('/api/dashboard/staff-summary');
      renderData(data);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  boot();
})();
