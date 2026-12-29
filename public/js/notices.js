(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;
  var ODB = window.VidyaOfflineDB;

  var activeAudience = 'all';
  var selectedPriority = 'Normal';
  var canPublish = false;
  var pendingArchiveId = null;

  function renderNotices(notices) {
    var feedEl = document.getElementById('circularsFeed');
    var countEl = document.getElementById('feedCount');
    S.clearNode(feedEl);

    var list = notices || [];
    countEl.textContent = 'Showing ' + list.length + ' circular' + (list.length === 1 ? '' : 's');

    if (list.length === 0) {
      feedEl.appendChild(S.el('div', 'bg-white dark:bg-slate-900 rounded-xl p-6 text-center text-xs text-on-surface-variant dark:text-slate-400 border border-outline-variant/30 dark:border-slate-800', 'No circulars match this filter.'));
      return;
    }

    list.forEach(function (n) {
      var card = S.el('article', 'bg-white dark:bg-slate-900 rounded-xl shadow-sm border p-5 space-y-3 ' + (n.isPinned ? 'border-primary/50 dark:border-primary-fixed/40' : 'border-outline-variant/40 dark:border-slate-800'));

      var top = S.el('div', 'flex flex-wrap items-center justify-between gap-2');
      var badges = S.el('div', 'flex flex-wrap items-center gap-2');
      var catClass = n.category === 'Urgent Alert'
        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
        : 'bg-primary-container/50 text-on-primary-container dark:bg-primary/30 dark:text-primary-fixed';
      badges.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-full text-xs font-semibold ' + catClass, n.category));

      if (n.isPinned) {
        badges.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-full text-xs font-semibold bg-tertiary-container text-on-tertiary-container', 'Urgent Pin'));
      } else {
        badges.appendChild(S.el('span', 'px-2.5 py-0.5 rounded-full text-xs font-medium bg-surface-container dark:bg-slate-800 text-on-surface-variant dark:text-slate-300', n.priority || 'Normal'));
      }

      (n.audiences || []).forEach(function (aud) {
        badges.appendChild(S.el('span', 'px-2 py-0.5 rounded text-[11px] font-medium bg-secondary-container/70 text-on-secondary-container', aud));
      });

      top.appendChild(badges);
      top.appendChild(S.el('span', 'text-xs font-medium text-on-surface-variant dark:text-slate-400', n.createdAt));
      card.appendChild(top);

      var bodyDiv = S.el('div');
      bodyDiv.appendChild(S.el('h3', 'text-base font-bold font-headline text-on-surface dark:text-white', n.title));
      bodyDiv.appendChild(S.el('p', 'text-sm text-on-surface-variant dark:text-slate-300 mt-1 leading-relaxed', n.body));

      if (n.attachment) {
        var safeLink = S.sanitizeUrl(n.attachment);
        var attWrap = S.el('div', 'mt-2.5');
        if (safeLink && /^https?:\/\//i.test(n.attachment)) {
          var a = S.el('a', 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-surface-container-low dark:bg-slate-800 text-primary dark:text-primary-fixed border border-outline-variant/40 dark:border-slate-700 hover:underline', 'Attachment: ' + n.attachment);
          a.href = safeLink;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          attWrap.appendChild(a);
        } else {
          attWrap.appendChild(S.el('span', 'inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-medium bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300 border border-outline-variant/40 dark:border-slate-700', 'Ref: ' + n.attachment));
        }
        bodyDiv.appendChild(attWrap);
      }
      card.appendChild(bodyDiv);

      var footer = S.el('div', 'flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-outline-variant/25 dark:border-slate-800');
      var metaLeft = S.el('div', 'flex flex-wrap items-center gap-3 text-xs text-on-surface-variant dark:text-slate-400');
      metaLeft.appendChild(S.el('span', '', 'Published by ' + n.publishedBy + (n.publishedByRole ? ' · ' + n.publishedByRole : '')));
      metaLeft.appendChild(S.el('span', 'px-2 py-0.5 rounded-md bg-secondary-container/70 text-on-secondary-container font-semibold', n.viewCount + ' Viewed'));
      footer.appendChild(metaLeft);

      var actions = S.el('div', 'flex items-center gap-2');
      if (!n.viewedByMe) {
        var ackBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800', 'Mark Read');
        ackBtn.type = 'button';
        ackBtn.addEventListener('click', function () { markViewed(n.id); });
        actions.appendChild(ackBtn);
      }

      var canModifyCircular = canPublish && !(App.state.user && App.state.user.role === 'staff' && n.publishedByRole === 'admin');
      if (canModifyCircular) {
        var pinBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ' + (
          n.isPinned
            ? 'bg-primary text-white border-primary'
            : 'bg-surface-container-low dark:bg-slate-800 text-on-surface-variant dark:text-slate-300 border-outline-variant/40 dark:border-slate-700'
        ), n.isPinned ? 'Unpin' : 'Pin');
        pinBtn.type = 'button';
        pinBtn.addEventListener('click', function () { togglePin(n.id); });
        actions.appendChild(pinBtn);

        var archBtn = S.el('button', 'px-2.5 py-1 rounded-lg text-xs font-semibold text-error dark:text-rose-300 border border-error/30 hover:bg-rose-50 dark:hover:bg-rose-950/30', 'Archive');
        archBtn.type = 'button';
        archBtn.addEventListener('click', function () { openArchiveDialog(n.id, n.title); });
        actions.appendChild(archBtn);
      }

      footer.appendChild(actions);
      card.appendChild(footer);
      feedEl.appendChild(card);
    });
  }

  async function loadNotices() {
    var q = (document.getElementById('noticeSearchInput').value || '').trim();
    var cacheKey = 'notices_' + App.state.academicYear;

    try {
      var res = await App.api('/api/notices?audience=' + encodeURIComponent(activeAudience) + '&q=' + encodeURIComponent(q));
      canPublish = Boolean(res.canPublish);
      applyComposeVisibility();
      if (activeAudience === 'all' && !q) {
        await ODB.setCache(cacheKey, res.notices || []);
      }
      renderNotices(res.notices || []);
    } catch (err) {
      if (!navigator.onLine) {
        var cached = (await ODB.getCache(cacheKey)) || [];
        renderNotices(cached);
        App.showToast('Offline mode: displaying cached circulars.');
      } else {
        App.showToast(err.message, true);
      }
    }
  }

  function applyComposeVisibility() {
    var composeSection = document.getElementById('composeSection');
    var feedSection = document.getElementById('feedSection');
    var newBtn = document.getElementById('newCircularFocusBtn');
    if (canPublish) {
      composeSection.classList.remove('hidden');
      newBtn.classList.remove('hidden');
      feedSection.classList.remove('lg:col-span-12');
      feedSection.classList.add('lg:col-span-7');
    } else {
      composeSection.classList.add('hidden');
      newBtn.classList.add('hidden');
      feedSection.classList.remove('lg:col-span-7');
      feedSection.classList.add('lg:col-span-12');
    }
  }

  async function publishNotice(e) {
    e.preventDefault();
    var title = document.getElementById('circularTitle').value.trim();
    var category = document.getElementById('circularCategory').value;
    var body = document.getElementById('circularBody').value.trim();
    var attachment = document.getElementById('circularAttachment').value.trim();
    var audiences = Array.from(document.querySelectorAll('input[name="audience"]:checked')).map(function (cb) {
      return cb.value;
    });

    if (audiences.length === 0) {
      App.showToast('Select at least one target audience.', true);
      return;
    }

    try {
      await App.api('/api/notices', {
        method: 'POST',
        body: {
          title: title,
          category: category,
          priority: selectedPriority,
          audiences: audiences,
          body: body,
          attachment: attachment
        }
      });
      e.target.reset();
      App.showToast('Circular published successfully.');
      await loadNotices();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function togglePin(id) {
    try {
      await App.api('/api/notices/' + encodeURIComponent(id) + '/pin', { method: 'POST', body: {} });
      await loadNotices();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function markViewed(id) {
    try {
      await App.api('/api/notices/' + encodeURIComponent(id) + '/view', { method: 'POST', body: {} });
      await loadNotices();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  function openArchiveDialog(id, title) {
    pendingArchiveId = id;
    document.getElementById('archiveDialogBody').textContent = 'Archive "' + title + '"? It will be hidden from the active feed.';
    document.getElementById('archiveNoticeDialog').showModal();
  }

  async function confirmArchive() {
    if (!pendingArchiveId) return;
    var id = pendingArchiveId;
    pendingArchiveId = null;
    document.getElementById('archiveNoticeDialog').close();
    try {
      await App.api('/api/notices/' + encodeURIComponent(id) + '/archive', { method: 'POST', body: {} });
      App.showToast('Circular archived.');
      await loadNotices();
    } catch (err) {
      App.showToast(err.message, true);
    }
  }

  async function init() {
    var session = await App.initProtectedPage('notices', ['admin', 'staff', 'teacher']);
    if (!session) return;

    if (session.user.role === 'staff' && !session.user.permissions?.notices?.view) {
      App.showToast('You do not have permission to view Notices.', true);
      window.location.href = App.url('/staff-dashboard.html');
      return;
    }

    var archiveDialog = document.getElementById('archiveNoticeDialog');
    S.setupDialogLightDismiss(archiveDialog);
    document.getElementById('cancelArchiveBtn').addEventListener('click', function () { archiveDialog.close(); });
    document.getElementById('confirmArchiveBtn').addEventListener('click', confirmArchive);

    document.querySelectorAll('.priority-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectedPriority = btn.dataset.priority || 'Normal';
        document.querySelectorAll('.priority-btn').forEach(function (b) {
          var active = b === btn;
          b.className = active
            ? 'priority-btn py-1.5 text-xs font-semibold rounded-md bg-white dark:bg-primary text-on-surface dark:text-white shadow-sm'
            : 'priority-btn py-1.5 text-xs font-medium rounded-md text-on-surface-variant dark:text-slate-400';
        });
      });
    });

    document.querySelectorAll('.filter-pill').forEach(function (pill) {
      pill.addEventListener('click', function () {
        activeAudience = pill.dataset.filter || 'all';
        document.querySelectorAll('.filter-pill').forEach(function (p) {
          var active = p === pill;
          p.className = active
            ? 'filter-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-primary text-white'
            : 'filter-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-white dark:bg-slate-900 text-on-surface-variant dark:text-slate-300 border border-outline-variant/50 dark:border-slate-700';
        });
        loadNotices();
      });
    });

    document.getElementById('newCircularFocusBtn').addEventListener('click', function () {
      document.getElementById('circularTitle').focus();
    });
    document.getElementById('composeForm').addEventListener('submit', publishNotice);
    document.getElementById('noticeSearchInput').addEventListener('input', loadNotices);

    await loadNotices();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
