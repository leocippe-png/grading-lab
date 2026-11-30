// Grading Lab · collegamento ai servizi
// L'app è nata dentro Claude e chiede le sue funzioni con claude.use("sample"), claude.use("prices").
// Qui le stesse richieste vengono servite dal worker Cloudflare (AI e PriceCharting) e da Firebase (accesso e storico),
// così l'app funziona da sola, come il Binder Johto.
(function () {
  "use strict";
  var cfg = window.FIREBASE_CONFIG, OWNER = window.OWNER_UID, API = String(window.WORKER_URL || "").replace(/\/+$/, "");
  var hasFb = !!(cfg && cfg.apiKey && window.firebase);
  var auth = null, fs = null;
  if (hasFb) {
    firebase.initializeApp(cfg);
    auth = firebase.auth(); fs = firebase.firestore();
    try { fs.enablePersistence().catch(function () {}); } catch (e) {}
  }
  var isLeo = function (u) { return !!(u && !u.isAnonymous && OWNER && u.uid === OWNER); };
  function E(code, message) { var e = new Error(message || code); e.code = code; return e; }

  async function call(path, opts) {
    opts = opts || {};
    if (!API) throw E("not_configured", "Indirizzo del server non impostato");
    if (navigator.onLine === false) throw E("offline", "Sei offline");
    var u = auth && auth.currentUser;
    if (!isLeo(u)) throw E("not_granted", "Accesso richiesto");
    var tok = await u.getIdToken();
    var headers = Object.assign({ Authorization: "Bearer " + tok }, opts.headers || {});
    var r;
    try { r = await fetch(API + path, { method: opts.method || "GET", headers: headers, body: opts.body, signal: opts.signal }); }
    catch (e) { if (e && e.name === "AbortError") throw e; throw E("offline", "Server non raggiungibile"); }
    var d = null; try { d = await r.json(); } catch (e) {}
    if (!r.ok) throw E((d && d.error) || "http_" + r.status, d && d.message);
    return d;
  }
  function b64(blob) {
    return new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { res(String(fr.result).split(",")[1] || ""); }; fr.onerror = function () { rej(E("bad_image", "Foto non leggibile")); }; fr.readAsDataURL(blob); });
  }
  function parseJson(t) {
    var m = String(t || "").match(/\{[\s\S]*\}/);
    if (!m) throw E("bad_response", "Risposta non leggibile");
    try { return JSON.parse(m[0]); } catch (e) { throw E("bad_response", "Risposta non leggibile"); }
  }
  async function analyzeText(input, opts) {
    opts = opts || {};
    var prompt = typeof input === "string" ? input : (input || []).map(function (m) { return m.content; }).join("\n\n");
    var images = await Promise.all((opts.images || []).map(async function (b) { return { type: /^image\/(jpeg|png|webp)$/.test(b.type) ? b.type : "image/jpeg", data: await b64(b) }; }));
    var d = await call("/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: prompt, images: images, tier: opts.modelTier || "default" }), signal: opts.signal });
    return { text: d && d.text || "", truncated: false, model: d && d.model };
  }
  var sample = function (input, opts) { return analyzeText(input, opts); };
  sample.json = async function (input, opts) { return parseJson((await analyzeText(input, opts)).text); };
  sample.limits = async function () { return { images: true }; };
  var prices = { lookup: function (o) {
    if (typeof o === "string") o = { q: o };
    var qs = Object.keys(o).filter(function (k) { return o[k]; }).map(function (k) { return k + "=" + encodeURIComponent(String(o[k])); }).join("&");
    return call("/prices?" + qs);
  } };

  window.claude = { use: async function (name) { if (name === "sample") return sample; if (name === "prices") return prices; return null; } };

  // accesso e storico condiviso tra i dispositivi di Leo
  window.APP = {
    ready: hasFb,
    serverSet: !!API,
    onAuth: function (cb) { if (!auth) { cb(null, false); return; } auth.onAuthStateChanged(function (u) { cb(u ? { email: u.email || "", uid: u.uid } : null, isLeo(u)); }); },
    login: function (email, pw) { return auth.signInWithEmailAndPassword(email, pw); },
    logout: function () { return auth ? auth.signOut() : Promise.resolve(); },
    saveEntry: function (e) {
      if (!fs || !isLeo(auth.currentUser) || !e || !e.id) return Promise.resolve(false);
      var json = JSON.stringify(e);
      if (json.length > 900000) return Promise.resolve(false);
      return fs.collection("grading").doc(String(e.id)).set({ json: json, u: e.u || Date.now() }).then(function () { return true; }, function () { return false; });
    },
    loadEntries: function () {
      if (!fs || !isLeo(auth.currentUser)) return Promise.resolve([]);
      return fs.collection("grading").orderBy("u", "desc").limit(100).get().then(function (qs) {
        var a = []; qs.forEach(function (d) { try { var x = JSON.parse(d.data().json); if (x && typeof x === "object") a.push(x); } catch (e) {} }); return a;
      }, function () { return []; });
    }
  };
})();
