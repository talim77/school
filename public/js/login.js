(function () {
  'use strict';

  var App = window.VidyaApp;
  var S = window.VidyaSecurity;

  var authAlert = document.getElementById('authAlert');
  var setupForm = document.getElementById('setupForm');
  var loginForm = document.getElementById('loginForm');
  var activateForm = document.getElementById('activateForm');
  var registerSchoolForm = document.getElementById('registerSchoolForm');
  var authModeTabs = document.getElementById('authModeTabs');
  var tabSignIn = document.getElementById('tabSignIn');
  var tabActivate = document.getElementById('tabActivate');
  var tabRegisterSchool = document.getElementById('tabRegisterSchool');

  function showAlert(msg, isError) {
    authAlert.textContent = msg;
    authAlert.className = 'mb-5 p-3 rounded-lg text-xs font-medium border ' + (
      isError
        ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
        : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
    );
    authAlert.classList.remove('hidden');
  }

  function clearAlert() {
    authAlert.classList.add('hidden');
    authAlert.textContent = '';
  }

  function styleTab(btn, active) {
    if (!btn) return;
    btn.setAttribute('aria-selected', String(active));
    btn.className = active
      ? 'py-2 px-1.5 rounded-md text-xs font-semibold whitespace-nowrap bg-white dark:bg-slate-900 text-primary dark:text-primary-fixed shadow-sm'
      : 'py-2 px-1.5 rounded-md text-xs font-medium whitespace-nowrap text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white';
  }

  function setMode(mode) {
    clearAlert();
    loginForm.classList.toggle('hidden', mode !== 'signin');
    activateForm.classList.toggle('hidden', mode !== 'activate');
    if (registerSchoolForm) registerSchoolForm.classList.toggle('hidden', mode !== 'register');
    styleTab(tabSignIn, mode === 'signin');
    styleTab(tabActivate, mode === 'activate');
    styleTab(tabRegisterSchool, mode === 'register');
  }

  function updateOfflineBadge() {
    var pill = document.getElementById('loginOfflinePill');
    var dot = document.getElementById('loginOfflineDot');
    var txt = document.getElementById('loginOfflineText');
    if (!pill || !txt) return;
    if (navigator.onLine) {
      pill.className = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-200 text-xs font-semibold';
      dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      txt.textContent = 'Offline Cache Ready';
    } else {
      pill.className = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs font-semibold';
      dot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse';
      txt.textContent = 'Offline Mode · Local Cache Active';
    }
  }

  function saveLastSchoolCode(code) {
    try { if (code) localStorage.setItem('vidyaos_last_school_code', code); } catch (e) {}
  }

  function loadLastSchoolCode() {
    try { return localStorage.getItem('vidyaos_last_school_code') || ''; } catch (e) { return ''; }
  }

  async function boot() {
    App.registerServiceWorker();
    App.wireThemeToggles();
    updateOfflineBadge();
    window.addEventListener('online', updateOfflineBadge);
    window.addEventListener('offline', updateOfflineBadge);

    var lastCode = loadLastSchoolCode();
    var loginSchoolEl = document.getElementById('loginSchoolCode');
    var actSchoolEl = document.getElementById('actSchoolCode');
    if (lastCode && loginSchoolEl) loginSchoolEl.value = lastCode;
    if (lastCode && actSchoolEl) actSchoolEl.value = lastCode;

    var toggleBtn = document.getElementById('togglePasswordBtn');
    var pwdInput = document.getElementById('loginPassword');
    toggleBtn.addEventListener('click', function () {
      var show = pwdInput.type === 'password';
      pwdInput.type = show ? 'text' : 'password';
      toggleBtn.textContent = show ? 'Hide' : 'Show';
      toggleBtn.setAttribute('aria-pressed', String(show));
      toggleBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });

    var forgotDialog = document.getElementById('forgotDialog');
    S.setupDialogLightDismiss(forgotDialog);
    document.getElementById('forgotBtn').addEventListener('click', function () { forgotDialog.showModal(); });
    document.getElementById('closeForgotBtn').addEventListener('click', function () { forgotDialog.close(); });

    tabSignIn.addEventListener('click', function () { setMode('signin'); });
    tabActivate.addEventListener('click', function () { setMode('activate'); });
    if (tabRegisterSchool) {
      tabRegisterSchool.addEventListener('click', function () { setMode('register'); });
    }

    var regNameInput = document.getElementById('regSchoolName');
    var regCodeInput = document.getElementById('regSchoolCode');
    if (regNameInput && regCodeInput) {
      regNameInput.addEventListener('input', function () {
        if (!regCodeInput.dataset.touched) {
          regCodeInput.value = regNameInput.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
        }
      });
      regCodeInput.addEventListener('input', function () {
        regCodeInput.dataset.touched = '1';
      });
    }

    try {
      var status = await App.api('/api/auth/status');
      if (status.authenticated) {
        window.location.href = App.url(status.landingUrl || '/dashboard.html');
        return;
      }
      var schoolTitle = document.getElementById('schoolTitleLeft');
      if (schoolTitle && status.schoolName) {
        schoolTitle.textContent = status.schoolsCount > 1 ? 'VidyaOS Multi-School ERP' : status.schoolName;
      }

      var sessionSelect = document.getElementById('academicSession');
      if (sessionSelect && Array.isArray(status.academicYears) && status.academicYears.length) {
        S.clearNode(sessionSelect);
        status.academicYears.forEach(function (y) {
          var opt = S.el('option', '', y.label);
          opt.value = y.code;
          if (y.is_active) opt.selected = true;
          sessionSelect.appendChild(opt);
        });
      }

      if (status.needsSetup) {
        authModeTabs.classList.add('hidden');
        loginForm.classList.add('hidden');
        activateForm.classList.add('hidden');
        if (registerSchoolForm) registerSchoolForm.classList.add('hidden');
        setupForm.classList.remove('hidden');
      }
    } catch (e) {
      showAlert('Server unreachable. Check local school server or network connection.', true);
    }

    setupForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearAlert();
      var btn = document.getElementById('setupSubmitBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/auth/setup', {
          method: 'POST',
          body: {
            schoolName: document.getElementById('setupSchoolName').value,
            name: document.getElementById('setupName').value,
            empId: document.getElementById('setupEmpId').value,
            email: document.getElementById('setupEmail').value,
            password: document.getElementById('setupPassword').value
          }
        });
        saveLastSchoolCode(res.schoolCode);
        window.location.href = App.url(res.landingUrl || '/dashboard.html');
      } catch (err) {
        showAlert(err.message, true);
        btn.disabled = false;
      }
    });

    loginForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearAlert();
      var btn = document.getElementById('loginSubmitBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/auth/login', {
          method: 'POST',
          body: {
            schoolCode: loginSchoolEl ? loginSchoolEl.value : '',
            academicYear: document.getElementById('academicSession').value,
            identifier: document.getElementById('loginIdentifier').value,
            password: document.getElementById('loginPassword').value,
            rememberDevice: document.getElementById('rememberDevice').checked
          }
        });
        saveLastSchoolCode(res.schoolCode);
        window.location.href = App.url(res.landingUrl || '/dashboard.html');
      } catch (err) {
        if (err.data && err.data.requiresSchoolCode && loginSchoolEl) {
          loginSchoolEl.focus();
        }
        if (err.data && err.data.needsActivation) {
          setMode('activate');
          document.getElementById('actIdentifier').value = document.getElementById('loginIdentifier').value;
          if (actSchoolEl && loginSchoolEl) actSchoolEl.value = loginSchoolEl.value;
        }
        showAlert(err.message, true);
        btn.disabled = false;
      }
    });

    activateForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearAlert();
      var btn = document.getElementById('activateSubmitBtn');
      btn.disabled = true;
      try {
        var res = await App.api('/api/auth/activate', {
          method: 'POST',
          body: {
            schoolCode: actSchoolEl ? actSchoolEl.value : '',
            identifier: document.getElementById('actIdentifier').value,
            inviteCode: document.getElementById('actInviteCode').value,
            newPassword: document.getElementById('actPassword').value
          }
        });
        saveLastSchoolCode(res.schoolCode);
        window.location.href = App.url(res.landingUrl || '/dashboard.html');
      } catch (err) {
        showAlert(err.message, true);
        btn.disabled = false;
      }
    });

    if (registerSchoolForm) {
      registerSchoolForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        clearAlert();
        var btn = document.getElementById('regSubmitBtn');
        btn.disabled = true;
        try {
          var res = await App.api('/api/auth/register-school', {
            method: 'POST',
            body: {
              schoolName: document.getElementById('regSchoolName').value,
              schoolCode: document.getElementById('regSchoolCode').value,
              affiliation: document.getElementById('regAffiliation').value,
              name: document.getElementById('regName').value,
              empId: document.getElementById('regEmpId').value,
              email: document.getElementById('regEmail').value,
              password: document.getElementById('regPassword').value,
              includeDemoData: document.getElementById('regIncludeDemo').checked
            }
          });
          saveLastSchoolCode(res.schoolCode);
          window.location.href = App.url(res.landingUrl || '/dashboard.html');
        } catch (err) {
          showAlert(err.message, true);
          btn.disabled = false;
        }
      });
    }
  }

  boot();
})();
