// GBI Live-Übersetzer – Zuhöreransicht (Handy)
(() => {
  const $ = (id) => document.getElementById(id);

  // Oberflächentexte; Sprachen ohne eigenen Eintrag nutzen Englisch
  const UI = {
    de: {
      audioOn: '🎧 Vorlesen an', audioOff: '🎧 Vorlesen', ask: 'Frage stellen', askTitle: 'Ihre Frage',
      askHint: 'Tippen oder diktieren Sie Ihre Frage in Ihrer Sprache. Sie wird übersetzt und im Fragenteil beantwortet. Anonym.',
      dictate: '🎤 Diktieren', stop: '■ Stopp', send: 'Senden', close: 'Schließen', sent: 'Danke! Ihre Frage ist angekommen.',
      mine: 'Ihre Fragen', answered: 'beantwortet', waiting: 'Der Vortrag beginnt gleich. Die Übersetzung erscheint hier automatisch.',
      paused: 'Pause', live: 'Live', rate: 'Bitte einen Moment warten.', micError: 'Mikrofon nicht verfügbar – bitte tippen.',
      privacy: 'Datenschutz: Es werden keine Namen und keine Tonaufnahmen gespeichert. Fragen werden anonym übermittelt, mit Microsoft Azure (Rechenzentrum Europa) übersetzt und nach der Veranstaltung gelöscht.',
      tapAudio: 'Kopfhörer einstecken und „Vorlesen“ antippen, um die Übersetzung zu hören.',
    },
    en: {
      audioOn: '🎧 Audio on', audioOff: '🎧 Listen', ask: 'Ask a question', askTitle: 'Your question',
      askHint: 'Type or dictate your question in your language. It will be translated and answered in the Q&A. Anonymous.',
      dictate: '🎤 Dictate', stop: '■ Stop', send: 'Send', close: 'Close', sent: 'Thank you! Your question has been received.',
      mine: 'Your questions', answered: 'answered', waiting: 'The talk will start shortly. The translation will appear here automatically.',
      paused: 'Paused', live: 'Live', rate: 'Please wait a moment.', micError: 'Microphone not available – please type.',
      privacy: 'Privacy: no names and no audio recordings are stored. Questions are submitted anonymously, translated with Microsoft Azure (European data centre) and deleted after the event.',
      tapAudio: 'Plug in your headphones and tap “Listen” to hear the translation.',
    },
    fr: {
      audioOn: '🎧 Audio activé', audioOff: '🎧 Écouter', ask: 'Poser une question', askTitle: 'Votre question',
      askHint: 'Tapez ou dictez votre question dans votre langue. Elle sera traduite et traitée pendant la séance de questions. Anonyme.',
      dictate: '🎤 Dicter', stop: '■ Arrêter', send: 'Envoyer', close: 'Fermer', sent: 'Merci ! Votre question a bien été reçue.',
      mine: 'Vos questions', answered: 'répondu', waiting: 'La conférence va bientôt commencer. La traduction apparaîtra ici automatiquement.',
      paused: 'Pause', live: 'En direct', rate: 'Veuillez patienter un instant.', micError: 'Micro non disponible – veuillez taper.',
      privacy: 'Confidentialité : aucun nom ni enregistrement audio n’est conservé. Les questions sont anonymes, traduites avec Microsoft Azure (centre de données en Europe) et supprimées après l’événement.',
      tapAudio: 'Branchez vos écouteurs et appuyez sur « Écouter » pour entendre la traduction.',
    },
    es: {
      audioOn: '🎧 Audio activado', audioOff: '🎧 Escuchar', ask: 'Hacer una pregunta', askTitle: 'Su pregunta',
      askHint: 'Escriba o dicte su pregunta en su idioma. Se traducirá y se responderá en el turno de preguntas. Anónimo.',
      dictate: '🎤 Dictar', stop: '■ Parar', send: 'Enviar', close: 'Cerrar', sent: '¡Gracias! Hemos recibido su pregunta.',
      mine: 'Sus preguntas', answered: 'respondida', waiting: 'La charla comenzará en breve. La traducción aparecerá aquí automáticamente.',
      paused: 'Pausa', live: 'En directo', rate: 'Espere un momento, por favor.', micError: 'Micrófono no disponible: escriba, por favor.',
      privacy: 'Privacidad: no se guardan nombres ni grabaciones de audio. Las preguntas son anónimas, se traducen con Microsoft Azure (centro de datos en Europa) y se eliminan después del evento.',
      tapAudio: 'Conecte sus auriculares y toque «Escuchar» para oír la traducción.',
    },
  };

  let config = null;
  let lang = null;
  let t = UI.en;
  let ws = null;
  let cid = localStorage.getItem('gbi-cid') || null;
  let audioOn = false;
  let live = false;
  let reconnectDelay = 1000;
  const audio = new Audio();
  const queue = [];
  let playing = false;
  let fontSize = Number(localStorage.getItem('gbi-font') || 19);

  // ---------- Start ----------
  fetch('/api/config').then((r) => r.json()).then((c) => {
    config = c;
    $('talkTitle').textContent = c.title;
    buildPicker();
    const saved = localStorage.getItem('gbi-lang');
    if (saved && c.languages[saved]) choose(saved);
  });

  function browserLang() {
    const n = (navigator.language || 'en').toLowerCase();
    if (n.startsWith('zh')) return 'zh-Hans';
    return n.slice(0, 2);
  }

  function buildPicker() {
    const grid = $('langGrid');
    const rec = browserLang();
    const order = ['en', 'fr', 'es', 'de', ...Object.keys(config.languages).filter((k) => !['en', 'fr', 'es', 'de'].includes(k))];
    for (const code of order) {
      const b = document.createElement('button');
      b.textContent = config.languages[code].name;
      if (code === rec) b.classList.add('recommended');
      b.onclick = () => choose(code);
      grid.appendChild(b);
      const o = document.createElement('option');
      o.value = code;
      o.textContent = config.languages[code].name;
      $('langSelect').appendChild(o);
    }
    $('privacyText').textContent = (UI[rec] || UI.en).privacy;
  }

  function choose(code) {
    lang = code;
    localStorage.setItem('gbi-lang', code);
    t = UI[code] || UI.en;
    document.documentElement.lang = config.languages[code].locale;
    document.documentElement.dir = config.languages[code].rtl ? 'rtl' : 'ltr';
    $('langSelect').value = code;
    $('picker').classList.add('hidden');
    ['toolbar', 'stream', 'askbar'].forEach((id) => $(id).classList.remove('hidden'));
    applyTexts();
    applyFont();
    if (!ws) connect();
    else send({ t: 'lang', lang });
    keepAwake();
  }

  function applyTexts() {
    $('audioBtn').textContent = audioOn ? t.audioOn : t.audioOff;
    $('askBtn').textContent = t.ask;
    $('askTitle').textContent = t.askTitle;
    $('askHint').textContent = t.askHint;
    $('dictateBtn').textContent = t.dictate;
    $('sendBtn').textContent = t.send;
    $('closeBtn').textContent = t.close;
    $('myqTitle').textContent = t.mine;
    $('questionText').placeholder = t.askTitle + ' …';
    setLive(live);
  }

  function applyFont() {
    document.documentElement.style.setProperty('--text-size', fontSize + 'px');
    localStorage.setItem('gbi-font', fontSize);
  }
  $('biggerBtn').onclick = () => { fontSize = Math.min(32, fontSize + 2); applyFont(); };
  $('smallerBtn').onclick = () => { fontSize = Math.max(14, fontSize - 2); applyFont(); };
  $('langSelect').onchange = (e) => {
    queue.length = 0;
    choose(e.target.value);
  };

  // ---------- Verbindung ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      reconnectDelay = 1000;
      send({ t: 'hello', role: 'listener', lang, cid });
      send({ t: 'audio', on: audioOn });
    };
    ws.onmessage = (e) => handle(JSON.parse(e.data));
    ws.onclose = () => {
      setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(10000, reconnectDelay * 2);
      setLive(false);
    };
  }
  function send(m) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
  }

  function handle(m) {
    if (m.t === 'state') {
      if (m.cid) { cid = m.cid; localStorage.setItem('gbi-cid', cid); }
      renderAll(m.segments, m.partial);
      setLive(m.live);
      if (m.myQuestions) renderMine(m.myQuestions);
    } else if (m.t === 'live') {
      setLive(m.live);
    } else if (m.t === 'partial') {
      showPartial(m.id, m.text);
    } else if (m.t === 'final') {
      addFinal(m.id, m.text);
      if (audioOn && m.text) enqueue(m.id);
    } else if (m.t === 'qack') {
      toast(t.sent);
      renderMine(m.myQuestions);
    } else if (m.t === 'qerror') {
      toast(t.rate);
    } else if (m.t === 'myQuestions') {
      renderMine(m.myQuestions);
    }
  }

  function setLive(on) {
    live = on;
    const b = $('liveBadge');
    b.classList.toggle('hidden', !lang);
    b.classList.toggle('on', on);
    b.textContent = on ? t.live : t.paused;
  }

  // ---------- Text ----------
  const stream = $('stream');
  function nearBottom() {
    return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 120;
  }
  function scrollDown(force) {
    if (force || nearBottom()) stream.scrollTop = stream.scrollHeight;
  }
  function renderAll(segments, partial) {
    stream.textContent = '';
    if (!segments.length && !partial) {
      const w = document.createElement('div');
      w.className = 'waiting';
      w.textContent = t.waiting + (audioOn ? '' : ' ' + t.tapAudio);
      stream.appendChild(w);
    }
    segments.forEach((s) => addFinal(s.id, s.text, true));
    if (partial) showPartial(partial.id, partial.text);
    scrollDown(true);
  }
  function clearWaiting() {
    const w = stream.querySelector('.waiting');
    if (w) w.remove();
  }
  function showPartial(id, text) {
    clearWaiting();
    const stick = nearBottom();
    let p = stream.querySelector('p.partial');
    if (!p) {
      p = document.createElement('p');
      p.className = 'partial';
      stream.appendChild(p);
    }
    p.dataset.id = id;
    p.textContent = text;
    if (stick) scrollDown(true);
  }
  function addFinal(id, text, quiet) {
    if (!text) return;
    clearWaiting();
    const stick = nearBottom();
    const old = stream.querySelector('p.partial');
    if (old) old.remove();
    const p = document.createElement('p');
    p.dataset.id = id;
    p.textContent = text;
    stream.appendChild(p);
    if (!quiet && stick) scrollDown(true);
  }

  // ---------- Audio ----------
  $('audioBtn').onclick = () => {
    audioOn = !audioOn;
    $('audioBtn').setAttribute('aria-pressed', String(audioOn));
    $('audioBtn').textContent = audioOn ? t.audioOn : t.audioOff;
    send({ t: 'audio', on: audioOn });
    if (audioOn) {
      // iOS: Wiedergabe muss durch Antippen freigeschaltet werden
      audio.src = '/silence.mp3';
      audio.play().catch(() => {});
    } else {
      queue.length = 0;
      audio.pause();
      playing = false;
      markPlaying(null);
    }
  };
  function enqueue(id) {
    queue.push(id);
    // Wer zu weit hinterherhängt, springt auf die neuesten Abschnitte
    while (queue.length > 3) queue.shift();
    if (!playing) playNext();
  }
  function playNext() {
    const id = queue.shift();
    if (id === undefined || !audioOn) {
      playing = false;
      markPlaying(null);
      return;
    }
    playing = true;
    audio.src = `/api/tts/${id}/${encodeURIComponent(lang)}`;
    markPlaying(id);
    audio.play().catch(() => playNext());
  }
  audio.onended = playNext;
  audio.onerror = () => { if (playing) playNext(); };
  function markPlaying(id) {
    stream.querySelectorAll('p.playing').forEach((p) => p.classList.remove('playing'));
    if (id !== null) {
      const p = stream.querySelector(`p[data-id="${id}"]:not(.partial)`);
      if (p) p.classList.add('playing');
    }
  }

  // ---------- Fragen ----------
  $('askBtn').onclick = () => $('sheet').classList.remove('hidden');
  $('closeBtn').onclick = () => { stopDictation(); $('sheet').classList.add('hidden'); };
  $('sendBtn').onclick = () => {
    const text = $('questionText').value.trim();
    if (!text) return;
    stopDictation();
    send({ t: 'question', text });
    $('questionText').value = '';
    $('sheet').classList.add('hidden');
  };
  function renderMine(list) {
    const ul = $('myqList');
    ul.textContent = '';
    $('myqBox').classList.toggle('hidden', !list || !list.length);
    (list || []).forEach((q) => {
      const li = document.createElement('li');
      li.textContent = q.text;
      if (q.answered) {
        const s = document.createElement('span');
        s.className = 'done';
        s.textContent = '✓ ' + t.answered;
        li.appendChild(s);
      }
      ul.appendChild(li);
    });
  }

  let recognizer = null;
  let dictStart = 0;
  $('dictateBtn').onclick = () => (recognizer ? stopDictation() : startDictation());
  async function startDictation() {
    if (!window.SpeechSDK) return toast(t.micError);
    try {
      const r = await fetch('/api/listener/token');
      if (!r.ok) throw new Error('token');
      const { token, region } = await r.json();
      const sc = SpeechSDK.SpeechConfig.fromAuthorizationToken(token, region);
      sc.speechRecognitionLanguage = config.languages[lang].locale;
      const ac = SpeechSDK.AudioConfig.fromDefaultMicrophoneInput();
      recognizer = new SpeechSDK.SpeechRecognizer(sc, ac);
      const box = $('questionText');
      let base = box.value ? box.value.trim() + ' ' : '';
      recognizer.recognizing = (_, e) => { box.value = base + e.result.text; };
      recognizer.recognized = (_, e) => {
        if (e.result.reason === SpeechSDK.ResultReason.RecognizedSpeech && e.result.text) {
          base = base + e.result.text + ' ';
          box.value = base;
        }
      };
      recognizer.canceled = () => stopDictation();
      dictStart = Date.now();
      recognizer.startContinuousRecognitionAsync(
        () => { $('dictateBtn').textContent = t.stop; },
        () => { toast(t.micError); stopDictation(); }
      );
    } catch {
      toast(t.micError);
      stopDictation();
    }
  }
  function stopDictation() {
    if (recognizer) {
      const r = recognizer;
      recognizer = null;
      if (dictStart) send({ t: 'dictation', seconds: (Date.now() - dictStart) / 1000 });
      dictStart = 0;
      r.stopContinuousRecognitionAsync(() => r.close(), () => r.close());
    }
    $('dictateBtn').textContent = t.dictate;
  }

  // ---------- Hilfen ----------
  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
  }
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator) await navigator.wakeLock.request('screen');
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && lang) keepAwake(); });
})();
