# Grading Lab

La perizia delle carte Pokémon di Leo. Scatti fronte e retro e ottieni:
- la condizione raw sulla scala Cardmarket;
- il voto PSA e BGS atteso;
- i prezzi;
- se conviene gradare la carta.

Webapp indipendente da Claude, sulla stessa base del Binder Johto:
- **sito** su GitHub Pages, gratuito;
- **accesso e storico** su Firebase, lo stesso progetto del Binder (piano gratuito);
- **server** su Cloudflare Workers, gratuito, che custodisce le chiavi.

Uso gratuito: analisi con Gemini (piano gratuito di Google), prezzi raw da Cardmarket tramite TCGdex (gratis, senza chiave), prezzi PSA/BGS dalle vendite eBay tramite PokemonPriceTracker (piano gratuito, 100 crediti al giorno). Nel piano gratuito Google può usare le richieste per migliorare i suoi prodotti.

Si installa sul telefono con "Aggiungi a schermata Home". L'app si apre anche senza rete, ma l'analisi e i prezzi richiedono la connessione.

## Chi fa cosa
- **Il telefono** scatta e riduce le foto, poi mostra referto, condizione raw, convenienza del grading e storico.
- **Il worker Cloudflare** (`worker/worker.js`):
  - verifica che chi chiama sia l'account di Leo;
  - manda le foto a Gemini (sceglie da solo l'ultimo modello Flash; in alternativa supporta Claude API);
  - cerca la carta su TCGdex (numero e totale del set per distinguere ristampe) e ne prende il prezzo Cardmarket;
  - chiede i prezzi gradati a PokemonPriceTracker, con cache di 24 ore per risparmiare crediti.

  Le chiavi stanno solo qui, mai nel sito.
- **Firebase** gestisce l'accesso e la collezione `grading`, con le perizie salvate e sincronizzate tra i dispositivi.


## Attivazione (una volta sola)

### 1. GitHub Pages
Repository → Settings → Pages → Source: "Deploy from a branch", branch `main`, cartella `/ (root)`.
L'app sarà su `https://leocippe-png.github.io/grading-lab/`.

### 2. Firebase (progetto `binder-johto`)
- **Firestore → Regole**: incolla `firestore.rules` e pubblica. Contiene le regole del Binder più il blocco `grading`.
- **Authentication → Impostazioni → Domini autorizzati**: controlla che ci sia `leocippe-png.github.io`. C'è già, se il Binder funziona da lì.

### 3. Chiave Gemini (gratis)
aistudio.google.com → Get API key → crea la chiave. Non serve la carta.

### 4. Chiave PokemonPriceTracker (gratis)
pokemonpricetracker.com → registrati → API → copia la chiave del piano gratuito.

### 5. Worker Cloudflare
1. Crea un account gratuito su cloudflare.com, poi vai in Workers & Pages → Create → Worker. Chiamalo `grading-lab` e premi Deploy.
2. Apri "Edit code", sostituisci tutto con il contenuto di `worker/worker.js` e premi Deploy.
3. In Settings → Variables and Secrets aggiungi le variabili di testo:
   - `FIREBASE_PROJECT_ID` = `binder-johto`
   - `OWNER_UID` = `SvNboXHbUnNilhE40d3hB6wNIsF3`
   - `ALLOWED_ORIGINS` = `https://leocippe-png.github.io`
4. Aggiungi i segreti, di tipo "Secret":
   - `GEMINI_API_KEY`;
   - `PPT_API_KEY`.
5. Copia l'indirizzo del worker, ad esempio `https://grading-lab.<nome>.workers.dev`. Aprendo `<indirizzo>/health` devi vedere `"ai":"gemini"`, il nome del modello e `"graded":true`.

In alternativa, da computer con la riga di comando: dentro `worker/` lancia `npx wrangler deploy`, poi `npx wrangler secret put GEMINI_API_KEY` e `npx wrangler secret put PPT_API_KEY`.

### 6. Collega il sito al worker
In `config.js` imposta `window.WORKER_URL = "https://grading-lab.<nome>.workers.dev";` e pubblica.

### 7. Sul telefono
Apri `https://leocippe-png.github.io/grading-lab/`, accedi con l'account del Binder, poi Condividi → "Aggiungi a schermata Home".

## File
- `index.html`: l'app, cioè viste, perizia, prezzi, calcoli e storico.
- `adapter.js`: collega l'app a worker e Firebase. L'app chiede le funzioni con `claude.use(...)` come quando viveva dentro Claude, e l'adattatore le serve da qui.
- `config.js`: configurazione di Firebase, UID di Leo e indirizzo del worker. Nessun segreto.
- `sw.js`, `manifest.webmanifest`, `icons/`: installazione come app e apertura senza rete.
- `firestore.rules`: regole del database (Binder + Grading Lab).
- `worker/`: il server su Cloudflare, con il suo test (`node worker/test-worker.mjs`).
- `test/`: test dell'app con Playwright (`python3 test/test_app.py`). Simula Firebase e il worker.

## Fonti dei dati
- **Prezzi raw**: Cardmarket (media a 30 giorni) tramite l'API pubblica di TCGdex.
- **Prezzi gradati**: vendite eBay PSA/BGS tramite PokemonPriceTracker, in dollari convertiti in euro.
- **Standard di grading**: PSA, BGS e la scala condizioni di Cardmarket, già nel prompt della perizia.
