/* Google sign-in for the offline app. It asks Google only for the person's name, email and photo,
   keeps them on this device, and stores nothing in Google. No token is kept after sign-in. */
(function () {
  if (window.__g) return;   // shared workspaces are switched on: sign-in is handled there
  var CFG = window.PETEK_CONFIG || {}, CID = CFG.googleClientId || '', SCOPE = 'openid profile email';
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; }
  function js(k) { try { return JSON.parse(ls(k) || 'null'); } catch (e) { return null; } }
  var G = { state: 'setup', profile: js('pk.prof'), error: '' }, subs = [], pending = null;
  ['pk.tok', 'pk.last', 'pk.synced'].forEach(function (k) { ls(k, null); });
  if (CID) G.state = G.profile ? 'in' : 'out';
  function set(s, err) { G.state = s; G.error = err || ''; subs.forEach(function (f) { try { f(); } catch (e) {} }); }
  function redirectUri() { return /github\.io$/.test(location.hostname) && CFG.redirectUri ? CFG.redirectUri : location.origin + location.pathname.replace(/[^\/]*$/, ''); }

  // Returning from Google: the one-time token arrives in the address fragment. Read it, then wipe it from the address.
  (function () {
    var h = (location.hash || '').slice(1); if (!/(^|&)(access_token|error)=/.test(h)) return;
    var q = {}; h.split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); });
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    var st = ls('pk.state'); ls('pk.state', null);
    if (!CID || !q.access_token || !st || q.state !== st) { G.error = q.error || 'state'; return; }
    pending = q.access_token; G.state = 'loading';
  })();

  function loadProfile(token) {
    return fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + token } }).then(function (r) { if (!r.ok) throw { status: r.status }; return r.json(); }).then(function (u) {
      if (!u || !u.sub) throw { status: 0 };
      var p = { id: String(u.sub), name: String(u.name || ''), email: String(u.email || ''), pic: '' }, url = String(u.picture || '');
      if (!/^https:\/\//.test(url)) return p;
      return fetch(url).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
        if (!b || b.size > 60000) return; return new Promise(function (res) { var fr = new FileReader(); fr.onload = function () { if (/^data:image\//.test(fr.result)) p.pic = fr.result; res(); }; fr.onerror = function () { res(); }; fr.readAsDataURL(b); });
      }).catch(function () {}).then(function () { return p; });
    });
  }
  function signIn() {
    if (!CID) return; var st = Math.random().toString(36).slice(2) + Date.now().toString(36); ls('pk.state', st);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=' + encodeURIComponent(CID) + '&redirect_uri=' + encodeURIComponent(redirectUri()) + '&response_type=token&scope=' + encodeURIComponent(SCOPE) + '&state=' + st;
  }
  function signOut() { G.profile = null; ls('pk.prof', null); set('out'); }
  function start() {
    if (!CID) return;
    if (pending) { var tk = pending; pending = null; loadProfile(tk).then(function (p) { G.profile = p; ls('pk.prof', JSON.stringify(p)); set('in'); }, function (e) { set(G.profile ? 'in' : 'out', 'Google ' + (e && e.status ? e.status : '')); }); }
    else if (G.error) set(G.profile ? 'in' : 'out', G.error);
  }
  window.__g = { get state() { return G.state; }, get profile() { return G.profile; }, get error() { return G.error; }, signIn: signIn, signOut: signOut, start: start, onState: function (f) { subs.push(f); } };
})();
