/* Google sign-in and Drive sync for the offline app. Notes are merged into one private file in the
   signed-in person's Google Drive app-data folder, which only this app can read. */
(function () {
  var CFG = window.PETEK_CONFIG || {}, CID = CFG.googleClientId || '';
  var SCOPE = 'openid profile email https://www.googleapis.com/auth/drive.appdata', FILE = 'petek.json';
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; }
  function js(k) { try { return JSON.parse(ls(k) || 'null'); } catch (e) { return null; } }
  var G = { state: CID ? 'out' : 'setup', profile: js('pk.prof'), last: +ls('pk.last') || 0, error: '' }, subs = [], tok = js('pk.tok');
  function set(s, err) { G.state = s; G.error = err || ''; subs.forEach(function (f) { try { f(); } catch (e) {} }); }
  function valid() { return !!(tok && tok.t && tok.exp > Date.now()); }
  if (CID) G.state = valid() ? (G.last ? 'ok' : 'syncing') : G.profile ? 'expired' : 'out';
  function redirectUri() { return /github\.io$/.test(location.hostname) && CFG.redirectUri ? CFG.redirectUri : location.origin + location.pathname.replace(/[^\/]*$/, ''); }

  // Returning from Google: the token arrives in the address fragment. Read it, then wipe it from the address.
  (function () {
    var h = (location.hash || '').slice(1); if (!/(^|&)(access_token|error)=/.test(h)) return;
    var q = {}; h.split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); });
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    var st = ls('pk.state'); ls('pk.state', null);
    if (!q.access_token || !st || q.state !== st) { G.error = q.error || 'state'; return; }
    if ((q.scope || '').indexOf('drive.appdata') < 0) { G.error = 'scope'; return; }
    tok = { t: q.access_token, exp: Date.now() + (Math.max(60, +q.expires_in || 3600) - 90) * 1000 }; ls('pk.tok', JSON.stringify(tok)); G.state = 'syncing';
  })();

  function api(url, opt) {
    opt = opt || {}; opt.headers = Object.assign({ Authorization: 'Bearer ' + tok.t }, opt.headers || {});
    return fetch(url, opt).then(function (r) { if (r.status === 401) { tok = null; ls('pk.tok', null); throw { code: 'expired' }; } if (!r.ok) throw { code: 'http', status: r.status }; return r; });
  }
  function loadProfile() {
    return api('https://www.googleapis.com/oauth2/v3/userinfo').then(function (r) { return r.json(); }).then(function (u) {
      var p = { id: String(u.sub || ''), name: String(u.name || ''), email: String(u.email || ''), pic: '' }, url = String(u.picture || '');
      function done() { G.profile = p; ls('pk.prof', JSON.stringify(p)); }
      if (!/^https:\/\//.test(url)) return done();
      return fetch(url).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
        if (!b || b.size > 400000) return; return new Promise(function (res) { var fr = new FileReader(); fr.onload = function () { if (/^data:image\//.test(fr.result)) p.pic = fr.result; res(); }; fr.onerror = function () { res(); }; fr.readAsDataURL(b); });
      }).catch(function () {}).then(done);
    });
  }
  function b64(u) { var s = ''; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  // Two copies of one note are merged edit by edit, so typing on two phones is never lost.
  function mergeBody(ly, ry) {
    var a = new Y.Doc(), b = new Y.Doc(); Y.applyUpdate(a, unb64(ly)); var before = Y.snapshot(a); Y.applyUpdate(a, unb64(ry)); Y.applyUpdate(b, unb64(ry));
    var after = Y.snapshot(a), out = { y: b64(Y.encodeStateAsUpdate(a)), sameL: Y.equalSnapshots(before, after), sameR: Y.equalSnapshots(Y.snapshot(b), after) }; a.destroy(); b.destroy(); return out;
  }
  function dropUntouchedSeed(remote) {
    var seed = js('pk.seed'); ls('pk.seed', null); if (!seed || ls('pk.synced') || !Object.keys(remote.docs || {}).length) return;
    var n = window.__sync.get('items/' + seed[1]), others = Object.keys(window.__sync.dump().docs).filter(function (p) { return p.indexOf(seed[0]) < 0 && p.indexOf(seed[1]) < 0; });
    if (!n || n.ua !== seed[2] || others.length) return;
    ['items/' + seed[0], 'items/' + seed[1], 'items/' + seed[1] + '/body/main'].forEach(function (p) { window.__sync.purge(p); });
  }
  function merge(remote) {
    var S = window.__sync, local = S.dump(), push = false, paths = {}, p;
    remote = remote && typeof remote === 'object' ? remote : {}; var rdocs = remote.docs || {}, rdel = remote.del || {};
    [local.docs, local.del, rdocs, rdel].forEach(function (o) { for (var k in o) paths[k] = 1; });
    for (p in paths) {
      if (!/^items\/[A-Za-z0-9_.~:@+\/-]+$/.test(p) || p.indexOf('/ver/') >= 0) continue;
      var ld = local.docs[p], rd = rdocs[p], lt = ld ? ld.t : (local.del[p] || 0), rt = rd && rd.d && typeof rd.d === 'object' ? (+rd.t || 1) : (+rdel[p] || 0);
      if (rd && !(rd.d && typeof rd.d === 'object')) rd = null;
      if (ld && rd && /\/body\/main$/.test(p) && typeof ld.d.y === 'string' && typeof rd.d.y === 'string') {
        var m; try { m = mergeBody(ld.d.y, rd.d.y); } catch (e) { m = null; }
        if (m) { if (!m.sameL) S.put(p, { y: m.y, at: Date.now(), by: 'me' }, m.sameR ? rt : Date.now()); if (!m.sameR) push = true; continue; }
      }
      if (rt > lt) { if (rd) S.put(p, rd.d, rt); else S.del(p, rt); }
      else if (lt > rt) push = true;
    }
    return push;
  }
  var busy = false, again = false, timer = 0, fileId = null;
  function syncNow() {
    if (!CID) return Promise.resolve();
    if (!valid()) { set(G.profile ? 'expired' : 'out'); return Promise.resolve(); }
    if (navigator.onLine === false) { set('offline'); return Promise.resolve(); }
    if (busy) { again = true; return Promise.resolve(); }
    busy = true; again = false; set('syncing');
    var base = 'https://www.googleapis.com/drive/v3/files', up = 'https://www.googleapis.com/upload/drive/v3/files';
    return (G.profile ? Promise.resolve() : loadProfile()).then(function () {
      return api(base + '?spaces=appDataFolder&fields=files(id)&q=' + encodeURIComponent("name='" + FILE + "'"));
    }).then(function (r) { return r.json(); }).then(function (j) {
      fileId = j.files && j.files[0] ? j.files[0].id : null;
      return fileId ? api(base + '/' + fileId + '?alt=media').then(function (r) { return r.json(); }).catch(function (e) { if (e && e.code === 'expired') throw e; return {}; }) : null;
    }).then(function (remote) {
      if (remote) dropUntouchedSeed(remote);
      var push = merge(remote || {}) || !fileId; if (!push) return;
      var d = window.__sync.dump(), body = JSON.stringify({ app: 'petek', v: 1, at: Date.now(), docs: d.docs, del: d.del });
      if (fileId) return api(up + '/' + fileId + '?uploadType=media', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: body });
      var bd = 'petek' + Math.random().toString(36).slice(2), meta = JSON.stringify({ name: FILE, parents: ['appDataFolder'] });
      return api(up + '?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body: '--' + bd + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n--' + bd + '\r\nContent-Type: application/json\r\n\r\n' + body + '\r\n--' + bd + '--' });
    }).then(function () {
      busy = false; G.last = Date.now(); ls('pk.last', String(G.last)); ls('pk.synced', '1'); set('ok'); if (again) soon(1500);
    }, function (e) {
      busy = false; if (e && e.code === 'expired') set('expired'); else if (navigator.onLine === false || (e && e.name === 'TypeError')) set('offline'); else set('error', e && e.status ? 'HTTP ' + e.status : '');
    });
  }
  function soon(ms) { clearTimeout(timer); timer = setTimeout(syncNow, ms || 4000); }
  function signIn() {
    if (!CID) return; var st = Math.random().toString(36).slice(2) + Date.now().toString(36); ls('pk.state', st);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=' + encodeURIComponent(CID) + '&redirect_uri=' + encodeURIComponent(redirectUri()) + '&response_type=token&include_granted_scopes=true&scope=' + encodeURIComponent(SCOPE) + '&state=' + st + (G.profile && G.profile.email ? '&login_hint=' + encodeURIComponent(G.profile.email) : '');
  }
  function signOut() { tok = null; G.profile = null; G.last = 0; ['pk.tok', 'pk.prof', 'pk.last', 'pk.synced'].forEach(function (k) { ls(k, null); }); set('out'); }
  function start() {
    if (!CID || !window.__sync) return;
    window.__sync.onChange(function () { if (valid()) soon(4000); });
    window.addEventListener('online', function () { if (valid()) soon(500); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden && valid()) soon(800); });
    setInterval(function () { if (!document.hidden && valid() && navigator.onLine !== false) syncNow(); }, 90000);
    if (valid()) syncNow(); else if (G.profile) set('expired'); else if (G.error) set('error', G.error);
  }
  window.__g = { get state() { return G.state; }, get profile() { return G.profile; }, get last() { return G.last; }, get error() { return G.error; }, signIn: signIn, signOut: signOut, syncNow: syncNow, start: start, onState: function (f) { subs.push(f); } };
})();
