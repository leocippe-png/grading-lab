# Dati di prova per i test: risposta dell'analisi e controllo di layout a misura telefono.
RESULT = {
    "raw": {"cond": "EX", "why": "Whitening visibile sul bordo sinistro del retro e un graffio sottile sull'holo.",
            "us": "Lightly Played",
            "declare": ["Whitening leggero sul bordo sinistro del retro",
                        "Graffio sottile sull'area holo, visibile in controluce",
                        "Angolo in basso a destra leggermente morbido"],
            "photos": ["Bordo sinistro del retro in luce radente", "Superficie holo inclinata contro luce",
                       "Angolo in basso a destra in macro"],
            "advice": "Vendila raw come EX oppure gradala solo se punti a un PSA 8 sicuro."},
    "name": "Umbreon VMAX", "set": "Evolving Skies", "number": "215/203", "language": "Inglese",
    "rarity": "Secret Rare (Alternate Art)", "edition": "Unlimited",
    "centering": {"front": "55/45 L/R, 52/48 T/B", "back": "60/40 L/R, 55/45 T/B"},
    "sub": {"centering": 8.5, "corners": 8, "edges": 7.5, "surface": 8},
    "psa": {"10": 2, "9": 13, "8": 40, "7": 30, "<=6": 15},
    "bgs": {"10 Black": 0, "10": 1, "9.5": 6, "9": 28, "<=8.5": 65},
    "notes": ["Bordi del retro con whitening leggero su due lati", "Graffio holo sottile in alto a destra",
              "Centratura fronte buona, retro leggermente spostata"],
    "authenticity": "Nessun segno di falso: font, texture e stampa coerenti",
    "confidence": "media", "pc_query": "Umbreon VMAX 215 Evolving Skies"}


CHECK = r"""(name) => {
  const se = document.scrollingElement, o = {name, sw: se.scrollWidth, iw: innerWidth};
  const vis = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const cta = document.getElementById('cta'), tabs = document.querySelector('.tabs');
  o.ctaVis = vis(cta) && getComputedStyle(cta).position === 'fixed';
  if (o.ctaVis && vis(tabs)) { o.ctaOverlap = document.getElementById('go').getBoundingClientRect().bottom > tabs.getBoundingClientRect().top + 0.5; }
  const scope = [...document.querySelectorAll('.view.on, .top, .cta, .tabs, .toast, dialog[open]')].filter(vis);
  const over = [], clip = [], small = [];
  scope.forEach(root => root.querySelectorAll('*').forEach(el => {
    if (!vis(el) || el.closest('.vh')) return; const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 0.5 || r.left < -0.5) over.push(el.tagName + '#' + el.id + ' ' + Math.round(r.left) + '-' + Math.round(r.right));
    const s = getComputedStyle(el);
    if (['BUTTON','A','B','SMALL','LABEL','SPAN','P','TD','TH'].includes(el.tagName) && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== 'ellipsis' && s.overflow !== 'visible')
      clip.push((el.id || el.className || el.tagName) + ': ' + el.textContent.trim().slice(0, 30));
    if ((el.matches('button, a[href], input:not([type=hidden]), select, textarea, summary, label.pb')) && !el.closest('.drop') ) {
      if (r.height < 43.5 || r.width < 43.5) small.push((el.id || el.textContent.trim().slice(0, 20) || el.tagName) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }));
  // text cut by fixed bars is fine (scroll); check overlap of visible text boxes with header? skip
  o.over = over.slice(0, 6); o.clip = clip.slice(0, 6); o.small = small.slice(0, 8);
  o.ok = o.sw <= o.iw && !o.ctaOverlap && over.length === 0;
  return o;
}"""
