/* Shared workspaces: Google sign-in and an online database (Firebase). Each workspace is a set of folders
   and notes that its members all see. It keeps working offline and catches up when the phone is back online. */
(function () {
  var CFG = window.PETEK_CONFIG || {}, FC = CFG.firebase, F = window.FB;
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; }
  function rid(n) { var s = '', a = 'abcdefghijklmnopqrstuvwxyz0123456789', b = new Uint8Array(n); crypto.getRandomValues(b); for (var i = 0; i < n; i++) s += a[b[i] % 36]; return s; }
  // An invite link looks like …/Petek/#join-<workspace>-<code>. Remember it, then wipe it from the address.
  (function () { var m = /^#join-([a-z0-9]{8,40})-([a-z0-9]{8,40})$/.exec(location.hash || ''); if (!m) return; ls('pk.join', m[1] + '-' + m[2]); try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; } })();
  // A Home Screen shortcut to a folder carries its workspace as ?ws=<id> (or ?ws=- for This phone).
  (function () { try { var q = new URLSearchParams(location.search).get('ws'); if (q === '-') ls('pk.ws', null); else if (q && /^[a-z0-9]{8,40}$/.test(q)) ls('pk.ws', q); } catch (e) {} })();
  if (!FC || !FC.apiKey || !F) return;
  // With no internet (or Wi-Fi that doesn't connect), Firebase waits up to a minute before giving up on checking the
  // saved sign-in. Cap that check at 6 seconds at start-up so the saved workspace opens from the phone's copy quickly.
  if (ls('pk.uid')) window.__fbApiTimeout = 2500;
  var fellBack = false;
  var app = F.initializeApp(FC), auth, db;
  // Keep the saved sign-in on the phone and don't load Google's sign-in helper at start-up: it is only needed
  // when someone actually signs in, and waiting for it with no internet kept the app from opening the workspace.
  try { auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] }); } catch (e) { auth = F.getAuth(app); }
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ cacheSizeBytes: -1, tabManager: F.persistentMultipleTabManager() }) }); } catch (e) { db = F.getFirestore(app); }
  var U = null, subs = [], state = 'loading', err = '', wsList = [], wsUnsub = null, members = new Map(), readyRes, ready = new Promise(function (r) { readyRes = r; });
  var WID = ls('pk.ws') || '', DEV = ls('pk.dev'); if (!DEV) { DEV = rid(10); ls('pk.dev', DEV); }
  function notify() { subs.forEach(function (f) { try { f(); } catch (e) {} }); }
  function prof() { return U ? { id: U.uid, name: U.displayName || U.email || '', email: U.email || '', pic: U.photoURL || '' } : null; }
  function active() { return !!(WID && U); }
  function D(p) { return F.doc(db, p); } function C(p) { return F.collection(db, p); }
  function mine() { var p = prof(); return { name: p.name, email: p.email, pic: p.pic }; }

  F.onAuthStateChanged(auth, function (u) {
    U = u || null; state = U ? 'in' : 'out'; adminOk = false; window.__fbApiTimeout = 0; ls('pk.uid', U ? U.uid : null);
    if (U && WID && fellBack) { try { if (!sessionStorage.getItem('pk.re')) { sessionStorage.setItem('pk.re', '1'); location.reload(); return; } } catch (e) {} } if (U) { var au = U.uid; F.getDoc(D('admins/' + au)).then(function (s) { if (U && U.uid === au) { adminOk = s.exists(); notify(); } }).catch(function () {}); } if (wsUnsub) { wsUnsub(); wsUnsub = null; } wsList = [];
    if (U) wsUnsub = F.onSnapshot(C('users/' + U.uid + '/ws'), function (s) { wsList = s.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); notify(); }, function () {});
    readyRes(); notify();
  });

  /* ---- the app's data calls, mapped onto the current workspace ---- */
  function fsPath(p) {
    if (p === 'items' || p.indexOf('items/') === 0) return 'workspaces/' + WID + '/' + p;
    var m = /^data\/users\/[^\/]+(\/.*)?$/.exec(p); if (m) return 'users/' + U.uid + '/w/' + WID + '/p' + (m[1] || '');
    throw new TypeError('unknown path ' + p);
  }
  function b64(u) { var s = ''; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  // A note's text is stored as one copy per device. Readers merge every copy, so nobody's edits can overwrite another's, even offline.
  function bodyData(raw) {
    if (!raw) return undefined; var s = raw.s && typeof raw.s === 'object' ? raw.s : {}, ks = Object.keys(s).filter(function (k) { return s[k] && typeof s[k].y === 'string'; });
    if (!ks.length) return typeof raw.y === 'string' ? raw : undefined;
    if (ks.length === 1) return { y: s[ks[0]].y, at: s[ks[0]].t || 0, by: s[ks[0]].by || null };
    var d = new Y.Doc(), at = 0; ks.forEach(function (k) { try { Y.applyUpdate(d, unb64(s[k].y)); } catch (e) {} at = Math.max(at, s[k].t || 0); }); var y = b64(Y.encodeStateAsUpdate(d)); d.destroy(); return { y: y, at: at, by: null };
  }
  function wr(p) {
    return new Promise(function (res, rej) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; res(); } }, 1500);
      p.then(function () { clearTimeout(t); if (!done) { done = true; res(); } }, function (e) {
        clearTimeout(t); var c = e && e.code, er = { code: c === 'permission-denied' || c === 'not-found' ? 'invalid_argument' : 'unavailable', message: String((e && e.message) || e) };
        if (!done) { done = true; rej(er); } else if (window.__cloudErr) window.__cloudErr(er);
      });
    });
  }
  function wrapDoc(s, isBody) {
    var raw = s.exists() ? s.data() : undefined, data = isBody ? bodyData(raw) : raw, md = s.metadata || {};
    return { id: s.id, exists: data !== undefined, data: function () { return data; }, metadata: { fromCache: isBody ? false : !!md.fromCache, hasPendingWrites: !!md.hasPendingWrites } };
  }
  function docRef(path) {
    var isBody = /\/body\/main$/.test(path), ref = function () { return D(fsPath(path)); };
    return {
      id: path.split('/').pop(), path: path,
      get: function () { return F.getDoc(ref()).then(function (s) { return wrapDoc(s, isBody); }, function () { return { id: path.split('/').pop(), exists: false, data: function () {}, metadata: { fromCache: true, hasPendingWrites: false } }; }); },
      set: function (d) { if (!isBody) return wr(F.setDoc(ref(), d)); var slot = {}; slot[DEV] = { y: d.y, t: d.at || Date.now(), by: d.by || null }; return wr(F.setDoc(ref(), { s: slot }, { merge: true })); },
      update: function (d) { return wr(F.updateDoc(ref(), d)); },
      delete: function () { return wr(F.deleteDoc(ref())); },
      onSnapshot: function (next, error) { return F.onSnapshot(ref(), { includeMetadataChanges: true }, function (s) { next(wrapDoc(s, isBody)); }, function (e) { if (error) error({ code: 'unavailable', message: String(e && e.message) }); }); },
      collection: function (sub) { return colRef(path + '/' + sub); }
    };
  }
  function wrapCol(s) { var docs = s.docs.map(function (d) { return wrapDoc(d, false); }), md = s.metadata || {}; return { docs: docs, size: docs.length, empty: !docs.length, docChanges: function () { return []; }, metadata: { fromCache: !!md.fromCache, hasPendingWrites: !!md.hasPendingWrites } }; }
  function colRef(path) {
    return {
      path: path, doc: function (id) { return docRef(path + '/' + (id || rid(14))); },
      get: function () { return F.getDocs(C(fsPath(path))).then(wrapCol, function () { return wrapCol({ docs: [] }); }); },
      onSnapshot: function (next, error) { return F.onSnapshot(C(fsPath(path)), { includeMetadataChanges: true }, function (s) { next(wrapCol(s)); }, function (e) { if (error) error({ code: 'unavailable', message: String(e && e.message) }); }); }
    };
  }
  var cdb = { doc: docRef, collection: colRef };
  var cuser = {
    isOwner: function () { return Promise.resolve(myRole() === 'owner'); }, canEdit: function () { return Promise.resolve(myRole() === 'owner'); }, can: function () { return Promise.resolve(true); },
    id: function () { return Promise.resolve(U.uid); }, me: function () { var p = prof(); return Promise.resolve({ id: U.uid, name: p.name, avatarUrl: p.pic, color: '#e8b90a', email: p.email, isOwner: myRole() === 'owner', canEdit: myRole() === 'owner' }); },
    profiles: function (ids) { var o = {}; [].concat(ids).forEach(function (id) { var m = members.get(id) || {}; o[id] = { id: id, name: String(m.name || m.email || ''), avatarUrl: /^https:\/\//.test(m.pic || '') ? m.pic : '', color: '#e8b90a', isMe: id === U.uid, guest: false, email: null, roles: null }; }); return Promise.resolve(o); }
  };
  function myRole() { var w = wsList.filter(function (x) { return x.id === WID; })[0]; return (w && w.role) || (members.get(U.uid) || {}).role || 'member'; }
  window.__pick = function (n, ldb, luser) {
    var t = new Promise(function (r) { setTimeout(r, WID && ls('pk.uid') ? 15000 : 6000); });
    return Promise.race([ready, t]).then(function () { if (!active()) { if (WID && state === 'loading') fellBack = true; return n === 'db' ? ldb : n === 'user' ? luser : null; } return n === 'db' ? cdb : n === 'user' ? cuser : null; });
  };

  /* ---- workspaces ---- */
  function switchTo(wid) { ls('pk.ws', wid || null); try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { try { location.hash = ''; } catch (x) {} } location.reload(); }
  function create(name) {
    var wid = rid(20), now = Date.now(), b = F.writeBatch(db), m = mine();
    b.set(D('workspaces/' + wid), { name: name, owner: U.uid, ca: now });
    b.set(D('workspaces/' + wid + '/members/' + U.uid), { role: 'owner', name: m.name, email: m.email, pic: m.pic, ja: now });
    b.set(D('users/' + U.uid + '/ws/' + wid), { name: name, role: 'owner', ja: now });
    return wr(b.commit()).then(function () { return wid; });
  }
  function peek(wid) { return F.getDoc(D('workspaces/' + wid)).then(function (s) { return s.exists() ? s.data() : null; }); }
  function join(wid, token) {
    var now = Date.now(), m = mine();
    return peek(wid).then(function (w) {
      if (!w) throw { code: 'gone' };
      return F.setDoc(D('workspaces/' + wid + '/members/' + U.uid), { role: 'member', token: token, name: m.name, email: m.email, pic: m.pic, ja: now }).then(function () { return F.setDoc(D('users/' + U.uid + '/ws/' + wid), { name: w.name || '', role: 'member', ja: now }); }).then(function () { return wid; });
    });
  }
  function linkFor(wid, token) { var base = (CFG.redirectUri && /github\.io$/.test(location.hostname)) ? CFG.redirectUri : location.origin + location.pathname.replace(/[^\/]*$/, ''); return base + '#join-' + wid + '-' + token; }
  function invite(wid) {
    return F.getDocs(C('workspaces/' + wid + '/invites')).then(function (s) {
      if (s.docs.length) return linkFor(wid, s.docs[0].id);
      var token = rid(24); return F.setDoc(D('workspaces/' + wid + '/invites/' + token), { by: U.uid, ca: Date.now() }).then(function () { return linkFor(wid, token); });
    });
  }
  function revoke(wid) { return F.getDocs(C('workspaces/' + wid + '/invites')).then(function (s) { return Promise.all(s.docs.map(function (d) { return F.deleteDoc(D('workspaces/' + wid + '/invites/' + d.id)); })); }); }
  function listMembers(wid) { return F.getDocs(C('workspaces/' + wid + '/members')).then(function (s) { return s.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }); }); }
  function forget(wid) { return F.deleteDoc(D('users/' + U.uid + '/ws/' + wid)).catch(function () {}).then(function () { if (WID === wid) switchTo(''); }); }
  function leave(wid) { return F.deleteDoc(D('workspaces/' + wid + '/members/' + U.uid)).catch(function () {}).then(function () { return forget(wid); }); }
  function removeMember(wid, uid) { return F.deleteDoc(D('workspaces/' + wid + '/members/' + uid)); }
  function rename(wid, name) { return F.updateDoc(D('workspaces/' + wid), { name: name }).then(function () { return F.updateDoc(D('users/' + U.uid + '/ws/' + wid), { name: name }); }); }
  function removeAll(wid) {
    var base = 'workspaces/' + wid, del = function (p) { return F.deleteDoc(D(p)).catch(function () {}); };
    return F.getDocs(C(base + '/items')).then(function (s) { return Promise.all(s.docs.map(function (d) { return delNote(base, d.id); })); }).catch(function () {})
      .then(function () { return revoke(wid).catch(function () {}); })
      .then(function () { return listMembers(wid).then(function (ms) { return Promise.all(ms.filter(function (m) { return m.id !== U.uid; }).map(function (m) { return del(base + '/members/' + m.id); })); }).catch(function () {}); })
      .then(function () { return del(base); }).then(function () { return del(base + '/members/' + U.uid); }).then(function () { return forget(wid); });
  }
  // ---- app managers' panel: a person is a manager when a document admins/<their user id> exists.
  //      That document can only be created in the Firebase console, never from the app. ----
  var adminOk = false;
  function isAdmin() { return !!(U && adminOk); }
  function jsz(o) { try { return JSON.stringify(o).length; } catch (e) { return 0; } }
  function delCol(p) { return F.getDocs(C(p)).then(function (s) { return Promise.all(s.docs.map(function (d) { return F.deleteDoc(D(p + '/' + d.id)).catch(function () {}); })); }).catch(function () {}); }
  function delNote(base, id) { var p = base + '/items/' + id; return Promise.all([delCol(p + '/body'), delCol(p + '/ver'), delCol(p + '/files')]).then(function () { return F.deleteDoc(D(p)).catch(function () {}); }); }
  function adminScan() {
    return F.getDocs(C('workspaces')).then(function (s) {
      var reads = s.docs.length || 1;
      return Promise.all(s.docs.map(function (d) {
        var w = d.data(), base = 'workspaces/' + d.id;
        return Promise.all([F.getDocs(C(base + '/members')), F.getDocs(C(base + '/items'))]).then(function (r) {
          reads += (r[0].docs.length || 1) + (r[1].docs.length || 1);
          var o = { id: d.id, name: w.name || '', owner: w.owner || '', ca: w.ca || 0, folders: 0, notes: 0, trash: 0, files: 0, fileBytes: 0, metaBytes: jsz(w), textBytes: 0, last: w.ca || 0,
            members: r[0].docs.map(function (m) { var x = m.data(); return { id: m.id, name: x.name || '', email: x.email || '', role: x.role || '', ja: x.ja || 0 }; }) };
          r[0].docs.forEach(function (m) { o.metaBytes += jsz(m.data()) + 60; });
          r[1].docs.forEach(function (it) {
            var x = it.data(); o.metaBytes += jsz(x) + 60;
            if (x.k === 'f') o.folders++;
            else if (x.k === 'n') { if (x.del) o.trash++; else o.notes++; o.files += +x.fc || 0; o.fileBytes += +x.fs || 0; o.textBytes += Math.max(400, String(x.search || '').length * 3) * 6; }
            o.last = Math.max(o.last, +x.ua || 0);
          });
          o.bytes = Math.round(o.metaBytes + o.textBytes + o.fileBytes * 1.37); return o;
        });
      })).then(function (list) { return { at: Date.now(), reads: reads, list: list }; });
    });
  }
  function adminPurge(wid) { var base = 'workspaces/' + wid; return F.getDocs(C(base + '/items')).then(function (s) { var gone = s.docs.filter(function (d) { var x = d.data(); return x.k === 'n' && x.del; }), pr = Promise.resolve(); gone.forEach(function (d) { pr = pr.then(function () { return delNote(base, d.id); }); }); return pr.then(function () { return gone.length; }); }); }
  function adminDelete(wid) {
    var base = 'workspaces/' + wid;
    return F.getDocs(C(base + '/items')).then(function (s) { var pr = Promise.resolve(); s.docs.forEach(function (d) { pr = pr.then(function () { return delNote(base, d.id); }); }); return pr; })
      .then(function () { return delCol(base + '/invites'); }).then(function () { return delCol(base + '/members'); }).then(function () { return F.deleteDoc(D(base)); });
  }
  window.__admin = { is: isAdmin, uid: function () { return U ? U.uid : ''; }, scan: adminScan, purge: adminPurge, del: adminDelete, removeMember: function (wid, uid) { return F.deleteDoc(D('workspaces/' + wid + '/members/' + uid)); }, project: function () { return (CFG.firebase && CFG.firebase.projectId) || ''; } };
  function start() {
    if (!active()) { if (WID && state === 'out') { /* signed out: fall back to the phone's own notes */ } return; }
    var mref = D('workspaces/' + WID + '/members/' + U.uid);
    F.onSnapshot(C('workspaces/' + WID + '/members'), function (s) { members = new Map(); s.docs.forEach(function (d) { members.set(d.id, d.data()); }); notify(); }, function () {});
    F.onSnapshot(mref, { includeMetadataChanges: true }, function (s) {
      if (s.metadata.fromCache || s.metadata.hasPendingWrites) return;
      if (!s.exists()) { forget(WID); return; }                      // removed from the workspace, or it was deleted
      var d = s.data(), m = mine(); if (d.name !== m.name || d.email !== m.email || d.pic !== m.pic) F.updateDoc(mref, m).catch(function () {});
    }, function (e) { if (e && e.code === 'permission-denied') forget(WID); });
    peek(WID).then(function (w) { var me = wsList.filter(function (x) { return x.id === WID; })[0]; if (w && w.name) { ls('pk.wsn', w.name); if (me && me.name !== w.name) F.updateDoc(D('users/' + U.uid + '/ws/' + WID), { name: w.name }).catch(function () {}); } notify(); }).catch(function () {});
  }
  window.__g = {
    get state() { return state; }, get profile() { return prof(); }, get error() { return err; },
    signIn: function () { err = ''; return F.signInWithPopup(auth, new F.GoogleAuthProvider(), F.browserPopupRedirectResolver).catch(function (e) { err = String((e && e.code) || 'failed'); notify(); }); },
    signOut: function () { return F.signOut(auth).then(function () { if (WID) switchTo(''); }); },
    start: start, onState: function (f) { subs.push(f); }
  };
  window.__cloud = {
    active: active, signedIn: function () { return !!U; }, wid: function () { return active() ? WID : ''; }, uid: function () { return U ? U.uid : ''; }, list: function () { return wsList; }, name: function () { var w = wsList.filter(function (x) { return x.id === WID; })[0]; return (w && w.name) || ls('pk.wsn') || ''; },
    takeJoin: function (wid, token) { if (/^[a-z0-9]{8,40}$/.test(wid) && /^[a-z0-9]{8,40}$/.test(token)) ls('pk.join', wid + '-' + token); },
    pendingJoin: function () { var j = ls('pk.join'), m = j && /^([a-z0-9]+)-([a-z0-9]+)$/.exec(j); return m ? { wid: m[1], token: m[2] } : null; }, clearJoin: function () { ls('pk.join', null); },
    create: create, join: join, peek: peek, invite: invite, revoke: revoke, members: listMembers, removeMember: removeMember, leave: leave, rename: rename, remove: removeAll, switchTo: switchTo, ready: ready
  };
})();
