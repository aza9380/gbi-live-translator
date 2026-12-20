// GBI Live-Übersetzer – Einstellungen & Kostenübersicht
(() => {
  const $ = (id) => document.getElementById(id);
  // Listenpreise Dez. 2026, in € umgerechnet (ohne MwSt.). Anpassbar, wird lokal gespeichert.
  const DEFAULTS = {
    webApp: 12.0,      // € pro Monat, App Service B1 Linux
    speech: 2.3,       // € pro Audiostunde Sprachübersetzung (Referent)
    dictation: 0.95,   // € pro Audiostunde Spracherkennung (Diktat der Fragen)
    tts: 14.0,         // € pro 1 Mio. Zeichen Neural-Sprachausgabe
    extra: 9.2,        // € pro 1 Mio. Zeichen Textübersetzung ab der 3. Zielsprache
    aoaiIn: 0.76,      // € pro 1 Mio. Eingabe-Token gpt-5.4-mini (EU-Datenzone)
    aoaiOut: 4.55,     // € pro 1 Mio. Ausgabe-Token
  };
  let prices = { ...DEFAULTS };
  try { Object.assign(prices, JSON.parse(localStorage.getItem('gbi-prices') || '{}')); } catch {}
  let data = null;

  const eur = (v) => v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 3 : 2 });
  const num = (v, d = 0) => v.toLocaleString('de-DE', { maximumFractionDigits: d });

  async function load(reset) {
    const r = await fetch('/api/presenter/usage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: window.GBI_PIN, reset: Boolean(reset) }),
    });
    if (!r.ok) return;
    data = await r.json();
    const sel = $('monthSel');
    const keep = sel.value;
    sel.textContent = '';
    const months = Object.keys(data.months);
    if (!months.includes(data.current)) months.push(data.current);
    months.sort().reverse().forEach((k) => {
      const o = document.createElement('option');
      o.value = k;
      const [y, m] = k.split('-');
      o.textContent = new Date(+y, +m - 1, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
      sel.appendChild(o);
    });
    sel.value = months.includes(keep) ? keep : data.current;
    const ul = $('resList');
    ul.textContent = '';
    Object.values(data.resources).forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
    render();
  }

  function rows(u) {
    return [
      { key: 'webApp', name: 'Web-App (App Service B1)', use: 'Grundgebühr', unit: '€/Monat', cost: prices.webApp },
      { key: 'speech', name: 'Sprachübersetzung Vortrag', use: `${num(u.speechSeconds / 60, 1)} Min.`, unit: '€/Std.', cost: (u.speechSeconds / 3600) * prices.speech },
      { key: 'extra', name: 'Übersetzung ab 3. Sprache', use: `${num(u.extraTranslationChars)} Zeichen`, unit: '€/1 Mio. Z.', cost: (u.extraTranslationChars / 1e6) * prices.extra },
      { key: 'tts', name: 'Sprachausgabe (Vorlesen)', use: `${num(u.ttsChars)} Zeichen`, unit: '€/1 Mio. Z.', cost: (u.ttsChars / 1e6) * prices.tts },
      { key: 'dictation', name: 'Diktat der Fragen', use: `${num(u.dictationSeconds / 60, 1)} Min.`, unit: '€/Std.', cost: (u.dictationSeconds / 3600) * prices.dictation },
      { key: 'aoaiIn', name: 'KI: Eingabe-Token', use: `${num(u.aoaiIn)} Token`, unit: '€/1 Mio.', cost: (u.aoaiIn / 1e6) * prices.aoaiIn },
      { key: 'aoaiOut', name: 'KI: Ausgabe-Token', use: `${num(u.aoaiOut)} Token`, unit: '€/1 Mio.', cost: (u.aoaiOut / 1e6) * prices.aoaiOut },
    ];
  }

  function render() {
    if (!data) return;
    const u = { speechSeconds: 0, dictationSeconds: 0, ttsChars: 0, extraTranslationChars: 0, aoaiIn: 0, aoaiOut: 0, questions: 0, clusterRuns: 0, ...(data.months[$('monthSel').value] || {}) };
    const body = $('costRows');
    body.textContent = '';
    let sum = 0;
    for (const r of rows(u)) {
      sum += r.cost;
      const tr = document.createElement('tr');
      const td1 = document.createElement('td'); td1.textContent = r.name;
      const td2 = document.createElement('td'); td2.textContent = r.use;
      const td3 = document.createElement('td'); td3.className = 'num';
      const inp = document.createElement('input');
      inp.type = 'number'; inp.step = '0.01'; inp.min = '0'; inp.value = prices[r.key];
      inp.setAttribute('aria-label', `Preis ${r.name}`);
      inp.onchange = () => { prices[r.key] = Math.max(0, parseFloat(inp.value) || 0); save(); render(); };
      const unit = document.createElement('span'); unit.className = 'unit'; unit.textContent = ' ' + r.unit;
      td3.append(inp, unit);
      const td4 = document.createElement('td'); td4.className = 'num'; td4.textContent = eur(r.cost);
      tr.append(td1, td2, td3, td4);
      body.appendChild(tr);
    }
    $('costSum').textContent = eur(sum);
    calc();
  }

  // Hochrechnung: ca. 130 Wörter/Min. ≈ 800 Zeichen/Min. je Sprache, Sprachausgabe für alle gewählten Sprachen
  function calc() {
    const min = Math.max(0, +$('cMin').value || 0);
    const langs = Math.max(1, +$('cLang').value || 1);
    const q = Math.max(0, +$('cQ').value || 0);
    const chars = min * 800;
    const speech = (min / 60) * prices.speech;
    const extra = (chars * Math.max(0, langs - 2) / 1e6) * prices.extra;
    const tts = (chars * langs / 1e6) * prices.tts;
    const dict = (q * 20 / 3600) * prices.dictation;
    const ai = ((q * 60 + 3000 * 3) / 1e6) * prices.aoaiIn + ((q * 40 + 4000 * 3) / 1e6) * prices.aoaiOut;
    const total = speech + extra + tts + dict + ai;
    $('cRes').textContent = eur(total);
    $('cNote').textContent = `Ohne Grundgebühr der Web-App. Davon Übersetzung ${eur(speech + extra)}, Vorlesen ${eur(tts)}, Diktat und KI ${eur(dict + ai)}. Annahmen: ca. 800 Zeichen je Minute, alle Sprachen werden vorgelesen, 20 s Diktat je Frage, dreimal Clustern.`;
  }

  function save() { try { localStorage.setItem('gbi-prices', JSON.stringify(prices)); } catch {} }

  $('settingsBtn').onclick = () => { $('settings').classList.remove('hidden'); load(); };
  $('settingsClose').onclick = () => $('settings').classList.add('hidden');
  $('settings').onclick = (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); };
  $('monthSel').onchange = render;
  ['cMin', 'cLang', 'cQ'].forEach((id) => ($(id).oninput = calc));
  $('pricesReset').onclick = () => { prices = { ...DEFAULTS }; save(); render(); };
  $('usageReset').onclick = () => { if (confirm('Alle Verbrauchszähler auf 0 setzen?')) load(true); };
})();
