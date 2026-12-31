(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var classesList = [];
  var promoClassesList = [];
  var promotionReasons = ['Regular Next Class', 'Best Performance', 'Guardian Request', 'Merit Scholarship', 'Age Criteria', 'Other'];
  var studentsList = [];
  var canCreate = false;
  var canEdit = false;
  var isTeacher = false;
  var classLocked = false;
  var lockedClassId = '';
  var showFeeSummary = false;
  var canViewFullLedger = false;
  var canPromote = false;
  var canDirectPromote = false;
  var currentPromoteStudent = null;
  var wizardStep = 1;

  function populateClassSelects(classes) {
    var filterSel = document.getElementById('stuClassFilter');
    var modalSel = document.getElementById('stuNewClass');
    var editSel = document.getElementById('editStuClass');
    var prevFilter = filterSel.value || 'all';

    S.clearNode(filterSel);
    if (!classLocked) {
      var allOpt = S.el('option', '', 'All Classes (Nursery – 12)');
      allOpt.value = 'all';
      filterSel.appendChild(allOpt);
    }

    S.clearNode(modalSel);
    if (editSel) S.clearNode(editSel);
    (classes || []).forEach(function (c) {
      var label = c.display_name + ' (' + c.student_count + ' students)';
      var opt = S.el('option', '', label);
      opt.value = c.id;
      if (classLocked && c.id === lockedClassId) opt.selected = true;
      else if (c.id === prevFilter) opt.selected = true;
      filterSel.appendChild(opt);

      var mOpt = S.el('option', '', c.display_name + ' · ' + (c.room || ''));
      mOpt.value = c.id;
      modalSel.appendChild(mOpt);

      if (editSel) {
        var eOpt = S.el('option', '', c.display_name + ' · ' + (c.room || ''));
        eOpt.value = c.id;
        editSel.appendChild(eOpt);
      }
    });

    filterSel.disabled = classLocked;
    if (classLocked && lockedClassId) {
      filterSel.value = lockedClassId;
    }
  }

  function renderPendingPromotions(items) {
    var panel = document.getElementById('pendingPromotionsPanel');
    var listEl = document.getElementById('pendingPromotionsList');
    var cntEl = document.getElementById('pendingPromoCount');
    var titleEl = document.getElementById('pendingPromoTitle');
    if (!panel || !listEl) return;

    S.clearNode(listEl);
    var rows = Array.isArray(items) ? items : [];
    if (rows.length === 0) {
      panel.classList.add('hidden');
      return;
    }

    panel.classList.remove('hidden');
    cntEl.textContent = String(rows.length);
    titleEl.textContent = isTeacher ? 'My Pending Promotion Requests' : 'Pending Promotion Approvals';

    rows.forEach(function (p) {
      var row = S.el('div', 'px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs');
      var info = S.el('div', 'space-y-0.5 min-w-0');
      var head = S.el('div', 'flex flex-wrap items-center gap-2');
      head.appendChild(S.el('span', 'font-bold text-on-surface dark:text-white', p.student_name + ' (' + p.adm_no + ')'));
      head.appendChild(S.el('span', 'px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-semibold text-[11px]', p.from_class_name + ' → ' + p.to_class_name));
      if (p.is_skip) {
        head.appendChild(S.el('span', 'px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 font-semibold text-[10px]', 'Class Jump'));
      }
      info.appendChild(head);
      var meta = 'Reason: ' + p.reason + (p.note ? (' · "' + p.note + '"') : '') + ' · Requested by ' + p.requested_by_name;
      info.appendChild(S.el('div', 'text-on-surface-variant dark:text-slate-400', meta));
      row.appendChild(info);

      if (!isTeacher && canDirectPromote) {
        var acts = S.el('div', 'flex items-center gap-2 shrink-0');
        var approveBtn = S.el('button', 'vos-btn-primary vos-btn-sm', 'Approve');
        approveBtn.type = 'button';
        approveBtn.addEventListener('click', function () { decidePromotion(p.id, 'Approved'); });
        var rejectBtn = S.el('button', 'vos-btn-danger vos-btn-sm', 'Reject');
        rejectBtn.type = 'button';
        rejectBtn.addEventListener('click', function () { decidePromotion(p.id, 'Rejected'); });
        acts.appendChild(approveBtn);
        acts.appendChild(rejectBtn);
        row.appendChild(acts);
      } else {
        row.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 shrink-0', 'Awaiting Principal'));
      }
      listEl.appendChild(row);
    });
  }

  async function decidePromotion(promoId, decision) {
    try {
      await App.api('/api/promotions/' + encodeURIComponent(promoId) + '/decide', {
        method: 'POST',
        body: { decision: decision }
      });
      App.showToast(decision === 'Approved' ? 'Promotion approved & student moved!' : 'Promotion request rejected.');
      await loadStudents();
    } catch (err) {
      App.showToast(err.message || 'Could not process decision.', true);
    }
  }

  function updatePromoteModalHint() {
    if (!currentPromoteStudent) return;
    var targetId = document.getElementById('promoteTargetClass').value;
    var fromCls = promoClassesList.find(function (c) { return c.id === currentPromoteStudent.class_id; });
    var toCls = promoClassesList.find(function (c) { return c.id === targetId; });
    var isSkip = false;
    if (fromCls && toCls) {
      isSkip = (toCls.gradeRank - fromCls.gradeRank > 1) || (toCls.gradeRank < fromCls.gradeRank);
    }
    var hint = document.getElementById('promoteSkipHint');
    var reasonSel = document.getElementById('promoteReasonSelect');
    hint.classList.toggle('hidden', !isSkip);
    if (isSkip && reasonSel.value === 'Regular Next Class') {
      reasonSel.value = 'Best Performance';
    }
  }

  function openPromoteModal(st) {
    currentPromoteStudent = st;
    document.getElementById('promoteStudentId').value = st.id;
    document.getElementById('promoteStudentTitle').textContent = 'Promote ' + st.name;
    document.getElementById('promoteStudentSubtitle').textContent = 'Current: ' + st.class_name + ' · Adm #' + st.adm_no + ' · Roll ' + st.roll_no;
    document.getElementById('promoteNoteInput').value = '';

    var clsSel = document.getElementById('promoteTargetClass');
    S.clearNode(clsSel);
    var fromCls = promoClassesList.find(function (c) { return c.id === st.class_id; });
    var fromRank = fromCls ? fromCls.gradeRank : 0;
    var defaultTarget = '';

    promoClassesList.forEach(function (c) {
      if (c.id === st.class_id) return;
      var diff = c.gradeRank - fromRank;
      var tag = diff === 1 ? ' (Next Class)' : (diff > 1 ? ' (Skip +' + (diff - 1) + ' — Reason Required)' : (diff < 0 ? ' (Demote — Reason Required)' : ' (Section Change)'));
      var opt = S.el('option', '', c.display_name + tag);
      opt.value = c.id;
      if (!defaultTarget && diff === 1) defaultTarget = c.id;
      clsSel.appendChild(opt);
    });
    if (defaultTarget) clsSel.value = defaultTarget;

    var reasonSel = document.getElementById('promoteReasonSelect');
    S.clearNode(reasonSel);
    promotionReasons.forEach(function (r) {
      reasonSel.appendChild(new Option(r, r));
    });

    var notice = document.getElementById('promoteModeNotice');
    var submitBtn = document.getElementById('submitPromoteBtn');
    if (canDirectPromote) {
      notice.textContent = isTeacher
        ? 'Direct Promotion permission enabled by Principal: Student will move immediately.'
        : 'Principal action: Student will be promoted immediately and assigned the next roll number.';
      submitBtn.textContent = 'Promote Now';
    } else {
      notice.textContent = 'Approval Required: This promotion will be sent to the Principal for review. Student stays in ' + st.class_name + ' until approved.';
      submitBtn.textContent = 'Request Principal Approval';
    }

    updatePromoteModalHint();
    document.getElementById('promoteStudentDialog').showModal();
  }

  function renderClassTeacherBanner() {
    var banner = document.getElementById('classTeacherBanner');
    var classId = document.getElementById('stuClassFilter').value;
    if (!classId || classId === 'all') {
      banner.classList.add('hidden');
      S.clearNode(banner);
      return;
    }
    var cls = classesList.find(function (c) { return c.id === classId; });
    if (!cls) {
      banner.classList.add('hidden');
      return;
    }
    S.clearNode(banner);
    banner.appendChild(S.el('span', '', cls.display_name + ' · ' + cls.room + ' · Total Students: ' + cls.student_count));
    var teacherInfo = cls.class_teacher_name
      ? ('Class Teacher: ' + cls.class_teacher_name + ' (' + cls.class_teacher_emp_id + ')' + (cls.class_teacher_specialty ? ' · Specialty: ' + cls.class_teacher_specialty : ''))
      : 'No Class Teacher assigned';
    banner.appendChild(S.el('span', 'font-semibold', teacherInfo));
    banner.classList.remove('hidden');
  }

  function renderStudentsTable(students) {
    var tbody = document.getElementById('studentsTableBody');
    S.clearNode(tbody);

    var thFee = document.getElementById('thFeeSummaryCol');
    if (thFee) thFee.classList.toggle('hidden', !showFeeSummary);

    if (!students || students.length === 0) {
      var trEmpty = document.createElement('tr');
      var tdEmpty = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', isTeacher && classesList.length === 0 ? 'You are not assigned as Class Teacher for any class yet.' : 'No student admission records match your filter.');
      tdEmpty.colSpan = showFeeSummary ? 8 : 7;
      trEmpty.appendChild(tdEmpty);
      tbody.appendChild(trEmpty);
      return;
    }

    students.forEach(function (st) {
      var tr = S.el('tr', 'hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40 transition-colors');
      var thAdm = S.el('th', 'py-3 pl-5 pr-3 font-mono text-xs font-semibold text-primary dark:text-primary-fixed whitespace-nowrap', st.adm_no);
      thAdm.scope = 'row';
      tr.appendChild(thAdm);

      tr.appendChild(S.el('td', 'py-3 px-3 font-mono text-xs text-on-surface-variant dark:text-slate-400', st.roll_no));

      var nameTd = S.el('td', 'py-3 px-3');
      nameTd.appendChild(S.el('div', 'font-semibold text-on-surface dark:text-white', st.name));
      if (st.gender) {
        nameTd.appendChild(S.el('div', 'text-[11px] text-on-surface-variant dark:text-slate-400', st.gender + (st.previous_school ? ' · Prev: ' + st.previous_school : '')));
      }
      tr.appendChild(nameTd);

      tr.appendChild(S.el('td', 'py-3 px-3 font-medium text-on-surface dark:text-slate-200 whitespace-nowrap', st.class_name));

      var admTd = S.el('td', 'py-3 px-3 whitespace-nowrap');
      var typeCls = st.admission_type === 'New Admission'
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
        : 'bg-secondary-container text-on-secondary-container';
      admTd.appendChild(S.el('span', 'inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold mr-1.5 ' + typeCls, st.admission_type || 'New Admission'));
      admTd.appendChild(S.el('span', 'text-xs text-on-surface-variant dark:text-slate-400', st.admission_date || '—'));
      tr.appendChild(admTd);

      var guardTd = S.el('td', 'py-3 px-3');
      guardTd.appendChild(S.el('div', 'text-xs font-medium text-on-surface dark:text-slate-200', st.father_name));
      guardTd.appendChild(S.el('div', 'text-[11px] font-mono text-on-surface-variant dark:text-slate-400', st.father_phone));
      tr.appendChild(guardTd);

      if (showFeeSummary) {
        var feeTd = S.el('td', 'py-3 px-3 whitespace-nowrap text-xs font-semibold tabular-nums');
        var paid = Number(st.totalPaid) || 0;
        var due = Number(st.totalDue) || 0;
        feeTd.appendChild(S.el('div', 'text-emerald-700 dark:text-emerald-400', 'Paid: ' + S.formatINR(paid)));
        feeTd.appendChild(S.el('div', due > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400', due > 0 ? ('Due: ' + S.formatINR(due)) : 'All Paid'));
        tr.appendChild(feeTd);
      }

      var statusTd = S.el('td', 'py-3 pl-3 pr-5 text-right whitespace-nowrap space-x-2');
      statusTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', st.status || 'Active'));
      if (st.pendingPromotion) {
        statusTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200', 'Promo Pending → ' + st.pendingPromotion.toClassName));
      } else if (canPromote) {
        var promoBtn = S.el('button', 'text-xs font-semibold text-primary dark:text-primary-fixed hover:underline', 'Promote');
        promoBtn.type = 'button';
        promoBtn.addEventListener('click', function () {
          openPromoteModal(st);
        });
        statusTd.appendChild(promoBtn);
      }
      if (canEdit) {
        var editBtn = S.el('button', 'text-xs font-semibold text-on-surface-variant dark:text-slate-300 hover:text-primary dark:hover:text-primary-fixed hover:underline', 'Edit');
        editBtn.type = 'button';
        editBtn.addEventListener('click', function () {
          openEditStudent(st);
        });
        statusTd.appendChild(editBtn);
      }
      // Strictly NO Fee Ledger / Payment History link for teachers!
      if (canViewFullLedger) {
        var feeLink = S.el('a', 'text-xs font-semibold text-primary dark:text-primary-fixed hover:underline', 'Fee Ledger →');
        feeLink.href = App.url('/fees.html?adm=' + encodeURIComponent(st.adm_no));
        statusTd.appendChild(feeLink);
      }
      tr.appendChild(statusTd);

      tbody.appendChild(tr);
    });
  }

  async function loadStudents() {
    var classId = document.getElementById('stuClassFilter').value || 'all';
    var admissionType = document.getElementById('stuAdmTypeFilter').value || 'all';
    var q = (document.getElementById('stuSearchInput').value || '').trim();
    var cacheKey = 'students_list_' + App.state.academicYear + '_' + classId;

    try {
      var url = '/api/students?limit=600&classId=' + encodeURIComponent(classId) +
        '&admissionType=' + encodeURIComponent(admissionType) +
        '&q=' + encodeURIComponent(q);
      var res = await App.api(url);
      classesList = res.classes || [];
      promoClassesList = res.allClassesForPromotion || classesList;
      promotionReasons = res.promotionReasons || promotionReasons;
      studentsList = res.students || [];
      isTeacher = Boolean(res.isTeacher);
      classLocked = Boolean(res.classLocked);
      lockedClassId = res.lockedClassId || '';
      showFeeSummary = Boolean(res.showFeeSummary);
      canViewFullLedger = Boolean(res.canViewFullLedger);
      canPromote = Boolean(res.canPromote);
      canDirectPromote = Boolean(res.canDirectPromote);
      canCreate = Boolean(res.canCreate);
      canEdit = Boolean(res.canEdit);

      document.getElementById('openAddStudentBtn').classList.toggle('hidden', !canCreate);
      document.getElementById('exportStudentsCsvBtn').classList.toggle('hidden', isTeacher);
      document.getElementById('stuKpiTotal').textContent = Number(res.totalStudents || 0).toLocaleString('en-IN');
      document.getElementById('stuKpiNew').textContent = Number(res.newAdmissionsCount || 0).toLocaleString('en-IN');
      document.getElementById('stuKpiClasses').textContent = String(classesList.length);
      document.getElementById('stuKpiMatched').textContent = Number(res.totalMatched || 0).toLocaleString('en-IN');

      if (classLocked || document.getElementById('stuClassFilter').options.length <= 1) {
        populateClassSelects(classesList);
      }
      renderClassTeacherBanner();
      renderPendingPromotions(res.pendingPromotions || []);
      renderStudentsTable(studentsList);

      if (!q && admissionType === 'all') {
        await ODB.setCache(cacheKey, res);
      }
    } catch (err) {
      if (!navigator.onLine) {
        var cached = await ODB.getCache(cacheKey);
        if (cached) {
          classesList = cached.classes || [];
          studentsList = cached.students || [];
          populateClassSelects(classesList);
          renderClassTeacherBanner();
          renderStudentsTable(studentsList);
          App.showToast('Offline mode: displaying cached student records.');
          return;
        }
      }
      App.showToast(err.message, true);
    }
  }

  function exportCsv() {
    var rows = [['Admission No', 'Roll No', 'Student Name', 'Class', 'Admission Date', 'Admission Type', 'Guardian', 'Phone', 'Status']];
    (studentsList || []).forEach(function (s) {
      rows.push([s.adm_no, s.roll_no, s.name, s.class_name, s.admission_date, s.admission_type, s.father_name, s.father_phone, s.status]);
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
    a.download = 'VidyaOS_Admissions_' + App.state.academicYear + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function setWizardStep(step) {
    wizardStep = step;
    [1, 2, 3].forEach(function (n) {
      var panel = document.getElementById('admStep' + n);
      var ind = document.querySelector('[data-step-ind="' + n + '"]');
      if (panel) panel.hidden = n !== step;
      if (ind) {
        if (n === step) {
          ind.setAttribute('aria-current', 'step');
          ind.className = 'px-2 py-1.5 rounded-lg bg-primary text-white';
        } else {
          ind.removeAttribute('aria-current');
          ind.className = n < step
            ? 'px-2 py-1.5 rounded-lg bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
            : 'px-2 py-1.5 rounded-lg bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-400';
        }
      }
    });
    document.getElementById('admPrevBtn').classList.toggle('hidden', step === 1);
    document.getElementById('admNextBtn').classList.toggle('hidden', step === 3);
    document.getElementById('admSubmitBtn').classList.toggle('hidden', step !== 3);

    if (step === 3) {
      var box = document.getElementById('admSummaryBox');
      S.clearNode(box);
      var clsSel = document.getElementById('stuNewClass');
      var clsLabel = clsSel.options[clsSel.selectedIndex] ? clsSel.options[clsSel.selectedIndex].textContent : '';
      [
        ['Student', document.getElementById('stuNewName').value.trim() + ' (' + document.getElementById('stuNewGender').value + ')'],
        ['Target Class', clsLabel],
        ['Admission Type & Date', document.getElementById('stuNewAdmType').value + ' · ' + (document.getElementById('stuNewAdmDate').value.trim() || S.formatDateDDMMYYYY(new Date()))],
        ['Guardian & Phone', document.getElementById('stuNewFather').value.trim() + ' · ' + document.getElementById('stuNewPhone').value.trim()]
      ].forEach(function (pair) {
        var row = S.el('div', 'flex justify-between gap-2');
        row.appendChild(S.el('span', 'text-on-surface-variant dark:text-slate-400', pair[0]));
        row.appendChild(S.el('span', 'font-semibold text-on-surface dark:text-white text-right', pair[1]));
        box.appendChild(row);
      });
    }
  }

  function openEditStudent(st) {
    var dialog = document.getElementById('editStudentDialog');
    document.getElementById('editStuId').value = st.id;
    document.getElementById('editStuName').value = st.name || '';
    document.getElementById('editStuClass').value = st.class_id || '';
    document.getElementById('editStuFather').value = st.father_name || '';
    document.getElementById('editStuPhone').value = st.father_phone || '';
    document.getElementById('editStuStatus').value = st.status || 'Active';
    dialog.showModal();
  }

  async function boot() {
    var state = await App.initProtectedPage('students', ['admin', 'staff', 'teacher']);
    if (!state) return;

    if (state.user.role === 'staff' && !state.user.permissions?.students?.view) {
      App.showToast('You do not have permission to view Student Admissions.', true);
      window.location.href = App.url('/fees.html');
      return;
    }

    var promoteDialog = document.getElementById('promoteStudentDialog');
    if (promoteDialog) {
      S.setupDialogLightDismiss(promoteDialog);
      document.getElementById('closePromoteBtn').addEventListener('click', function () { promoteDialog.close(); });
      document.getElementById('cancelPromoteBtn').addEventListener('click', function () { promoteDialog.close(); });
      document.getElementById('promoteTargetClass').addEventListener('change', updatePromoteModalHint);
      document.getElementById('promoteStudentForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        var stuId = document.getElementById('promoteStudentId').value;
        var toClassId = document.getElementById('promoteTargetClass').value;
        var reason = document.getElementById('promoteReasonSelect').value;
        var note = document.getElementById('promoteNoteInput').value.trim();
        try {
          var resp = await App.api('/api/students/' + encodeURIComponent(stuId) + '/promote', {
            method: 'POST',
            body: { toClassId: toClassId, reason: reason, note: note }
          });
          promoteDialog.close();
          App.showToast(resp.message || 'Promotion submitted.');
          await loadStudents();
        } catch (err) {
          App.showToast(err.message || 'Promotion failed.', true);
        }
      });
    }

    var params = new URLSearchParams(window.location.search);
    var adm = params.get('adm');
    if (adm) {
      document.getElementById('stuSearchInput').value = adm;
    }

    var dialog = document.getElementById('addStudentDialog');
    S.setupDialogLightDismiss(dialog);

    var editDialog = document.getElementById('editStudentDialog');
    S.setupDialogLightDismiss(editDialog);

    document.getElementById('openAddStudentBtn').addEventListener('click', function () {
      document.getElementById('addStudentForm').reset();
      document.getElementById('stuNewAdmDate').value = S.formatDateDDMMYYYY(new Date());
      setWizardStep(1);
      dialog.showModal();
    });
    document.getElementById('closeAddStudentBtn').addEventListener('click', function () { dialog.close(); });
    document.getElementById('cancelAddStudentBtn').addEventListener('click', function () { dialog.close(); });

    document.getElementById('admPrevBtn').addEventListener('click', function () {
      if (wizardStep > 1) setWizardStep(wizardStep - 1);
    });
    document.getElementById('admNextBtn').addEventListener('click', function () {
      if (wizardStep === 1) {
        if (!document.getElementById('stuNewName').value.trim()) {
          document.getElementById('stuNewName').focus();
          App.showToast('Please enter Student Name.', true);
          return;
        }
        setWizardStep(2);
        document.getElementById('stuNewFather').focus();
      } else if (wizardStep === 2) {
        if (!document.getElementById('stuNewFather').value.trim() || !document.getElementById('stuNewPhone').value.trim()) {
          App.showToast('Guardian Name and Phone are required.', true);
          return;
        }
        setWizardStep(3);
      }
    });

    document.getElementById('closeEditStudentBtn').addEventListener('click', function () { editDialog.close(); });
    document.getElementById('cancelEditStudentBtn').addEventListener('click', function () { editDialog.close(); });
    document.getElementById('editStudentForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var stuId = document.getElementById('editStuId').value;
      try {
        var res = await App.api('/api/students/' + encodeURIComponent(stuId), {
          method: 'PATCH',
          body: {
            name: document.getElementById('editStuName').value.trim(),
            classId: document.getElementById('editStuClass').value,
            fatherName: document.getElementById('editStuFather').value.trim(),
            fatherPhone: document.getElementById('editStuPhone').value.trim(),
            status: document.getElementById('editStuStatus').value
          }
        });
        editDialog.close();
        App.showToast('Updated record for ' + res.student.name + '.');
        S.clearNode(document.getElementById('stuClassFilter'));
        await loadStudents();
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    document.getElementById('addStudentForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      try {
        var res = await App.api('/api/students', {
          method: 'POST',
          body: {
            name: document.getElementById('stuNewName').value.trim(),
            classId: document.getElementById('stuNewClass').value,
            fatherName: document.getElementById('stuNewFather').value.trim(),
            fatherPhone: document.getElementById('stuNewPhone').value.trim(),
            admissionDate: document.getElementById('stuNewAdmDate').value.trim(),
            admissionType: document.getElementById('stuNewAdmType').value,
            gender: document.getElementById('stuNewGender').value,
            previousSchool: document.getElementById('stuNewPrevSchool').value.trim()
          }
        });
        dialog.close();
        App.showToast('Admitted ' + res.student.name + ' (' + res.student.adm_no + ').');
        S.clearNode(document.getElementById('stuClassFilter'));
        await loadStudents();
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    var searchDebounce = null;
    document.getElementById('stuSearchInput').addEventListener('input', function () {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(loadStudents, 180);
    });
    document.getElementById('stuClassFilter').addEventListener('change', loadStudents);
    document.getElementById('stuAdmTypeFilter').addEventListener('change', loadStudents);
    document.getElementById('exportStudentsCsvBtn').addEventListener('click', exportCsv);

    await loadStudents();
  }

  boot();
})();
