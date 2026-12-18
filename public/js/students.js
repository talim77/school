(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var classesList = [];
  var studentsList = [];
  var canCreate = false;
  var canEdit = false;
  var wizardStep = 1;

  function populateClassSelects(classes) {
    var filterSel = document.getElementById('stuClassFilter');
    var modalSel = document.getElementById('stuNewClass');
    var editSel = document.getElementById('editStuClass');
    var prevFilter = filterSel.value || 'all';

    S.clearNode(filterSel);
    var allOpt = S.el('option', '', 'All Classes (Nursery – 12)');
    allOpt.value = 'all';
    filterSel.appendChild(allOpt);

    S.clearNode(modalSel);
    if (editSel) S.clearNode(editSel);
    (classes || []).forEach(function (c) {
      var label = c.display_name + ' (' + c.student_count + ' students)';
      var opt = S.el('option', '', label);
      opt.value = c.id;
      if (c.id === prevFilter) opt.selected = true;
      filterSel.appendChild(opt);

      var mOpt = S.el('option', '', c.display_name + ' · ' + c.room);
      mOpt.value = c.id;
      modalSel.appendChild(mOpt);

      if (editSel) {
        var eOpt = S.el('option', '', c.display_name + ' · ' + c.room);
        eOpt.value = c.id;
        editSel.appendChild(eOpt);
      }
    });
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

    if (!students || students.length === 0) {
      var trEmpty = document.createElement('tr');
      var tdEmpty = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No student admission records match your filter.');
      tdEmpty.colSpan = 7;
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

      var statusTd = S.el('td', 'py-3 pl-3 pr-5 text-right whitespace-nowrap space-x-2');
      statusTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200', st.status || 'Active'));
      if (canEdit) {
        var editBtn = S.el('button', 'text-xs font-semibold text-on-surface-variant dark:text-slate-300 hover:text-primary dark:hover:text-primary-fixed hover:underline', 'Edit');
        editBtn.type = 'button';
        editBtn.addEventListener('click', function () {
          openEditStudent(st);
        });
        statusTd.appendChild(editBtn);
      }
      var feeLink = S.el('a', 'text-xs font-semibold text-primary dark:text-primary-fixed hover:underline', 'Fee Ledger →');
      feeLink.href = App.url('/fees.html?adm=' + encodeURIComponent(st.adm_no));
      statusTd.appendChild(feeLink);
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
      studentsList = res.students || [];
      canCreate = Boolean(res.canCreate);
      canEdit = Boolean(res.canEdit);

      document.getElementById('openAddStudentBtn').classList.toggle('hidden', !canCreate);
      document.getElementById('stuKpiTotal').textContent = Number(res.totalStudents || 0).toLocaleString('en-IN');
      document.getElementById('stuKpiNew').textContent = Number(res.newAdmissionsCount || 0).toLocaleString('en-IN');
      document.getElementById('stuKpiClasses').textContent = String(classesList.length);
      document.getElementById('stuKpiMatched').textContent = Number(res.totalMatched || 0).toLocaleString('en-IN');

      if (document.getElementById('stuClassFilter').options.length <= 1) {
        populateClassSelects(classesList);
      }
      renderClassTeacherBanner();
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
    var state = await App.initProtectedPage('students', ['admin', 'staff']);
    if (!state) return;

    if (state.user.role === 'staff' && !state.user.permissions?.students?.view) {
      App.showToast('You do not have permission to view Student Admissions.', true);
      window.location.href = App.url('/staff-dashboard.html');
      return;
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
