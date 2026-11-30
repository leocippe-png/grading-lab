# Test della webapp standalone: Firebase e worker simulati, app servita in locale come su GitHub Pages.
import asyncio, json, sys, re, threading, functools, http.server, socketserver
from playwright.async_api import async_playwright

import os
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
A = HERE + '/assets/'
SHOTS = HERE + '/shots/'
os.makedirs(SHOTS, exist_ok=True)
sys.path.insert(0, HERE)
from fixtures import RESULT, CHECK
UID = 'SvNboXHbUnNilhE40d3hB6wNIsF3'

FB = r"""
(() => {
  const cbs = [];
  const A = { currentUser: null,
    onAuthStateChanged(cb) { cbs.push(cb); setTimeout(() => cb(A.currentUser), 0); return () => {}; },
    async signInWithEmailAndPassword(e, p) { await new Promise(r => setTimeout(r, 150)); if (p !== 'pw') throw { code: 'auth/wrong-password' };
      A.currentUser = { uid: e === 'altro@x.it' ? 'ALTRO' : '%s', email: e, isAnonymous: false, getIdToken: async () => 'tok-leo' }; cbs.forEach(c => c(A.currentUser)); },
    async signOut() { A.currentUser = null; cbs.forEach(c => c(null)); } };
  const store = window.__store = JSON.parse(sessionStorage.getItem('__seed') || '{}');
  const col = { doc: id => ({ set: d => { store[id] = d; return Promise.resolve(); } }), orderBy() { return col; }, limit() { return col; },
    get: () => Promise.resolve({ forEach: cb => Object.entries(store).forEach(([id, d]) => cb({ id, data: () => d })) }) };
  const F = { enablePersistence: () => Promise.resolve(), collection: () => col };
  window.firebase = { initializeApp() {}, auth: () => A, firestore: () => F };
})();
""" % UID

results, errors, reqs = [], [], []
def expect(c, name):
    results.append((bool(c), name)); print(('OK  ' if c else 'FAIL') + ' ' + name)

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
def serve():
    h = functools.partial(Q, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True; s = socketserver.TCPServer(('127.0.0.1', 8766), h); s.allow_reuse_address = True
    threading.Thread(target=s.serve_forever, daemon=True).start(); return s

async def mk(b, w, h, scheme, scen):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, color_scheme=scheme, is_mobile=True, has_touch=True, reduced_motion='reduce')
    pg = await ctx.new_page(); tag = f'{w}-{scheme}'
    pg.on('pageerror', lambda e: errors.append((tag, str(e))))
    pg.on('console', lambda m: errors.append((tag, m.text)) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    await pg.route('**/fonts.googleapis.com/**', lambda r: r.abort())
    async def gstatic(route):
        await route.fulfill(content_type='application/javascript', body=FB if 'app-compat' in route.request.url else '')
    await pg.route('**/www.gstatic.com/**', gstatic)
    async def config(route):
        r = await route.fetch(); body = re.sub(r'window\.WORKER_URL = "[^"]*";', 'window.WORKER_URL = "https://grading-lab.test.workers.dev";', await r.text())
        await route.fulfill(response=r, body=body)
    await pg.route('**/config.js', config)
    async def worker(route):
        req = route.request; reqs.append((req.method, req.url, req.headers.get('authorization'), req.post_data))
        await asyncio.sleep(0.3)
        if '/analyze' in req.url:
            st = scen.get('analyze', 200)
            if st != 200: return await route.fulfill(status=st, content_type='application/json', body=json.dumps({'error': scen.get('code'), 'message': 'x'}))
            return await route.fulfill(content_type='application/json', body=json.dumps({'text': '```json\n' + json.dumps(RESULT) + '\n```', 'provider': 'anthropic', 'model': 'm'}))
        if '/prices' in req.url:
            if scen.get('prices') == 'missing': return await route.fulfill(content_type='application/json', body=json.dumps({'found': False, 'q': 'x'}))
            return await route.fulfill(content_type='application/json', body=json.dumps({'found': True, 'product': 'Evolving Skies 215/203', 'rawEur': 1260.4, 'tcgdex': {'id': 'swsh7-215', 'ambiguous': False}, 'graded': 'ok', 'ungraded': None, 'psa8': 1500, 'grade9': 1832.5, 'psa10': 3390.31, 'bgs95': 2284.86, 'bgs10': 4925, 'date': '2026-11-30'}))
        await route.fulfill(status=404, body='{}')
    await pg.route('**/grading-lab.test.workers.dev/**', worker)
    if scen.get('seed'):
        await pg.add_init_script("sessionStorage.setItem('__seed', %s)" % json.dumps(json.dumps(scen['seed'])))
    await pg.goto('http://127.0.0.1:8766/index.html'); await pg.wait_for_timeout(300)
    return ctx, pg

async def login(pg, pw='pw', email='leo@x.it'):
    await pg.fill('#lgE', email); await pg.fill('#lgP', pw); await pg.click('#lgB'); await pg.wait_for_timeout(400)

async def main():
    srv = serve()
    async with async_playwright() as p:
        b = await p.chromium.launch()
        # 1. accesso, perizia completa, prezzi, storico (390, chiaro)
        ctx, pg = await mk(b, 390, 844, 'light', {})
        expect(await pg.is_visible('#login'), 'schermata di accesso all\'apertura')
        await pg.screenshot(path=SHOTS + '01-accesso-390-light.png')
        await login(pg, pw='sbagliata')
        expect('non corrette' in (await pg.text_content('#lgErr')), 'password errata -> messaggio')
        await login(pg)
        expect(not await pg.is_visible('#login'), 'accesso riuscito -> app visibile')
        await pg.set_input_files('#gF', A + 'front.png'); await pg.wait_for_timeout(500)
        await pg.set_input_files('#gB', A + 'back.png'); await pg.wait_for_timeout(500)
        await pg.click('#go')
        try:
            await pg.wait_for_selector('#out:not([hidden])', timeout=8000)
        except Exception:
            await pg.screenshot(path=SHOTS + 'debug.png'); print('STATUS', await pg.text_content('body'))
            raise
        await pg.wait_for_timeout(400)
        an = [r for r in reqs if '/analyze' in r[1]][-1]
        expect(an[2] == 'Bearer tok-leo', 'analisi con token di accesso')
        body = json.loads(an[3]); expect(len(body['images']) == 2 and body['images'][0]['type'] == 'image/jpeg' and len(body['images'][0]['data']) > 1000, 'due foto inviate in base64')
        expect('Umbreon VMAX' in await pg.text_content('#rName'), 'referto con il nome della carta')
        pr = [r for r in reqs if '/prices' in r[1]][-1]; expect('Umbreon' in pr[1] and pr[2] == 'Bearer tok-leo', 'prezzi chiesti al server con la query della carta')
        t = await pg.text_content('#psrc'); expect('Cardmarket' in t and 'PokemonPriceTracker' in t, 'fonti prezzi indicate')
        pr2 = [r for r in reqs if '/prices' in r[1]][-1][1]; expect('name=Umbreon' in pr2 and 'number=215' in pr2, 'nome e numero passati al server prezzi')
        await pg.screenshot(path=SHOTS + '02-perizia-390-light.png')
        o = await pg.evaluate(CHECK, 'perizia'); expect(o['ok'], f"perizia senza overflow {o['sw']}/{o['iw']} {o['over']}")
        await pg.click('[data-t=grading]'); await pg.wait_for_timeout(300)
        expect((await pg.input_value('#p_raw')) not in ('', None), 'prezzo raw compilato dal server')
        await pg.screenshot(path=SHOTS + '03-grading-390-light.png')
        await pg.wait_for_timeout(900)
        store = await pg.evaluate('window.__store'); expect(len(store) >= 1 and 'json' in list(store.values())[0], 'perizia salvata nell\'account')
        await pg.click('[data-t=storico]'); await pg.wait_for_timeout(300)
        expect('account' in await pg.text_content('#histHint'), 'storico: salvato nell\'account')
        await pg.screenshot(path=SHOTS + '04-storico-390-light.png')
        await pg.click('#acctOut'); await pg.wait_for_timeout(300)
        expect(await pg.is_visible('#login'), 'esci -> torna l\'accesso')
        await ctx.close()

        # 2. storico già presente nell'account (altro dispositivo)
        entry = {'id': 111, 't': 1764000000000, 'u': 1764000000000, 'n': 'Lugia · 121/128', 'g': 'PSA 9 / BGS 9', 'ev': -40, 'v': 'Meglio tenerla o venderla raw', 'k': 'raw', 'r': RESULT, 'vals': {'raw': 1}, 'manual': [], 'mul': 1, 'cond': 'NM', 'grader': 'PSA', 'back': True, 'th': None}
        ctx, pg = await mk(b, 360, 740, 'dark', {'seed': {'111': {'json': json.dumps(entry), 'u': entry['u']}}})
        await login(pg); await pg.wait_for_timeout(300)
        await pg.click('[data-t=storico]'); await pg.wait_for_timeout(300)
        expect('Lugia' in await pg.text_content('#hist'), 'storico sincronizzato da un altro dispositivo')
        await pg.screenshot(path=SHOTS + '05-storico-sync-360-dark.png')
        o = await pg.evaluate(CHECK, 'storico'); expect(o['ok'], f"storico 360 senza overflow {o['over']}")
        await ctx.close()

        # 3. errori: chiave AI non valida, prezzi non trovati, offline, account non abilitato
        ctx, pg = await mk(b, 390, 844, 'dark', {'analyze': 502, 'code': 'ai_key_invalid'})
        await login(pg); await pg.set_input_files('#gF', A + 'front.png'); await pg.wait_for_timeout(500)
        await pg.click('#go'); await pg.wait_for_timeout(1200)
        expect('Chiave AI non valida' in (await pg.text_content('#err') or ''), 'chiave AI non valida -> messaggio chiaro')
        await pg.screenshot(path=SHOTS + '06-errore-chiave-390-dark.png')
        await ctx.set_offline(True); await pg.wait_for_timeout(200)
        await pg.click('#errRetry'); await pg.wait_for_timeout(800)
        txt = await pg.text_content('#err') or ''
        expect('offline' in txt.lower() or 'Riprova' in txt, 'offline -> messaggio')
        await ctx.close()

        ctx, pg = await mk(b, 390, 844, 'light', {'prices': 'missing'})
        await login(pg); await pg.set_input_files('#gF', A + 'front.png'); await pg.wait_for_timeout(500)
        await pg.click('#go'); await pg.wait_for_selector('#out:not([hidden])', timeout=8000); await pg.wait_for_timeout(300)
        expect('Nessun prezzo trovato' in await pg.text_content('#psrc'), 'prezzi non trovati -> inserimento a mano')
        await ctx.close()

        ctx, pg = await mk(b, 390, 844, 'light', {})
        await login(pg, email='altro@x.it')
        expect(await pg.is_visible('#login') and 'non è abilitato' in await pg.text_content('#lgErr'), 'account non di Leo -> bloccato')
        await ctx.close()
        await b.close()
    srv.shutdown()
    fails = [n for ok, n in results if not ok]
    print('\nERRORI CONSOLE/PAGINA:', errors[:10])
    print(f'RISULTATO: {len(results) - len(fails)}/{len(results)} OK', 'FALLITI:', fails)
    sys.exit(1 if fails or errors else 0)

try:
    asyncio.run(main())
finally:
    print("ERR:", errors[:5])
