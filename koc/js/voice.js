// Ses katmanı: Türkçe konuşma sentezi (koç sesi), konuşma tanıma (kullanıcı), mikrofon seviye göstergesi
// ve kısa uyarı sesleri. Tarayıcının Web Speech API'si ve Web Audio kullanılır.

import { tokenSet, forSpeech } from './text.js';

// ------------------------------------------------------------------ Uyarı sesleri

let audioCtx = null;
export function audio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

export function beep(kind, volume = 0.5) {
  const ctx = audio();
  if (!ctx || volume <= 0) return;
  const t = ctx.currentTime + 0.01;
  const tone = (f0, f1, dur, vol, type = 'sine', at = t) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, at + dur);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol * volume, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(ctx.destination);
    o.start(at);
    o.stop(at + dur + 0.02);
  };
  switch (kind) {
    case 'tick': tone(880, 880, 0.07, 0.35); break;
    case 'soft': tone(620, 620, 0.04, 0.12); break;
    case 'up': tone(520, 880, 0.12, 0.2, 'triangle'); break;
    case 'go': tone(1320, 1320, 0.2, 0.4); break;
    case 'end': tone(990, 990, 0.12, 0.35); tone(1320, 1320, 0.2, 0.35, 'sine', t + 0.14); break;
    case 'listen': tone(700, 1050, 0.09, 0.18, 'triangle'); break;
    default: break;
  }
}

// ------------------------------------------------------------------ Konuşma sentezi

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Doğal ses için metni cümlelere böler (ilk cümle hemen çalınabilsin); çok kısa parçaları birleştirir. */
export function splitSentences(text) {
  const raw = String(text).split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  // "12! Set tamam." — sayı tek başına (önceden hazır) çalınsın ki tam zamanında duyulsun.
  const count = raw[0]?.match(/^(\d{1,2})!$/);
  if (count && raw.length > 1) { out.push(count[1]); raw.shift(); }
  for (const p of raw) {
    if (out.length > (count ? 1 : 0) && (out[out.length - 1].length < 14 || p.length < 6)) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out.length ? out : [String(text)];
}

/**
 * Sesin doğallık puanı. Tarayıcılar aynı dil için hem eski "robotik" sesleri hem yeni nöral sesleri listeleyebilir:
 * Edge'de "Microsoft Emel/Ahmet Online (Natural)", iOS'ta indirilen "Yelda (Gelişmiş/Premium)", Chrome'da "Google Türkçe".
 */
export function voiceScore(v) {
  const n = v.name || '';
  let s = 0;
  if (/natural|neural|doğal/i.test(n)) s += 60;
  if (/premium|yüksek kalite/i.test(n)) s += 50;
  if (/enhanced|gelişmiş|geliştirilmiş|iyileştirilmiş/i.test(n)) s += 40;
  if (/google/i.test(n)) s += 25;
  if (/online/i.test(n)) s += 20;
  if (v.localService === false) s += 5;
  if (/compact|kompakt|eloquence|espeak/i.test(n)) s -= 30;
  if (/^tr[-_]tr/i.test(v.lang)) s += 2;
  return s;
}

export class Speaker {
  constructor() {
    this.synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    this.supported = Boolean(this.synth && window.SpeechSynthesisUtterance);
    this.voice = null;
    this.voiceName = '';
    this.rate = 1;
    this.volume = 1;
    this.queue = [];
    this.current = null;
    this.recent = []; // {text, tokens, start, end}
    this.onState = () => {};
    this.neural = null; // NeuralVoice (doğal ses); hazırsa sistem sesi yerine bu çalınır
    this.out = null;
    this.keep = new Set(); // Chrome: referansı tutulmayan ifadelerde onend kaybolabiliyor
    this.voices = [];
    if (this.supported) {
      const load = () => { this.voices = this.synth.getVoices(); this.pickVoice(); };
      load();
      try { this.synth.addEventListener('voiceschanged', load); } catch { this.synth.onvoiceschanged = load; }
    }
  }

  turkishVoices() {
    return this.voices.filter((v) => /^tr(-|_|$)/i.test(v.lang)).sort((a, b) => voiceScore(b) - voiceScore(a));
  }

  pickVoice(name = this.voiceName) {
    const tr = this.turkishVoices();
    this.voice = (name && this.voices.find((v) => v.name === name)) || tr[0] || null;
  }

  setVoice(name) { this.voiceName = name; this.pickVoice(name); }

  /** iOS/Safari: ilk konuşma bir kullanıcı dokunuşu içinde başlamalı. */
  unlock() {
    if (!this.supported) return;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      u.lang = 'tr-TR';
      this.synth.speak(u);
    } catch { /* yok say */ }
  }

  get speaking() { return Boolean(this.current) || this.queue.length > 0; }

  get neuralOn() { return Boolean(this.neural?.ready); }

  get available() { return this.supported || this.neuralOn; }

  /**
   * @param {string} text
   * @param {number} prio 0: sayım (meşgulse atlanır), 1: bilgi (sıraya girer), 2: önemli (alt önceliği keser), 3: acil (her şeyi keser)
   */
  speak(text, prio = 1, opts = {}) {
    if (!this.available || !text) { opts.onEnd?.(); return; }
    const item = { text: String(text), prio, onEnd: opts.onEnd };
    if (prio === 0) {
      if (this.speaking) return;
    } else if (prio >= 3) {
      this.queue = [];
      if (this.current) this.cancelCurrent();
    } else if (prio === 2) {
      this.queue = this.queue.filter((q) => q.prio >= 2);
      if (this.current && this.current.prio < 2) this.cancelCurrent();
    } else if (this.current && this.current.prio === 0) {
      this.cancelCurrent();
    }
    this.queue.push(item);
    if (this.queue.length > 4) this.queue.splice(0, this.queue.length - 4);
    if (!this.current) this.next();
  }

  next() {
    const item = this.queue.shift();
    if (!item) { this.current = null; this.onState('idle'); return; }
    const spoken = forSpeech(item.text);
    const token = {};
    this.current = { ...item, token, start: performance.now() };
    // Yankı filtresi için hem yazılan hem okunan biçimin kelimeleri (tanıyıcı "squat" da "skuat" da yazabilir).
    const rec = { text: item.text, tokens: new Set([...tokenSet(item.text), ...tokenSet(spoken)]), start: performance.now(), end: Infinity };
    this.recent.push(rec);
    if (this.recent.length > 8) this.recent.shift();
    const finish = () => {
      if (this.current?.token !== token) return;
      clearTimeout(this.watchdog);
      rec.end = performance.now();
      const cur = this.current;
      if (cur.u) this.keep.delete(cur.u);
      try { cur.src?.stop(); } catch { /* */ }
      this.current = null;
      try { item.onEnd?.(); } catch { /* yok say */ }
      this.next();
    };
    this.onState('speaking');
    if (this.neuralOn) this.playNeural(item, spoken, token, finish);
    else this.playSystem(item, spoken, token, finish);
  }

  /** Cihazın kendi seslendirme motoru (Web Speech API). */
  playSystem(item, spoken, token, finish) {
    if (!this.supported) { finish(); return; }
    const u = new SpeechSynthesisUtterance(spoken);
    u.lang = 'tr-TR';
    if (this.voice) u.voice = this.voice;
    u.rate = this.rate;
    u.volume = this.volume;
    this.current.u = u;
    this.keep.add(u);
    u.onend = finish;
    u.onerror = finish;
    // Bazı tarayıcılarda onend hiç gelmez: tahmini süre + pay sonra zorla geç.
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => { try { this.synth.cancel(); } catch { /* */ } finish(); }, (spoken.length * 110) / this.rate + 2500);
    try {
      if (this.synth.paused) this.synth.resume();
      this.synth.speak(u);
    } catch { finish(); }
  }

  /**
   * Doğal ses (Piper): cümle cümle sentezlenir; ilk cümle çalarken sonraki hazırlanır.
   * Sayılar (öncelik 0) önceden hazırlanmış olur; hazır değilse kısa beklenir, gecikirse o sayı atlanır.
   */
  async playNeural(item, spoken, token, finish) {
    const nv = this.neural;
    const live = () => this.current?.token === token;
    const parts = splitSentences(spoken);
    let i = 0;
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(finish, (spoken.length * 110) / this.rate + 9000);
    try {
      const ctx = audio();
      if (!ctx) throw new Error('ses bağlamı yok');
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), wait(400)]).catch(() => {});
      if (ctx.state !== 'running') throw new Error('ses bağlamı askıda');
      if (item.prio === 0) {
        const buf = nv.cached(spoken) || (await Promise.race([nv.get(spoken, 3), wait(700).then(() => null)]));
        if (!live()) return;
        if (buf) await this.playBuffer(buf, token);
        finish();
        return;
      }
      let pending = nv.get(parts[0], 2);
      for (; i < parts.length; i++) {
        const buf = await pending;
        if (!live()) return;
        if (i + 1 < parts.length) { pending = nv.get(parts[i + 1], 2); pending.catch(() => {}); }
        await this.playBuffer(buf, token);
        if (!live()) return;
      }
      finish();
    } catch {
      if (!live()) return;
      // Doğal ses çalınamadı: kalan kısmı cihazın kendi sesiyle söyle.
      const rest = parts.slice(i).join(' ');
      if (this.supported && rest) this.playSystem(item, rest, token, finish);
      else finish();
    }
  }

  /** Ses arabelleğini çalar; bittiğinde (ya da kesilince) çözülür. */
  playBuffer(buf, token) {
    return new Promise((resolve) => {
      const ctx = audio();
      if (!this.out || this.out.context !== ctx) {
        // Spor salonunda duyulsun: biraz yükselt, tepe noktalarını sınırlayıcıyla yumuşat.
        const gain = ctx.createGain();
        const lim = ctx.createDynamicsCompressor();
        lim.threshold.value = -9;
        lim.knee.value = 6;
        lim.ratio.value = 12;
        lim.attack.value = 0.002;
        lim.release.value = 0.12;
        gain.connect(lim).connect(ctx.destination);
        this.out = gain;
      }
      this.out.gain.value = 1.5 * this.volume;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.out);
      let done = false;
      const end = () => { if (done) return; done = true; clearTimeout(t); resolve(); };
      const t = setTimeout(end, buf.duration * 1000 + 1500);
      src.onended = end;
      if (this.current?.token === token) this.current.src = src;
      try { src.start(); } catch { end(); }
    });
  }

  /** Sık söylenen ifadeleri doğal ses için önceden hazırla (sayımlar gecikmesin). */
  prewarm(texts) {
    if (!this.neuralOn) return;
    const keys = new Set();
    for (const t of texts) for (const p of splitSentences(forSpeech(t))) keys.add(p);
    this.neural.prewarm([...keys]);
  }

  cancelCurrent() {
    const cur = this.current;
    if (!cur) return;
    this.current = null;
    clearTimeout(this.watchdog);
    const r = this.recent.find((x) => x.text === cur.text && x.end === Infinity);
    if (r) r.end = performance.now();
    if (cur.src) { try { cur.src.stop(); } catch { /* */ } }
    if (cur.u || !cur.src) { try { this.synth?.cancel(); } catch { /* */ } }
  }

  /** Söz kesme: koç hemen sussun. */
  stop() {
    this.queue = [];
    this.cancelCurrent();
    this.onState('idle');
  }

  /**
   * Yankı filtresi: hoparlörden çıkan koç sesinin mikrofona geri girip komut sanılmasını önler.
   * Tanınan metnin kelimelerinin çoğu, son birkaç saniyede koçun söylediklerinde geçiyorsa yankı say.
   */
  isEcho(text, heardAt = performance.now()) {
    const toks = [...tokenSet(text)];
    if (!toks.length) return false;
    // Kısa ifadeler ("devam", "evet") koçun az önce istediği cevap olabilir: yalnızca koç konuşurken
    // başladıysa yankı say. Uzun cümlelerde tanıyıcı gecikmesi için daha geniş pay bırak.
    const tail = toks.length <= 2 ? 400 : 1500;
    const live = this.recent.filter((r) => heardAt >= r.start - 300 && heardAt <= r.end + tail);
    if (!live.length) return false;
    const pool = new Set(live.flatMap((r) => [...r.tokens]));
    const hit = toks.filter((t) => pool.has(t)).length;
    return hit / toks.length >= 0.7;
  }
}

// ------------------------------------------------------------------ Konuşma tanıma

export class Listener {
  /**
   * @param {object} o
   * @param {(alts:{text:string,confidence:number}[], at:number) => void} o.onFinal
   * @param {(text:string, at:number) => void} [o.onInterim]
   * @param {(state:string) => void} [o.onState]  'off' | 'listening' | 'hearing' | 'blocked'
   * @param {(code:string) => void} [o.onError]
   */
  constructor(o) {
    const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
    this.SR = SR;
    this.supported = Boolean(SR);
    this.onFinal = o.onFinal;
    this.onInterim = o.onInterim ?? (() => {});
    this.onState = o.onState ?? (() => {});
    this.onError = o.onError ?? (() => {});
    this.mode = 'auto'; // 'auto' (sürekli dinleme) | 'ptt' (bas-konuş)
    this.active = false; // dinleme isteniyor mu
    this.running = false; // tanıyıcı şu an açık mı
    this.blocked = false;
    this.backoff = 300;
    this.lastFinal = { text: '', at: 0 };
    this.utterStart = 0;
  }

  make() {
    const r = new this.SR();
    r.lang = 'tr-TR';
    r.continuous = this.mode === 'auto';
    r.interimResults = true;
    r.maxAlternatives = 3;
    r.onstart = () => { this.running = true; this.backoff = 300; this.onState('listening'); };
    r.onspeechstart = () => { this.utterStart = performance.now(); this.onState('hearing'); };
    r.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (!this.utterStart) this.utterStart = performance.now();
        if (res.isFinal) {
          const alts = [];
          for (let k = 0; k < res.length; k++) alts.push({ text: res[k].transcript.trim(), confidence: res[k].confidence ?? 0 });
          const t = alts[0]?.text ?? '';
          const now = performance.now();
          if (!t || (t === this.lastFinal.text && now - this.lastFinal.at < 1500)) continue; // Android çift sonuç
          this.lastFinal = { text: t, at: now };
          const at = this.utterStart || now;
          this.utterStart = 0;
          this.onFinal(alts, at);
          if (this.mode === 'ptt') this.active = false;
        } else {
          this.onInterim(res[0].transcript, this.utterStart || performance.now());
        }
      }
    };
    r.onerror = (ev) => {
      const code = ev.error;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.blocked = true;
        this.active = false;
        this.onState('blocked');
      }
      if (code !== 'no-speech' && code !== 'aborted') this.onError(code);
      if (code === 'network' || code === 'audio-capture') this.backoff = Math.min(8000, this.backoff * 2);
    };
    r.onend = () => {
      this.running = false;
      this.rec = null;
      if (this.active && !this.blocked) {
        clearTimeout(this.restartT);
        this.restartT = setTimeout(() => this.spawn(), this.backoff);
      } else {
        this.onState(this.blocked ? 'blocked' : 'off');
      }
    };
    return r;
  }

  spawn() {
    if (!this.supported || this.running || this.rec) return;
    try {
      this.rec = this.make();
      this.rec.start();
    } catch {
      this.rec = null;
      this.restartT = setTimeout(() => { if (this.active) this.spawn(); }, 1000);
    }
  }

  start() {
    if (!this.supported || this.blocked) return false;
    this.active = true;
    this.spawn();
    return true;
  }

  stop() {
    this.active = false;
    clearTimeout(this.restartT);
    try { this.rec?.stop(); } catch { /* */ }
    if (!this.rec) this.onState('off');
  }

  /** Dinlemeyi hemen kes (sonuç beklemeden). */
  abort() {
    this.active = false;
    clearTimeout(this.restartT);
    try { this.rec?.abort(); } catch { /* */ }
  }

  setMode(mode) {
    if (mode === this.mode) return;
    const wasActive = this.active;
    this.abort();
    this.mode = mode;
    if (mode === 'auto' && wasActive) setTimeout(() => this.start(), 350);
  }

  /** Bas-konuş: tek bir cümle dinle. */
  listenOnce() {
    if (!this.supported || this.blocked) return false;
    if (this.running) return true;
    this.active = false; // tek seferlik; onend'de yeniden başlatma
    try {
      this.rec = this.make();
      this.rec.continuous = false;
      this.rec.start();
    } catch { this.rec = null; return false; }
    return true;
  }
}

// ------------------------------------------------------------------ Mikrofon seviye göstergesi + basit ses algılama

export class MicMeter {
  constructor() {
    this.stream = null;
    this.analyser = null;
    this.data = null;
    this.level = 0;
    this.noise = 0.01;
    this.voiced = false;
    this.voicedSince = 0;
    this.lastVoice = 0;
  }

  async start() {
    if (this.stream) return true;
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const ctx = audio();
      const src = ctx.createMediaStreamSource(this.stream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.data = new Float32Array(this.analyser.fftSize);
      src.connect(this.analyser);
      return true;
    } catch {
      this.stream = null;
      return false;
    }
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
    this.level = 0;
    this.voiced = false;
  }

  /** Her karede çağrılır; 0..1 seviye ve konuşma (VAD) durumunu günceller. */
  sample(now = performance.now()) {
    if (!this.analyser) { this.level *= 0.85; return this.level; }
    this.analyser.getFloatTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) sum += this.data[i] * this.data[i];
    const rms = Math.sqrt(sum / this.data.length);
    // Ortam gürültüsünü yavaşça takip et
    if (!this.voiced) this.noise = this.noise * 0.995 + Math.min(rms, 0.05) * 0.005;
    const thr = Math.max(0.015, this.noise * 3);
    const lvl = Math.min(1, rms / 0.12);
    this.level = Math.max(lvl, this.level * 0.82);
    if (rms > thr) {
      if (!this.voicedSince) this.voicedSince = now;
      if (now - this.voicedSince > 120) this.voiced = true;
      this.lastVoice = now;
    } else if (now - this.lastVoice > 450) {
      this.voiced = false;
      this.voicedSince = 0;
    }
    return this.level;
  }
}
