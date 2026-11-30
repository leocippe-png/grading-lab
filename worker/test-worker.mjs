// Test del worker in Node: token Firebase finto firmato con una chiave generata qui, servizi esterni simulati.
import worker from "./worker.js";
import assert from "node:assert/strict";

const PID = "binder-johto", UID = "SvNboXHbUnNilhE40d3hB6wNIsF3", ORIGIN = "https://leocippe-png.github.io";
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const b64u = b => Buffer.from(b).toString("base64url");
async function token(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const p = b64u(JSON.stringify({ iss: "https://securetoken.google.com/" + PID, aud: PID, sub: UID, iat: now - 10, exp: now + 3600, ...over }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(h + "." + p));
  return h + "." + p + "." + b64u(sig);
}

const calls = [];
let anthropicStatus = 200, pcBody = null, lastGemini = "", gemFail = false, pptAuth = "", pptStatus = 200;
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push({ url, init });
  if (url.includes("securetoken@system")) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
  if (url.startsWith("https://api.anthropic.com/")) {
    if (anthropicStatus !== 200) return new Response("{}", { status: anthropicStatus });
    const b = JSON.parse(init.body);
    assert.equal(b.messages[0].content.at(-1).type, "text");
    return Response.json({ model: b.model, content: [{ type: "text", text: '{"name":"Lugia","number":"121/128"}' }], usage: { input_tokens: 10, output_tokens: 5 } });
  }
  if (url.startsWith("https://generativelanguage.googleapis.com/v1beta/models?")) return Response.json({ models: [
    { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3.8-flash-lite", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-3.9-pro", supportedGenerationMethods: ["generateContent"] } ] });
  if (url.includes("gemini-3.8-flash:generateContent") && gemFail) { lastGemini = url; return Response.json({ error: { code: 404, message: "model not found", status: "NOT_FOUND" } }, { status: 404 }); }
  if (url.startsWith("https://generativelanguage.googleapis.com/")) { lastGemini = url; return Response.json({ candidates: [{ content: { parts: [{ text: '{"name":"Lugia"}' }] } }] }); }
  if (url.startsWith("https://api.tcgdex.net/v2/en/cards?name=")) return Response.json([{ id: "ecard2-149", localId: "149" }, { id: "30th-121", localId: "121" }, { id: "30th-c-029", localId: "029" }, { id: "x-121", localId: "121" }]);
  if (url.startsWith("https://api.tcgdex.net/v2/it/cards?name=")) return Response.json([]);
  if (url === "https://api.tcgdex.net/v2/en/cards/30th-121") return Response.json({ id: "30th-121", localId: "121", rarity: "Rare", set: { name: "30th Celebration", cardCount: { official: 128 } }, variants: { normal: true }, pricing: { cardmarket: { avg30: 0.1, trend: 0.08, updated: "2026-11-29" } } });
  if (url === "https://api.tcgdex.net/v2/en/cards/x-121") return Response.json({ id: "x-121", localId: "121", set: { name: "Altro set", cardCount: { official: 200 } }, variants: { normal: true }, pricing: { cardmarket: { avg30: 50 } } });
  if (url.startsWith("https://www.pokemonpricetracker.com/api/v2/cards")) { pptAuth = init.headers.Authorization; return pptStatus === 200 ? Response.json(pcBody) : new Response("{}", { status: pptStatus }); }
  throw new Error("fetch inatteso " + url);
};

const env = { FIREBASE_PROJECT_ID: PID, OWNER_UID: UID, ALLOWED_ORIGINS: ORIGIN, ANTHROPIC_API_KEY: "sk-test", PPT_API_KEY: "ppt-key" };
const ctx = { waitUntil() {} };
const call = async (path, { method = "GET", body, tok, origin = ORIGIN, e = env } = {}) => {
  const headers = { Origin: origin };
  if (tok !== null) headers.Authorization = "Bearer " + (tok || await token());
  if (body) headers["Content-Type"] = "application/json";
  const r = await worker.fetch(new Request("https://w.example" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), e, ctx);
  return { status: r.status, cors: r.headers.get("Access-Control-Allow-Origin"), body: r.status === 204 ? null : await r.json() };
};
const img = { type: "image/jpeg", data: Buffer.from("fakejpeg").toString("base64") };
let n = 0; const ok = (name) => console.log("OK", ++n, name);

// preflight e health
assert.equal((await worker.fetch(new Request("https://w.example/analyze", { method: "OPTIONS", headers: { Origin: ORIGIN } }), env, ctx)).status, 204); ok("preflight CORS");
let r = await call("/health", { tok: null }); assert.equal(r.body.ai, "anthropic"); assert.equal(r.body.prices.graded, true); ok("health");

// accesso
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, tok: null }); assert.equal(r.status, 401); assert.equal(r.body.error, "not_granted"); ok("senza token -> 401");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, tok: await token({ sub: "altro" }) }); assert.equal(r.status, 403); ok("altro utente -> 403");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, tok: await token({ exp: 1 }) }); assert.equal(r.status, 401); ok("token scaduto -> 401");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, tok: await token({ aud: "altro-progetto" }) }); assert.equal(r.status, 401); ok("altro progetto -> 401");
const t = await token(); const forged = t.split(".").slice(0, 2).join(".") + "." + b64u(new Uint8Array(256));
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, tok: forged }); assert.equal(r.status, 401); ok("firma falsa -> 401");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, origin: "https://evil.example" }); assert.equal(r.status, 403); assert.equal(r.cors, null); ok("sito non autorizzato -> 403");

// analisi
r = await call("/analyze", { method: "POST", body: { prompt: "Perizia", images: [img, img] } }); assert.equal(r.status, 200); assert.match(r.body.text, /121\/128/); assert.equal(r.body.provider, "anthropic"); assert.equal(r.cors, ORIGIN); ok("analisi Claude API");
const ac = calls.filter(c => c.url.startsWith("https://api.anthropic.com/")).at(-1); assert.equal(ac.init.headers["x-api-key"], "sk-test"); ok("chiave solo lato server");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img, img, img] } }); assert.equal(r.status, 400); ok("troppe foto -> 400");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [{ type: "text/html", data: "aaa" }] } }); assert.equal(r.status, 400); ok("tipo foto non valido -> 400");
anthropicStatus = 429; r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] } }); assert.equal(r.body.error, "rate_limited"); ok("429 a monte -> rate_limited");
anthropicStatus = 401; r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] } }); assert.equal(r.body.error, "ai_key_invalid"); anthropicStatus = 200; ok("chiave errata -> ai_key_invalid");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, e: { ...env, GEMINI_API_KEY: "g" } }); assert.equal(r.body.provider, "gemini"); assert.equal(r.body.model, "gemini-3.8-flash"); assert.match(lastGemini, /gemini-3\.8-flash:generateContent/); ok("Gemini prioritario, sceglie l'ultimo Flash");
gemFail = true; r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, e: { ...env, GEMINI_API_KEY: "g" } }); assert.equal(r.status, 200); assert.equal(r.body.model, "gemini-3.6-flash"); gemFail = false; ok("se un modello fallisce passa al successivo");
r = await call("/analyze", { method: "POST", body: { prompt: "x", images: [img] }, e: { ...env, ANTHROPIC_API_KEY: "" } }); assert.equal(r.status, 503); assert.equal(r.body.error, "ai_not_configured"); ok("nessuna chiave -> 503");

// prezzi gratuiti
pcBody = { data: [{ name: "Lugia", setName: "30th Celebration", cardNumber: "121/128", prices: { market: 0.2 }, ebay: { salesByGrade: { psa10: { smartMarketPrice: 45.5 }, psa9: { medianPrice: 12 }, psa8: { averagePrice: 9 }, bgs10: { avg: 90 } } } }] };
r = await call("/prices?name=Lugia&number=121%2F128&set=30th%20Celebration&q=Lugia%20121%2030th%20Celebration");
assert.equal(r.body.found, true); assert.equal(r.body.tcgdex.id, "30th-121"); assert.equal(r.body.rawEur, 0.1); ok("TCGdex sceglie 30th-121 (non Aquapolis) e dà il raw Cardmarket");
assert.equal(r.body.psa10, 45.5); assert.equal(r.body.grade9, 12); assert.equal(r.body.psa8, 9); assert.equal(r.body.bgs10, 90); assert.equal(r.body.graded, "ok"); ok("gradati da PokemonPriceTracker");
assert.equal(pptAuth, "Bearer ppt-key"); ok("chiave PokemonPriceTracker solo lato server");
pptStatus = 429; r = await call("/prices?name=Lugia&number=121%2F128&q=Lugia%20121%20x"); assert.equal(r.body.graded, "rate_limited"); assert.equal(r.body.rawEur, 0.1); pptStatus = 200; ok("crediti finiti: resta il raw");
r = await call("/prices?name=Lugia&number=121&q=Lugia%20121%20y", { e: { ...env, PPT_API_KEY: "" } }); assert.equal(r.body.graded, "not_configured"); ok("senza chiave gradati: solo raw");
r = await call("/prices"); assert.equal(r.status, 400); ok("prezzi senza query -> 400");
r = await call("/nulla"); assert.equal(r.status, 404); ok("percorso sconosciuto -> 404");

console.log("TUTTI I TEST DEL WORKER PASSATI:", n);
