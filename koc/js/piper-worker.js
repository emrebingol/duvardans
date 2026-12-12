/* TempoKoç doğal ses işçisi: açık kaynak Piper (VITS) Türkçe seslerini tarayıcıda, cihaz üzerinde çalıştırır.
 * Ana iş parçacığını kilitlememek için ayrı bir Web Worker'da çalışır; sayım ve zamanlayıcılar etkilenmez.
 * İndirilen dosyalar Cache Storage'da tutulur: bir kez indirilir, sonra internetsiz çalışır.
 *
 * Mesajlar:
 *   → {type:'init', id, voice:{id, model, config}, assets:{ortJs, ortWasm, phonJs, phonWasm, phonData}}
 *   ← {type:'progress', loaded, total}   (indirme ilerlemesi, bayt)
 *   ← {type:'ready', id, sampleRate}
 *   → {type:'synth', id, text, lengthScale}
 *   ← {type:'audio', id, pcm:Float32Array, sampleRate}
 *   ← {type:'error', id, message}
 */
/* eslint-disable no-restricted-globals */
'use strict';

const CACHE = 'tempokoc-voices-v1';

let session = null;
let config = null;
let phonModule = null; // derlenmiş WebAssembly.Module
let phonData = null; // espeak-ng veri paketi (ArrayBuffer)
let loadedVoice = null;
let progressBase = 0;
let progressTotal = 0;

function post(msg, transfer) { self.postMessage(msg, transfer || []); }

/** URL'yi önbellekten ya da ağdan getirir; ağdan gelirse önbelleğe yazar. İlerlemeyi bildirir. */
async function bytes(url, expected = 0) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) {
    const buf = await hit.arrayBuffer();
    progressBase += expected || buf.byteLength;
    post({ type: 'progress', loaded: progressBase, total: progressTotal });
    return buf;
  }
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok) throw new Error(`İndirilemedi (${res.status}): ${url.split('/').pop()}`);
  const total = Number(res.headers.get('content-length')) || expected;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  let last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    const now = Date.now();
    if (now - last > 150) { last = now; post({ type: 'progress', loaded: progressBase + got, total: progressTotal }); }
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  progressBase += Math.max(got, total && got < total ? total : got);
  post({ type: 'progress', loaded: progressBase, total: progressTotal });
  try {
    await cache.put(url, new Response(out, { headers: { 'content-type': res.headers.get('content-type') || 'application/octet-stream' } }));
  } catch (e) {
    // Depolama dolu olabilir: ses yine çalışır, yalnızca bir dahaki sefere yeniden iner.
  }
  return out.buffer;
}

function blobUrl(buf, type) { return URL.createObjectURL(new Blob([buf], { type })); }

async function init(m) {
  const a = m.assets;
  const v = m.voice;
  const z = a.sizes || {};
  progressBase = 0;
  progressTotal = (self.ort ? 0 : (z.ortJs || 0) + (z.ortWasm || 0))
    + (self.createPiperPhonemize ? 0 : (z.phonJs || 0) + (z.phonWasm || 0) + (z.phonData || 0))
    + (loadedVoice === v.id ? 0 : (v.size || 0) + 6000);

  if (!self.ort) {
    importScripts(blobUrl(await bytes(a.ortJs, a.sizes?.ortJs), 'text/javascript'));
    // GitHub Pages çapraz köken yalıtımı sunmaz: tek iş parçacığı, SIMD'li wasm.
    self.ort.env.wasm.numThreads = 1;
    self.ort.env.wasm.proxy = false;
    self.ort.env.wasm.wasmPaths = { 'ort-wasm-simd.wasm': blobUrl(await bytes(a.ortWasm, a.sizes?.ortWasm), 'application/wasm'), 'ort-wasm.wasm': a.ortWasmPlain };
  }
  if (!self.createPiperPhonemize) {
    importScripts(blobUrl(await bytes(a.phonJs, a.sizes?.phonJs), 'text/javascript'));
    phonModule = await WebAssembly.compile(await bytes(a.phonWasm, a.sizes?.phonWasm));
    phonData = await bytes(a.phonData, a.sizes?.phonData);
  }
  if (loadedVoice !== v.id) {
    config = JSON.parse(new TextDecoder().decode(await bytes(v.config)));
    const model = await bytes(v.model, v.size);
    if (session) { try { await session.release(); } catch (e) { /* */ } }
    session = await self.ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    loadedVoice = v.id;
  }
  if (self.navigator?.storage?.persist) { try { await self.navigator.storage.persist(); } catch (e) { /* */ } }
  return config.audio.sample_rate;
}

/** Metni espeak-ng ile fonemlere, sonra modelin fonem kimliklerine çevirir.
 * Fonemleyici bir kez kurulur ve tekrar kullanılır (her çağrıda yeni örnek, iPhone'da belleği gereksiz zorlar). */
let phon = null;
let phonOut = null;
async function phonemizer() {
  if (!phon) {
    phon = await self.createPiperPhonemize({
      print: (line) => { try { phonOut = JSON.parse(line).phoneme_ids; } catch (e) { /* */ } },
      printErr: () => {},
      instantiateWasm: (imports, done) => { WebAssembly.instantiate(phonModule, imports).then((inst) => done(inst)); return {}; },
      getPreloadedPackage: () => phonData,
      locateFile: (u) => u,
    });
  }
  return phon;
}

async function phonemeIds(text) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const mod = await phonemizer();
    phonOut = null;
    try {
      mod.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
    } catch (e) {
      phon = null; // bozulduysa bir dahaki sefere yeniden kur
    }
    if (phonOut) return phonOut;
    phon = null;
  }
  throw new Error('Fonemleştirme başarısız.');
}

/** Baştaki ve sondaki sessizliği kırp (sayımlar zamanında duyulsun) ve ses seviyesini eşitle (sesler farklı yüksek kaydedilmiş). */
function polish(pcm, rate) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  const thr = Math.max(0.004, peak * 0.03);
  let s = 0;
  let e = pcm.length - 1;
  while (s < e && Math.abs(pcm[s]) < thr) s++;
  while (e > s && Math.abs(pcm[e]) < thr) e--;
  const pad = Math.round(rate * 0.03);
  const out = pcm.slice(Math.max(0, s - pad), Math.min(pcm.length, e + pad));
  let sum = 0;
  for (let i = 0; i < out.length; i++) sum += out[i] * out[i];
  const rms = Math.sqrt(sum / Math.max(1, out.length));
  const gain = rms > 0 ? Math.min(0.12 / rms, 0.95 / Math.max(peak, 1e-4)) : 1;
  if (Math.abs(gain - 1) > 0.02) for (let i = 0; i < out.length; i++) out[i] *= gain;
  return out;
}

async function synth(text, lengthScale) {
  const ids = await phonemeIds(text);
  const inf = config.inference || {};
  const feeds = {
    input: new self.ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new self.ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new self.ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) * (lengthScale || 1), inf.noise_w ?? 0.8]), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new self.ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  return polish(out.output.data, config.audio.sample_rate);
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      const sampleRate = await init(m);
      post({ type: 'ready', id: m.id, sampleRate });
    } else if (m.type === 'synth') {
      if (!session) throw new Error('Ses yüklenmedi.');
      const pcm = await synth(m.text, m.lengthScale);
      post({ type: 'audio', id: m.id, pcm, sampleRate: config.audio.sample_rate }, [pcm.buffer]);
    }
  } catch (err) {
    post({ type: 'error', id: m.id, message: String(err && err.message ? err.message : err) });
  }
};
