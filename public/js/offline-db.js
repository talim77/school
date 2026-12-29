(function (global) {
  'use strict';

  var DB_NAME = 'vidyaos_offline_v1';
  var DB_VERSION = 1;
  var dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!('indexedDB' in global)) {
        return reject(new Error('IndexedDB unavailable'));
      }
      var req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (event) {
        var db = event.target.result;
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('sync_queue')) {
          db.createObjectStore('sync_queue', { keyPath: 'queueId' });
        }
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        reject(req.error || new Error('IndexedDB open failed'));
      };
    });
    return dbPromise;
  }

  async function setCache(key, value) {
    try {
      var db = await openDB();
      return await new Promise(function (resolve, reject) {
        var tx = db.transaction('cache', 'readwrite');
        tx.objectStore('cache').put({ key: key, value: value, updatedAt: Date.now() });
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) {
      return false;
    }
  }

  async function getCache(key) {
    try {
      var db = await openDB();
      return await new Promise(function (resolve) {
        var tx = db.transaction('cache', 'readonly');
        var req = tx.objectStore('cache').get(key);
        req.onsuccess = function () {
          resolve(req.result ? req.result.value : null);
        };
        req.onerror = function () { resolve(null); };
      });
    } catch (e) {
      return null;
    }
  }

  async function clearCacheByPrefix(prefix) {
    try {
      var db = await openDB();
      return await new Promise(function (resolve) {
        var tx = db.transaction('cache', 'readwrite');
        var store = tx.objectStore('cache');
        var req = store.openCursor();
        req.onsuccess = function (e) {
          var cursor = e.target.result;
          if (!cursor) return;
          if (String(cursor.key).startsWith(prefix)) {
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      });
    } catch (e) {
      return false;
    }
  }

  async function clearAllCache() {
    try {
      var db = await openDB();
      return await new Promise(function (resolve) {
        var tx = db.transaction('cache', 'readwrite');
        tx.objectStore('cache').clear();
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      });
    } catch (e) {
      return false;
    }
  }

  function getDeviceTag() {
    try {
      var id = localStorage.getItem('vidyaos_device_id');
      if (!id) {
        var rand = new Uint8Array(3);
        global.crypto.getRandomValues(rand);
        id = 'D' + Array.from(rand).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('').toUpperCase();
        localStorage.setItem('vidyaos_device_id', id);
      }
      return id;
    } catch (e) {
      return 'D1';
    }
  }

  function nextOfflineSerial() {
    var seq = 1;
    try {
      seq = Number(localStorage.getItem('vidyaos_offline_seq') || '0') + 1;
      localStorage.setItem('vidyaos_offline_seq', String(seq));
    } catch (e) {
      seq = Math.floor(Date.now() % 1000);
    }
    return 'OFF-' + getDeviceTag() + '-' + String(seq).padStart(3, '0');
  }

  async function enqueue(kind, payload, ownerKey) {
    var db = await openDB();
    var queueId = 'q_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    var resolvedOwner = ownerKey || (global.VidyaApp && global.VidyaApp.state && global.VidyaApp.state.user
      ? ((global.VidyaApp.state.user.schoolId || 'sch_default') + ':' + global.VidyaApp.state.user.id)
      : '');
    var item = {
      queueId: queueId,
      kind: kind,
      ownerKey: resolvedOwner,
      deviceId: getDeviceTag(),
      payload: payload,
      lastError: '',
      createdAt: new Date().toISOString()
    };
    await new Promise(function (resolve, reject) {
      var tx = db.transaction('sync_queue', 'readwrite');
      tx.objectStore('sync_queue').put(item);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
    return item;
  }

  async function updateQueueItem(queueId, patch) {
    try {
      var db = await openDB();
      await new Promise(function (resolve) {
        var tx = db.transaction('sync_queue', 'readwrite');
        var store = tx.objectStore('sync_queue');
        var req = store.get(queueId);
        req.onsuccess = function () {
          if (req.result) {
            store.put(Object.assign({}, req.result, patch));
          }
        };
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    } catch (e) {}
  }

  async function getQueue() {
    try {
      var db = await openDB();
      return await new Promise(function (resolve) {
        var tx = db.transaction('sync_queue', 'readonly');
        var req = tx.objectStore('sync_queue').getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { resolve([]); };
      });
    } catch (e) {
      return [];
    }
  }

  async function removeQueueItem(queueId) {
    try {
      var db = await openDB();
      await new Promise(function (resolve) {
        var tx = db.transaction('sync_queue', 'readwrite');
        tx.objectStore('sync_queue').delete(queueId);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    } catch (e) {}
  }

  global.VidyaOfflineDB = {
    setCache: setCache,
    getCache: getCache,
    clearCacheByPrefix: clearCacheByPrefix,
    clearAllCache: clearAllCache,
    getDeviceTag: getDeviceTag,
    nextOfflineSerial: nextOfflineSerial,
    enqueue: enqueue,
    updateQueueItem: updateQueueItem,
    getQueue: getQueue,
    removeQueueItem: removeQueueItem
  };
})(window);
