// GBI Live-Übersetzer – Server
// Express liefert die Seiten aus, ein WebSocket verteilt die Übersetzung live,
// Azure Speech erzeugt Tokens und Sprachausgabe, Azure OpenAI übersetzt und clustert Fragen.

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const cfg = {
  port: process.env.PORT || 8080,
  speechKey: process.env.SPEECH_KEY || '',
  speechRegion: process.env.SPEECH_REGION || 'germanywestcentral',
  aoaiEndpoint: (process.env.AOAI_ENDPOINT || '').replace(/\/+$/, ''),
  aoaiKey: process.env.AOAI_KEY || '',
  aoaiDeployment: process.env.AOAI_DEPLOYMENT || '',
  aoaiApiVersion: process.env.AOAI_API_VERSION || '2024-10-21',
  presenterPin: (process.env.PRESENTER_PIN || '').trim(),
  talkTitle: process.env.TALK_TITLE || 'KI im Ingenieurwesen',
};

// Sprachen: Code für die Übersetzung, Locale für Diktat, Stimme für die Sprachausgabe
const LANGUAGES = {
  de: { name: 'Deutsch', locale: 'de-DE', voice: 'de-DE-ConradNeural' },
  en: { name: 'English', locale: 'en-US', voice: 'en-GB-RyanNeural' },
  fr: { name: 'Français', locale: 'fr-FR', voice: 'fr-FR-HenriNeural' },
  es: { name: 'Español', locale: 'es-ES', voice: 'es-ES-AlvaroNeural' },
  it: { name: 'Italiano', locale: 'it-IT', voice: 'it-IT-DiegoNeural' },
  pt: { name: 'Português', locale: 'pt-PT', voice: 'pt-PT-DuarteNeural' },
  pl: { name: 'Polski', locale: 'pl-PL', voice: 'pl-PL-MarekNeural' },
  tr: { name: 'Türkçe', locale: 'tr-TR', voice: 'tr-TR-AhmetNeural' },
  uk: { name: 'Українська', locale: 'uk-UA', voice: 'uk-UA-OstapNeural' },
  ru: { name: 'Русский', locale: 'ru-RU', voice: 'ru-RU-DmitryNeural' },
  ar: { name: 'العربية', locale: 'ar-SA', voice: 'ar-SA-HamedNeural', rtl: true },
  'zh-Hans': { name: '中文', locale: 'zh-CN', voice: 'zh-CN-YunxiNeural' },
};
const BASE_TARGETS = ['en', 'fr', 'es'];

// ---------- Zustand (nur im Arbeitsspeicher, nichts wird dauerhaft gespeichert) ----------
const state = {
  live: false,
  segments: [],          // {id, de, tr:{lang:text}, ts}
  partial: null,         // {id, de, tr}
  questions: [],         // {id, lang, text, de, ts, answered}
  clusters: [],          // {id, title, summary, answer, questionIds, answered}
  clustering: false,
};
const MAX_SEGMENTS = 400;
const ttsCache = new Map(); // `${segId}|${lang}` -> Promise<Buffer|null>

// ---------- Verbrauchszähler für die Kostenübersicht ----------
// Wird je Monat gezählt und auf App Service dauerhaft unter /home/data gespeichert.
const USAGE_DIR = process.env.USAGE_DIR || (fs.existsSync('/home/site') ? '/home/data' : path.join(__dirname, 'data'));
const USAGE_FILE = path.join(USAGE_DIR, 'usage.json');
const EMPTY = () => ({ speechSeconds: 0, dictationSeconds: 0, ttsChars: 0, extraTranslationChars: 0, aoaiIn: 0, aoaiOut: 0, questions: 0, clusterRuns: 0 });
let usage = { since: new Date().toISOString(), months: {} };
try { usage = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); } catch {}
let usageDirty = false;
function monthKey() { return new Date().toISOString().slice(0, 7); }
function addUsage(field, amount) {
  if (!amount) return;
  const k = monthKey();
  usage.months[k] = usage.months[k] || EMPTY();
  usage.months[k][field] = (usage.months[k][field] || 0) + amount;
  usageDirty = true;
}
setInterval(() => {
  if (!usageDirty) return;
  usageDirty = false;
  fs.mkdir(USAGE_DIR, { recursive: true }, () => fs.writeFile(USAGE_FILE, JSON.stringify(usage), () => {}));
}, 20000);
let liveSince = null; // Mikrofon des Referenten aktiv seit
function flushLive() {
  if (liveSince) { addUsage('speechSeconds', (Date.now() - liveSince) / 1000); liveSince = Date.now(); }
}
setInterval(flushLive, 60000);

const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

function pinOk(pin) {
  if (!cfg.presenterPin) return false;
  const a = Buffer.from(String(pin || '').trim());
  const b = Buffer.from(cfg.presenterPin);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Einfache Begrenzung pro IP ----------
const hits = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

// ---------- API ----------
app.get('/api/config', (req, res) => {
  res.json({ languages: LANGUAGES, baseTargets: BASE_TARGETS, title: cfg.talkTitle });
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    speech: Boolean(cfg.speechKey),
    openai: Boolean(cfg.aoaiEndpoint && cfg.aoaiKey && cfg.aoaiDeployment),
    pin: Boolean(cfg.presenterPin),
  });
});

async function issueSpeechToken() {
  const r = await fetch(`https://${cfg.speechRegion}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': cfg.speechKey, 'Content-Length': '0' },
  });
  if (!r.ok) throw new Error(`Token: HTTP ${r.status}`);
  return r.text();
}

// Token für die Referentenansicht (PIN nötig)
app.post('/api/presenter/token', async (req, res) => {
  if (!cfg.presenterPin) return res.status(503).json({ error: 'nopin' });
  if (!pinOk(req.body && req.body.pin)) return res.status(401).json({ error: 'PIN falsch' });
  try {
    res.json({ token: await issueSpeechToken(), region: cfg.speechRegion });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'Azure Speech nicht erreichbar' });
  }
});

// Token für das Diktieren von Fragen (begrenzt pro Gerät)
app.get('/api/listener/token', async (req, res) => {
  if (rateLimited('tok:' + clientIp(req), 12, 60 * 60 * 1000)) return res.status(429).json({ error: 'Zu viele Anfragen' });
  try {
    res.json({ token: await issueSpeechToken(), region: cfg.speechRegion });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'Azure Speech nicht erreichbar' });
  }
});

// Sprachausgabe eines Abschnitts (einmal erzeugt, dann für alle aus dem Zwischenspeicher)
function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}
function synthesize(segId, lang) {
  const key = `${segId}|${lang}`;
  if (ttsCache.has(key)) return ttsCache.get(key);
  const seg = state.segments.find((s) => s.id === segId);
  const L = LANGUAGES[lang];
  const text = seg && (lang === 'de' ? seg.de : seg.tr[lang]);
  if (!seg || !L || !text || !cfg.speechKey) return Promise.resolve(null);
  const ssml = `<speak version="1.0" xml:lang="${L.locale}"><voice name="${L.voice}">${escapeXml(text)}</voice></speak>`;
  const p = fetch(`https://${cfg.speechRegion}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': cfg.speechKey,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'gbi-live-translator',
    },
    body: ssml,
  })
    .then(async (r) => {
      if (!r.ok) throw new Error(`TTS HTTP ${r.status}`);
      addUsage('ttsChars', text.length);
      return Buffer.from(await r.arrayBuffer());
    })
    .catch((e) => {
      console.error('TTS', lang, e.message);
      ttsCache.delete(key);
      return null;
    });
  ttsCache.set(key, p);
  if (ttsCache.size > 2000) ttsCache.delete(ttsCache.keys().next().value);
  return p;
}

app.get('/api/tts/:seg/:lang', async (req, res) => {
  const buf = await synthesize(Number(req.params.seg), req.params.lang);
  if (!buf) return res.status(404).end();
  res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=3600' });
  res.send(buf);
});

// Export für die Nachbereitung (PIN nötig)
app.post('/api/presenter/export', (req, res) => {
  if (!pinOk(req.body && req.body.pin)) return res.status(401).json({ error: 'PIN falsch' });
  res.json({
    exportedAt: new Date().toISOString(),
    transcript: state.segments.map((s) => ({ time: new Date(s.ts).toISOString(), de: s.de })),
    questions: state.questions,
    clusters: state.clusters,
  });
});

// Verbrauch für die Kostenübersicht (PIN nötig)
app.post('/api/presenter/usage', (req, res) => {
  if (!pinOk(req.body && req.body.pin)) return res.status(401).json({ error: 'PIN falsch' });
  flushLive();
  if (req.body.reset === true) { usage = { since: new Date().toISOString(), months: {} }; usageDirty = true; }
  res.json({ ...usage, current: monthKey(), live: Boolean(liveSince), resources: {
    webApp: 'gbi-live (App Service B1, Linux, Sweden Central)',
    speech: `gbi-live-speech (S0, ${cfg.speechRegion})`,
    openai: `gbi-live-openai, Modell ${cfg.aoaiDeployment || '–'} (Data Zone EU)`,
  } });
});

// ---------- Azure OpenAI ----------
async function chat(messages, { json = false, maxTokens = 1500 } = {}) {
  if (!cfg.aoaiEndpoint || !cfg.aoaiKey || !cfg.aoaiDeployment) throw new Error('Azure OpenAI nicht konfiguriert');
  const url = `${cfg.aoaiEndpoint}/openai/deployments/${encodeURIComponent(cfg.aoaiDeployment)}/chat/completions?api-version=${cfg.aoaiApiVersion}`;
  // GPT-5-Modelle: max_completion_tokens statt max_tokens, keine eigene temperature
  const body = { messages, max_completion_tokens: maxTokens + 2000, reasoning_effort: 'low' };
  if (json) body.response_format = { type: 'json_object' };
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'api-key': cfg.aoaiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Azure OpenAI HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  if (data.usage) {
    addUsage('aoaiIn', data.usage.prompt_tokens || 0);
    addUsage('aoaiOut', data.usage.completion_tokens || 0);
  }
  return data.choices[0].message.content;
}

async function translateToGerman(text, lang) {
  if (lang === 'de') return text;
  return (
    await chat(
      [
        { role: 'system', content: 'Übersetze die Frage eines Studierenden ins Deutsche. Gib nur die Übersetzung aus, ohne Anführungszeichen oder Kommentar.' },
        { role: 'user', content: text },
      ],
      { maxTokens: 400 }
    )
  ).trim();
}

async function clusterQuestions() {
  const qs = state.questions.filter((q) => q.de);
  if (!qs.length) return [];
  const transcript = state.segments.map((s) => s.de).join(' ').slice(-8000);
  const prompt = `Vortrag: "${cfg.talkTitle}" (Referent: Andreas Zacherl, Geschäftsführer der GBI Kommunale Infrastruktur, Ingenieurbüro für Tiefbau und Wasserwirtschaft).

Auszug aus dem bisherigen Vortrag (automatisch transkribiert):
"""${transcript}"""

Fragen der Studierenden (bereits ins Deutsche übersetzt):
${qs.map((q) => `[${q.id}] ${q.de}`).join('\n')}

Aufgabe: Fasse inhaltlich ähnliche Fragen zu Themenblöcken zusammen (meist 3 bis 7 Blöcke, Einzelfragen dürfen einen eigenen Block bilden). Ordne die Blöcke so, dass die am häufigsten gestellten oder wichtigsten zuerst kommen. Schreibe für jeden Block einen kurzen Antwortvorschlag für den Referenten auf Deutsch (3 bis 5 Sätze, sachlich, in Ich-Form, als Stichwortgeber für die mündliche Antwort; erfinde keine Zahlen oder Fakten über die GBI).

Antworte nur mit JSON in diesem Format:
{"clusters":[{"title":"kurzer Titel","summary":"die gebündelte Frage in einem Satz","questionIds":[1,2],"answer":"Antwortvorschlag"}]}`;
  const out = JSON.parse(await chat([{ role: 'user', content: prompt }], { json: true, maxTokens: 2500 }));
  const valid = new Set(qs.map((q) => q.id));
  return (out.clusters || []).map((c, i) => ({
    id: i + 1,
    title: String(c.title || '').slice(0, 120),
    summary: String(c.summary || '').slice(0, 400),
    answer: String(c.answer || '').slice(0, 2000),
    questionIds: (c.questionIds || []).map(Number).filter((id) => valid.has(id)),
    answered: false,
  }));
}

// ---------- WebSocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
let qSeq = 0;

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function listeners() {
  return [...wss.clients].filter((c) => c.role === 'listener');
}
function presenters() {
  return [...wss.clients].filter((c) => c.role === 'presenter');
}
function textFor(item, lang) {
  return lang === 'de' ? item.de : item.tr[lang] || '';
}
function langCounts() {
  const counts = {};
  for (const c of listeners()) counts[c.lang] = (counts[c.lang] || 0) + 1;
  return counts;
}
function pushStats() {
  const msg = { t: 'stats', counts: langCounts(), live: state.live };
  presenters().forEach((p) => send(p, msg));
}
function pushQuestions() {
  const msg = { t: 'questions', questions: state.questions, clusters: state.clusters, clustering: state.clustering };
  presenters().forEach((p) => send(p, msg));
}
function listenerState(lang) {
  return {
    t: 'state',
    live: state.live,
    segments: state.segments.slice(-60).map((s) => ({ id: s.id, text: textFor(s, lang) })),
    partial: state.partial ? { id: state.partial.id, text: textFor(state.partial, lang) } : null,
  };
}
function myQuestions(ws) {
  return state.questions
    .filter((q) => q.owner === ws.cid)
    .map((q) => ({ id: q.id, text: q.text, answered: q.answered }));
}

wss.on('connection', (ws, req) => {
  ws.cid = crypto.randomUUID();
  ws.ip = clientIp(req);
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', async (raw) => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }

    // --- Anmeldung ---
    if (m.t === 'hello') {
      if (m.role === 'presenter') {
        if (!pinOk(m.pin)) return send(ws, { t: 'error', error: 'PIN falsch' });
        ws.role = 'presenter';
        send(ws, { t: 'welcome', segments: state.segments.slice(-60), live: state.live });
        pushStats();
        pushQuestions();
        return;
      }
      ws.role = 'listener';
      ws.lang = LANGUAGES[m.lang] ? m.lang : 'en';
      if (m.cid && /^[0-9a-f-]{36}$/.test(m.cid)) ws.cid = m.cid; // gleiche Fragen nach Neuverbindung
      send(ws, { ...listenerState(ws.lang), cid: ws.cid, myQuestions: myQuestions(ws) });
      pushStats();
      return;
    }

    // --- Zuhörer ---
    if (ws.role === 'listener') {
      if (m.t === 'lang' && LANGUAGES[m.lang]) {
        ws.lang = m.lang;
        send(ws, listenerState(ws.lang));
        pushStats();
      } else if (m.t === 'dictation') {
        addUsage('dictationSeconds', Math.min(180, Math.max(0, Number(m.seconds) || 0)));
      } else if (m.t === 'question') {
        const text = String(m.text || '').trim().slice(0, 600);
        if (!text) return;
        if (rateLimited('q:' + ws.cid, 3, 60 * 1000)) return send(ws, { t: 'qerror', reason: 'rate' });
        const q = { id: ++qSeq, lang: ws.lang, text, de: null, ts: Date.now(), answered: false, owner: ws.cid };
        state.questions.push(q);
        addUsage('questions', 1);
        send(ws, { t: 'qack', id: q.id, myQuestions: myQuestions(ws) });
        pushQuestions();
        try {
          q.de = await translateToGerman(text, q.lang);
        } catch (e) {
          console.error('Übersetzung Frage', e.message);
          q.de = q.lang === 'de' ? text : `(${q.lang}) ${text}`;
        }
        pushQuestions();
      }
      return;
    }

    // --- Referent ---
    if (ws.role !== 'presenter') return;
    if (m.t === 'live') {
      state.live = Boolean(m.live);
      if (state.live && !liveSince) liveSince = Date.now();
      if (!state.live && liveSince) { flushLive(); liveSince = null; }
      if (!state.live) state.partial = null;
      listeners().forEach((l) => send(l, { t: 'live', live: state.live }));
      pushStats();
    } else if (m.t === 'partial') {
      state.partial = { id: m.id, de: String(m.de || ''), tr: m.tr || {} };
      for (const l of listeners()) send(l, { t: 'partial', id: m.id, text: textFor(state.partial, l.lang) });
    } else if (m.t === 'final') {
      const seg = { id: Number(m.id), de: String(m.de || ''), tr: m.tr || {}, ts: Date.now() };
      if (!seg.de.trim()) return;
      const langsOut = Object.keys(seg.tr).length;
      if (langsOut > 2) addUsage('extraTranslationChars', seg.de.length * (langsOut - 2));
      state.segments.push(seg);
      if (state.segments.length > MAX_SEGMENTS) state.segments.shift();
      state.partial = null;
      // Sprachausgabe für alle Sprachen, die gerade gehört werden, vorab erzeugen
      for (const lang of new Set(listeners().filter((l) => l.audio).map((l) => l.lang))) synthesize(seg.id, lang);
      for (const l of listeners()) send(l, { t: 'final', id: seg.id, text: textFor(seg, l.lang) });
      presenters().forEach((p) => p !== ws && send(p, { t: 'final', seg }));
    } else if (m.t === 'cluster') {
      if (state.clustering) return;
      state.clustering = true;
      pushQuestions();
      addUsage('clusterRuns', 1);
      try {
        state.clusters = await clusterQuestions();
      } catch (e) {
        console.error('Clustering', e.message);
        send(ws, { t: 'error', error: 'Clustern fehlgeschlagen: ' + e.message });
      }
      state.clustering = false;
      pushQuestions();
    } else if (m.t === 'answered') {
      const c = state.clusters.find((x) => x.id === m.clusterId);
      if (!c) return;
      c.answered = !c.answered;
      for (const q of state.questions) if (c.questionIds.includes(q.id)) q.answered = c.answered;
      pushQuestions();
      for (const l of listeners()) send(l, { t: 'myQuestions', myQuestions: myQuestions(l) });
    } else if (m.t === 'reset') {
      Object.assign(state, { segments: [], partial: null, questions: [], clusters: [], live: false });
      ttsCache.clear();
      qSeq = 0;
      for (const l of listeners()) send(l, { ...listenerState(l.lang), myQuestions: [] });
      pushQuestions();
      pushStats();
    }
  });

  // Zuhörer meldet, ob Audio an ist (für vorab erzeugte Sprachausgabe)
  ws.on('message', (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.t === 'audio' && ws.role === 'listener') ws.audio = Boolean(m.on);
    } catch {}
  });

  ws.on('close', () => ws.role === 'listener' && pushStats());
});

// Verbindungen lebendig halten (Azure trennt inaktive WebSockets)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(cfg.port, () => {
  console.log(`GBI Live-Übersetzer läuft auf Port ${cfg.port}`);
  if (!cfg.speechKey) console.warn('Hinweis: SPEECH_KEY fehlt');
  if (!cfg.presenterPin) console.warn('Hinweis: PRESENTER_PIN fehlt – Referentenansicht gesperrt');
  if (!cfg.aoaiEndpoint) console.warn('Hinweis: Azure OpenAI nicht konfiguriert – Fragen werden nicht übersetzt/geclustert');
});
