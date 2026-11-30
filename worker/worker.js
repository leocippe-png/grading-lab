// Grading Lab · server proxy (Cloudflare Worker, piano gratuito)
// Custodisce la chiave dell'AI e il token PriceCharting, che non possono stare nel sito pubblico.
// Risponde solo a Leo: ogni richiesta deve portare il token di accesso Firebase del suo account.
//
// Variabili (Cloudflare → Worker → Settings → Variables and Secrets):
//   OWNER_UID            UID Firebase di Leo (lo stesso del Binder Johto)
//   FIREBASE_PROJECT_ID  id del progetto Firebase (binder-johto)
//   ALLOWED_ORIGINS      siti che possono chiamare il worker, separati da virgola
//   AI_PROVIDER          "anthropic" oppure "gemini" (facoltativo: si sceglie da solo in base alla chiave presente)
//   ANTHROPIC_API_KEY    segreto, se usi Claude API
//   ANTHROPIC_MODEL      facoltativo, modello Claude da usare
//   GEMINI_API_KEY       segreto, se usi Gemini
//   GEMINI_MODEL         facoltativo: se manca, il worker sceglie da solo l'ultimo modello Gemini "Flash" disponibile
//   PPT_API_KEY          segreto, chiave gratuita di PokemonPriceTracker (prezzi PSA/BGS da eBay)
// Prezzi raw: Cardmarket tramite TCGdex (gratis, senza chiave).

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
const MAX_IMAGE_B64 = 7_000_000; // circa 5 MB per foto
const MAX_PROMPT = 30_000;
const DAY = 86_400;

let jwks = { keys: null, exp: 0 };
let lastPriceCall = 0;

class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(req, env);
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    try {
      if (url.pathname === "/health") return json({ ok: true, ai: provider(env), model: provider(env) === "gemini" ? await geminiModel(env).catch(() => null) : null, prices: { raw: "tcgdex", graded: !!env.PPT_API_KEY } });
      if (!cors["Access-Control-Allow-Origin"]) throw new HttpError(403, "origin_not_allowed", "Sito non autorizzato");
      await verifyUser(req, env);
      if (url.pathname === "/analyze" && req.method === "POST") return json(await analyze(await readJson(req), env));
      if (url.pathname === "/prices" && req.method === "GET") return json(await prices(url.searchParams, env, ctx));
      throw new HttpError(404, "not_found", "Percorso sconosciuto");
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      return json({ error: e.code || "error", message: e.message || "Errore" }, status);
    }
  }
};

function corsHeaders(req, env) {
  const origin = req.headers.get("Origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "https://leocippe-png.github.io").split(",").map(s => s.trim()).filter(Boolean);
  const h = { "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Authorization,Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

async function readJson(req) {
  try { return await req.json(); } catch { throw new HttpError(400, "bad_request", "Corpo della richiesta non valido"); }
}

/* ---------- accesso: token Firebase di Leo ---------- */

const b64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64url(s)));

async function googleKeys(env) {
  const now = Date.now();
  if (jwks.keys && jwks.exp > now) return jwks.keys;
  const r = await fetch(JWKS_URL);
  if (!r.ok) throw new HttpError(503, "unavailable", "Chiavi di verifica non raggiungibili");
  const body = await r.json();
  const m = /max-age=(\d+)/.exec(r.headers.get("Cache-Control") || "");
  jwks = { keys: body.keys || [], exp: now + (m ? Number(m[1]) * 1000 : 3_600_000) };
  return jwks.keys;
}

async function verifyUser(req, env) {
  const deny = msg => new HttpError(401, "not_granted", msg || "Accesso richiesto");
  if (!env.OWNER_UID || !env.FIREBASE_PROJECT_ID) throw new HttpError(503, "not_configured", "Worker non configurato (OWNER_UID, FIREBASE_PROJECT_ID)");
  const m = /^Bearer (.+)$/.exec(req.headers.get("Authorization") || "");
  if (!m) throw deny();
  const parts = m[1].split(".");
  if (parts.length !== 3) throw deny("Token non valido");
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { throw deny("Token non valido"); }
  if (header.alg !== "RS256" || !header.kid) throw deny("Token non valido");
  const jwk = (await googleKeys(env)).find(k => k.kid === header.kid);
  if (!jwk) throw deny("Token scaduto, rifai l'accesso");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) throw deny("Token non valido");
  const now = Math.floor(Date.now() / 1000), pid = env.FIREBASE_PROJECT_ID;
  if (payload.aud !== pid || payload.iss !== "https://securetoken.google.com/" + pid) throw deny("Token di un altro progetto");
  if (!(payload.exp > now) || payload.iat > now + 300) throw deny("Token scaduto, rifai l'accesso");
  if (payload.sub !== env.OWNER_UID) throw new HttpError(403, "forbidden", "Solo il proprietario può usare il servizio");
  return payload.sub;
}

/* ---------- analisi delle foto con l'AI ---------- */

function provider(env) {
  const p = String(env.AI_PROVIDER || "").toLowerCase();
  if (p === "anthropic" || p === "gemini") return p;
  if (env.GEMINI_API_KEY) return "gemini";
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  return null;
}

async function analyze(body, env) {
  const prompt = body && body.prompt;
  const images = Array.isArray(body && body.images) ? body.images : [];
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_PROMPT) throw new HttpError(400, "bad_request", "Richiesta non valida");
  if (images.length > 2) throw new HttpError(400, "bad_request", "Al massimo due foto");
  for (const im of images) {
    if (!im || !/^image\/(jpeg|png|webp)$/.test(im.type) || typeof im.data !== "string" || im.data.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(im.data.slice(0, 200)))
      throw new HttpError(400, "bad_request", "Foto non valida o troppo grande");
  }
  const p = provider(env);
  if (!p) throw new HttpError(503, "ai_not_configured", "Nessuna chiave AI configurata nel worker");
  return p === "anthropic" ? anthropic(prompt, images, env) : gemini(prompt, images, env);
}

function upstreamError(status, who) {
  if (status === 429) return new HttpError(429, "rate_limited", "Troppe richieste a " + who);
  if (status === 401 || status === 403) return new HttpError(502, "ai_key_invalid", "Chiave " + who + " non valida o senza credito");
  if (status === 400) return new HttpError(502, "ai_bad_request", who + " ha rifiutato la richiesta (controlla il modello configurato)");
  return new HttpError(503, "unavailable", who + " non disponibile, riprova");
}

async function anthropic(prompt, images, env) {
  const model = env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL;
  const content = images.map(im => ({ type: "image", source: { type: "base64", media_type: im.type, data: im.data } }));
  content.push({ type: "text", text: prompt });
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 4096, messages: [{ role: "user", content }] })
  });
  if (!r.ok) throw await upstreamDetail(r, "Claude API");
  const d = await r.json();
  const text = (d.content || []).filter(c => c.type === "text").map(c => c.text).join("");
  return { text, provider: "anthropic", model: d.model || model, usage: d.usage || null };
}

let gemModels = null;
async function geminiModels(env) {
  if (env.GEMINI_MODEL) return [env.GEMINI_MODEL];
  if (gemModels) return gemModels;
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": env.GEMINI_API_KEY } });
  if (!r.ok) throw await upstreamDetail(r, "Gemini");
  const d = await r.json();
  const ver = n => (n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1] * 1;
  const names = (d.models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent")).map(m => String(m.name).replace(/^models\//, ""));
  const flash = names.filter(n => /^gemini-\d+(\.\d+)?-flash$/.test(n)).sort((a, b) => ver(b) - ver(a));
  const extra = names.filter(n => n === "gemini-flash-latest" || /^gemini-\d+(\.\d+)?-flash-lite$/.test(n)).sort((a, b) => ver(b) - ver(a));
  gemModels = [...flash, ...extra].slice(0, 4);
  if (!gemModels.length) throw new HttpError(503, "ai_not_configured", "Nessun modello Gemini Flash disponibile per questa chiave");
  return gemModels;
}
const geminiModel = async env => (await geminiModels(env))[0];

async function upstreamDetail(r, who) {
  let msg = ""; try { const j = await r.json(); msg = (j.error && (j.error.message || j.error.status)) || ""; } catch {}
  const e = upstreamError(r.status, who);
  e.message += " (HTTP " + r.status + (msg ? ": " + String(msg).slice(0, 160) : "") + ")";
  e.upstream = r.status;
  return e;
}

async function gemini(prompt, images, env) {
  const parts = images.map(im => ({ inline_data: { mime_type: im.type, data: im.data } }));
  parts.push({ text: prompt });
  const base = "https://generativelanguage.googleapis.com/v1beta/models/";
  let last = null;
  for (const model of await geminiModels(env)) {
    const r = await fetch(base + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json" } })
    });
    if (r.ok) {
      const d = await r.json();
      const text = (((d.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || "").join("");
      if (text) return { text, provider: "gemini", model, usage: d.usageMetadata || null };
      last = new HttpError(502, "bad_response", "Gemini ha risposto senza testo (" + (((d.candidates || [])[0] || {}).finishReason || (d.promptFeedback && d.promptFeedback.blockReason) || "vuoto") + ")");
      continue;
    }
    last = await upstreamDetail(r, "Gemini");
    // chiave non valida: inutile provare altri modelli
    if (r.status === 401 || r.status === 403) break;
  }
  throw last;
}

/* ---------- prezzi gratuiti: TCGdex (Cardmarket, raw) + PokemonPriceTracker (gradati) ---------- */

const norm = x => String(x || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const numOf = x => { const m = String(x || "").match(/([A-Za-z]*\d+)\s*\/\s*([A-Za-z]*\d+)/) || String(x || "").match(/([A-Za-z]*\d+)/); return m ? { n: m[1].replace(/^0+(?=\d)/, "").toLowerCase(), tot: m[2] ? m[2].replace(/^0+(?=\d)/, "").toLowerCase() : null } : null; };
const okJson = async (url, init) => { const r = await fetch(url, init); if (!r.ok) { const e = new Error("http " + r.status); e.status = r.status; throw e; } return r.json(); };

async function cached(ctx, key, ttl, fn) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const req = new Request("https://grading-lab.cache/" + key);
  if (cache) { const hit = await cache.match(req); if (hit) return hit.json(); }
  const val = await fn();
  if (cache && ctx && val) ctx.waitUntil(cache.put(req, new Response(JSON.stringify(val), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + ttl } })));
  return val;
}

// carta su TCGdex: nome + numero stampato (+ totale del set e nome del set per distinguere ristampe)
async function tcgdex(name, number, set, ctx) {
  const num = numOf(number); if (!name) return null;
  for (const lang of ["en", "it"]) {
    const list = await cached(ctx, `tcgdex/${lang}/${encodeURIComponent(norm(name))}`, DAY, () => okJson(`https://api.tcgdex.net/v2/${lang}/cards?name=${encodeURIComponent(name)}`).catch(() => null));
    if (!Array.isArray(list) || !list.length) continue;
    let cands = num ? list.filter(c => String(c.localId || "").replace(/^0+(?=\d)/, "").toLowerCase() === num.n) : [];
    if (!cands.length) continue;
    const det = (await Promise.all(cands.slice(0, 6).map(c => cached(ctx, `tcgdex/${lang}/card/${c.id}`, DAY / 2, () => okJson(`https://api.tcgdex.net/v2/${lang}/cards/${encodeURIComponent(c.id)}`).catch(() => null))))).filter(Boolean);
    const score = c => { let s = 0; const cc = c.set && c.set.cardCount || {};
      if (num && num.tot && (String(cc.official) === num.tot || String(cc.total) === num.tot)) s += 3;
      if (set && c.set && norm(c.set.name) && (norm(set).includes(norm(c.set.name)) || norm(c.set.name).includes(norm(set)))) s += 2;
      return s; };
    det.sort((a, b) => score(b) - score(a));
    const best = det[0]; if (!best) continue;
    const cm = (best.pricing && best.pricing.cardmarket) || {};
    const pick = (...ks) => { for (const k of ks) if (typeof cm[k] === "number" && cm[k] > 0) return cm[k]; return null; };
    const holo = best.variants && best.variants.holo && !best.variants.normal;
    return { id: best.id, set: best.set && best.set.name, number: best.localId + (best.set && best.set.cardCount ? "/" + best.set.cardCount.official : ""), rarity: best.rarity,
      ambiguous: det.length > 1 && score(det[0]) === score(det[1]),
      raw: holo ? pick("avg30-holo", "trend-holo", "avg30", "trend") : pick("avg30", "trend", "avg30-holo", "trend-holo"), cmDate: cm.updated || null };
  }
  return null;
}

// prezzi gradati: vendite eBay da PokemonPriceTracker (piano gratuito: 100 crediti al giorno)
function gradeVal(o) { if (o == null) return null; if (typeof o === "number") return o > 0 ? o : null;
  for (const k of ["smartMarketPrice", "medianPrice", "averagePrice", "avg", "average", "price"]) if (typeof o[k] === "number" && o[k] > 0) return o[k]; return null; }
async function ppt(q, number, lang, env, ctx) {
  if (!env.PPT_API_KEY || !q) return null;
  const url = "https://www.pokemonpricetracker.com/api/v2/cards?includeEbay=true&limit=3&search=" + encodeURIComponent(q) + (lang === "ja" ? "&language=japanese" : "");
  const d = await cached(ctx, "ppt/" + encodeURIComponent(norm(q)) + "/" + lang, DAY, () => okJson(url, { headers: { Authorization: "Bearer " + env.PPT_API_KEY } }));
  const list = Array.isArray(d && d.data) ? d.data : Array.isArray(d) ? d : d && d.data ? [d.data] : [];
  if (!list.length) return null;
  const num = numOf(number);
  const card = (num && list.find(c => numOf(c.cardNumber || c.number || c.localId) && numOf(c.cardNumber || c.number || c.localId).n === num.n)) || list[0];
  const e = card.ebay || {}, g = e.salesByGrade || e.grades || e;
  const get = (...ks) => { for (const k of ks) { const v = gradeVal(g[k]); if (v) return v; } return null; };
  return { product: [card.setName || (card.set && card.set.name), card.name, card.cardNumber || card.number].filter(Boolean).join(" · "),
    psa8: get("psa8"), grade9: get("psa9"), psa10: get("psa10"), bgs95: get("bgs9.5", "bgs95", "bgs9_5"), bgs10: get("bgs10"),
    ungradedUsd: card.prices && typeof card.prices.market === "number" ? card.prices.market : null };
}

async function prices(params, env, ctx) {
  const name = (params.get("name") || "").slice(0, 80), number = (params.get("number") || "").slice(0, 20), set = (params.get("set") || "").slice(0, 80);
  const q = (params.get("q") || [name, number, set].join(" ")).trim().slice(0, 200), lang = (params.get("lang") || "en").slice(0, 2);
  if (!q && !name) throw new HttpError(400, "bad_request", "Serve il nome della carta");
  const [t, p] = await Promise.all([
    tcgdex(name || q.split(" ")[0], number, set, ctx).catch(() => null),
    ppt(q, number, lang, env, ctx).catch(e => ({ error: e.status === 429 ? "rate_limited" : e.status === 401 || e.status === 403 ? "key_invalid" : "unavailable" }))
  ]);
  const g = p && !p.error ? p : {};
  const out = { found: !!((t && t.raw) || g.psa10 || g.grade9 || g.psa8), q, date: new Date().toISOString().slice(0, 10),
    tcgdex: t, product: [t && t.set, t && t.number].filter(Boolean).join(" ") || g.product || null,
    rawEur: t && t.raw || null, ungraded: g.ungradedUsd || null, psa8: g.psa8 || null, grade9: g.grade9 || null, psa10: g.psa10 || null, bgs95: g.bgs95 || null, bgs10: g.bgs10 || null,
    graded: env.PPT_API_KEY ? (p && p.error ? p.error : "ok") : "not_configured" };
  return out;
}
