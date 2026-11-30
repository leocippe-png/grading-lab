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
//   GEMINI_MODEL         modello Gemini da usare (obbligatorio con Gemini)
//   PRICECHARTING_TOKEN  segreto, token API di PriceCharting (abbonamento a pagamento)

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
      if (url.pathname === "/health") return json({ ok: true, ai: provider(env), prices: !!env.PRICECHARTING_TOKEN });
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
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  if (env.GEMINI_API_KEY) return "gemini";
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
  if (!r.ok) throw upstreamError(r.status, "Claude API");
  const d = await r.json();
  const text = (d.content || []).filter(c => c.type === "text").map(c => c.text).join("");
  return { text, provider: "anthropic", model: d.model || model, usage: d.usage || null };
}

async function gemini(prompt, images, env) {
  const model = env.GEMINI_MODEL;
  if (!model) throw new HttpError(503, "ai_not_configured", "Manca GEMINI_MODEL nel worker");
  const parts = images.map(im => ({ inline_data: { mime_type: im.type, data: im.data } }));
  parts.push({ text: prompt });
  const base = "https://generativelanguage.googleapis.com/v1beta/models/";
  const r = await fetch(base + encodeURIComponent(model) + ":generateContent", {
    method: "POST",
    headers: { "x-goog-api-key": env.GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json" } })
  });
  if (!r.ok) throw upstreamError(r.status, "Gemini");
  const d = await r.json();
  const text = (((d.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || "").join("");
  return { text, provider: "gemini", model, usage: d.usageMetadata || null };
}

/* ---------- prezzi: PriceCharting API (uso interno, solo Leo) ---------- */

const PC_FIELDS = { ungraded: "loose-price", psa8: "new-price", grade9: "graded-price", bgs95: "box-only-price", psa10: "manual-only-price", bgs10: "bgs-10-price", bgs10black: "condition-20-price", cgc10: "condition-17-price" };

async function prices(params, env, ctx) {
  if (!env.PRICECHARTING_TOKEN) throw new HttpError(503, "prices_not_configured", "Token PriceCharting non configurato nel worker");
  const q = (params.get("q") || "").trim().slice(0, 200), id = (params.get("id") || "").replace(/\D/g, "");
  if (!q && !id) throw new HttpError(400, "bad_request", "Serve q oppure id");
  const cacheKey = new Request("https://grading-lab.cache/pc?" + (id ? "id=" + id : "q=" + encodeURIComponent(q.toLowerCase())));
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) { const hit = await cache.match(cacheKey); if (hit) return { ...(await hit.json()), cached: true }; }
  // l'API accetta al massimo una chiamata al secondo
  const wait = lastPriceCall + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastPriceCall = Date.now();
  const api = "https://www.pricecharting.com/api/product" + "?t=" + encodeURIComponent(env.PRICECHARTING_TOKEN) + (id ? "&id=" + id : "&q=" + encodeURIComponent(q));
  const r = await fetch(api);
  if (r.status === 429) throw new HttpError(429, "rate_limited", "Troppe richieste a PriceCharting");
  if (!r.ok) throw new HttpError(503, "unavailable", "PriceCharting non disponibile");
  const d = await r.json();
  let out;
  if (d.status !== "success") out = { found: false, q, message: d["error-message"] || "Nessun risultato" };
  else {
    out = { found: true, q, id: d.id, product: [d["console-name"], d["product-name"]].filter(Boolean).join(" — "), currency: "USD", date: new Date().toISOString().slice(0, 10) };
    for (const [k, f] of Object.entries(PC_FIELDS)) out[k] = typeof d[f] === "number" && d[f] > 0 ? d[f] / 100 : null;
  }
  if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + DAY } })));
  return out;
}
