// Doğal ses: açık kaynak Piper Türkçe sesleri, cihazda (tarayıcıda) çalışır. Ücretsiz; ilk kullanımda bir kez indirilir.
// Ağır iş piper-worker.js içinde yapılır; burada sıra, öncelik ve ses arabelleği önbelleği yönetilir.

const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
const PHON = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/tr/tr_TR/';
const CACHE = 'tempokoc-voices-v1';

export const ASSETS = {
  ortJs: `${ORT}ort.wasm.min.js`,
  ortWasm: `${ORT}ort-wasm-simd.wasm`,
  ortWasmPlain: `${ORT}ort-wasm.wasm`,
  phonJs: `${PHON}.js`,
  phonWasm: `${PHON}.wasm`,
  phonData: `${PHON}.data`,
  sizes: { ortJs: 142930, ortWasm: 10595041, phonJs: 120714, phonWasm: 635212, phonData: 18077249 },
};

const voice = (key, label) => ({
  id: `tr_TR-${key}-medium`,
  label,
  model: `${HF}${key}/medium/tr_TR-${key}-medium.onnx`,
  config: `${HF}${key}/medium/tr_TR-${key}-medium.onnx.json`,
  size: 63201294,
});

export const NEURAL_VOICES = [
  voice('fahrettin', 'Fahrettin'),
  voice('fettah', 'Fettah'),
  voice('dfki', 'Dfki'),
];

export const NEURAL_TOTAL_MB = Math.round((Object.values(ASSETS.sizes).reduce((a, b) => a + b, 0) + 63201294) / 1e6);

export function neuralSupported() {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined' && typeof caches !== 'undefined' && typeof BigInt64Array !== 'undefined';
}

/** Ses modeli bu tarayıcıda indirilmiş mi? */
export async function isDownloaded(id) {
  const v = NEURAL_VOICES.find((x) => x.id === id);
  if (!v || typeof caches === 'undefined') return false;
  try {
    const c = await caches.open(CACHE);
    return Boolean(await c.match(v.model));
  } catch { return false; }
}

/** Ses modelini siler (çalışma zamanı dosyaları başka sesler için kalır). */
export async function removeVoice(id) {
  const v = NEURAL_VOICES.find((x) => x.id === id);
  if (!v) return;
  const c = await caches.open(CACHE);
  await c.delete(v.model);
  await c.delete(v.config);
  const left = await Promise.all(NEURAL_VOICES.map((x) => c.match(x.model)));
  if (!left.some(Boolean)) await caches.delete(CACHE);
}

const LRU_MAX = 140; // kısa ifadeler; telefonda belleği şişirmesin

export class NeuralVoice {
  /** @param {() => AudioContext} getCtx */
  constructor(getCtx) {
    this.getCtx = getCtx;
    this.worker = null;
    this.ready = false;
    this.loading = null;
    this.voiceId = '';
    this.sampleRate = 22050;
    this.lengthScale = 1;
    this.cache = new Map(); // text -> AudioBuffer
    this.jobs = new Map(); // text -> {promise, resolve, reject, prio, seq}
    this.busy = null;
    this.seq = 0;
    this.reqs = new Map(); // worker istek id -> callback
    this.failed = '';
  }

  setRate(rate) {
    const ls = 1 / Math.min(1.4, Math.max(0.8, rate || 1));
    if (Math.abs(ls - this.lengthScale) > 0.001) { this.lengthScale = ls; this.cache.clear(); }
  }

  call(msg, onProgress) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.reqs.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ ...msg, id });
    });
  }

  ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./piper-worker.js', import.meta.url));
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        for (const r of this.reqs.values()) r.onProgress?.(m.loaded, m.total);
        return;
      }
      const r = this.reqs.get(m.id);
      if (!r) return;
      this.reqs.delete(m.id);
      if (m.type === 'error') r.reject(new Error(m.message));
      else r.resolve(m);
    };
    this.worker.onerror = (e) => {
      this.failed = e.message || 'Ses işçisi çalışmadı.';
      for (const r of this.reqs.values()) r.reject(new Error(this.failed));
      this.reqs.clear();
    };
  }

  /** İşçiyi kapatır, belleği boşaltır (ör. ses silindiğinde). */
  dispose() {
    try { this.worker?.terminate(); } catch { /* */ }
    this.worker = null;
    this.ready = false;
    this.loading = null;
    this.voiceId = '';
    this.busy = null;
    this.cache.clear();
    for (const j of this.jobs.values()) j.reject(new Error('iptal'));
    this.jobs.clear();
    for (const r of this.reqs.values()) r.reject(new Error('iptal'));
    this.reqs.clear();
  }

  /** Sesi yükler (gerekirse indirir). onProgress(loadedBytes, totalBytes) */
  load(id, onProgress) {
    const v = NEURAL_VOICES.find((x) => x.id === id);
    if (!v) return Promise.reject(new Error('Bilinmeyen ses.'));
    if (this.ready && this.voiceId === id) return Promise.resolve();
    if (this.loading && this.loadingId === id) return this.loading;
    this.ready = false;
    this.failed = '';
    this.loadingId = id;
    this.ensureWorker();
    this.loading = this.call({ type: 'init', voice: v, assets: ASSETS }, onProgress)
      .then((m) => {
        this.sampleRate = m.sampleRate;
        this.voiceId = id;
        this.cache.clear();
        this.ready = true;
        this.pump();
      })
      .catch((err) => { this.failed = err.message; throw err; })
      .finally(() => { this.loading = null; });
    return this.loading;
  }

  cached(text) {
    const b = this.cache.get(text);
    if (b) { this.cache.delete(text); this.cache.set(text, b); }
    return b ?? null;
  }

  /** Metnin ses arabelleği. prio: 2 şimdi çalınacak, 1 sıradaki, 0 önceden hazırlık. */
  get(text, prio = 1) {
    const hit = this.cached(text);
    if (hit) return Promise.resolve(hit);
    let job = this.jobs.get(text);
    if (job) { job.prio = Math.max(job.prio, prio); return job.promise; }
    job = { prio, seq: ++this.seq };
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    this.jobs.set(text, job);
    this.pump();
    return job.promise;
  }

  prewarm(texts) {
    for (const t of texts) this.get(t, 0).catch(() => {});
  }

  /** Bekleyen hazırlıkları iptal et (ör. antrenman bitti). */
  dropPrewarm() {
    for (const [t, j] of this.jobs) if (j.prio === 0 && j !== this.busy) { this.jobs.delete(t); j.reject(new Error('iptal')); }
  }

  pump() {
    if (this.busy || !this.ready) return;
    let best = null;
    let bestText = null;
    for (const [t, j] of this.jobs) {
      if (!best || j.prio > best.prio || (j.prio === best.prio && j.seq < best.seq)) { best = j; bestText = t; }
    }
    if (!best) return;
    this.busy = best;
    this.call({ type: 'synth', text: bestText, lengthScale: this.lengthScale })
      .then((m) => {
        const ctx = this.getCtx();
        const buf = ctx.createBuffer(1, m.pcm.length, m.sampleRate);
        buf.copyToChannel(m.pcm, 0);
        this.cache.set(bestText, buf);
        if (this.cache.size > LRU_MAX) this.cache.delete(this.cache.keys().next().value);
        best.resolve(buf);
      })
      .catch((err) => best.reject(err))
      .finally(() => {
        this.jobs.delete(bestText);
        this.busy = null;
        this.pump();
      });
  }
}
