(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  function renderMyTimetable(data) {
    var tbody = document.getElementById('myTimetableBody');
    S.clearNode(tbody);
    var days = data.days || ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    var times = data.sessionTimes || {};
    var allocs = data.allocations || [];
    document.getElementById('myPeriodsBadge').textContent = allocs.length + ' Slot(s) / Day';

    for (var sNum = 1; sNum <= 7; sNum++) {
      var tr = S.el('tr', '');
      var th = S.el('th', 'py-3 px-4 font-semibold text-on-surface dark:text-white whitespace-nowrap bg-surface-container-low/40 dark:bg-slate-950/30');
      th.scope = 'row';
      th.appendChild(S.el('div', '', 'Session ' + sNum));
      th.appendChild(S.el('div', 'text-[11px] font-normal text-on-surface-variant dark:text-slate-400', times[sNum] || ''));
      tr.appendChild(th);

      days.forEach(function (dayCode) {
        var td = S.el('td', 'py-2.5 px-3 align-top min-w-[130px]');
        var match = allocs.find(function (a) {
          return a.session_number === sNum && (a.day_of_week === dayCode || a.day_of_week === 'MON-SAT');
        });
        if (match) {
          var box = S.el('div', 'p-2 rounded-lg bg-primary-container/35 dark:bg-primary/25 border border-primary/20 dark:border-primary/40');
          box.appendChild(S.el('div', 'font-semibold text-on-primary-container dark:text-primary-fixed', match.class_name));
          box.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-300', match.subject_name + ' · ' + match.class_room));
          td.appendChild(box);
        } else {
          td.appendChild(S.el('span', 'text-[11px] text-on-surface-variant/60 dark:text-slate-600', 'Free Period'));
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }

    var leavesBox = document.getElementById('myLeavesList');
    S.clearNode(leavesBox);
    if (!data.leaves || data.leaves.length === 0) {
      leavesBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No leave applications submitted yet.'));
    } else {
      data.leaves.forEach(function (l) {
        var card = S.el('div', 'p-3 rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/30 dark:border-slate-800 flex items-center justify-between gap-3');
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', l.leave_date + ' · ' + l.leave_type));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', l.reason));
        card.appendChild(left);

        var right = S.el('div', 'flex items-center gap-2 shrink-0');
        var cls = l.status === 'Approved' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
          : (l.status === 'Rejected' || l.status === 'Cancelled' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200');
        right.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold ' + cls, l.status));
        if (l.status === 'Pending') {
          var cancelBtn = S.el('button', 'px-2 py-1 rounded-md text-[11px] font-semibold text-error dark:text-rose-300 border border-error/30 hover:bg-rose-50 dark:hover:bg-rose-950/40', 'Cancel');
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', async function () {
            try {
              await App.api('/api/teacher/leaves/' + encodeURIComponent(l.id), { method: 'DELETE' });
              App.showToast('Leave request cancelled.');
              await loadTimetable();
            } catch (err) {
              App.showToast(err.message, true);
            }
          });
          right.appendChild(cancelBtn);
        }
        card.appendChild(right);
        leavesBox.appendChild(card);
      });
    }

    var subBox = document.getElementById('mySubDutiesList');
    S.clearNode(subBox);
    if (!data.substitutionDuties || data.substitutionDuties.length === 0) {
      subBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No substitution duties assigned to you.'));
    } else {
      data.substitutionDuties.forEach(function (sub) {
        var row = S.el('div', 'p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-300/60 dark:border-amber-800');
        row.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', sub.sub_date + ' · Session ' + sub.session_number + ' · ' + sub.class_name));
        row.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-300', sub.subject_name + ' · Covering for ' + sub.absent_teacher_name));
        subBox.appendChild(row);
      });
    }
  }

  var selectedTeacherEmpId = '';

  async function loadTimetable() {
    try {
      var url = '/api/teacher/timetable';
      if (App.state.user && App.state.user.role === 'admin' && selectedTeacherEmpId) {
        url += '?teacherEmpId=' + encodeURIComponent(selectedTeacherEmpId);
      }
      var data = await App.api(url);
      renderMyTimetable(data);
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function initAdminTeacherSelector() {
    var wrap = document.getElementById('adminTeacherSelectWrap');
    var sel = document.getElementById('adminTeacherSelect');
    if (!wrap || !sel) return;
    try {
      var res = await App.api('/api/users');
      var teachers = (res.users || []).filter(function (u) { return u.role === 'teacher' && u.active; });
      S.clearNode(sel);
      if (teachers.length === 0) {
        sel.appendChild(S.el('option', '', 'No active teachers'));
        wrap.classList.remove('hidden');
        wrap.classList.add('flex');
        return;
      }
      teachers.forEach(function (t) {
        var opt = S.el('option', '', t.name + ' (' + t.empId + (t.specialtySubject ? ' · ' + t.specialtySubject : '') + ')');
        opt.value = t.empId;
        sel.appendChild(opt);
      });
      var qEmp = new URLSearchParams(window.location.search).get('teacherEmpId');
      selectedTeacherEmpId = (qEmp && teachers.some(function (t) { return t.empId === qEmp.toUpperCase(); }))
        ? qEmp.toUpperCase()
        : teachers[0].empId;
      sel.value = selectedTeacherEmpId;
      sel.addEventListener('change', async function () {
        selectedTeacherEmpId = sel.value;
        await loadTimetable();
      });
      wrap.classList.remove('hidden');
      wrap.classList.add('flex');
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('teacher-timetable', ['teacher', 'admin']);
    if (!state) return;

    document.getElementById('leaveDateInput').value = S.formatDateDDMMYYYY(new Date());
    document.getElementById('printMyTtBtn').addEventListener('click', function () { window.print(); });

    if (state.user.role === 'admin') {
      document.getElementById('leaveApplyForm').classList.add('hidden');
      await initAdminTeacherSelector();
    } else {
      document.getElementById('leaveApplyForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        var btn = document.getElementById('submitLeaveBtn');
        btn.disabled = true;
        try {
          await App.api('/api/teacher/leaves', {
            method: 'POST',
            body: {
              leaveDate: document.getElementById('leaveDateInput').value.trim(),
              leaveType: document.getElementById('leaveTypeSelect').value,
              reason: document.getElementById('leaveReasonInput').value.trim()
            }
          });
          document.getElementById('leaveReasonInput').value = '';
          App.showToast('Leave request submitted to Principal Approval Queue.');
          await loadTimetable();
        } catch (err) {
          App.showToast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    }

    await loadTimetable();
  }

  boot();
})();
