/* Local storage layer for the offline app: every note lives in this device's IndexedDB. */
window.__offline = true;
(function () {
  var mem = new Map(), listeners = new Set(), idb = null;
  var ready = new Promise(function (res) {
    try {
      var rq = indexedDB.open('crewnotes', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('docs', { keyPath: 'p' }); };
      rq.onsuccess = function () {
        idb = rq.result;
        var all = idb.transaction('docs').objectStore('docs').getAll();
        all.onsuccess = function () { all.result.forEach(function (r) { mem.set(r.p, r.d); }); window.__empty = mem.size === 0; res(); };
        all.onerror = function () { res(); };
      };
      rq.onerror = function () { window.__noStore = true; res(); };
    } catch (e) { window.__noStore = true; res(); }
  });
  function persist(p, d) {
    return new Promise(function (res, rej) {
      if (!idb) return res();
      try {
        var tx = idb.transaction('docs', 'readwrite');
        if (d === null) tx.objectStore('docs').delete(p); else tx.objectStore('docs').put({ p: p, d: d });
        tx.oncomplete = function () { res(); };
        tx.onerror = tx.onabort = function () { rej({ code: 'quota_exceeded', message: 'Storage on this device is full' }); };
      } catch (e) { rej({ code: 'unavailable', message: String(e) }); }
    });
  }
  function put(p, d) { if (d === null) mem.delete(p); else mem.set(p, d); listeners.forEach(function (l) { l(p); }); return persist(p, d); }
  function copy(d) { return JSON.parse(JSON.stringify(d)); }
  function snap(p) { var d = mem.get(p); return { id: p.split('/').pop(), exists: d !== undefined, data: function () { return d; }, metadata: { fromCache: false, hasPendingWrites: false } }; }
  function merge(a, b) { for (var k in b) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], b[k]); else a[k] = b[k]; } return a; }
  function doc(path) {
    if (path.split('/').length % 2) throw new TypeError('document path needs an even number of segments: ' + path);
    return {
      id: path.split('/').pop(), path: path,
      get: function () { return Promise.resolve(snap(path)); },
      set: function (d) { return put(path, copy(d)); },
      update: function (d) { var c = mem.get(path); if (c === undefined) return Promise.reject({ code: 'invalid_argument', message: 'missing document' }); return put(path, merge(copy(c), copy(d))); },
      delete: function () { return put(path, null); },
      onSnapshot: function (next) { var on = true, t = 0; function go() { clearTimeout(t); t = setTimeout(function () { if (on) next(snap(path)); }, 0); } var l = function (p) { if (p === path) go(); }; listeners.add(l); go(); return function () { on = false; listeners.delete(l); }; },
      collection: function (sub) { return collection(path + '/' + sub); }
    };
  }
  function collection(path) {
    if (path.split('/').length % 2 === 0) throw new TypeError('collection path needs an odd number of segments: ' + path);
    var pre = path + '/';
    function list() { var out = []; mem.forEach(function (d, p) { if (p.indexOf(pre) === 0 && p.slice(pre.length).indexOf('/') < 0) out.push(snap(p)); }); out.sort(function (a, b) { return a.id < b.id ? -1 : 1; }); return { docs: out, size: out.length, empty: !out.length, docChanges: function () { return []; }, metadata: { fromCache: false, hasPendingWrites: false } }; }
    return {
      path: path, doc: function (id) { return doc(pre + (id || Math.random().toString(36).slice(2, 14))); },
      get: function () { return Promise.resolve(list()); },
      onSnapshot: function (next) { var on = true, t = 0; function go() { clearTimeout(t); t = setTimeout(function () { if (on) next(list()); }, 0); } var l = function (p) { if (p.indexOf(pre) === 0 && p.slice(pre.length).indexOf('/') < 0) go(); }; listeners.add(l); go(); return function () { on = false; listeners.delete(l); }; }
    };
  }
  var me = { id: 'me', name: '', avatarUrl: '', color: '#e8b90a', email: null, isOwner: true, canEdit: true };
  var user = { isOwner: function () { return Promise.resolve(true); }, canEdit: function () { return Promise.resolve(true); }, can: function () { return Promise.resolve(true); }, id: function () { return Promise.resolve('me'); }, me: function () { return Promise.resolve(me); },
    profiles: function (ids) { var o = {}; [].concat(ids).forEach(function (id) { o[id] = { id: id, name: '', avatarUrl: '', color: '#e8b90a', isMe: id === 'me', guest: false, email: null, roles: null }; }); return Promise.resolve(o); } };
  var db = { doc: doc, collection: collection };
  window.__backup = { all: function () { var a = []; mem.forEach(function (d, p) { a.push({ p: p, d: d }); }); return a; }, put: function (p, d) { return put(p, copy(d)); } };
  window.claude = { use: function (n) { return ready.then(function () { return n === 'db' ? db : n === 'user' ? user : null; }); } };
})();
