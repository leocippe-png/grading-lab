// Grading Lab · configurazione
// Firebase: lo stesso progetto del Binder Johto (stesso accesso di Leo). Questi valori non sono segreti:
// i dati sono protetti dalle regole di Firestore, le chiavi vere stanno solo nel worker Cloudflare.
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyBhV8JRB-gOJFO-XgA5J65aLsmE11kEq-Y",
  authDomain: "binder-johto.firebaseapp.com",
  projectId: "binder-johto",
  storageBucket: "binder-johto.firebasestorage.app",
  messagingSenderId: "445125974651",
  appId: "1:445125974651:web:2b6a56a8eb8359a7e820de"
};
// UID dell'account di Leo: l'unico che può usare l'app.
window.OWNER_UID = "SvNboXHbUnNilhE40d3hB6wNIsF3";
// Indirizzo del worker Cloudflare (vedi README.md, passo 5), es. "https://grading-lab.tuonome.workers.dev"
window.WORKER_URL = "https://grading-lab.leocippe.workers.dev";
