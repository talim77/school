(function () {
  'use strict';
  try {
    var stored = localStorage.getItem('vidyaos_color_scheme');
    var meta = document.querySelector('meta[name="color-scheme"]');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = stored === 'dark' || stored === 'light' ? stored : (prefersDark ? 'dark' : 'light');

    if (meta) {
      meta.setAttribute('content', stored === 'dark' || stored === 'light' ? stored : 'light dark');
    }
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.classList.toggle('light', resolved !== 'dark');
  } catch (e) {
    // Storage blocked: fall back to system preference cleanly
  }
})();
