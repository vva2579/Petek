/* Local storage layer for the offline app: every note lives in this device's IndexedDB. */
window.__offline = true;
(function () {
  var mem = new Map(), tm = new Map(), tomb = new Map(), listeners = new Set(), idb = null, onChange = null;
  var ready = new Promise(function (res) {
    try {
      var rq = indexedDB.open('crewnotes', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('docs', { keyPath: 'p' }); };
      rq.onsuccess = function () {
        idb = rq.result;
        var all = idb.transaction('docs').objectStore('docs').getAll();
        all.onsuccess = function () { all.result.forEach(function (r) { if (r.x) tomb.set(r.p, r.t || 1); else { mem.set(r.p, r.d); tm.set(r.p, r.t || 1); } }); window.__empty = mem.size === 0; res(); };
        all.onerror = function () { res(); };
      };
      rq.onerror = function () { window.__noStore = true; res(); };
    } catch (e) { window.__noStore = true; res(); }
  });
  function persist(p, d, t) {
    return new Promise(function (res, rej) {
      if (!idb) return res();
      try {
        var tx = idb.transaction('docs', 'readwrite');
        if (d === undefined) tx.objectStore('docs').delete(p); else if (d === null) tx.objectStore('docs').put({ p: p, x: 1, t: t }); else tx.objectStore('docs').put({ p: p, d: d, t: t });
        tx.oncomplete = function () { res(); };
        tx.onerror = tx.onabort = function () { rej({ code: 'quota_exceeded', message: 'Storage on this device is full' }); };
      } catch (e) { rej({ code: 'unavailable', message: String(e) }); }
    });
  }
  function put(p, d, t, quiet) {
    t = t || Date.now();
    if (d === null) { mem.delete(p); tm.delete(p); tomb.set(p, t); } else { mem.set(p, d); tm.set(p, t); tomb.delete(p); }
    listeners.forEach(function (l) { l(p); });
    if (!quiet && onChange) onChange(p);
    return persist(p, d, t);
  }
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
    profiles: function (ids) { var o = {}; [].concat(ids).forEach(function (id) { var pp = mem.get('people/' + id) || {}; o[id] = { id: id, name: String(pp.name || pp.email || ''), avatarUrl: /^data:image\//.test(pp.pic || '') ? pp.pic : '', color: '#e8b90a', isMe: id === 'me', guest: false, email: null, roles: null }; }); return Promise.resolve(o); } };
  var db = { doc: doc, collection: collection };
  function synced(p) { return p.indexOf('items/') === 0 && p.indexOf('/ver/') < 0; }
  window.__sync = {
    dump: function () { var docs = {}, del = {}, old = Date.now() - 90 * 864e5; mem.forEach(function (d, p) { if (synced(p)) docs[p] = { d: d, t: tm.get(p) || 1 }; }); tomb.forEach(function (t, p) { if (synced(p) && t > old) del[p] = t; }); return { docs: docs, del: del }; },
    put: function (p, d, t) { return put(p, copy(d), t, true); },
    del: function (p, t) { return put(p, null, t, true); },
    purge: function (p) { mem.delete(p); tm.delete(p); tomb.delete(p); listeners.forEach(function (l) { l(p); }); return persist(p, undefined); },
    get: function (p) { return mem.get(p); },
    onChange: function (f) { onChange = function (p) { if (synced(p)) f(p); }; }
  };
  window.__backup = { all: function () { var a = []; mem.forEach(function (d, p) { a.push({ p: p, d: d }); }); return a; }, put: function (p, d) { return put(p, copy(d)); } };
  window.claude = { use: function (n) { return ready.then(function () { if (window.__pick) return window.__pick(n, db, user); return n === 'db' ? db : n === 'user' ? user : null; }); } };
})();
