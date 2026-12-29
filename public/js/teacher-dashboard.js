(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  function renderDashboard(data) {
    var t = data.teacher || {};
    document.getElementById('tchWelcomeHeading').textContent = 'Welcome, ' + (t.name || 'Teacher');
    document.getElementById('tchSubLine').textContent =
      (t.designation || 'Faculty') + (t.specialtySubject ? ' · Specialty: ' + t.specialtySubject : '') + ' · ' + data.today + ' (' + data.dayCode + ')';

    document.getElementById('tchKpiClasses').textContent = String((data.assignedClasses || []).length);
    document.getElementById('tchKpiPeriods').textContent = String((data.regularSchedule || []).length);
    document.getElementById('tchKpiSubs').textContent = String((data.subDuties || []).length);
    document.getElementById('tchKpiHw').textContent = String(data.homeworkCount || 0);

    var schedBox = document.getElementById('tchTodaySchedule');
    S.clearNode(schedBox);
    var times = data.sessionTimes || {};
    var combined = [];
    (data.regularSchedule || []).forEach(function (r) {
      combined.push({ session: r.session_number, className: r.class_name, room: r.class_room, subject: r.subject_name, isSub: false });
    });
    (data.subDuties || []).forEach(function (s) {
      combined.push({ session: s.session_number, className: s.class_name, room: s.class_room, subject: s.subject_name, isSub: true, absent: s.absent_teacher_name });
    });
    combined.sort(function (a, b) { return a.session - b.session; });

    if (combined.length === 0) {
      schedBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No periods scheduled for today.'));
    } else {
      combined.forEach(function (item) {
        var row = S.el('div', 'p-3 rounded-lg border flex items-center justify-between gap-3 ' + (item.isSub ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-300/70 dark:border-amber-800' : 'bg-surface-container-low dark:bg-slate-950 border-outline-variant/30 dark:border-slate-800'));
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', 'Session ' + item.session + ' (' + (times[item.session] || '') + ') · ' + item.className));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', item.subject + ' · ' + item.room + (item.isSub ? ' · Covering for ' + item.absent : '')));
        row.appendChild(left);
        row.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ' + (item.isSub ? 'bg-amber-200 text-amber-900 dark:bg-amber-900/60 dark:text-amber-200' : 'bg-primary-container text-on-primary-container dark:bg-primary/40 dark:text-primary-fixed'), item.isSub ? 'Substitution' : 'Regular'));
        schedBox.appendChild(row);
      });
    }

    var clsBox = document.getElementById('tchAssignedClasses');
    S.clearNode(clsBox);
    if (!data.assignedClasses || data.assignedClasses.length === 0) {
      clsBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No classes currently assigned.'));
    } else {
      data.assignedClasses.forEach(function (c) {
        var row = S.el('div', 'p-3 rounded-lg bg-surface-container-low dark:bg-slate-950 border border-outline-variant/30 dark:border-slate-800 flex items-center justify-between gap-3');
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-bold text-on-surface dark:text-white', c.display_name + (c.class_teacher_emp_id === t.empId ? ' ★ Class Teacher' : '')));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', c.room + ' · ' + c.total_students + ' Students · Marked Today: ' + c.marked_count + '/' + c.total_students));
        row.appendChild(left);
        var link = S.el('a', 'px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-outline-variant/50 dark:border-slate-700 text-[11px] font-semibold text-primary dark:text-primary-fixed hover:bg-primary hover:text-white shrink-0', 'Attendance');
        link.href = App.url('/attendance.html?classId=' + encodeURIComponent(c.id));
        row.appendChild(link);
        clsBox.appendChild(row);
      });
    }

    var hwBox = document.getElementById('tchRecentHw');
    S.clearNode(hwBox);
    if (!data.recentHomework || data.recentHomework.length === 0) {
      hwBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No homework uploaded yet.'));
    } else {
      data.recentHomework.forEach(function (h) {
        var row = S.el('div', 'p-2.5 rounded-lg bg-surface-container-low/70 dark:bg-slate-950 border border-outline-variant/25 dark:border-slate-800');
        row.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white truncate', h.title));
        row.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', h.class_name + ' · ' + h.subject_name + ' · Due ' + h.due_date));
        hwBox.appendChild(row);
      });
    }

    var nBox = document.getElementById('tchNotices');
    S.clearNode(nBox);
    if (!data.notices || data.notices.length === 0) {
      nBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No active school notices.'));
    } else {
      data.notices.forEach(function (n) {
        var row = S.el('div', 'p-2.5 rounded-lg bg-surface-container-low/70 dark:bg-slate-950 border border-outline-variant/25 dark:border-slate-800');
        row.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white', n.title));
        row.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', n.category + ' · ' + n.created_at));
        nBox.appendChild(row);
      });
    }

    var lBox = document.getElementById('tchLeaves');
    S.clearNode(lBox);
    if (!data.leaves || data.leaves.length === 0) {
      lBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'No leave requests submitted.'));
    } else {
      data.leaves.forEach(function (l) {
        var row = S.el('div', 'p-2.5 rounded-lg bg-surface-container-low/70 dark:bg-slate-950 border border-outline-variant/25 dark:border-slate-800 flex items-center justify-between gap-2');
        var left = S.el('div', 'min-w-0');
        left.appendChild(S.el('div', 'text-xs font-semibold text-on-surface dark:text-white', l.leave_date + ' · ' + l.leave_type));
        left.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400 truncate', l.reason));
        row.appendChild(left);
        var cls = l.status === 'Approved' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
          : (l.status === 'Rejected' || l.status === 'Cancelled' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200');
        row.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ' + cls, l.status));
        lBox.appendChild(row);
      });
    }
  }

  var selectedTeacherEmpId = '';

  async function loadDashboard() {
    try {
      var url = '/api/teacher/dashboard';
      if (App.state.user && App.state.user.role === 'admin' && selectedTeacherEmpId) {
        url += '?teacherEmpId=' + encodeURIComponent(selectedTeacherEmpId);
      }
      var data = await App.api(url);
      renderDashboard(data);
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
        await loadDashboard();
      });
      wrap.classList.remove('hidden');
      wrap.classList.add('flex');
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function boot() {
    var state = await App.initProtectedPage('teacher-dashboard', ['teacher', 'admin']);
    if (!state) return;

    if (state.user.role === 'admin') {
      await initAdminTeacherSelector();
    }
    await loadDashboard();
  }

  boot();
})();
