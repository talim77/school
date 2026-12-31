(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  var users = [];
  var allClasses = [];
  var activeFilter = 'all';
  var selectedUserId = null;

  var STAFF_MODULE_GROUPS = [
    {
      key: 'students',
      title: 'Student Admissions & Directory',
      actions: [
        { key: 'view', label: 'View' },
        { key: 'create', label: 'Create' },
        { key: 'edit', label: 'Edit' },
        { key: 'delete', label: 'Delete' }
      ]
    },
    {
      key: 'fees',
      title: 'School Fee Collection & Receipts',
      actions: [
        { key: 'view', label: 'View' },
        { key: 'collect', label: 'Collect' },
        { key: 'requestDiscount', label: 'Request Discount' },
        { key: 'voidReceipt', label: 'Void Receipt', locked: true, tag: 'Admin Only' }
      ]
    },
    {
      key: 'academic',
      title: 'Academic & Session Allocation',
      actions: [
        { key: 'view', label: 'View' },
        { key: 'edit', label: 'Edit' }
      ]
    },
    {
      key: 'timetable',
      title: 'Timetable & Substitutions',
      actions: [
        { key: 'view', label: 'View' },
        { key: 'edit', label: 'Edit' }
      ]
    },
    {
      key: 'notices',
      title: 'Notices & Circulars',
      actions: [
        { key: 'view', label: 'View' },
        { key: 'publish', label: 'Publish' }
      ]
    },
    {
      key: 'audit',
      title: 'Sensitive Audit Logs & Settings',
      lockedGroup: true,
      actions: [
        { key: 'view', label: 'View Logs', locked: true },
        { key: 'modifySettings', label: 'Modify Settings', locked: true }
      ]
    }
  ];

  function renderTabs() {
    var tabsEl = document.getElementById('roleTabs');
    S.clearNode(tabsEl);

    var counts = {
      all: users.length,
      staff: users.filter(function (u) { return u.role === 'staff'; }).length,
      teacher: users.filter(function (u) { return u.role === 'teacher'; }).length,
      admin: users.filter(function (u) { return u.role === 'admin'; }).length
    };

    var defs = [
      { id: 'all', label: 'All Users (' + counts.all + ')' },
      { id: 'staff', label: 'Staff Accounts (' + counts.staff + ')' },
      { id: 'teacher', label: 'Teachers (' + counts.teacher + ')' },
      { id: 'admin', label: 'Admin (' + counts.admin + ')' }
    ];

    defs.forEach(function (d) {
      var active = d.id === activeFilter;
      var btn = S.el('button', 'px-4 py-2.5 text-sm border-b-2 whitespace-nowrap transition-colors ' + (
        active
          ? 'font-semibold text-primary dark:text-primary-fixed border-primary dark:border-primary-fixed'
          : 'font-medium text-on-surface-variant dark:text-slate-400 border-transparent hover:text-on-surface dark:hover:text-white'
      ), d.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(active));
      btn.addEventListener('click', function () {
        activeFilter = d.id;
        renderTabs();
        renderUserList();
      });
      tabsEl.appendChild(btn);
    });
  }

  function renderUserList() {
    var container = document.getElementById('userListContainer');
    var q = (document.getElementById('userSearchInput').value || '').trim().toLowerCase();
    S.clearNode(container);

    var filtered = users.filter(function (u) {
      var matchRole = activeFilter === 'all' || u.role === activeFilter;
      var matchQuery = !q || u.name.toLowerCase().includes(q) || u.empId.toLowerCase().includes(q) || (u.specialtySubject || '').toLowerCase().includes(q);
      return matchRole && matchQuery;
    });

    if (filtered.length === 0) {
      container.appendChild(S.el('p', 'p-6 text-xs text-center text-on-surface-variant dark:text-slate-400', 'No matching users found.'));
      return;
    }

    if (!selectedUserId || !filtered.some(function (u) { return u.id === selectedUserId; })) {
      selectedUserId = filtered[0].id;
    }

    filtered.forEach(function (u) {
      var isSel = u.id === selectedUserId;
      var row = S.el('div', 'p-4 border-l-4 flex items-center justify-between gap-3 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ' + (
        isSel
          ? 'bg-primary-container/25 dark:bg-indigo-950/50 border-primary'
          : 'border-transparent hover:bg-surface-container-low dark:hover:bg-slate-800/40'
      ));
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.click();
        }
      });

      var left = S.el('div', 'flex items-center gap-3 min-w-0 flex-1');
      var parts = u.name.trim().split(/\s+/);
      var initials = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'U';
      left.appendChild(S.el('div', 'w-10 h-10 rounded-full bg-primary text-white text-xs font-bold flex items-center justify-center shrink-0', initials));

      var meta = S.el('div', 'min-w-0');
      var topLine = S.el('div', 'flex items-center gap-2 flex-wrap');
      topLine.appendChild(S.el('span', 'text-sm font-semibold text-on-surface dark:text-white truncate', u.name));
      var badgeCls = u.role === 'admin'
        ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
        : (u.role === 'staff' ? 'bg-secondary-container text-on-secondary-container' : 'bg-tertiary-container text-on-tertiary-container');
      topLine.appendChild(S.el('span', 'px-2 py-0.5 text-[11px] font-semibold rounded-full ' + badgeCls, u.role.toUpperCase()));
      meta.appendChild(topLine);
      var subText = (u.designation || u.role) + ' · ' + u.empId;
      if (u.role === 'teacher' && u.specialtySubject) {
        subText += ' · ' + u.specialtySubject;
      }
      meta.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400 truncate mt-0.5', subText));
      left.appendChild(meta);

      row.appendChild(left);

      // Active / Disabled checkbox toggle
      var toggleLabel = S.el('label', 'inline-flex items-center gap-1.5 text-xs font-medium shrink-0 cursor-pointer');
      toggleLabel.addEventListener('click', function (e) { e.stopPropagation(); });
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(u.active);
      cb.disabled = u.id === App.state.user.id;
      cb.className = 'rounded border-outline text-primary focus:ring-primary/40';
      cb.setAttribute('aria-label', 'Active status for ' + u.name);
      cb.addEventListener('change', async function () {
        try {
          await App.api('/api/users/' + encodeURIComponent(u.id) + '/status', {
            method: 'PATCH',
            body: { active: cb.checked }
          });
          u.active = cb.checked;
          App.showToast(u.name + ' marked ' + (cb.checked ? 'Active' : 'Disabled') + '.');
        } catch (err) {
          cb.checked = !cb.checked;
          App.showToast(err.message, true);
        }
      });
      toggleLabel.appendChild(cb);
      toggleLabel.appendChild(S.el('span', 'text-[11px] text-on-surface-variant dark:text-slate-400', u.active ? 'Active' : 'Off'));
      row.appendChild(toggleLabel);

      row.addEventListener('click', function () {
        selectedUserId = u.id;
        document.getElementById('inviteCodeBanner').classList.add('hidden');
        renderUserList();
        renderDetailPanel();
      });

      container.appendChild(row);
    });

    renderDetailPanel();
  }

  function renderDetailPanel() {
    var user = users.find(function (u) { return u.id === selectedUserId; });
    var titleEl = document.getElementById('detailCardTitle');
    var subEl = document.getElementById('detailCardSubtitle');
    var actBadge = document.getElementById('detailActivationBadge');
    var inviteBtn = document.getElementById('issueInviteBtn');
    var bodyEl = document.getElementById('detailEditorBody');
    var footerBar = document.getElementById('detailFooterBar');
    var saveBtn = document.getElementById('savePermissionsBtn');
    var resetBtn = document.getElementById('resetDefaultsBtn');

    S.clearNode(bodyEl);
    if (!user) return;

    titleEl.textContent = user.role === 'staff'
      ? 'Custom Permission Checkboxes for ' + user.name
      : (user.role === 'teacher' ? 'Class & Subject Scope for ' + user.name : 'Principal (Admin) — ' + user.name);
    subEl.textContent = (user.designation || user.role) + ' · ' + user.empId + ' · ' + user.email + (user.role === 'teacher' && user.specialtySubject ? (' · Specialty: ' + user.specialtySubject) : '');

    actBadge.textContent = user.isActivated ? 'Activated' : 'Pending Activation';
    actBadge.className = 'px-3 py-1 rounded-full text-xs font-semibold ' + (
      user.isActivated
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
        : 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
    );

    inviteBtn.classList.toggle('hidden', user.id === App.state.user.id);
    var delBtn = document.getElementById('deleteUserBtn');
    if (delBtn) delBtn.classList.toggle('hidden', user.id === App.state.user.id || user.role === 'admin');

    if (user.role === 'admin') {
      footerBar.classList.add('hidden');
      bodyEl.appendChild(S.el('p', 'text-sm text-on-surface-variant dark:text-slate-300', 'Principal (Admin) holds full institutional authority across approvals, custom staff permissions, immutable audit logs, and school settings.'));
      return;
    }

    footerBar.classList.remove('hidden');

    if (user.role === 'staff') {
      saveBtn.textContent = 'Save Custom Permissions';
      resetBtn.classList.remove('hidden');
      var grid = S.el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');

      STAFF_MODULE_GROUPS.forEach(function (group) {
        var card = S.el('div', 'p-4 rounded-xl border border-outline-variant/60 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/40 flex flex-col gap-3 ' + (group.lockedGroup ? 'opacity-75' : ''));
        var head = S.el('div', 'flex items-center justify-between gap-2');
        head.appendChild(S.el('h3', 'text-sm font-bold font-headline text-on-surface dark:text-white', group.title));
        if (group.lockedGroup) {
          head.appendChild(S.el('span', 'px-2 py-0.5 text-[10px] font-semibold rounded-full bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200', 'Locked — Principal Only'));
        }
        card.appendChild(head);

        var actionsGrid = S.el('div', 'grid grid-cols-2 gap-2.5 pt-1');
        group.actions.forEach(function (act) {
          var lbl = S.el('label', 'flex items-center gap-2 text-sm ' + (act.locked ? 'text-on-surface-variant dark:text-slate-500 cursor-not-allowed' : 'text-on-surface dark:text-slate-200 cursor-pointer'));
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'perm-cb w-4 h-4 rounded border-outline text-primary focus:ring-primary/40';
          cb.dataset.module = group.key;
          cb.dataset.action = act.key;
          cb.checked = !act.locked && Boolean(user.permissions?.[group.key]?.[act.key]);
          cb.disabled = Boolean(act.locked);
          lbl.appendChild(cb);
          lbl.appendChild(S.el('span', '', act.label));
          if (act.tag) {
            lbl.appendChild(S.el('span', 'px-1.5 py-0.5 text-[10px] font-semibold rounded bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200', act.tag));
          }
          actionsGrid.appendChild(lbl);
        });
        card.appendChild(actionsGrid);
        grid.appendChild(card);
      });

      bodyEl.appendChild(grid);
    } else if (user.role === 'teacher') {
      saveBtn.textContent = 'Save Teacher Scope';
      resetBtn.classList.add('hidden');
      var wrap = S.el('div', 'space-y-4');

      var specRow = S.el('div', 'p-3.5 rounded-xl border border-outline-variant/60 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/40 space-y-1.5');
      var specLbl = S.el('label', 'block text-xs font-semibold uppercase tracking-wider text-on-surface-variant dark:text-slate-300', 'Subject Specialty');
      specLbl.htmlFor = 'editTeacherSpecialty';
      var specInput = document.createElement('input');
      specInput.id = 'editTeacherSpecialty';
      specInput.type = 'text';
      specInput.maxLength = 60;
      specInput.value = user.specialtySubject || '';
      specInput.placeholder = 'e.g. Mathematics, Physics, English';
      specInput.className = 'w-full sm:max-w-sm rounded-lg border border-outline-variant dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm text-on-surface dark:text-white';
      specRow.appendChild(specLbl);
      specRow.appendChild(specInput);
      wrap.appendChild(specRow);

      // Teacher feature permissions (Attendance, Class-locked Fee Status, Student Promotion)
      var tp = (user.permissions && user.permissions.teacher) || {};
      var permBox = S.el('div', 'p-4 rounded-xl border border-outline-variant/60 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/40 space-y-2.5');
      permBox.appendChild(S.el('h3', 'text-sm font-bold font-headline text-on-surface dark:text-white', 'Teacher Access & Controls'));
      permBox.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', 'Fee Status and Promotion are strictly locked to the class where this teacher is the designated Class Teacher. Fee collection, editing & payment history are always blocked for teachers.'));
      var tChecks = [
        { key: 'manageAttendance', label: 'Manage Daily Attendance (Assigned & Homeroom Classes)' },
        { key: 'viewClassFees', label: 'View Own Class Fee Status (Paid / Due Totals Only)' },
        { key: 'promoteStudents', label: 'Promote Students (Sends Request to Principal Approval)' },
        { key: 'directPromote', label: 'Allow Direct Promotion (Skip Principal Approval)' }
      ];
      var tList = S.el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1');
      tChecks.forEach(function (item) {
        var lbl = S.el('label', 'flex items-start gap-2.5 p-2.5 rounded-lg border border-outline-variant/40 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer text-xs font-medium text-on-surface dark:text-slate-200');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'teacher-perm-cb mt-0.5 w-4 h-4 rounded border-outline text-primary shrink-0';
        cb.dataset.tperm = item.key;
        cb.checked = Boolean(tp[item.key]);
        lbl.appendChild(cb);
        lbl.appendChild(S.el('span', '', item.label));
        tList.appendChild(lbl);
      });
      permBox.appendChild(tList);
      wrap.appendChild(permBox);

      wrap.appendChild(S.el('p', 'text-sm text-on-surface-variant dark:text-slate-300', 'Select the Classes & Sections this Teacher can access. Server-side RBAC blocks access to all unselected classes and admin settings.'));

      var clsGrid = S.el('div', 'grid grid-cols-2 sm:grid-cols-3 gap-3');
      var assignedSet = new Set(user.assignedClasses || []);
      allClasses.forEach(function (c) {
        var lbl = S.el('label', 'flex items-center gap-2.5 p-3 rounded-lg border border-outline-variant/60 dark:border-slate-700 bg-surface-container-low/40 dark:bg-slate-950/40 cursor-pointer text-sm font-medium');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'teacher-cls-cb w-4 h-4 rounded border-outline text-primary';
        cb.value = c.id;
        cb.checked = assignedSet.has(c.id);
        lbl.appendChild(cb);
        lbl.appendChild(S.el('span', '', c.display_name));
        clsGrid.appendChild(lbl);
      });
      wrap.appendChild(clsGrid);
      bodyEl.appendChild(wrap);
    }
  }

  async function saveSelectedUser() {
    var user = users.find(function (u) { return u.id === selectedUserId; });
    if (!user || user.role === 'admin') return;

    var payload = {};
    if (user.role === 'staff') {
      var permissions = {};
      document.querySelectorAll('.perm-cb').forEach(function (cb) {
        var mod = cb.dataset.module;
        var act = cb.dataset.action;
        if (!permissions[mod]) permissions[mod] = {};
        permissions[mod][act] = !cb.disabled && cb.checked;
      });
      payload.permissions = permissions;
    } else if (user.role === 'teacher') {
      var selectedClasses = [];
      document.querySelectorAll('.teacher-cls-cb:checked').forEach(function (cb) {
        selectedClasses.push(cb.value);
      });
      payload.assignedClasses = selectedClasses;
      var specEl = document.getElementById('editTeacherSpecialty');
      if (specEl) payload.specialtySubject = specEl.value.trim();
      var teacherPerms = {};
      document.querySelectorAll('.teacher-perm-cb').forEach(function (cb) {
        teacherPerms[cb.dataset.tperm] = cb.checked;
      });
      payload.permissions = { teacher: teacherPerms };
    }

    try {
      var res = await App.api('/api/users/' + encodeURIComponent(user.id) + '/permissions', {
        method: 'PUT',
        body: payload
      });
      var idx = users.findIndex(function (u) { return u.id === user.id; });
      if (idx >= 0) users[idx] = res.user;
      renderDetailPanel();
      App.showToast('Saved access configuration for ' + user.name + '.');
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function resetStaffDefaults() {
    document.querySelectorAll('.perm-cb').forEach(function (cb) {
      if (cb.disabled) return;
      var mod = cb.dataset.module;
      var act = cb.dataset.action;
      cb.checked = (mod === 'students' && ['view', 'create', 'edit'].includes(act)) ||
        (mod === 'fees' && ['view', 'collect', 'requestDiscount'].includes(act)) ||
        (['academic', 'timetable', 'notices'].includes(mod) && act === 'view');
    });
    App.showToast('Defaults loaded — click Save Custom Permissions to apply.');
  }

  function showInviteCode(code) {
    var banner = document.getElementById('inviteCodeBanner');
    document.getElementById('inviteCodeText').textContent = code;
    banner.classList.remove('hidden');
  }

  async function loadUsers() {
    var data = await App.api('/api/users');
    users = data.users || [];
    allClasses = data.classes || [];
    renderTabs();
    renderUserList();
  }

  async function boot() {
    var state = await App.initProtectedPage('roles', ['admin']);
    if (!state) return;

    await loadUsers();

    document.getElementById('userSearchInput').addEventListener('input', renderUserList);
    document.getElementById('savePermissionsBtn').addEventListener('click', saveSelectedUser);
    document.getElementById('resetDefaultsBtn').addEventListener('click', resetStaffDefaults);

    document.getElementById('issueInviteBtn').addEventListener('click', async function () {
      var user = users.find(function (u) { return u.id === selectedUserId; });
      if (!user) return;
      try {
        var res = await App.api('/api/users/' + encodeURIComponent(user.id) + '/invite', { method: 'POST', body: {} });
        user.isActivated = false;
        renderDetailPanel();
        showInviteCode(res.oneTimeInviteCode);
        App.showToast('New one-time invite code generated.');
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    document.getElementById('copyInviteBtn').addEventListener('click', function () {
      var code = document.getElementById('inviteCodeText').textContent;
      if (navigator.clipboard && code) {
        navigator.clipboard.writeText(code).then(function () {
          App.showToast('Invite code copied.');
        }).catch(function () {});
      }
    });

    var dialog = document.getElementById('addUserDialog');
    S.setupDialogLightDismiss(dialog);

    var roleSelect = document.getElementById('newRole');
    var teacherGroup = document.getElementById('teacherAssignGroup');
    var classesGrid = document.getElementById('newTeacherClassesGrid');

    function populateModalClasses() {
      S.clearNode(classesGrid);
      allClasses.forEach(function (c) {
        var lbl = S.el('label', 'inline-flex items-center gap-1.5 text-xs cursor-pointer');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = c.id;
        cb.className = 'modal-cls-cb rounded border-outline text-primary';
        lbl.appendChild(cb);
        lbl.appendChild(S.el('span', '', c.display_name));
        classesGrid.appendChild(lbl);
      });
    }

    roleSelect.addEventListener('change', function () {
      teacherGroup.classList.toggle('hidden', roleSelect.value !== 'teacher');
    });

    document.getElementById('openAddUserBtn').addEventListener('click', function () {
      populateModalClasses();
      document.getElementById('addUserForm').reset();
      teacherGroup.classList.add('hidden');
      dialog.showModal();
    });
    document.getElementById('closeAddUserBtn').addEventListener('click', function () { dialog.close(); });
    document.getElementById('cancelAddUserBtn').addEventListener('click', function () { dialog.close(); });

    var deleteUserBtn = document.getElementById('deleteUserBtn');
    if (deleteUserBtn) {
      deleteUserBtn.addEventListener('click', async function () {
        var user = users.find(function (u) { return u.id === selectedUserId; });
        if (!user || user.role === 'admin' || user.id === App.state.user.id) return;
        if (!window.confirm('Delete ' + user.role.toUpperCase() + ' account "' + user.name + '" (' + user.empId + ')? This will remove their login and unassign their class/session mappings.')) {
          return;
        }
        try {
          await App.api('/api/users/' + encodeURIComponent(user.id), { method: 'DELETE' });
          App.showToast('Deleted account: ' + user.name + ' (' + user.empId + ').');
          selectedUserId = null;
          await loadUsers();
        } catch (err) {
          App.showToast(err.message, true);
        }
      });
    }

    document.getElementById('addUserForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var role = roleSelect.value;
      var assignedClasses = [];
      document.querySelectorAll('.modal-cls-cb:checked').forEach(function (cb) {
        assignedClasses.push(cb.value);
      });
      try {
        var res = await App.api('/api/users', {
          method: 'POST',
          body: {
            role: role,
            empId: document.getElementById('newEmpId').value,
            name: document.getElementById('newName').value,
            designation: document.getElementById('newDesignation').value,
            email: document.getElementById('newEmail').value,
            phone: document.getElementById('newPhone').value,
            specialtySubject: document.getElementById('newSpecialty').value,
            assignedClasses: assignedClasses
          }
        });
        dialog.close();
        selectedUserId = res.user.id;
        await loadUsers();
        showInviteCode(res.oneTimeInviteCode);
        App.showToast('Account created for ' + res.user.name + '.');
      } catch (err) {
        App.showToast(err.message, true);
      }
    });
  }

  boot();
})();
