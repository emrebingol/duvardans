// Türkçe metin yardımcıları: küçük harfe çevirme, aksan katlama, sayı sözcükleri, süre biçimleri.

export function trLower(s) {
  return String(s ?? '').toLocaleLowerCase('tr-TR');
}

const FOLD = { 'ş': 's', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ü': 'u', 'ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u', 'é': 'e' };

/** Küçük harf + Türkçe karakterleri ASCII'ye katla + noktalama yerine boşluk. Eşleştirme için. */
export function fold(s) {
  return trLower(s)
    .replace(/[şğıöüçâîûé]/g, (c) => FOLD[c])
    .replace(/i̇/g, 'i') // birleşik noktalı i
    .replace(/[^a-z0-9.,%\s]/g, ' ')
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const UNITS = { sifir: 0, bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9 };
const TENS = { on: 10, yirmi: 20, otuz: 30, kirk: 40, elli: 50, altmis: 60, yetmis: 70, seksen: 80, doksan: 90 };
export const ORDINALS = {
  ilk: 1, birinci: 1, ikinci: 2, ucuncu: 3, dorduncu: 4, besinci: 5, altinci: 6,
  yedinci: 7, sekizinci: 8, dokuzuncu: 9, onuncu: 10,
};

/**
 * Katlanmış metindeki Türkçe sayı sözcüklerini rakama çevirir.
 * "on iki oldu" -> "12 oldu", "bir bucuk dakika" -> "1.5 dakika", "yarim dakika" -> "0.5 dakika".
 */
export function wordsToDigits(folded) {
  const toks = folded.split(' ');
  const has = (o, k) => k != null && Object.hasOwn(o, k);
  const out = [];
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    if (t === 'yarim') { out.push('0.5'); i++; continue; }
    let j = i;
    let n = 0;
    let used = false;
    // [birim] yüz? [onlar]? [birim]?
    if (has(UNITS, toks[j]) && toks[j + 1] === 'yuz') { n += UNITS[toks[j]] * 100; j += 2; used = true; }
    else if (toks[j] === 'yuz') { n += 100; j++; used = true; }
    if (has(TENS, toks[j])) { n += TENS[toks[j]]; j++; used = true; }
    if (has(UNITS, toks[j])) { n += UNITS[toks[j]]; j++; used = true; }
    if (!used) { out.push(t); i++; continue; }
    if (toks[j] === 'bucuk') { n += 0.5; j++; }
    out.push(String(n));
    i = j;
  }
  return out.join(' ').replace(/(\d+)\s*bucuk/g, (_, d) => String(Number(d) + 0.5));
}

/** Konuşma metnini eşleştirmeye hazırla: katla + sayı sözcüklerini rakama çevir. */
export function normSpeech(s) {
  return wordsToDigits(fold(s));
}

/** "1,5" ve "1.5" gibi değerleri sayıya çevirir. */
export function num(s) {
  if (s == null) return NaN;
  return Number(String(s).replace(',', '.'));
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Saniyeyi ekranda gösterilecek m:ss biçimine çevirir. */
export function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** Saniyeyi konuşma diline çevirir: 45 -> "45 saniye", 90 -> "1 dakika 30 saniye". */
export function sayDuration(sec) {
  const s = Math.round(sec);
  if (s < 60) return `${s} saniye`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (r === 0) return `${m} dakika`;
  if (r === 30 && m < 5) return `${m} buçuk dakika`;
  return `${m} dakika ${r} saniye`;
}

/** Tekrar hedefini metne çevirir: {min:12,max:15} -> "12-15". */
export function repsText(reps) {
  if (!reps) return '';
  return reps.min === reps.max ? String(reps.min) : `${reps.min}-${reps.max}`;
}

/** Konuşmada aralık: "12 ile 15". */
export function sayReps(reps) {
  if (!reps) return '';
  return reps.min === reps.max ? String(reps.min) : `${reps.min} ile ${reps.max}`;
}

export function uid() {
  return Math.random().toString(36).slice(2, 9);
}

/** Basit kelime kümesi (katlanmış), yankı filtresi ve benzerlik için. */
export function tokenSet(s) {
  return new Set(normSpeech(s).split(' ').filter(Boolean));
}

/** Kısa ve kararlı bir özet (önbellek anahtarı için). */
export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
