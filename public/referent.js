// GBI Live-Übersetzer – Referentenansicht (Laptop)
(() => {
  const $ = (id) => document.getElementById(id);
  let pin = sessionStorage.getItem('gbi-pin') || '';
  let config = null;
  let ws = null;
  let recognizer = null;
  let tokenTimer = null;
  let targets = new Set();
  let segId = Math.floor(Date.now() / 1000) * 100; // eindeutig auch nach Neustart der Seite
  let counts = {};
  let previewLang = 'en';
  const joinUrl = location.origin + '/';

  // Fachbegriffe, die die Spracherkennung sicher erkennen soll (bei Bedarf ergänzen)
  const PHRASES = [
    'GBI', 'K-I-NG', 'Künstliche Intelligenz', 'KI', 'Large Language Model', 'Claude', 'Azure',
    'Regenüberlaufbecken', 'Regenrückhaltebecken', 'Kanalnetz', 'Generalentwässerungsplan', 'Schmutzfracht',
    'Starkregenrisikomanagement', 'Schwammstadt', 'HOAI', 'VOB', 'Tiefbau', 'Siedlungswasserwirtschaft',
    'Herzogenaurach', 'Montabaur', 'Ansbach',
  ];

  // ---------- Anmeldung ----------
  $('loginBtn').onclick = () => login($('pin').value.trim());
  $('pin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') login($('pin').value.trim());
  });
  $('pinToggle').onclick = () => {
    const show = $('pin').type === 'password';
    $('pin').type = show ? 'text' : 'password';
    $('pinToggle').textContent = show ? 'Verbergen' : 'Anzeigen';
    $('pinToggle').setAttribute('aria-pressed', String(show));
    $('pin').focus();
  };
  if (pin) login(pin);

  async function login(p) {
    pin = p;
    const r = await fetch('/api/presenter/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
    });
    if (r.status === 503) { $('loginMsg').textContent = 'Auf dem Server ist noch keine PIN hinterlegt (Umgebungsvariable PRESENTER_PIN in Azure setzen und speichern).'; return; }
    if (r.status === 401) { $('loginMsg').textContent = 'PIN falsch. Tipp: mit „Anzeigen“ prüfen, was eingegeben wurde.'; sessionStorage.removeItem('gbi-pin'); $('pin').select(); return; }
    if (!r.ok) { $('loginMsg').textContent = 'Azure Speech nicht erreichbar – Einstellungen prüfen.'; return; }
    sessionStorage.setItem('gbi-pin', pin);
    config = await (await fetch('/api/config')).json();
    window.GBI_PIN = pin;
    $('settingsBtn').classList.remove('hidden');
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('talkTitle').textContent = config.title;
    for (const [code, L] of Object.entries(config.languages)) {
      if (code === 'de') continue;
      const o = document.createElement('option');
      o.value = code;
      o.textContent = 'Vorschau: ' + L.name;
      $('previewLang').appendChild(o);
    }
    $('previewLang').onchange = (e) => (previewLang = e.target.value);
    config.baseTargets.forEach((l) => targets.add(l));
    drawQr();
    connect();
  }

  // ---------- QR-Code ----------
  function qrSvg(cell) {
    const qr = qrcode(0, 'M');
    qr.addData(joinUrl);
    qr.make();
    return qr.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
  }
  function drawQr() {
    $('joinUrl').textContent = joinUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!window.qrcode) return setTimeout(drawQr, 300);
    $('qr').innerHTML = qrSvg(4);
  }
  $('qrBigBtn').onclick = () => {
    $('qrFullCode').innerHTML = qrSvg(10);
    $('qrFullUrl').textContent = $('joinUrl').textContent;
    $('qrFull').classList.remove('hidden');
  };
  $('qrFull').onclick = () => $('qrFull').classList.add('hidden');

  // ---------- Verbindung ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => send({ t: 'hello', role: 'presenter', pin });
    ws.onmessage = (e) => handle(JSON.parse(e.data));
    ws.onclose = () => setTimeout(connect, 2000);
  }
  function send(m) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
  }

  function handle(m) {
    if (m.t === 'welcome') {
      $('transcript').textContent = '';
      m.segments.forEach(addSeg);
      setLive(m.live && Boolean(recognizer));
    } else if (m.t === 'stats') {
      counts = m.counts;
      renderStats();
      // Neue Sprachen im Publikum sofort mitübersetzen
      for (const lang of Object.keys(counts)) {
        if (lang !== 'de' && !targets.has(lang)) {
          targets.add(lang);
          if (recognizer) {
            try { recognizer.addTargetLanguage(lang); } catch (e) { console.warn(e); }
          }
        }
      }
    } else if (m.t === 'questions') {
      renderQuestions(m.questions, m.clusters, m.clustering);
    } else if (m.t === 'error') {
      alert(m.error);
      if (m.error === 'PIN falsch') { sessionStorage.removeItem('gbi-pin'); location.reload(); }
    }
  }

  function renderStats() {
    const el = $('stats');
    el.textContent = '';
    const entries = Object.entries(counts);
    if (!entries.length) {
      const s = document.createElement('span');
      s.textContent = 'noch niemand verbunden';
      el.appendChild(s);
      return;
    }
    let total = 0;
    for (const [code, n] of entries.sort((a, b) => b[1] - a[1])) {
      total += n;
      const s = document.createElement('span');
      s.textContent = `${config.languages[code] ? config.languages[code].name : code}: ${n}`;
      el.appendChild(s);
    }
    const s = document.createElement('span');
    s.textContent = `gesamt: ${total}`;
    s.style.fontWeight = '700';
    el.appendChild(s);
  }

  // ---------- Spracherkennung + Übersetzung ----------
  $('micBtn').onclick = () => (recognizer ? stopMic() : startMic());

  async function fetchToken() {
    const r = await fetch('/api/presenter/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
    });
    if (!r.ok) throw new Error('Token');
    return r.json();
  }

  async function startMic() {
    $('micStatus').textContent = 'verbinde …';
    try {
      const { token, region } = await fetchToken();
      const tc = SpeechSDK.SpeechTranslationConfig.fromAuthorizationToken(token, region);
      tc.speechRecognitionLanguage = 'de-DE';
      targets.forEach((l) => tc.addTargetLanguage(l));
      // Ein Satz endet nach kurzer Sprechpause
      tc.setProperty(SpeechSDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, '700');
      const ac = SpeechSDK.AudioConfig.fromDefaultMicrophoneInput();
      recognizer = new SpeechSDK.TranslationRecognizer(tc, ac);
      try {
        const pl = SpeechSDK.PhraseListGrammar.fromRecognizer(recognizer);
        pl.addPhrases(PHRASES);
      } catch (e) { console.warn('Phrase list', e); }

      recognizer.recognizing = (_, e) => {
        const tr = translationsOf(e.result);
        send({ t: 'partial', id: segId, de: e.result.text, tr });
        showPartial(e.result.text, tr);
      };
      recognizer.recognized = (_, e) => {
        if (e.result.reason !== SpeechSDK.ResultReason.TranslatedSpeech || !e.result.text) return;
        const seg = { id: segId, de: e.result.text, tr: translationsOf(e.result) };
        send({ t: 'final', ...seg });
        addSeg(seg);
        segId++;
      };
      recognizer.canceled = (_, e) => {
        console.error('Abbruch', e.errorDetails);
        $('micStatus').textContent = 'Fehler: ' + (e.errorDetails || 'Verbindung getrennt') + ' – starte neu …';
        restart();
      };
      recognizer.sessionStopped = () => { if (recognizer) restart(); };

      recognizer.startContinuousRecognitionAsync(
        () => {
          $('micStatus').textContent = 'Mikrofon aktiv';
          $('micBtn').textContent = '■ Übersetzung stoppen';
          $('micBtn').classList.remove('accent');
          $('micBtn').classList.add('primary');
          setLive(true);
          send({ t: 'live', live: true });
        },
        (err) => { $('micStatus').textContent = 'Start fehlgeschlagen: ' + err; cleanup(); }
      );
      // Token läuft nach 10 Minuten ab: alle 8 Minuten erneuern
      tokenTimer = setInterval(async () => {
        try { recognizer.authorizationToken = (await fetchToken()).token; } catch (e) { console.warn(e); }
      }, 8 * 60 * 1000);
    } catch (e) {
      $('micStatus').textContent = 'Start fehlgeschlagen – Mikrofonfreigabe und Azure prüfen.';
      cleanup();
    }
  }

  let restarting = false;
  function restart() {
    if (restarting) return;
    restarting = true;
    cleanup(false);
    setTimeout(() => { restarting = false; startMic(); }, 1500);
  }
  function stopMic() {
    const r = recognizer;
    cleanup();
    if (r) r.stopContinuousRecognitionAsync(() => r.close(), () => r.close());
    send({ t: 'live', live: false });
  }
  function cleanup(updateUi = true) {
    clearInterval(tokenTimer);
    if (recognizer && !updateUi) { try { recognizer.close(); } catch {} }
    recognizer = null;
    $('micBtn').textContent = '● Übersetzung starten';
    $('micBtn').classList.add('accent');
    $('micBtn').classList.remove('primary');
    if (updateUi) { setLive(false); $('micStatus').textContent = ''; }
  }

  function translationsOf(result) {
    const out = {};
    const map = result.translations;
    if (!map) return out;
    for (const lang of targets) {
      const v = map.get(lang);
      if (v) out[lang] = v;
    }
    return out;
  }

  function setLive(on) {
    $('liveBadge').classList.toggle('on', on);
    $('liveBadge').textContent = on ? 'Live' : 'Pause';
  }

  // ---------- Mitschrift ----------
  function showPartial(de, tr) {
    const box = $('transcript');
    let p = box.querySelector('.partial');
    if (!p) {
      p = document.createElement('div');
      p.className = 'seg partial';
      box.appendChild(p);
    }
    p.textContent = de + (tr[previewLang] ? '  →  ' + tr[previewLang] : '');
    box.scrollTop = box.scrollHeight;
  }
  function addSeg(seg) {
    const box = $('transcript');
    const old = box.querySelector('.partial');
    if (old) old.remove();
    const d = document.createElement('div');
    d.className = 'seg';
    const de = document.createElement('div');
    de.textContent = seg.de;
    d.appendChild(de);
    const t = seg.tr && seg.tr[previewLang];
    if (t) {
      const tr = document.createElement('div');
      tr.className = 'tr';
      tr.textContent = t;
      d.appendChild(tr);
    }
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }

  // ---------- Fragen ----------
  $('clusterBtn').onclick = () => send({ t: 'cluster' });
  function renderQuestions(questions, clusters, clustering) {
    $('qCount').textContent = questions.length ? `(${questions.length})` : '';
    $('clusterBtn').disabled = clustering || !questions.length;
    $('clusterBtn').textContent = clustering ? 'KI bündelt die Fragen …' : 'KI: Fragen bündeln & Antworten vorbereiten';

    const list = $('qList');
    list.textContent = '';
    if (!questions.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Noch keine Fragen.';
      list.appendChild(p);
    }
    const byId = new Map(questions.map((q) => [q.id, q]));
    for (const q of [...questions].reverse()) {
      const d = document.createElement('div');
      d.className = 'q' + (q.answered ? ' answered' : '');
      const main = document.createElement('div');
      main.textContent = `#${q.id}  ${q.de || 'wird übersetzt …'}`;
      d.appendChild(main);
      if (q.lang !== 'de') {
        const o = document.createElement('div');
        o.className = 'orig';
        o.textContent = `${config.languages[q.lang] ? config.languages[q.lang].name : q.lang}: ${q.text}`;
        d.appendChild(o);
      }
      list.appendChild(d);
    }

    const cbox = $('clusters');
    cbox.textContent = '';
    for (const c of clusters) {
      const d = document.createElement('div');
      d.className = 'cluster' + (c.answered ? ' answered' : '');
      const cnt = document.createElement('div');
      cnt.className = 'count';
      cnt.textContent = `${c.questionIds.length} ${c.questionIds.length === 1 ? 'Frage' : 'Fragen'}`;
      const h = document.createElement('h3');
      h.textContent = c.title;
      const s = document.createElement('div');
      s.textContent = c.summary;
      const a = document.createElement('div');
      a.className = 'answer';
      a.textContent = c.answer;
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = 'Einzelfragen';
      det.appendChild(sum);
      c.questionIds.forEach((id) => {
        const q = byId.get(id);
        if (!q) return;
        const li = document.createElement('div');
        li.textContent = `#${id} ${q.de || q.text}`;
        det.appendChild(li);
      });
      const b = document.createElement('button');
      b.textContent = c.answered ? 'Wieder offen' : '✓ Beantwortet';
      b.onclick = () => send({ t: 'answered', clusterId: c.id });
      d.append(cnt, h, s, a, det, b);
      cbox.appendChild(d);
    }
  }

  // ---------- Export / Zurücksetzen ----------
  $('exportBtn').onclick = async () => {
    const r = await fetch('/api/presenter/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
    });
    if (!r.ok) return alert('Export fehlgeschlagen');
    const blob = new Blob([JSON.stringify(await r.json(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `GBI-Live-Export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  $('resetBtn').onclick = () => {
    if (confirm('Mitschrift, Fragen und Cluster löschen?')) send({ t: 'reset' });
  };
})();
