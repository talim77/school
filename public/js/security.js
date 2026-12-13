(function (global) {
  'use strict';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeUrl(raw) {
    if (typeof raw !== 'string') return '';
    var trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/i.test(trimmed)) {
      return trimmed;
    }
    try {
      var parsed = new URL(trimmed, global.location.origin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch (e) {
      return '';
    }
    return '';
  }

  function clearNode(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatINR(amount) {
    var num = Number(amount) || 0;
    return '₹' + Math.round(num).toLocaleString('en-IN');
  }

  function formatDateDDMMYYYY(dateInput) {
    var d = dateInput instanceof Date ? dateInput : new Date();
    var dd = String(d.getDate()).padStart(2, '0');
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var yyyy = d.getFullYear();
    return dd + '/' + mm + '/' + yyyy;
  }

  function setupDialogLightDismiss(dialogEl) {
    if (!dialogEl) return;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      var pressedOutside = false;
      var isOutside = function (e) {
        var r = dialogEl.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialogEl.addEventListener('pointerdown', function (e) {
        pressedOutside = isOutside(e);
      });
      dialogEl.addEventListener('pointerup', function (e) {
        if (pressedOutside && isOutside(e)) {
          dialogEl.close();
        }
      });
    }
  }

  global.VidyaSecurity = {
    escapeHtml: escapeHtml,
    sanitizeUrl: sanitizeUrl,
    clearNode: clearNode,
    el: el,
    formatINR: formatINR,
    formatDateDDMMYYYY: formatDateDDMMYYYY,
    setupDialogLightDismiss: setupDialogLightDismiss
  };
})(window);
