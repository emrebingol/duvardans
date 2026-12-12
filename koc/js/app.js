// TempoKoç arayüz katmanı: ekranlar, ses akışı, komutların motora ve yapay zekâ koçuna yönlendirilmesi.

import { Engine } from './engine.js';
import { parseProgram, describeExercise, normalizeProgram, PHASE_LABEL } from './parser.js';
import { detectIntent, HELP_TEXT } from './intents.js';
import { parseInterview, buildPlan, describePlan } from './planner.js';
import { Speaker, Listener, MicMeter, beep, audio, voiceScore } from './voice.js';
import { NeuralVoice, NEURAL_VOICES, NEURAL_TOTAL_MB, neuralSupported, isDownloaded, removeVoice } from './neural.js';
import { CoachAI, MODELS, DEFAULT_MODEL, TOOL_DEFS, exerciseFromTool } from './ai.js';
import { fmtClock, hash, normSpeech, sayDuration, ordinalWord } from './text.js';

const $ = (id) => document.getElementById(id);
const PREFIX = 'tempokoc.';
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(PREFIX + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); } catch { /* dolu ya da kapalı */ } },
  del(k) { try { localStorage.removeItem(PREFIX + k); } catch { /* */ } },
  wipe() { try { Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).forEach((k) => localStorage.removeItem(k)); } catch { /* */ } },
};

const DEFAULTS = { mode: 'plan', apiKey: '', model: DEFAULT_MODEL, voice: '', rate: 1, beepVol: 0.6, defaultRest: 60, countReps: true, autoStart: false, addWarmup: true, vad: true, neuralVoice: '' };
const S = { ...DEFAULTS, ...store.get('settings', {}) };
const saveSettings = () => store.set('settings', S);

const SAMPLE = `Gün 1 – Göğüs / Sırt
Isınma: 5 dk ip atlama ya da hafif tempo
Dumbbell Bench Press 4 × 12-15 · 3-4 sn iniş
Tek kol dumbbell row 4 × 10 her kol, dinlenme 90 sn
Şınav 3 × maks.
Plank 3 × 45 sn
Soğuma: 5 dk esneme

Gün 2 – Bacak
Goblet Squat 4 × 12 · tempo 3-1-1-0
Romanian Deadlift 3 × 10 · 20 kg
Geri lunge 3 × 10/10
Duvar oturuşu 3 × 45 sn
Set arası dinlenme: 60-90 sn`;

const GREETING = 'Merhaba. Bugün kaç dakikan var, neredesin ve yanında hangi ekipmanlar var? Varsa bir ağrını ya da odaklanmak istediğin bölgeyi de söyle.';

// ------------------------------------------------------------------ durum

const speaker = new Speaker();
speaker.rate = S.rate;
speaker.setVoice(S.voice);
// Doğal ses (Piper, cihazda): ayarlardan seçilip bir kez indirilir; hazır olana kadar cihaz sesi konuşur.
const neural = neuralSupported() ? new NeuralVoice(() => audio()) : null;
let nstate = { status: 'off' }; // off | missing | downloading | loading | ready | error
// Zamanlaması önemli, sık tekrarlanan ifadeler: doğal ses için önceden hazırlanır.
const PREWARM = ['Üç', 'İki', 'Bir', 'Başla.', ...Array.from({ length: 20 }, (_, i) => String(i + 1)),
  'Son 10 saniye.', 'Yarıladın.', 'Devam.', 'Tamam.', 'Diğer taraf.', 'Son set.', 'İkinci set.', 'Üçüncü set.', 'Dördüncü set.',
  'Dinlenmenin yarısı geçti.', 'Alt hedef tamam; zorlanırsan "bitti" de.', 'Geri aldım.', 'Bu seti geçiyorum.',
  ...Array.from({ length: 10 }, (_, i) => String(i + 21)), 'Hazır olduğunda "hazırım" demen yeterli.'];
const meter = new MicMeter();
const ai = new CoachAI({ getKey: () => S.apiKey.trim(), getModel: () => S.model });
const ALL_TOOLS = Object.keys(TOOL_DEFS);

const app = {
  stage: 'home', // home | interview | chooseDay | workout | done
  mode: S.mode,
  program: null,
  programHash: null,
  info: {},
  followUps: 0,
  awaiting: null,
  lastCoach: '',
  autoPaused: false,
  thinking: 0,
  deferSpeech: false,
  deferred: [],
  pendingStart: null,
  aiFailed: false,
  lastUnclear: 0,
  hearing: false,
  // Android Chrome'da getUserMedia ile konuşma tanıma aynı anda mikrofonu paylaşamayabiliyor.
  meterOff: typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent),
  suggestDay: null,
  summary: null,
};
let engine = null;
let wakeLock = null;

const listener = new Listener({
  onFinal: (alts, at) => onFinal(alts, at),
  onInterim: (t, at) => onInterim(t, at),
  onState: (s) => { app.listenState = s; if (s !== 'hearing') app.hearing = false; else app.hearing = true; renderVoice(); },
  onError: (code) => {
    if (code === 'audio-capture' && meter.stream) { meter.stop(); app.meterOff = true; }
    if (code === 'not-allowed' || code === 'service-not-allowed') { caption('Mikrofon izni verilmedi. Tarayıcı ayarlarından izin verip sayfayı yenile; bu arada yazarak ve dokunarak devam edebilirsin.'); showType(true); }
    if (code === 'network') caption('Ses tanıma için internet bağlantısı gerekiyor.');
  },
});

speaker.onState = (s) => {
  if (s === 'idle' && engine) engine.speechIdle = true;
  renderVoice();
};

// ------------------------------------------------------------------ konuşma

/** Koçun söylediği her şey buradan geçer. */
function say(text, prio = 1) {
  if (!text) return;
  if (app.deferSpeech && prio < 3) { if (prio >= 1) app.deferred.push(text); return; }
  if (prio >= 1) { app.lastCoach = text; caption(text); }
  speaker.speak(text, prio);
}

function caption(text) {
  const el = $('capCoach').querySelector('span');
  el.textContent = text;
}
function captionMe(text) {
  $('capMe').hidden = !text;
  $('capMe').querySelector('span').textContent = text;
}

function waitQuiet(maxMs = 15000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const check = () => {
      if (!speaker.speaking || performance.now() - t0 > maxMs) resolve();
      else setTimeout(check, 150);
    };
    setTimeout(check, 120);
  });
}

// ------------------------------------------------------------------ tanıma olayları

function onInterim(text, at) {
  app.hearing = true;
  renderVoice();
  const t = normSpeech(text);
  // Söz kesme: kullanıcı konuşmaya başlayınca koç hemen sussun (koçun kendi sesinin yankısı hariç).
  if (speaker.speaking && t.length >= 2 && !speaker.isEcho(text, at)) speaker.stop();
}

function onFinal(alts, at) {
  app.hearing = false;
  const best = alts[0]?.text?.trim();
  if (!best) return;
  if (speaker.isEcho(best, at)) return; // hoparlörden geri gelen koç sesi
  handleUtterance(alts.map((a) => a.text).filter(Boolean), { confidence: alts[0].confidence ?? 0 });
}

function handleUtterance(texts, meta = {}) {
  const text = texts[0];
  captionMe(text);
  switch (app.stage) {
    case 'interview': return handleInterview(text);
    case 'chooseDay': return handleChooseDay(texts);
    case 'workout': return handleWorkout(texts, meta);
    case 'done': return handleDone(texts);
    default: return undefined;
  }
}

// ------------------------------------------------------------------ serbest mod görüşmesi

async function handleInterview(text) {
  const n = normSpeech(text);
  const wantsStart = /^(?:basla|baslayalim|hadi|haydi|atla|gec|farketmez|fark etmez|sen sec|sen bil|varsayilan)/.test(n);
  if (ai.available && !app.aiFailed && !wantsStart) {
    const ok = await aiTurn(text);
    if (ok) return;
    app.aiFailed = true;
  }
  localInterview(text, wantsStart);
}

function localInterview(text, force = false) {
  app.info = parseInterview(text, app.info);
  if (!force && app.followUps < 2 && app.info.missing.length) {
    app.followUps++;
    if (app.info.missing.includes('minutes')) say('Anladım. Kaç dakikan var?', 2);
    else say('Neredesin ve yanında hangi ekipmanlar var? Ekipman yoksa "yok" demen yeterli.', 2);
    renderStage();
    return;
  }
  const plan = buildPlan({ ...app.info, minutes: app.info.minutes ?? 30 });
  app.program = plan;
  say(`${describePlan(plan)} Başlıyoruz.`, 2);
  startWhenQuiet(() => beginDay(0));
}

function startWhenQuiet(fn) {
  app.pendingStart = fn;
  if (!app.thinking) runPendingStart();
}
async function runPendingStart() {
  const fn = app.pendingStart;
  if (!fn) return;
  app.pendingStart = null;
  await waitQuiet();
  fn();
}

// ------------------------------------------------------------------ gün seçimi

function askDay() {
  const names = app.program.days.map((d) => d.name);
  const last = store.get(`lastDay.${app.programHash}`);
  app.suggestDay = last != null && last < names.length ? (last + 1) % names.length : null;
  // Adlar zaten "Gün 1 …" diye başlıyorsa numara tekrarlama; değilse "birincisi …" diye say.
  const numbered = names.every((n) => /^(?:gün|gun|day|antrenman|bölüm)\s*\d/i.test(n));
  const list = numbered ? names.join('; ') : names.map((n, i) => `${ordinalWord(i + 1)}, ${n}`).join('; ');
  let text = `Programında ${names.length} bölüm var: ${list}. Hangisini yapıyoruz?`;
  if (app.suggestDay != null) text += ` Geçen sefer ${names[last]} yapmıştın; sıradaki ${names[app.suggestDay]}. Onaylıyorsan "tamam" de.`;
  app.stage = 'chooseDay';
  say(text, 2);
  renderStage();
}

async function handleChooseDay(texts) {
  const dayNames = app.program.days.map((d) => d.name);
  for (const t of texts) {
    const it = detectIntent(t, { sub: 'chooseDay', dayNames });
    if (it?.type === 'chooseDay') return beginDay(it.index);
    if (it?.type === 'ready') return beginDay(app.suggestDay ?? 0);
    if (it?.type === 'finish') return goHome();
    if (it?.type === 'repeat') return askDay();
  }
  const n = normSpeech(texts[0]);
  if (app.suggestDay != null && /(?<![a-z])(?:evet|tamam|olur|aynen|siradaki|hazirim|basla|onayliyorum)(?![a-z])/.test(n)) return beginDay(app.suggestDay);
  if (ai.available && !app.aiFailed && (await aiTurn(texts[0]))) return undefined;
  say('Anlayamadım. Bölüm numarasını söyleyebilirsin, örneğin "ikinci". Ya da ekrandan seç.', 2);
  return undefined;
}

// ------------------------------------------------------------------ antrenman

function makeEngine() {
  return new Engine({
    now: () => performance.now() / 1000,
    say: (t, p) => say(t, p),
    beep: (k) => beep(k, S.beepVol),
    onChange: () => scheduleRender(),
    onDone: (sum) => onWorkoutDone(sum),
    settings: { defaultRest: S.defaultRest, countReps: S.countReps, autoStart: S.autoStart, repSec: 3, speechPad: speaker.neuralOn ? 3 : 0 },
  });
}

function beginDay(idx) {
  const day = app.program?.days?.[idx];
  if (!day) return;
  if (app.programHash != null && app.mode === 'program') store.set(`lastDay.${app.programHash}`, idx);
  engine = makeEngine();
  engine.load(day, { addWarmup: S.addWarmup });
  app.stage = 'workout';
  app.awaiting = null;
  $('vChoices').hidden = true;
  engine.start();
  renderStage();
}

function ctx() {
  return {
    sub: engine.status === 'paused' ? 'paused' : engine.sub,
    awaiting: app.awaiting ?? engine.awaiting,
  };
}

async function handleWorkout(texts, meta) {
  if (!engine) return;
  let intent = null;
  const c = ctx();
  for (const t of texts) { intent = detectIntent(t, c); if (intent) break; }
  if (app.awaiting === 'confirmFinish' && (!intent || (intent.type !== 'yes' && intent.type !== 'no'))) app.awaiting = null;

  if (!intent) return freeform(texts[0], meta);
  switch (intent.type) {
    case 'pain': {
      engine.pause();
      speaker.stop();
      if (intent.severe) {
        say('Durdum. Göğüs ağrısı, baş dönmesi ya da nefes darlığı varsa antrenmanı burada bırak; otur, dinlen ve su iç. Geçmezse tıbbi yardım al.', 3);
      } else {
        say('Durdum. Ağrı varsa bu hareketi zorlamayalım.', 3);
        if (ai.available && !app.aiFailed) { await aiTurn(texts[0]); return undefined; }
        say('"Atla" diyerek bu hareketi geçebilir ya da hazır olunca "devam" diyebilirsin.', 1);
      }
      return undefined;
    }
    case 'stop':
      if (engine.pause()) { speaker.stop(); say('Durdum. Hazır olunca "devam" de.', 2); }
      return undefined;
    case 'resume': if (!engine.resume()) engine.ready(); return undefined;
    case 'ready':
      // Set sırasında "başla" büyük olasılıkla koçun kendi "Başla" yankısıdır: sessizce yok say.
      if (!engine.ready() && !['work', 'lead', 'intro', 'switch'].includes(engine.sub)) say(engine.statusText('position'), 1);
      return undefined;
    case 'done': engine.done(intent.reps); return undefined;
    case 'difficulty': say(engine.feedback(intent.level), 2); return undefined;
    case 'addRest': { const m = engine.addRest(intent.sec); if (m) say(m, 2); return undefined; }
    case 'skipRest': if (!engine.skipRest()) say('Şu an dinlenmede değiliz.', 1); return undefined;
    case 'skipSet': engine.skipSet(); return undefined;
    case 'skipExercise': engine.skipExercise(); return undefined;
    case 'undo': if (!engine.undo()) say('Geri alınacak bir şey yok.', 1); return undefined;
    case 'status': say(engine.statusText(intent.what), 2); return undefined;
    case 'faster': engine.faster(); say('Tamam, biraz hızlandırıyorum.', 1); return undefined;
    case 'slower': engine.slower(); say('Tamam, daha yavaş sayıyorum.', 1); return undefined;
    case 'repeat': if (app.lastCoach) say(app.lastCoach, 2); return undefined;
    case 'hush': speaker.stop(); return undefined;
    case 'help': say(HELP_TEXT, 2); return undefined;
    case 'finish':
      if (engine.status === 'done') return goHome();
      app.awaiting = 'confirmFinish';
      say('Antrenmanı bitireyim mi? "Evet" ya da "hayır" de.', 2);
      return undefined;
    case 'yes':
      if (app.awaiting === 'confirmFinish') { app.awaiting = null; engine.finish(); }
      return undefined;
    case 'no':
      if (app.awaiting === 'confirmFinish') { app.awaiting = null; say('Tamam, devam ediyoruz.', 2); if (engine.status === 'paused') engine.resume(); }
      return undefined;
    case 'chooseDay':
    case 'skipInterview':
    default:
      return freeform(texts[0], meta);
  }
}

async function freeform(text, meta = {}) {
  const words = normSpeech(text).split(' ').filter(Boolean);
  const lowConf = meta.confidence > 0 && meta.confidence < 0.45;
  // Set sırasında kısa, belirsiz sesler (nefes, ortam konuşması) yok sayılır.
  if (engine?.sub === 'work' && words.length < 3) return;
  if (ai.available && !app.aiFailed && !lowConf && words.length >= 2) {
    await aiTurn(text);
    return;
  }
  if (words.length >= 2 && performance.now() - app.lastUnclear > 20000) {
    app.lastUnclear = performance.now();
    say(ai.available ? 'Bunu anlayamadım.' : 'Bunu anlayamadım. Komutları duymak için "yardım" de.', 1);
  }
}

function onWorkoutDone(sum) {
  app.stage = 'done';
  app.summary = sum;
  const hist = store.get('history', []);
  hist.unshift({ at: Date.now(), mode: app.mode, day: sum.day, seconds: Math.round(sum.seconds), sets: sum.mainSets, exercises: sum.exercises.length, feedback: sum.feedback });
  store.set('history', hist.slice(0, 30));
  renderStage();
  waitQuiet(20000).then(() => { if (app.stage === 'done') listener.stop(); });
}

function handleDone(texts) {
  const it = detectIntent(texts[0], { sub: 'done' });
  if (it?.type === 'finish') goHome();
}

// ------------------------------------------------------------------ yapay zekâ

function stateText() {
  if (engine && app.stage === 'workout') return engine.snapshot();
  if (app.stage === 'chooseDay') {
    return `Aşama: gün seçimi (gun_sec aracı). Bölümler:\n${app.program.days.map((d, i) => `${i}: ${d.name} (${d.items.length} hareket)`).join('\n')}`;
  }
  if (app.stage === 'interview') {
    return 'Aşama: serbest mod görüşmesi (Koçla Planla). Henüz program yok; bilgiler yeterliyse program_kur aracını çağır.';
  }
  return `Aşama: ${app.stage}`;
}

/** Yapay zekâ turu. Başarısızsa false döner. */
async function aiTurn(text) {
  app.thinking++;
  renderVoice();
  app.deferSpeech = false;
  try {
    await ai.turn({
      text,
      state: stateText(),
      onSentence: (s) => say(s, 1),
      onTool: async (name, input) => {
        // Araçların motor anonsları, koçun cümlesini kesmesin diye sonra okunur.
        app.deferSpeech = true;
        try { return execTool(name, input); } finally { app.deferSpeech = false; }
      },
    });
    for (const t of app.deferred.splice(0)) say(t, 1);
    return true;
  } catch (err) {
    app.deferred.length = 0;
    const msg = await ai.describeError(err);
    console.warn('AI', err);
    say(`${msg} Temel komutlar çalışmaya devam ediyor.`, 2);
    return false;
  } finally {
    app.thinking = Math.max(0, app.thinking - 1);
    renderVoice();
    if (app.pendingStart && !app.thinking) runPendingStart();
  }
}

function execTool(name, input) {
  const need = () => (engine && app.stage === 'workout' ? null : { ok: false, error: 'Antrenman henüz başlamadı.' });
  switch (name) {
    case 'program_kur': {
      if (app.stage === 'workout' && engine?.status !== 'done') return { ok: false, error: 'Antrenman sürüyor; tek tek hareket araçlarını kullan.' };
      const prog = normalizeProgram(input);
      if (!prog.days.length) return { ok: false, error: 'Programda geçerli hareket yok.' };
      app.program = prog;
      if (prog.days.length > 1) startWhenQuiet(() => askDay());
      else startWhenQuiet(() => beginDay(0));
      return { ok: true, days: prog.days.length, exercises: prog.days[0].items.length };
    }
    case 'gun_sec': {
      const i = Number(input?.day_index);
      if (!app.program?.days?.[i]) return { ok: false, error: 'Böyle bir gün yok.' };
      if (app.stage === 'workout') return { ok: false, error: 'Antrenman zaten başladı.' };
      startWhenQuiet(() => beginDay(i));
      return { ok: true };
    }
    case 'hareketi_guncelle': {
      const e = need(); if (e) return e;
      const { exercise_id: id, ...rest } = input ?? {};
      const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null));
      return engine.updateExercise(id, patch);
    }
    case 'hareketi_degistir': {
      const e = need(); if (e) return e;
      const ex = exerciseFromTool(input?.exercise);
      if (!ex) return { ok: false, error: 'Hareket bilgisi geçersiz.' };
      const { id: _id, phase: _p, circuit: _c, circuitRounds: _r, circuitRest: _cr, ...data } = ex;
      return engine.replaceExercise(input.exercise_id, data);
    }
    case 'hareket_ekle': {
      const e = need(); if (e) return e;
      const ex = exerciseFromTool(input?.exercise);
      if (!ex) return { ok: false, error: 'Hareket bilgisi geçersiz.' };
      return engine.addExercise(ex, input.after);
    }
    case 'hareketi_atla': {
      const e = need(); if (e) return e;
      const id = input?.exercise_id && input.exercise_id !== 'current' ? input.exercise_id : null;
      const n = engine.skipExercise(id);
      return n ? { ok: true, skipped: n } : { ok: false, error: 'Hareket bulunamadı.' };
    }
    case 'antrenman_kontrol': {
      const e = need(); if (e) return e;
      const a = input?.action;
      const ok = a === 'duraklat' ? engine.pause()
        : a === 'devam' ? engine.resume() || engine.ready()
          : a === 'seti_baslat' ? engine.ready()
            : a === 'seti_bitir' ? engine.done(null)
              : a === 'dinlenmeyi_atla' ? engine.skipRest()
                : a === 'antrenmani_bitir' ? (engine.finish(), true) : false;
      return ok ? { ok: true } : { ok: false, error: 'Bu durumda uygulanamadı.' };
    }
    default:
      return { ok: false, error: 'Bilinmeyen araç.' };
  }
}

// ------------------------------------------------------------------ başlatma / bitirme

async function requestWakeLock() {
  try { if ('wakeLock' in navigator && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* desteklenmiyor */ }
}
function releaseWakeLock() { try { wakeLock?.release(); } catch { /* */ } wakeLock = null; }

async function getProgram(text) {
  const h = hash(text);
  app.programHash = h;
  if (ai.available) {
    const cached = store.get(`parse.${h}`);
    if (cached?.days?.length) return { ...cached, source: 'ai' };
    try {
      $('vName').textContent = 'Koç programını okuyor…';
      const p = await ai.parseProgram(text);
      store.set(`parse.${h}`, p);
      return { ...p, source: 'ai' };
    } catch (err) {
      const msg = await ai.describeError(err);
      caption(`${msg} Yerel ayrıştırıcıyla devam ediyorum.`);
    }
  }
  return { ...parseProgram(text), source: 'local' };
}

function startListening() {
  if (!listener.supported) { showType(true); renderVoice(); return; }
  listener.setMode(S.vad ? 'auto' : 'ptt');
  if (!app.muted && S.vad) listener.start();
  if (!app.meterOff && !app.muted) meter.start().then(() => renderVoice());
}

async function start() {
  audio();
  speaker.unlock();
  if (S.neuralVoice && neural && !neural.ready && !neural.loading) loadNeural();
  requestWakeLock();
  app.followUps = 0;
  app.info = {};
  app.aiFailed = false;
  app.awaiting = null;
  app.summary = null;
  app.lastCoach = '';
  engine = null;
  ai.reset(ALL_TOOLS);
  captionMe('');
  caption('');

  if (app.mode === 'program') {
    const text = $('programText').value.trim();
    if (!text) { $('preview').innerHTML = '<p class="err">Önce programını yapıştır ya da “Örnek” ile dene.</p>'; return; }
    show('session');
    app.stage = 'loading';
    renderStage();
    startListening();
    const prog = await getProgram(text);
    if (!prog.days.length) {
      show('home');
      $('preview').innerHTML = '<p class="err">Programda hareket bulunamadı. Satırlarda set/tekrar ya da süre yazdığından emin ol (ör. “Squat 4 × 12”).</p>';
      stopAll();
      return;
    }
    app.program = prog;
    if (prog.days.length > 1) askDay();
    else beginDay(0);
  } else {
    app.programHash = null;
    show('session');
    app.stage = 'interview';
    renderStage();
    startListening();
    say(GREETING, 2);
  }
}

function stopAll() {
  listener.abort();
  meter.stop();
  speaker.stop();
  ai.abort();
  releaseWakeLock();
}

function goHome() {
  if (engine && engine.status !== 'done' && engine.log.length) {
    engine.status = 'done';
  }
  engine = null;
  app.stage = 'home';
  stopAll();
  show('home');
  renderHome();
}

function confirmFinish() {
  if (app.stage === 'workout' && engine && engine.status !== 'done') {
    if (!window.confirm('Antrenmanı bitirmek istiyor musun?')) return;
    speaker.stop();
    engine.finish();
    return;
  }
  goHome();
}

// ------------------------------------------------------------------ görünüm

function show(id) {
  $('home').hidden = id !== 'home';
  $('session').hidden = id !== 'session';
  window.scrollTo(0, 0);
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderStage(); });
}

function setMain(state) {
  const b = $('mainBtn');
  b.dataset.s = state;
  // SVG öğelerinde .hidden özelliği yok; özniteliği doğrudan değiştir.
  $('icPause').toggleAttribute('hidden', state !== 'pause');
  $('icPlay').toggleAttribute('hidden', state !== 'play');
  $('icTalk').toggleAttribute('hidden', state !== 'talk');
  b.setAttribute('aria-label', state === 'pause' ? 'Duraklat' : state === 'play' ? 'Devam et' : 'Konuş');
}

function setAction(label, fn) {
  const b = $('actionBtn');
  b.hidden = !label;
  if (label) { b.textContent = label; b.onclick = fn; }
}

function renderStage() {
  if ($('session').hidden) return;
  const st = app.stage;
  $('vSummary').hidden = st !== 'done';
  $('finishBtn').hidden = st === 'done';
  $('vChoices').hidden = st !== 'chooseDay';
  $('vPaused').hidden = !(engine && engine.status === 'paused');
  $('vTempo').hidden = true;
  $('vRing').hidden = true;

  if (st === 'loading' || st === 'interview' || st === 'chooseDay') {
    $('vPhase').textContent = st === 'chooseDay' ? 'Gün seçimi' : st === 'loading' ? 'Hazırlık' : 'Planlama';
    $('vPhase').dataset.k = 'intro';
    $('vOrder').textContent = '';
    $('vSetRow').hidden = true;
    if (st === 'interview') {
      $('vName').textContent = 'Koç seni dinliyor';
      $('vNote').textContent = 'Süreni, yerini ve ekipmanını söyle.';
      $('vMetric').textContent = '';
      $('vMetricLabel').textContent = '';
      $('vHint').textContent = 'Örn. “40 dakikam var, salondayım”';
      setAction('Sormadan başla (30 dk, ekipmansız)', () => localInterview('', true));
    } else if (st === 'chooseDay') {
      $('vName').textContent = 'Hangi bölümü yapıyoruz?';
      $('vNote').textContent = 'Numarasını ya da adını söyle, veya seç.';
      $('vMetric').textContent = '';
      $('vMetricLabel').textContent = '';
      $('vHint').textContent = '';
      renderChoices();
      setAction(null);
    } else {
      $('vName').textContent = 'Program okunuyor…';
      $('vNote').textContent = '';
      $('vMetric').textContent = '';
      $('vMetricLabel').textContent = '';
      $('vHint').textContent = '';
      setAction(null);
    }
    setMain('talk');
    $('mainBtn').classList.toggle('on', listener.running);
    return;
  }

  if (st === 'done') {
    $('vPhase').textContent = 'Tamamlandı';
    $('vPhase').dataset.k = 'done';
    $('vOrder').textContent = '';
    $('vSetRow').hidden = true;
    $('vName').textContent = 'Antrenman tamamlandı';
    $('vNote').textContent = app.summary?.day ?? '';
    $('vMetric').textContent = '';
    $('vMetricLabel').textContent = '';
    $('vHint').textContent = '';
    renderSummary();
    setAction('Ana ekrana dön', goHome);
    setMain('play');
    $('mainBtn').hidden = true;
    return;
  }
  $('mainBtn').hidden = false;
  if (!engine) return;
  const v = engine.view();
  $('session').dataset.phase = v.phaseKey;
  $('vPhase').textContent = v.phase;
  $('vPhase').dataset.k = v.phaseKey;
  $('vOrder').textContent = v.order;
  $('vSetRow').hidden = !v.of || v.of < 1;
  $('vSet').textContent = v.circuit ? `Tur ${v.set}/${v.of}` : `Set ${v.set}/${v.of}`;
  const bars = $('vBars');
  if (bars.childElementCount !== v.bars.length) bars.innerHTML = v.bars.map(() => '<i></i>').join('');
  v.bars.forEach((s, i) => { bars.children[i].dataset.s = s; });
  if ($('vName').textContent !== v.name) $('vName').textContent = v.name;
  $('vNote').textContent = v.note;

  const m = v.metric ?? {};
  let big = '';
  let label = m.label ?? '';
  let hint = '';
  if (m.kind === 'clock') {
    big = fmtClock(m.value);
    $('vRing').hidden = false;
    $('vRing').firstElementChild.style.width = `${m.total ? (100 * (1 - m.value / m.total)).toFixed(1) : 0}%`;
  } else if (m.kind === 'reps') {
    big = `${m.value}<small>/${m.target}</small>`;
  } else if (m.kind === 'stopwatch') {
    big = fmtClock(m.value);
    hint = `Hedef: ${m.target} tekrar`;
  } else if (m.kind === 'lead') {
    big = String(m.value);
    label = 'Hazırlan';
  } else if (m.kind === 'target') {
    big = m.value;
    hint = m.hint ?? '';
  } else if (m.kind === 'text') {
    big = `<small>${m.value}</small>`;
  }
  if ($('vMetric').innerHTML !== big) $('vMetric').innerHTML = big;
  $('vMetricLabel').textContent = v.side && m.kind !== 'clock' && m.kind !== 'reps' ? v.side : label;
  $('vHint').textContent = hint;

  if (v.tempo?.slow) {
    $('vTempo').hidden = false;
    $('vTempo').dataset.k = v.tempo.kind;
    $('vTempoTxt').textContent = v.tempo.kind === 'down' ? 'İniş' : v.tempo.kind === 'up' ? 'Kaldır' : 'Bekle';
    $('vTempo').querySelector('b').style.width = `${Math.round(v.tempo.p * 100)}%`;
  }

  // Ana düğme ve bağlamsal eylem
  if (v.paused) {
    setMain('play');
    setAction('Devam et', () => engine.resume());
  } else {
    setMain('pause');
    if (v.sub === 'ready') setAction('Hazırım', () => engine.ready());
    else if (v.sub === 'work') setAction('Set bitti', () => engine.done(null));
    else if (v.sub === 'rest') setAction('Dinlenmeyi atla', () => engine.skipRest());
    else if (v.sub === 'intro' || v.sub === 'lead') setAction(engine.ex?.phase === 'main' ? null : engine.ex?.autoAdded ? 'Isınmayı atla' : 'Bu hareketi atla', () => engine.skipExercise());
    else setAction(null);
  }
}

function renderChoices() {
  const box = $('vChoices');
  const days = app.program?.days ?? [];
  const sig = days.map((d) => d.name).join('|') + app.suggestDay;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = '';
  days.forEach((d, i) => {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = `${i + 1}. ${d.name} · ${d.items.length} hareket${i === app.suggestDay ? ' · sıradaki' : ''}`;
    b.onclick = () => beginDay(i);
    box.appendChild(b);
  });
}

function renderSummary() {
  const s = app.summary;
  if (!s) return;
  const fb = s.feedback;
  const fbTxt = [fb.easy && `${fb.easy} kolay`, fb.normal && `${fb.normal} normal`, fb.hard && `${fb.hard} zor`].filter(Boolean).join(', ');
  $('vSummary').innerHTML = `
    <div class="stats">
      <div><b>${Math.max(1, Math.round(s.seconds / 60))}</b><span>dakika</span></div>
      <div><b>${s.mainSets}</b><span>set</span></div>
      <div><b>${s.exercises.length}</b><span>hareket</span></div>
    </div>
    ${fbTxt ? `<p class="muted small" style="text-align:center">Geri bildirimler: ${fbTxt}</p>` : ''}`;
}

const VOICE_TXT = {
  off: 'Mikrofon kapalı', blocked: 'Mikrofon izni yok', listening: 'Dinliyorum', hearing: 'Sesin alınıyor',
  speaking: 'Koç konuşuyor', thinking: 'Koç düşünüyor…', ptt: 'Konuşmak için basılı tut', unsupported: 'Sesli komut desteklenmiyor — yazarak devam et', muted: 'Mikrofon kapalı',
};
let fakePhase = 0;
function voiceState() {
  if (app.thinking) return 'thinking';
  if (speaker.current) return 'speaking';
  if (!listener.supported) return 'unsupported';
  if (listener.blocked) return 'blocked';
  if (app.muted) return 'muted';
  if (app.hearing || meter.voiced) return listener.running ? 'hearing' : (S.vad ? 'listening' : 'ptt');
  if (listener.running) return 'listening';
  return S.vad ? 'off' : 'ptt';
}
function renderVoice() {
  const s = voiceState();
  const el = $('voice');
  el.dataset.s = s === 'muted' ? 'off' : s;
  $('voiceTxt').textContent = VOICE_TXT[s];
}
function animateLevels() {
  const s = $('voice').dataset.s;
  const bars = $('voice').querySelectorAll('.lvl i');
  let lvl = meter.sample();
  fakePhase += 0.35;
  if ((s === 'speaking' || s === 'thinking') && !(meter.voiced)) lvl = s === 'thinking' ? 0.25 : 0.55;
  if (s === 'hearing' && !meter.stream) lvl = 0.6;
  if (s === 'off' || s === 'blocked' || s === 'unsupported') lvl = 0;
  bars.forEach((b, i) => {
    const wave = (s === 'speaking' || s === 'thinking' || (s === 'hearing' && !meter.stream)) ? 0.45 + 0.55 * Math.abs(Math.sin(fakePhase + i * 0.9)) : 1 - Math.abs(i - 3) * 0.16;
    b.style.height = `${Math.max(4, Math.round(22 * lvl * wave))}px`;
  });
}

function showType(on) {
  $('typeForm').hidden = !on;
  if (on) setTimeout(() => $('typeInput').focus(), 50);
}

// ------------------------------------------------------------------ ana ekran

function setMode(mode) {
  app.mode = mode;
  S.mode = mode;
  saveSettings();
  $('tabPlan').setAttribute('aria-selected', String(mode === 'plan'));
  $('tabProgram').setAttribute('aria-selected', String(mode === 'program'));
  $('panelPlan').hidden = mode !== 'plan';
  $('panelProgram').hidden = mode !== 'program';
  renderPreview();
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderPreview() {
  const box = $('preview');
  const text = $('programText').value.trim();
  if (!text) { box.innerHTML = ''; return; }
  const cached = ai.available ? store.get(`parse.${hash(text)}`) : null;
  const prog = cached?.days?.length ? cached : parseProgram(text);
  if (!prog.days.length) { box.innerHTML = '<p class="warn">Henüz hareket algılanmadı. Örn. “Squat 4 × 12” ya da “Plank 3 × 45 sn”.</p>'; return; }
  const src = cached ? 'Koç tarafından okundu' : ai.available ? 'Yerel önizleme — başlatınca koç yeniden okuyacak' : 'Yerel ayrıştırma';
  let html = `<h4>Algılanan program · ${src}</h4>`;
  prog.days.forEach((d, di) => {
    html += `<details ${di === 0 ? 'open' : ''}><summary>${esc(d.name)} · ${d.items.length} hareket</summary><ol>`;
    for (const x of d.items) {
      html += `<li>${x.phase !== 'main' ? `<span class="ph">${PHASE_LABEL[x.phase]}</span> ` : ''}${esc(x.name)} — <b>${esc(describeExercise(x))}</b>${x.rest != null && x.phase === 'main' ? `, dinlenme ${x.rest} sn` : ''}${x.note ? ` <span class="muted">· ${esc(x.note)}</span>` : ''}${x.circuit ? ' <span class="muted">· devre</span>' : ''}</li>`;
    }
    html += '</ol></details>';
  });
  if (prog.warnings?.length) html += `<p class="warn small">${prog.warnings.slice(0, 4).map(esc).join('<br>')}</p>`;
  box.innerHTML = html;
}

function renderHome() {
  const notes = [];
  const secure = window.isSecureContext;
  if (!secure) notes.push(['warn', 'Mikrofon için sayfanın https üzerinden açılması gerekiyor.']);
  if (!listener.supported) notes.push(['warn', 'Bu tarayıcı sesli komutları desteklemiyor (ör. Firefox). Chrome, Edge ya da Safari önerilir; yine de dokunarak ve yazarak kullanabilirsin.']);
  const nv = NEURAL_VOICES.find((v) => v.id === S.neuralVoice);
  if (nv && nstate.status === 'ready') notes.push(['ok', `Doğal ses açık · ${nv.label}`]);
  else if (nv && nstate.status === 'missing') notes.push(['warn', `Doğal ses (${nv.label}) bu tarayıcıda bulunamadı, silinmiş olabilir. Ayarlar’dan yeniden indirebilirsin; o zamana kadar cihaz sesi konuşur.`]);
  else if (!speaker.supported) notes.push(['warn', 'Bu tarayıcıda konuşma sentezi yok; Ayarlar’dan ücretsiz doğal sesi indirebilirsin. Yoksa koç yalnızca ekrandan yazar.']);
  else if (speaker.voices.length && !speaker.turkishVoices().length) notes.push(['warn', 'Bu cihazda Türkçe ses bulunamadı; Ayarlar’dan ücretsiz doğal sesi indirebilirsin.']);
  else if (!nv && neural) notes.push(['', 'Ses robotik mi geliyor? Ayarlar → Ses’ten ücretsiz doğal koç sesini indirebilirsin.']);
  if (ai.available) notes.push(['ok', `Yapay zekâ koçu açık · ${MODELS.find((m) => m.id === S.model)?.label.replace(/\s*(?:\(|—).*$/, '') ?? S.model}`]);
  else notes.push(['', 'Yapay zekâ kapalı: komutlar, tempo sayacı ve hazır şablonlar çalışır. Doğal sohbet için Ayarlar’dan API anahtarı ekleyebilirsin.']);
  notes.push(['', 'Kulaklık önerilir. Hoparlörde de çalışır; koç kendi sesini komut sanmasın diye yankı filtresi açık.']);
  $('envNotes').innerHTML = notes.map(([k, t]) => `<p class="notice ${k}">${esc(t)}</p>`).join('');

  const h = store.get('history', [])[0];
  if (h) {
    const d = new Date(h.at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
    $('lastWorkout').textContent = `Son antrenman: ${d} · ${h.day} · ${Math.max(1, Math.round(h.seconds / 60))} dk · ${h.sets} set`;
  } else $('lastWorkout').textContent = '';
}

// ------------------------------------------------------------------ ayarlar

function fillSettings() {
  $('apiKey').value = S.apiKey;
  $('model').innerHTML = MODELS.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
  $('model').value = S.model;
  const tr = speaker.turkishVoices();
  const others = speaker.voices.filter((v) => !tr.includes(v));
  const best = tr[0];
  $('voiceSel').innerHTML = `<option value="">Otomatik${best ? ` (şu an: ${esc(best.name)})` : ''}</option>${tr.map((v) => `<option value="${esc(v.name)}">${esc(v.name)}${voiceScore(v) >= 40 ? ' · doğal' : ''}</option>`).join('')}${others.length ? `<optgroup label="Diğer diller">${others.map((v) => `<option value="${esc(v.name)}">${esc(v.name)} (${v.lang})</option>`).join('')}</optgroup>` : ''}`;
  $('voiceSel').value = S.voice;
  $('rate').value = S.rate;
  $('rateOut').textContent = `${Number(S.rate).toFixed(2)}×`;
  $('beepVol').value = S.beepVol;
  $('beepOut').textContent = `${Math.round(S.beepVol * 100)}%`;
  $('defRest').value = S.defaultRest;
  $('countReps').checked = S.countReps;
  $('autoStart').checked = S.autoStart;
  $('addWarmup').checked = S.addWarmup;
  renderNeural();
}

// ------------------------------------------------------------------ doğal ses

/** Seçili doğal sesi yükler. download: indirilmemişse indir; greet: hazır olunca örnek cümle söyle. */
async function loadNeural({ download = false, greet = false } = {}) {
  const id = S.neuralVoice;
  speaker.neural = id && neural ? neural : null;
  if (!neural || !id) { nstate = { status: 'off' }; afterNeural(); return false; }
  const have = await isDownloaded(id);
  if (!have && !download) { nstate = { status: 'missing' }; afterNeural(); return false; }
  nstate = { status: have ? 'loading' : 'downloading', loaded: 0, total: 0 };
  renderNeural();
  neural.setRate(S.rate);
  try {
    await neural.load(id, (loaded, total) => {
      if (nstate.status !== 'downloading') return;
      nstate.loaded = loaded;
      nstate.total = total;
      renderNeural();
    });
    if (S.neuralVoice !== id) return false;
    nstate = { status: 'ready' };
    speaker.prewarm(PREWARM);
    if (greet) speaker.speak('Hazırım. Bundan sonra bu sesle sayacağım. Bir, iki, üç.', 2);
  } catch (err) {
    if (S.neuralVoice !== id) return false;
    nstate = { status: 'error', msg: err.message };
  }
  afterNeural();
  return nstate.status === 'ready';
}

function afterNeural() {
  if (engine) engine.settings.speechPad = speaker.neuralOn ? 3 : 0;
  renderNeural();
  if (app.stage === 'home') renderHome();
}

function renderNeural() {
  const sel = $('neuralSel');
  if (!sel) return;
  if (!neural) {
    sel.innerHTML = '<option value="">Bu tarayıcıda desteklenmiyor</option>';
    sel.disabled = true;
    for (const id of ['neuralGet', 'neuralDel', 'neuralBar']) $(id).hidden = true;
    $('neuralStatus').textContent = 'Doğal ses için güncel Safari, Chrome ya da Edge gerekiyor.';
    return;
  }
  if (!sel.options.length) {
    sel.innerHTML = `<option value="">Kapalı — cihaz sesini kullan</option>${NEURAL_VOICES.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('')}`;
  }
  sel.value = S.neuralVoice;
  $('neuralMB').textContent = NEURAL_TOTAL_MB;
  const st = nstate.status;
  const busy = st === 'downloading' || st === 'loading';
  sel.disabled = busy;
  $('neuralGet').hidden = !S.neuralVoice || !(st === 'missing' || st === 'error');
  $('neuralGet').textContent = st === 'error' ? 'Tekrar dene' : `İndir (~${NEURAL_TOTAL_MB} MB)`;
  $('neuralDel').hidden = !S.neuralVoice || st !== 'ready';
  $('neuralBar').hidden = st !== 'downloading';
  const mb = (b) => Math.round((b || 0) / 1e6);
  const frac = nstate.total ? Math.min(1, nstate.loaded / nstate.total) : 0;
  $('neuralBar').querySelector('b').style.width = `${Math.round(frac * 100)}%`;
  $('neuralStatus').textContent = {
    off: 'Kapalı: koç, cihazının kendi sesiyle konuşuyor. Dinleyip birini seç.',
    missing: 'Bu ses henüz indirilmedi.',
    downloading: `İndiriliyor… ${mb(Math.min(nstate.loaded, nstate.total))} / ${mb(nstate.total)} MB. Bu pencere açık kalsın.`,
    loading: 'Ses hazırlanıyor…',
    ready: 'Hazır ✓ Koç bu sesle konuşuyor.',
    error: `Olmadı: ${nstate.msg || 'bilinmeyen hata'}. Bağlantını kontrol edip tekrar dene; bu arada cihaz sesi konuşur.`,
  }[st] ?? '';
}

function bindSettings() {
  $('openSettings').onclick = () => { fillSettings(); $('settings').showModal(); };
  $('settings').addEventListener('close', () => { renderHome(); renderPreview(); });
  $('apiKey').addEventListener('change', (e) => { S.apiKey = e.target.value.trim(); saveSettings(); });
  $('model').addEventListener('change', (e) => { S.model = e.target.value; saveSettings(); });
  $('voiceSel').addEventListener('change', (e) => { S.voice = e.target.value; speaker.setVoice(S.voice); saveSettings(); });
  $('rate').addEventListener('input', (e) => { S.rate = Number(e.target.value); speaker.rate = S.rate; $('rateOut').textContent = `${S.rate.toFixed(2)}×`; saveSettings(); });
  $('rate').addEventListener('change', () => { if (neural) { neural.setRate(S.rate); speaker.prewarm(PREWARM); } });
  $('neuralSel').addEventListener('change', (e) => { S.neuralVoice = e.target.value; saveSettings(); loadNeural(); });
  $('neuralGet').onclick = () => { audio(); loadNeural({ download: true, greet: true }); };
  $('neuralDel').onclick = async () => {
    const v = NEURAL_VOICES.find((x) => x.id === S.neuralVoice);
    if (!v || !window.confirm(`İndirilen “${v.label}” sesi silinsin mi? Koç cihaz sesine döner.`)) return;
    neural?.dispose();
    await removeVoice(v.id).catch(() => {});
    S.neuralVoice = '';
    saveSettings();
    loadNeural();
  };
  $('beepVol').addEventListener('input', (e) => { S.beepVol = Number(e.target.value); $('beepOut').textContent = `${Math.round(S.beepVol * 100)}%`; saveSettings(); });
  $('defRest').addEventListener('change', (e) => { const n = Number(e.target.value); if (n >= 10 && n <= 600) { S.defaultRest = Math.round(n); saveSettings(); } else e.target.value = S.defaultRest; });
  $('countReps').addEventListener('change', (e) => { S.countReps = e.target.checked; saveSettings(); if (engine) engine.settings.countReps = S.countReps; });
  $('autoStart').addEventListener('change', (e) => { S.autoStart = e.target.checked; saveSettings(); if (engine) engine.settings.autoStart = S.autoStart; });
  $('addWarmup').addEventListener('change', (e) => { S.addWarmup = e.target.checked; saveSettings(); });
  $('testVoice').onclick = () => { audio(); speaker.unlock(); beep('tick', S.beepVol); speaker.speak('Merhaba, ben TempoKoç. Bir, iki, üç. Son 10 saniye.', 2); };
  $('wipeAll').onclick = () => {
    if (!window.confirm('Program, ayarlar, API anahtarı ve geçmiş bu tarayıcıdan silinsin mi?')) return;
    store.wipe();
    Object.assign(S, DEFAULTS);
    $('programText').value = '';
    fillSettings();
    renderPreview();
  };
}

// ------------------------------------------------------------------ olay bağlama

function bind() {
  $('tabPlan').onclick = () => setMode('plan');
  $('tabProgram').onclick = () => setMode('program');
  const ta = $('programText');
  ta.value = store.get('program', '');
  let saveT;
  ta.addEventListener('input', () => {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      store.set('program', ta.value);
      $('savedNote').textContent = ta.value.trim() ? 'Kaydedildi.' : 'Tarayıcında saklanır.';
      renderPreview();
    }, 350);
  });
  $('loadSample').onclick = () => { ta.value = SAMPLE; store.set('program', SAMPLE); renderPreview(); };
  $('clearProgram').onclick = () => {
    if (ta.value.trim() && !window.confirm('Kayıtlı program silinsin mi?')) return;
    const h = hash(ta.value.trim());
    store.del(`parse.${h}`);
    ta.value = '';
    store.del('program');
    $('savedNote').textContent = 'Program silindi.';
    renderPreview();
  };
  $('startBtn').onclick = () => start();
  $('finishBtn').onclick = () => confirmFinish();
  $('helpBtn').onclick = () => { say(HELP_TEXT, 2); };
  $('typeToggle').onclick = () => showType($('typeForm').hidden);
  $('typeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('typeInput').value.trim();
    if (!t) return;
    $('typeInput').value = '';
    audio();
    handleUtterance([t], { typed: true });
  });

  $('mainBtn').onclick = () => {
    audio();
    if (app.stage === 'workout' && engine) {
      if (engine.status === 'paused') engine.resume();
      else if (engine.status === 'running') { engine.pause(); speaker.stop(); say('Durdum. Hazır olunca "devam" de.', 2); }
      return;
    }
    // Planlama/gün seçimi: tek cümle dinle
    if (listener.supported && !app.muted) { speaker.stop(); beep('listen', S.beepVol); if (S.vad) listener.start(); else listener.listenOnce(); }
    else showType(true);
  };

  $('micBtn').onclick = () => {
    app.muted = !app.muted;
    $('micBtn').setAttribute('aria-pressed', String(app.muted));
    $('micLbl').textContent = app.muted ? 'Mikrofon kapalı' : 'Mikrofon açık';
    $('micSlash').toggleAttribute('hidden', !app.muted);
    if (app.muted) { listener.abort(); meter.stop(); }
    else startListening();
    renderVoice();
  };

  $('vadBtn').onclick = () => {
    S.vad = !S.vad;
    saveSettings();
    applyVadUi();
    listener.setMode(S.vad ? 'auto' : 'ptt');
    if (S.vad && !app.muted && app.stage !== 'home') listener.start();
    renderVoice();
  };

  const ptt = $('pttBtn');
  const down = (e) => { e.preventDefault(); audio(); speaker.stop(); ptt.classList.add('on'); beep('listen', S.beepVol); listener.listenOnce(); };
  const up = () => { if (!ptt.classList.contains('on')) return; ptt.classList.remove('on'); setTimeout(() => listener.stop(), 250); };
  ptt.addEventListener('pointerdown', down);
  ptt.addEventListener('pointerup', up);
  ptt.addEventListener('pointercancel', up);
  ptt.addEventListener('pointerleave', up);

  document.addEventListener('keydown', (e) => {
    if ($('session').hidden || e.target.closest?.('input,textarea,select,dialog')) return;
    if (e.code === 'Space' && !S.vad) { if (!e.repeat) down(e); }
    else if (e.code === 'Space') { e.preventDefault(); $('mainBtn').click(); }
    else if (e.key === 'Enter' && !$('actionBtn').hidden) { e.preventDefault(); $('actionBtn').click(); }
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space' && !S.vad) up(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Arka planda tarayıcı mikrofonu ve zamanlayıcıları kısıtlar: tempo sayımını güvenli şekilde dondur.
      if (engine?.status === 'running' && engine.sub === 'work' && engine.target()?.type !== 'time') { engine.pause(); app.autoPaused = true; }
    } else {
      if (app.stage !== 'home') requestWakeLock();
      if (listener.active && !listener.running) listener.spawn();
      if (app.autoPaused) { app.autoPaused = false; say('Ekrandan çıktığın için sayımı durdurdum. Devam etmek için "devam" de.', 2); }
      scheduleRender();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (app.stage === 'workout' && engine && engine.status !== 'done') { e.preventDefault(); e.returnValue = ''; }
  });
}

function applyVadUi() {
  $('vadBtn').setAttribute('aria-pressed', String(!S.vad));
  $('vadLbl').textContent = S.vad ? 'VAD açık' : 'VAD kapalı';
  $('pttBtn').hidden = S.vad || !listener.supported;
  // Ses tanıma yoksa mikrofon ve VAD düğmeleri işe yaramaz; yerleşim bozulmasın diye görünmez yap.
  for (const id of ['micBtn', 'vadBtn']) $(id).style.visibility = listener.supported ? '' : 'hidden';
}

function loop() {
  if (engine) engine.tick();
  if (!$('session').hidden) { animateLevels(); renderVoice(); }
}

function init() {
  bindSettings();
  bind();
  setMode(S.mode === 'program' ? 'program' : 'plan');
  applyVadUi();
  renderHome();
  // Sesler geç yüklenebilir
  setTimeout(renderHome, 800);
  setInterval(loop, 100);
  // İndirilmiş doğal ses varsa arka planda hazırla (ayrı iş parçacığında; arayüzü bekletmez).
  if (S.neuralVoice) setTimeout(() => loadNeural(), 400);
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();

// Test ve hata ayıklama için
window.TempoKoc = { app, get engine() { return engine; }, speaker, listener, handleUtterance, sayDuration, neural, loadNeural, get nstate() { return nstate; } };
