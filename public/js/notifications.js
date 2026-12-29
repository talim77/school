(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var allAlerts = [];
  var activeCategory = 'All';

  function renderNotifications() {
    var feed = document.getElementById('notificationFeed');
    S.clearNode(feed);

    var filtered = allAlerts.filter(function (a) {
      return activeCategory === 'All' || a.category === activeCategory;
    });

    if (filtered.length === 0) {
      feed.appendChild(S.el('div', 'p-8 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No notifications in "' + activeCategory + '" for your role.'));
      return;
    }

    filtered.forEach(function (a) {
      var row = S.el('div', 'p-4 hover:bg-surface-container-low/50 dark:hover:bg-slate-800/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4');
      var left = S.el('div', 'space-y-1.5 min-w-0');

      var meta = S.el('div', 'flex flex-wrap items-center gap-2');
      var priCls = a.priority === 'Urgent'
        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
        : (a.priority === 'Action Required' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' : 'bg-secondary-container text-on-secondary-container dark:bg-slate-800 dark:text-slate-300');
      meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-semibold ' + priCls, a.priority));
      meta.appendChild(S.el('span', 'px-2 py-0.5 rounded-full text-[11px] font-medium bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-300', a.category));
      meta.appendChild(S.el('span', 'text-xs font-mono text-on-surface-variant dark:text-slate-400', a.timestamp || ''));
      if (!a.isRead) {
        var dot = S.el('span', 'w-2 h-2 rounded-full bg-primary inline-block');
        dot.setAttribute('aria-label', 'Unread');
        meta.appendChild(dot);
      }
      left.appendChild(meta);

      left.appendChild(S.el('p', 'text-sm font-semibold text-on-surface dark:text-white ' + (a.isRead ? 'opacity-70' : ''), a.title));
      left.appendChild(S.el('p', 'text-xs text-on-surface-variant dark:text-slate-400', a.body));
      row.appendChild(left);

      var actions = S.el('div', 'flex items-center gap-2 shrink-0');
      var safeHref = S.sanitizeUrl(a.url);
      if (safeHref) {
        var openLink = S.el('a', 'px-3 py-1.5 rounded-lg bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed text-xs font-semibold hover:bg-primary-container/80', 'Open');
        openLink.href = safeHref;
        actions.appendChild(openLink);
      }
      if (!a.isRead) {
        var readBtn = S.el('button', 'px-3 py-1.5 rounded-lg border border-outline-variant/60 dark:border-slate-700 text-xs font-medium text-on-surface-variant dark:text-slate-300 hover:bg-surface-container-low dark:hover:bg-slate-800', 'Mark Read');
        readBtn.type = 'button';
        readBtn.addEventListener('click', async function () {
          try {
            await App.api('/api/notifications/read', { method: 'POST', body: { alertId: a.id } });
            a.isRead = true;
            updateHeaderKpis();
            renderNotifications();
          } catch (err) {
            App.showToast(err.message, true);
          }
        });
        actions.appendChild(readBtn);
      } else {
        actions.appendChild(S.el('span', 'text-[11px] font-medium text-emerald-700 dark:text-emerald-400 px-2', 'Read'));
      }
      row.appendChild(actions);
      feed.appendChild(row);
    });
  }

  function updateHeaderKpis() {
    var unread = allAlerts.filter(function (a) { return !a.isRead; }).length;
    var urgent = allAlerts.filter(function (a) { return !a.isRead && a.priority === 'Urgent'; }).length;
    document.getElementById('kpiUnreadCount').textContent = String(unread);
    document.getElementById('kpiUrgentBadge').textContent = urgent + ' Urgent';
  }

  async function loadNotifications() {
    try {
      var data = await App.api('/api/notifications');
      allAlerts = data.alerts || [];
      document.getElementById('kpiRoleLabel').textContent = data.roleLabel || '—';
      document.getElementById('kpiRoleScope').textContent = data.roleScopeLabel || 'Scoped';
      document.getElementById('notifSessionLabel').textContent = 'CBSE Session ' + (data.academicYear || '2026-27');
      updateHeaderKpis();
      renderNotifications();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function renderQueueInspector() {
    document.getElementById('inspectorDeviceTag').textContent = ODB.getDeviceTag();
    document.getElementById('inspectorConnState').textContent = navigator.onLine ? 'Online' : 'Offline';
    var swBadge = document.getElementById('inspectorSwBadge');
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      swBadge.textContent = 'SW Active · Cached';
    } else {
      swBadge.textContent = 'SW Registered';
    }

    if (navigator.storage && navigator.storage.estimate) {
      try {
        var est = await navigator.storage.estimate();
        var usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
        var quotaMb = Math.round((est.quota || 0) / (1024 * 1024));
        document.getElementById('kpiCacheQuota').textContent = usedMb + ' MB / ' + (quotaMb || 50) + ' MB';
        document.getElementById('inspectorStorageText').textContent = 'IndexedDB Usage: ' + usedMb + ' MB';
      } catch (e) {}
    } else {
      document.getElementById('kpiCacheQuota').textContent = 'IndexedDB Ready';
    }

    var queue = await ODB.getQueue();
    document.getElementById('kpiQueueCount').textContent = queue.length + ' Item' + (queue.length === 1 ? '' : 's');
    var qBadge = document.getElementById('kpiQueueBadge');
    if (queue.length > 0) {
      qBadge.textContent = navigator.onLine ? 'Ready to Sync' : 'Queued Offline';
      qBadge.className = 'px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200';
    } else {
      qBadge.textContent = 'All Synced';
      qBadge.className = 'px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200';
    }

    var tbody = document.getElementById('syncQueueBody');
    S.clearNode(tbody);
    if (queue.length === 0) {
      var trE = document.createElement('tr');
      var tdE = S.el('td', 'p-6 text-center text-xs text-on-surface-variant dark:text-slate-400', 'No pending offline mutations in IndexedDB queue.');
      tdE.colSpan = 4;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    queue.forEach(function (q) {
      var tr = S.el('tr', '');
      var modLabel = q.kind === 'attendance_save' ? 'Attendance' : (q.kind === 'fee_collect' ? 'Fee Receipt' : 'Marks Entry');
      var subLabel = q.payload?.classId || q.payload?.studentId || q.queueId;

      var th = S.el('th', 'py-3 px-4');
      th.scope = 'row';
      th.appendChild(S.el('div', 'font-semibold text-on-surface dark:text-white', modLabel));
      th.appendChild(S.el('div', 'text-[11px] font-normal text-on-surface-variant dark:text-slate-400', subLabel));
      tr.appendChild(th);

      var dtText = q.createdAt ? new Date(q.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
      tr.appendChild(S.el('td', 'py-3 px-3 text-on-surface-variant dark:text-slate-400 whitespace-nowrap', dtText));

      var stTd = S.el('td', 'py-3 px-3');
      if (q.lastError) {
        stTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-rose-100 text-rose-900 dark:bg-rose-900/40 dark:text-rose-200', 'Sync Failed'));
        stTd.appendChild(S.el('div', 'text-[10px] text-rose-700 dark:text-rose-300 mt-0.5 max-w-[180px] truncate', q.lastError));
      } else {
        stTd.appendChild(S.el('span', 'px-2 py-0.5 rounded-full font-semibold bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200', 'Queued'));
      }
      tr.appendChild(stTd);

      var actTd = S.el('td', 'py-3 px-4 text-right whitespace-nowrap space-x-1');
      var retryBtn = S.el('button', 'px-2 py-1 rounded bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed font-semibold', 'Sync');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', async function () {
        await App.flushOfflineQueue();
        await renderQueueInspector();
      });
      var discardBtn = S.el('button', 'px-2 py-1 rounded border border-outline-variant/60 dark:border-slate-700 text-on-surface-variant dark:text-slate-300', 'Discard');
      discardBtn.type = 'button';
      discardBtn.addEventListener('click', async function () {
        await ODB.removeQueueItem(q.queueId);
        await App.updateSyncStatusPill();
        await renderQueueInspector();
        App.showToast('Removed queued item from local store.');
      });
      actTd.appendChild(retryBtn);
      actTd.appendChild(discardBtn);
      tr.appendChild(actTd);
      tbody.appendChild(tr);
    });
  }

  async function boot() {
    var state = await App.initProtectedPage('notifications', ['admin', 'staff', 'teacher']);
    if (!state) return;

    document.querySelectorAll('.notif-cat').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeCategory = btn.getAttribute('data-cat') || 'All';
        document.querySelectorAll('.notif-cat').forEach(function (b) {
          var sel = b === btn;
          b.setAttribute('aria-selected', String(sel));
          b.className = sel
            ? 'notif-cat px-3 py-1.5 rounded-full text-xs font-semibold bg-primary text-white'
            : 'notif-cat px-3 py-1.5 rounded-full text-xs font-medium bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300';
        });
        renderNotifications();
      });
    });

    document.getElementById('markAllReadBtn').addEventListener('click', async function () {
      var unreadIds = allAlerts.filter(function (a) { return !a.isRead; }).map(function (a) { return a.id; });
      if (unreadIds.length === 0) {
        App.showToast('All alerts are already read.');
        return;
      }
      try {
        await App.api('/api/notifications/read', { method: 'POST', body: { markAll: true, alertIds: unreadIds } });
        allAlerts.forEach(function (a) { a.isRead = true; });
        updateHeaderKpis();
        renderNotifications();
        App.showToast('Marked ' + unreadIds.length + ' alert(s) as read.');
      } catch (err) {
        App.showToast(err.message, true);
      }
    });

    document.getElementById('syncAllBtn').addEventListener('click', async function () {
      var res = await App.flushOfflineQueue();
      if (!res.synced) {
        App.showToast(navigator.onLine ? 'Offline sync queue is empty.' : 'Device is offline; items remain safely queued.');
      }
      await renderQueueInspector();
    });

    document.getElementById('clearCacheBtn').addEventListener('click', async function () {
      if (ODB.clearAllCache) {
        await ODB.clearAllCache();
      } else {
        await ODB.clearCacheByPrefix('students_');
        await ODB.clearCacheByPrefix('att_');
        await ODB.clearCacheByPrefix('marks_');
        await ODB.clearCacheByPrefix('notices_');
      }
      App.showToast('Cleared all offline cached data.');
      await renderQueueInspector();
    });

    window.addEventListener('vidyaos:synced', renderQueueInspector);
    window.addEventListener('online', renderQueueInspector);
    window.addEventListener('offline', renderQueueInspector);

    await Promise.all([loadNotifications(), renderQueueInspector()]);
  }

  boot();
})();
