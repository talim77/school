(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var selectedType = 'Daily Homework';
  var activeClassFilter = 'all';
  var editingId = null;
  var pendingDeleteId = null;
  var hwData = null;

  function isoToday() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function isoToDDMMYYYY(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return S.formatDateDDMMYYYY(new Date());
    return m[3] + '/' + m[2] + '/' + m[1];
  }

  function ddmmyyyyToIso(dmy) {
    var m = String(dmy || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) return isoToday();
    return m[3] + '-' + m[2] + '-' + m[1];
  }

  function formatBytes(bytes) {
    if (!bytes) return '';
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('Failed to read selected file')); };
      reader.readAsDataURL(file);
    });
  }

  function renderFilterPills(classes) {
    var group = document.getElementById('classFilterGroup');
    S.clearNode(group);

    var allBtn = S.el('button', 'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ' + (
      activeClassFilter === 'all'
        ? 'bg-primary text-white'
        : 'bg-white dark:bg-slate-900 text-on-surface-variant dark:text-slate-300 border border-outline-variant/50 dark:border-slate-700'
    ), 'All Assigned Classes');
    allBtn.type = 'button';
    allBtn.addEventListener('click', function () {
      activeClassFilter = 'all';
      loadHomework();
    });
    group.appendChild(allBtn);

    (classes || []).forEach(function (c) {
      var active = activeClassFilter === c.id;
      var btn = S.el('button', 'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ' + (
        active
          ? 'bg-primary text-white font-semibold'
          : 'bg-white dark:bg-slate-900 text-on-surface-variant dark:text-slate-300 border border-outline-variant/50 dark:border-slate-700'
      ), c.display_name);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        activeClassFilter = c.id;
        loadHomework();
      });
      group.appendChild(btn);
    });
  }

  function renderFeed(items) {
    var feed = document.getElementById('assignmentsFeed');
    var countEl = document.getElementById('hwFeedCount');
    S.clearNode(feed);

    var list = items || [];
    countEl.textContent = 'Showing ' + list.length + ' item' + (list.length === 1 ? '' : 's');

    if (list.length === 0) {
      feed.appendChild(S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-6 text-center text-xs text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800', 'No homework or study materials found for this filter.'));
      return;
    }

    list.forEach(function (item) {
      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-xl border border-outline-variant/40 dark:border-slate-800 shadow-sm p-5 space-y-3');

      var top = S.el('div', 'flex flex-wrap items-center justify-between gap-2');
      var tags = S.el('div', 'flex flex-wrap items-center gap-2');
      tags.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-md text-xs font-semibold bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed', item.className + ' · ' + item.subjectName));
      tags.appendChild(S.el('span', 'px-2 py-0.5 rounded-md text-[11px] font-medium bg-secondary-container text-on-secondary-container', item.assignmentType));
      top.appendChild(tags);
      top.appendChild(S.el('span', 'text-xs font-medium text-on-surface-variant dark:text-slate-400', 'Due: ' + item.dueDate));
      card.appendChild(top);

      card.appendChild(S.el('h3', 'text-base font-bold font-headline text-on-surface dark:text-white', item.title));
      if (item.instructions) {
        card.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-300 leading-relaxed', item.instructions));
      }

      if (item.attachmentId && item.attachmentName) {
        var dl = S.el('a', 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-surface-container-low dark:bg-slate-800 text-primary dark:text-primary-fixed border border-outline-variant/40 dark:border-slate-700 hover:underline', item.attachmentName + (item.attachmentSize ? ' · ' + formatBytes(item.attachmentSize) : ''));
        dl.href = App.url('/api/homework/files/' + encodeURIComponent(item.attachmentId));
        dl.download = item.attachmentName;
        card.appendChild(dl);
      }

      var footer = S.el('div', 'pt-3 border-t border-outline-variant/25 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3');
      footer.appendChild(S.el('span', 'text-xs font-medium text-primary dark:text-primary-fixed', item.viewCount + ' Students Viewed [Phase 2 Ready]'));

      var actions = S.el('div', 'flex items-center gap-2');
      var editBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold text-on-surface-variant dark:text-slate-300 bg-surface-container-low dark:bg-slate-800 hover:bg-surface-container', 'Edit');
      editBtn.type = 'button';
      editBtn.addEventListener('click', function () { openEditModal(item); });

      var delBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold text-error dark:text-rose-300 border border-error/30 hover:bg-rose-50 dark:hover:bg-rose-950/30', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function () { openDeleteModal(item); });

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      footer.appendChild(actions);
      card.appendChild(footer);

      feed.appendChild(card);
    });
  }

  function populateFormSelects(classes, subjects) {
    var clsSel = document.getElementById('hwClassSelect');
    var subSel = document.getElementById('hwSubjectSelect');
    if (clsSel.options.length === 0) {
      (classes || []).forEach(function (c) {
        var opt = S.el('option', '', c.display_name);
        opt.value = c.id;
        clsSel.appendChild(opt);
      });
    }
    if (subSel.options.length === 0) {
      (subjects || []).forEach(function (s) {
        var opt = S.el('option', '', s.name);
        opt.value = s.id;
        if (App.state.user.specialtySubject && s.name.toLowerCase() === App.state.user.specialtySubject.toLowerCase()) {
          opt.selected = true;
        }
        subSel.appendChild(opt);
      });
    }
  }

  async function loadHomework() {
    var q = (document.getElementById('hwSearchInput').value || '').trim();
    var cacheKey = 'homework_' + App.state.academicYear;

    try {
      var res = await App.api('/api/homework?classId=' + encodeURIComponent(activeClassFilter) + '&q=' + encodeURIComponent(q));
      hwData = res;
      populateFormSelects(res.classes, res.subjects);
      renderFilterPills(res.classes);
      if (activeClassFilter === 'all' && !q) {
        await ODB.setCache(cacheKey, res);
      }
      renderFeed(res.items);
    } catch (err) {
      if (!navigator.onLine) {
        var cached = await ODB.getCache(cacheKey);
        if (cached) {
          hwData = cached;
          populateFormSelects(cached.classes, cached.subjects);
          renderFilterPills(cached.classes);
          renderFeed(cached.items);
          App.showToast('Offline mode: displaying cached assignments.');
          return;
        }
      }
      App.showToast(err.message, true);
    }
  }

  async function publishHomework(e) {
    e.preventDefault();
    var classId = document.getElementById('hwClassSelect').value;
    var subjectId = document.getElementById('hwSubjectSelect').value;
    var title = document.getElementById('hwTitle').value.trim();
    var dueDate = isoToDDMMYYYY(document.getElementById('hwDueDate').value);
    var instructions = document.getElementById('hwInstructions').value.trim();
    var fileInput = document.getElementById('hwFileInput');
    var file = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;

    var attachment = null;
    if (file) {
      if (file.size > 2 * 1024 * 1024) {
        App.showToast('File size exceeds 2 MB limit.', true);
        return;
      }
      var b64 = await readFileAsBase64(file);
      attachment = { fileName: file.name, mimeType: file.type, base64Data: b64 };
    }

    try {
      await App.api('/api/homework', {
        method: 'POST',
        body: {
          classId: classId,
          subjectId: subjectId,
          assignmentType: selectedType,
          title: title,
          dueDate: dueDate,
          instructions: instructions,
          attachment: attachment
        }
      });
      e.target.reset();
      document.getElementById('hwDueDate').value = isoToday();
      document.getElementById('hwFileStatus').textContent = '';
      App.showToast('Homework published to ' + (hwData?.classes?.find(function (c) { return c.id === classId; })?.display_name || 'class') + '.');
      await loadHomework();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function openEditModal(item) {
    editingId = item.id;
    document.getElementById('editHwTitle').value = item.title;
    document.getElementById('editHwDueDate').value = ddmmyyyyToIso(item.dueDate);
    document.getElementById('editHwInstructions').value = item.instructions || '';
    document.getElementById('editHwDialog').showModal();
  }

  async function saveEditModal(e) {
    e.preventDefault();
    if (!editingId) return;
    try {
      await App.api('/api/homework/' + encodeURIComponent(editingId), {
        method: 'PUT',
        body: {
          title: document.getElementById('editHwTitle').value.trim(),
          dueDate: isoToDDMMYYYY(document.getElementById('editHwDueDate').value),
          instructions: document.getElementById('editHwInstructions').value.trim()
        }
      });
      document.getElementById('editHwDialog').close();
      editingId = null;
      App.showToast('Assignment updated.');
      await loadHomework();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function openDeleteModal(item) {
    pendingDeleteId = item.id;
    document.getElementById('deleteHwBody').textContent = 'Delete "' + item.title + '"? This action cannot be undone.';
    document.getElementById('deleteHwDialog').showModal();
  }

  async function confirmDeleteModal() {
    if (!pendingDeleteId) return;
    var id = pendingDeleteId;
    pendingDeleteId = null;
    document.getElementById('deleteHwDialog').close();
    try {
      await App.api('/api/homework/' + encodeURIComponent(id), { method: 'DELETE' });
      App.showToast('Assignment deleted.');
      await loadHomework();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function init() {
    var session = await App.initProtectedPage('homework', ['teacher', 'admin']);
    if (!session) return;

    document.getElementById('hwDueDate').value = isoToday();

    var editDialog = document.getElementById('editHwDialog');
    var delDialog = document.getElementById('deleteHwDialog');
    S.setupDialogLightDismiss(editDialog);
    S.setupDialogLightDismiss(delDialog);

    document.getElementById('closeEditHwBtn').addEventListener('click', function () { editDialog.close(); });
    document.getElementById('cancelEditHwBtn').addEventListener('click', function () { editDialog.close(); });
    document.getElementById('editHwForm').addEventListener('submit', saveEditModal);

    document.getElementById('cancelDeleteHwBtn').addEventListener('click', function () { delDialog.close(); });
    document.getElementById('confirmDeleteHwBtn').addEventListener('click', confirmDeleteModal);

    document.querySelectorAll('.type-pill').forEach(function (pill) {
      pill.addEventListener('click', function () {
        selectedType = pill.dataset.type || 'Daily Homework';
        document.querySelectorAll('.type-pill').forEach(function (p) {
          var active = p === pill;
          p.className = active
            ? 'type-pill px-3 py-1.5 rounded-lg text-xs font-semibold bg-primary text-white'
            : 'type-pill px-3 py-1.5 rounded-lg text-xs font-medium bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300 border border-outline-variant/40 dark:border-slate-700';
        });
      });
    });

    document.getElementById('hwFileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      document.getElementById('hwFileStatus').textContent = f ? ('Selected: ' + f.name + ' (' + formatBytes(f.size) + ')') : '';
    });

    document.getElementById('homeworkForm').addEventListener('submit', publishHomework);
    document.getElementById('hwSearchInput').addEventListener('input', loadHomework);

    await loadHomework();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
