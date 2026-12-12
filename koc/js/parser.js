// Yapıştırılan antrenman programını yapılandırılmış bir modele çevirir (çevrimdışı, kural tabanlı).
//
// Program modeli:
//   { title, days: [{ name, defaultRest, items: [Exercise] }], warnings: [string] }
// Exercise:
//   { id, name, phase: 'warmup'|'main'|'cooldown', sets, reps: {min,max}|null, amrap,
//     duration: {min,max}|null (saniye), rest: saniye|null, tempo: {ecc,pauseBottom,con,pauseTop}|null,
//     perSide, load, note, circuit: grupId|null, circuitRounds, circuitRest, assumed }

import { fold, trLower, num, uid, repsText } from './text.js';

export const PHASE_LABEL = { warmup: 'Isınma', main: 'Ana Set', cooldown: 'Soğuma' };

export function makeExercise(p = {}) {
  return {
    id: uid(),
    name: 'Hareket',
    phase: 'main',
    sets: 1,
    reps: null,
    amrap: false,
    duration: null,
    rest: null,
    tempo: null,
    perSide: false,
    load: '',
    note: '',
    circuit: null,
    circuitRounds: 0,
    circuitRest: null,
    assumed: false,
    ...p,
  };
}

/** Kısa özet: "4 × 12-15", "3 × 45 sn", "1 × 5 dk", "3 × maks." */
export function describeExercise(ex) {
  const sets = ex.circuit ? ex.circuitRounds || ex.sets : ex.sets;
  let work;
  if (ex.duration) {
    const d = ex.duration.max;
    work = d >= 60 && d % 60 === 0 ? `${d / 60} dk` : `${d} sn`;
    if (ex.duration.min !== ex.duration.max) work = `${ex.duration.min}-${ex.duration.max} sn`;
  } else if (ex.amrap) work = 'maks.';
  else work = ex.reps ? repsText(ex.reps) : '?';
  return `${sets} × ${work}${ex.perSide ? ' (her taraf)' : ''}`;
}

// Türkçe karakterleri katlayıp küçük harfe çevirir ama uzunluğu korur (indeksler orijinal metinle eşleşsin).
const SAME_LEN = { 'ş': 's', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ü': 'u', 'ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u', '×': 'x' };
function low(s) {
  const l = trLower(s);
  if (l.length !== s.length) return s.toLowerCase();
  return l.replace(/[şğıöüçâîû×]/g, (c) => SAME_LEN[c]);
}

const N = String.raw`(\d+(?:[.,]\d+)?)`;
const RANGE = String.raw`${N}(?:\s*(?:-|–|—|ile)\s*${N})?`;
const SEC = String.raw`(?:sn|saniye|sec|secs|seconds?|san|s)\.?(?![a-z])`;
const MIN = String.raw`(?:dk|dakika|dak|min|mins|minutes?|')\.?(?![a-z])`;
const TUNIT = String.raw`(sn|saniye|sec|secs|seconds?|san|s|dk|dakika|dak|min|mins|minutes?|')\.?(?![a-z])`;

function toSec(v, unit) {
  const n = num(v);
  if (!Number.isFinite(n)) return NaN;
  return /^(dk|dakika|dak|min|mins|minutes?|')$/.test(unit) ? Math.round(n * 60) : Math.round(n);
}
function rangeOf(a, b) {
  const x = num(a);
  const y = b != null ? num(b) : x;
  return { min: Math.min(x, y), max: Math.max(x, y) };
}

// Dikkat: \b Türkçe harflerle çalışmaz; low() sonrası metin ASCII'ye yakındır.
const RX = {
  tempoCode: new RegExp(String.raw`tempo\s*:?\s*([0-9x])\s*[-–/]?\s*([0-9x])\s*[-–/]?\s*([0-9x])\s*[-–/]?\s*([0-9x])(?![0-9])`, 'g'),
  tempoDash: /(?<![\d.,])(\d)-(\d|x)-(\d|x)-(\d)(?![\d-])/g,
  tempoEcc: new RegExp(String.raw`${RANGE}\s*${SEC}\s*(?:lik\s*|luk\s*)?(?:inis\w*|indir\w*|negatif\w*|eksantrik\w*|asagi\w*|in(?![a-z]))`, 'g'),
  tempoEcc2: new RegExp(String.raw`(?:inis|indirme|negatif|eksantrik)\w*\s*:?\s*${RANGE}\s*${SEC}`, 'g'),
  tempoSlow: /(?:yavas|kontrollu|kontrollu bir)\s+(?:inis\w*|indir\w*|negatif\w*)/g,
  tempoPause: new RegExp(String.raw`(?:(tepede|ustte|en ustte|yukarida|altta|en altta|asagida)\s*)?${RANGE}\s*${SEC}\s*(?:(tepede|ustte|yukarida|altta|asagida)\s*)?(bekle\w*|dur\w*|tut\w*|sik\w*|kilitle\w*|duraklat\w*|pause)`, 'g'),
  tempoCon: new RegExp(String.raw`${RANGE}\s*${SEC}\s*(?:kaldir\w*|cik\w*|yukari\w*|itis\w*|pozitif\w*|konsantrik\w*)`, 'g'),
  explosive: /patlayici\s*(?:kaldir\w*|cik\w*|itis\w*)?/g,
  rest1: new RegExp(String.raw`(?:dinlenme|dinlen|set arasi|setler arasi|tur arasi|turlar arasi|hareketler arasi|arasi|ara|rest|mola)\s*:?\s*${RANGE}\s*${TUNIT}`, 'g'),
  rest2: new RegExp(String.raw`${RANGE}\s*${TUNIT}\s*(?:dinlenme|dinlen|ara|rest|mola)(?![a-z])`, 'g'),
  load: new RegExp(String.raw`(?:@\s*)?${N}\s*(?:kg|kilo|lb|lbs)(?![a-z])|rpe\s*${N}|rir\s*\d+|%\s*\d+|\d+\s*%`, 'g'),
  setsX: new RegExp(String.raw`(\d+)\s*(?:set|sets|seri)?\s*[x*]\s*(?:(\d+)(?:\s*(?:-|–|—)\s*(\d+)|\s*\/\s*(\d+))?|(max\w*|maks\w*|tukenis\w*|amrap|failure))\s*(?:(?:tekrar|tk|rep|reps)(?![a-z])|${TUNIT})?`, 'g'),
  setsWord: /(\d+)\s*(?:set|sets|seri|tur|round|raunt)(?![a-z])/g,
  repsWord: new RegExp(String.raw`${RANGE}\s*(?:tekrar|tk|rep|reps|kez|defa)(?![a-z])`, 'g'),
  amrapWord: /(?:max\w*|maks\w*|tukenis\w*|amrap)\s*(?:tekrar(?![a-z]))?/g,
  clock: /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g,
  duration: new RegExp(String.raw`${RANGE}\s*${TUNIT}`, 'g'),
  perSide: /(?:her\s+(?:bacak|kol|taraf|yon|iki\s+taraf|biri)|sag\s*(?:ve|-|\/)\s*sol|iki\s+taraf|per\s+side|each\s+(?:side|leg|arm))/g,
};

/** Tek satırdan hareket bilgisini çıkarır. hasSpec: set/tekrar/süre bulunduysa true. */
export function parseLine(raw) {
  const text = raw;
  const l = low(text);
  const taken = new Array(text.length).fill(false);
  const r = { name: '', sets: null, reps: null, amrap: false, duration: null, rest: null, tempo: null, tempoText: [], perSide: false, load: [], notes: [], hasSpec: false, hasRest: false };

  const take = (re, fn) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(l))) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      const s = m.index;
      const e = s + m[0].length;
      if (taken.slice(s, e).some(Boolean)) continue;
      if (fn(m, text.slice(s, e).trim()) === false) continue;
      for (let i = s; i < e; i++) taken[i] = true;
    }
  };
  const tempo = () => (r.tempo ??= { ecc: 0, pauseBottom: 0, con: 0, pauseTop: 0 });
  const tv = (c) => (c === 'x' ? 0.7 : Number(c));

  take(RX.tempoCode, (m, orig) => { Object.assign(tempo(), { ecc: tv(m[1]), pauseBottom: tv(m[2]), con: tv(m[3]), pauseTop: tv(m[4]) }); r.tempoText.push(orig); });
  take(RX.tempoDash, (m, orig) => { Object.assign(tempo(), { ecc: tv(m[1]), pauseBottom: tv(m[2]), con: tv(m[3]), pauseTop: tv(m[4]) }); r.tempoText.push(orig); });
  take(RX.rest1, (m) => { const g = rangeOf(m[1], m[2]); r.rest = Math.round((toSec(g.min, m[3]) + toSec(g.max, m[3])) / 2); r.hasRest = true; });
  take(RX.rest2, (m) => { const g = rangeOf(m[1], m[2]); r.rest = Math.round((toSec(g.min, m[3]) + toSec(g.max, m[3])) / 2); r.hasRest = true; });
  const ecc = (m, orig) => { const g = rangeOf(m[1], m[2]); tempo().ecc = (g.min + g.max) / 2; r.tempoText.push(orig); };
  take(RX.tempoEcc, ecc);
  take(RX.tempoEcc2, ecc);
  take(RX.tempoSlow, (m, orig) => { tempo().ecc = Math.max(tempo().ecc, 3); r.tempoText.push(orig); });
  take(RX.tempoCon, (m, orig) => { const g = rangeOf(m[1], m[2]); tempo().con = (g.min + g.max) / 2; r.tempoText.push(orig); });
  take(RX.explosive, (m, orig) => { tempo().con = 0.8; r.tempoText.push(orig); });
  take(RX.load, (m, orig) => { r.load.push(orig.replace(/^@\s*/, '')); });

  take(RX.setsX, (m) => {
    r.sets = Number(m[1]);
    if (m[5]) r.amrap = true;
    else if (m[6]) {
      const d = { min: toSec(m[2], m[6]), max: toSec(m[3] ?? m[2], m[6]) };
      r.duration = { min: Math.min(d.min, d.max), max: Math.max(d.min, d.max) };
    } else if (m[4]) { r.reps = rangeOf(m[2], m[2]); if (Number(m[4]) === Number(m[2])) r.perSide = true; else r.reps = rangeOf(m[2], m[4]); }
    else r.reps = rangeOf(m[2], m[3]);
    r.hasSpec = true;
  });
  take(RX.setsWord, (m) => { if (r.sets != null) return false; r.sets = Number(m[1]); r.hasSpec = true; });
  take(RX.repsWord, (m) => { if (r.reps || r.duration) return false; r.reps = rangeOf(m[1], m[2]); r.hasSpec = true; });
  take(RX.amrapWord, () => { if (r.reps || r.duration || r.amrap) return false; r.amrap = true; r.hasSpec = true; });
  take(RX.tempoPause, (m, orig) => {
    const g = rangeOf(m[2], m[3]);
    const v = (g.min + g.max) / 2;
    // "Plank 30 sn tut" gibi süreli tutuşları duraklama sanma: yalnızca tekrarlı ve kısa ise tempo.
    if (!(r.reps || r.amrap) || v > 5) return false;
    const where = `${m[1] ?? ''} ${m[4] ?? ''} ${m[5]}`;
    if (/tepe|ust|yukari|sik/.test(where)) tempo().pauseTop = v; else tempo().pauseBottom = v;
    r.tempoText.push(orig);
  });
  take(RX.clock, (m) => { if (r.duration || r.reps) return false; const s = Number(m[1]) * 60 + Number(m[2]); r.duration = { min: s, max: s }; r.hasSpec = true; });
  take(RX.duration, (m) => {
    if (r.duration || r.reps || r.amrap) return false;
    const g = rangeOf(m[1], m[2]);
    r.duration = { min: toSec(g.min, m[3]), max: toSec(g.max, m[3]) };
    r.hasSpec = true;
  });
  take(RX.perSide, () => { r.perSide = true; });
  // "Tek kol row", "tek bacak RDL": taraf başına yapılır ama hareket adının parçası olarak kalır.
  if (/(?<![a-z])tek\s+(?:kol|bacak|tarafli)(?![a-z])/.test(l)) r.perSide = true;
  // "10 burpee", "15 squat": başta çıplak sayı = tekrar
  if (!r.reps && !r.duration && !r.amrap && r.sets == null) {
    const m = l.match(/^\s*(\d+)\s+(?=[a-z])/);
    if (m && !taken[m.index + m[0].indexOf(m[1])]) {
      const s0 = m.index + m[0].indexOf(m[1]);
      r.reps = rangeOf(m[1], m[1]);
      r.hasSpec = true;
      for (let i = s0; i < s0 + m[1].length; i++) taken[i] = true;
    }
  }

  // Kalan metin parçaları: ilk anlamlı parça isim, diğerleri not.
  const segs = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    if (taken[i]) { if (cur.trim()) segs.push(cur); cur = ''; } else cur += text[i];
  }
  if (cur.trim()) segs.push(cur);
  const clean = (s) => s.replace(/^[\s\-–—:·•|,;/()[\]*>+]+|[\s\-–—:·•|,;/()[\]*>+]+$/g, '').replace(/\s+/g, ' ').trim();
  const parts = segs.map(clean).filter((s) => /\p{L}{2,}/u.test(s));
  // "set", "tekrar" gibi artık kelimeleri isimden at.
  const junk = /^(?:set|sets|tekrar|tk|rep|reps|x|ve|ile|her|biri|sn|saniye|dk|dakika)$/i;
  const meaningful = parts.filter((p) => !junk.test(fold(p)));
  if (meaningful.length) {
    r.name = meaningful[0];
    r.notes = meaningful.slice(1);
  }
  return r;
}

function tempoNote(r) {
  return r.tempoText.join(', ');
}

const DAY_RX = /^(?:gun|day|antrenman|idman|seans|session|workout|hafta|program|bolum|pazartesi|sali|carsamba|persembe|cuma|cumartesi|pazar|[a-e] gunu|[a-e] programi|push|pull|legs?|ust vucut|alt vucut|tum vucut|full ?body|upper|lower)(?![a-z])/;
const PHASE_RX = [
  ['warmup', /^(?:isinma|isinma bolumu|warm ?up|hazirlik|mobilite)(?![a-z])/],
  ['cooldown', /^(?:soguma|cool ?down|esneme|stretching|kapanis|rahatlama)(?![a-z])/],
  ['main', /^(?:ana (?:set|bolum|antrenman|kisim)|ana|main|kuvvet|workout|antrenman bolumu|ana program)(?![a-z])/],
];
const CIRCUIT_RX = /(\d+)\s*(?:tur|round|raunt|devir)(?![a-z])|(?:devre|circuit|super ?set|dev set|tri ?set)/;
const NOTE_RX = /^(?:not|notlar|notes?|ipucu|ipuclari|dikkat|uyari|aciklama)(?![a-z])/;
const LABEL_RX = /^([a-h])\s*([1-9])\s*[.):-]?\s+/i; // A1. B2) gibi süperset etiketleri

/**
 * Programı ayrıştırır. Her zaman en az bir gün döndürür (gerekirse boş); uyarılar `warnings` içinde.
 */
export function parseProgram(input) {
  const out = { title: '', days: [], warnings: [] };
  let day = null;
  let phase = 'main';
  let circuit = null; // { id, rounds, rest }
  let last = null;
  let lastWasSpecless = false;
  let defaultRestGlobal = null;
  let table = null; // { cols }

  const newDay = (name, keepPhase = false) => {
    day = { name: name || `Gün ${out.days.length + 1}`, defaultRest: defaultRestGlobal, items: [] };
    out.days.push(day);
    if (!keepPhase) phase = 'main';
    circuit = null;
    last = null;
  };
  const ensureDay = () => { if (!day) newDay(out.days.length ? '' : 'Program', true); };

  const addItem = (r, origLine, opts = {}) => {
    ensureDay();
    const nm = String(r.name || opts.name || 'Hareket');
    const ex = makeExercise({
      name: nm.charAt(0).toLocaleUpperCase('tr-TR') + nm.slice(1),
      phase,
      sets: r.sets ?? (r.reps || r.amrap ? (phase === 'main' ? 3 : 1) : 1),
      reps: r.reps,
      amrap: r.amrap,
      duration: r.duration,
      rest: r.rest,
      tempo: r.tempo,
      perSide: r.perSide,
      load: r.load.join(', '),
      note: [tempoNote(r), ...r.notes].filter(Boolean).join(' · '),
    });
    if (!r.reps && !r.duration && !r.amrap) {
      if (phase === 'main') { ex.reps = { min: 10, max: 10 }; ex.sets = r.sets ?? 3; ex.assumed = true; out.warnings.push(`"${origLine.trim()}" için set/tekrar bulunamadı; ${ex.sets} × 10 varsayıldı.`); }
      else { ex.duration = { min: 30, max: 30 }; ex.assumed = true; }
    } else if (r.sets == null && phase === 'main' && !circuit && (r.reps || r.amrap)) {
      ex.assumed = true;
      out.warnings.push(`"${origLine.trim()}" için set sayısı yok; 3 set varsayıldı.`);
    }
    if (circuit) {
      ex.circuit = circuit.id;
      ex.circuitRounds = r.sets ?? circuit.rounds;
      ex.sets = ex.circuitRounds;
      ex.circuitRest = circuit.rest;
      if (circuit.label && r.sets == null) { /* süperset: set sayısı ilk elemandan */ }
    }
    day.items.push(ex);
    last = ex;
    lastWasSpecless = !r.hasSpec;
    return ex;
  };

  const lines = String(input ?? '').replace(/\r\n?/g, '\n').split('\n');
  let first = true;
  for (let rawLine of lines) {
    let line = rawLine.replace(/ /g, ' ');
    if (!line.trim()) { if (circuit && !circuit.label) circuit = null; table = null; continue; }

    // Tablo satırları (sekme ya da | ile ayrılmış)
    const isPipe = /^\s*\|/.test(line) || (line.match(/\|/g) || []).length >= 2;
    if (isPipe || line.includes('\t')) {
      const cells = (isPipe ? line.replace(/^\s*\||\|\s*$/g, '').split('|') : line.split('\t')).map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) continue; // markdown ayırıcı
      const fc = cells.map(fold);
      const nameCol = fc.findIndex((c) => /^(hareket|egzersiz|exercise|movement|hareketler|egzersizler)/.test(c));
      if (nameCol >= 0 && fc.some((c) => /^(set|sets|seri|tekrar|rep|sure)/.test(c))) {
        const col = (rx) => fc.findIndex((c) => rx.test(c));
        table = {
          name: nameCol,
          sets: col(/^(set|sets|seri)(?![a-z])/),
          reps: col(/^(tekrar|rep|reps|tk)/),
          time: col(/^(sure|time|zaman)/),
          rest: col(/^(dinlenme|rest|ara|mola)/),
          load: col(/^(agirlik|kg|weight|yuk)/),
          note: col(/^(tempo|not|notlar|notes?|aciklama|form|ipucu)/),
        };
        continue;
      }
      if (table) {
        const g = (i) => (i >= 0 ? cells[i] ?? '' : '');
        const name = g(table.name);
        if (!name) continue;
        let spec = '';
        const sets = g(table.sets).replace(/[^\d]/g, '');
        let reps = g(table.reps) || g(table.time);
        if (reps && /^\d+(\s*[-–]\s*\d+)?$/.test(reps.trim()) && table.time >= 0 && !g(table.reps)) reps += ' sn';
        if (sets && reps) spec = `${sets} x ${reps}`;
        else if (reps) spec = /\d\s*(sn|saniye|dk|dakika|s)\b/i.test(reps) ? reps : `${reps} tekrar`;
        else if (sets) spec = `${sets} set`;
        let rest = g(table.rest);
        if (rest && /^\d+$/.test(rest.trim())) rest += ' sn';
        line = [name, spec, rest ? `dinlenme ${rest}` : '', g(table.load), g(table.note) ? `· ${g(table.note)}` : ''].filter(Boolean).join(' ');
      } else {
        line = cells.filter(Boolean).join(' ');
      }
    }

    let stripped = line.trim();
    const hadMarker = /^(?:[-*•·▪▸►>+]|\d+[.)]|[a-z][.)])\s+/i.test(stripped);
    const isMdHeading = /^#{1,6}\s/.test(stripped);
    stripped = stripped.replace(/^#{1,6}\s*/, '').replace(/^(?:[-*•·▪▸►>+]|\d+[.)])\s+/, '').replace(/^\*\*(.*)\*\*$/, '$1').trim();
    let label = null;
    const lm = stripped.match(LABEL_RX);
    if (lm) { label = lm[1].toUpperCase(); stripped = stripped.slice(lm[0].length); }
    const f = fold(stripped);
    if (!f) continue;

    // Not satırı -> önceki hareketin notu
    if (NOTE_RX.test(f) && last) {
      const t = stripped.replace(/^[^:]*:\s*/, '');
      if (t && t !== stripped) last.note = [last.note, t].filter(Boolean).join(' · ');
      first = false;
      continue;
    }

    // Faz başlığı ("Isınma", "Soğuma: 5 dk esneme")
    const ph = PHASE_RX.find(([, rx]) => rx.test(f));
    if (ph && !/^\d/.test(f)) {
      const prevPhase = phase;
      phase = ph[0];
      circuit = null;
      const after = stripped.includes(':') ? stripped.slice(stripped.indexOf(':') + 1).trim() : '';
      const rr = parseLine(stripped);
      if (after) {
        // "Isınma: 5 dk ip atlama" -> tek satırlık ısınma; sonraki satırlar önceki fazda kalır
        const ra = parseLine(after);
        if (ra.hasSpec || ra.name) {
          addItem(ra.name ? ra : { ...ra, name: phase === 'warmup' ? 'Genel ısınma' : PHASE_LABEL[phase] }, after);
          if (phase === 'warmup') phase = prevPhase === 'cooldown' ? 'main' : prevPhase;
        }
      } else if (rr.hasSpec && rr.duration) {
        // "Isınma 5 dk" -> tek süreli genel ısınma
        addItem({ ...rr, name: rr.notes[0] || (phase === 'warmup' ? 'Genel ısınma' : 'Esneme') }, stripped);
        if (phase === 'warmup') phase = prevPhase === 'cooldown' ? 'main' : prevPhase;
      } else if (rr.hasRest && day) {
        day.defaultRest = rr.rest;
      }
      first = false;
      continue;
    }

    const r = parseLine(stripped);

    // Süperset etiketi (A1, A2...) -> aynı harf aynı devre
    if (label) {
      if (!circuit || circuit.label !== label) {
        ensureDay();
        circuit = { id: uid(), rounds: r.sets ?? 3, rest: null, label };
      }
    } else if (circuit?.label) {
      circuit = null;
    }

    // Devre başlığı ("3 tur:", "Devre - 4 tur")
    if (!r.reps && !r.duration && !r.amrap && CIRCUIT_RX.test(f) && (!r.name || /tur|round|raunt|devre|circuit|set/.test(fold(r.name)) || stripped.trim().endsWith(':'))) {
      const m = f.match(/(\d+)\s*(?:tur|round|raunt|devir|set)/);
      ensureDay();
      circuit = { id: uid(), rounds: m ? Number(m[1]) : 3, rest: r.rest ?? null };
      if (phase !== 'main' && !ph) phase = 'main';
      first = false;
      continue;
    }

    // Yalnızca dinlenme bilgisi olan satır
    if (r.hasRest && !r.hasSpec && (!r.name || /^(?:dinlenme|dinlen|ara|rest|mola|set arasi|setler arasi|hareketler arasi|tur arasi|turlar arasi)/.test(fold(stripped)))) {
      if (circuit) {
        circuit.rest = r.rest;
        for (const it of day.items) if (it.circuit === circuit.id) it.circuitRest = r.rest;
      } else if (day) {
        day.defaultRest = r.rest;
        for (const it of day.items) if (it.rest == null && it.phase === 'main') it.rest = r.rest;
      } else defaultRestGlobal = r.rest;
      first = false;
      continue;
    }

    // Gün başlığı
    const looksHeading = !r.hasSpec && (
      DAY_RX.test(f) || isMdHeading || /:\s*$/.test(stripped) ||
      (/^[^a-zçğıöşü]*$/.test(stripped) && /\p{Lu}{3,}/u.test(stripped) && stripped.length <= 40)
    );
    if (looksHeading && !hadMarker) {
      const name = stripped.replace(/:\s*$/, '').trim();
      if (day && day.items.length === 0) day.name = name;
      else if (!day && first && !DAY_RX.test(f) && !isMdHeading) { out.title = name; }
      else newDay(name);
      first = false;
      continue;
    }

    // Spesifikasyon var ama isim yok -> önceki (bilgisiz) harekete ait
    if (r.hasSpec && !r.name && last && lastWasSpecless) {
      const merged = parseLine(`${last.name} ${stripped}`);
      day.items.pop();
      const w = out.warnings.findIndex((x) => x.includes(`"${last.name}`));
      if (w >= 0) out.warnings.splice(w, 1);
      addItem({ ...merged, notes: [...merged.notes, ...(last.note ? [last.note] : [])] }, stripped);
      first = false;
      continue;
    }

    if (!r.hasSpec && !r.hasRest) {
      // Bilgi içermeyen satır: ısınma/soğumada süreli hareket; ana bölümde not ya da varsayılan hareket.
      if (phase !== 'main') { addItem(r.name ? r : { ...r, name: stripped }, stripped); first = false; continue; }
      // Not gibi görünen satır: küçük harfle/parantezle başlar ya da uzun bir cümledir.
      const looksNote = /^[(\p{Ll}]/u.test(stripped) || stripped.split(/\s+/).length > 5 || stripped.length > 45;
      if (last && !hadMarker && !label && looksNote) { last.note = [last.note, stripped.replace(/^\(|\)$/g, '')].filter(Boolean).join(' · '); first = false; continue; }
      if (!day && first && !hadMarker && /program|plan|hafta/i.test(f)) { out.title = stripped; first = false; continue; }
      if (!r.name) { out.warnings.push(`Anlaşılamadı: "${stripped}"`); continue; }
      addItem(r, stripped);
      first = false;
      continue;
    }

    if (!r.name) {
      if (last && r.hasSpec) {
        out.warnings.push(`İsimsiz satır atlandı: "${stripped}"`);
      } else if (!r.hasSpec) continue;
      else { addItem({ ...r, name: 'Hareket' }, stripped); }
      first = false;
      continue;
    }
    addItem(r, stripped);
    first = false;
  }

  out.days = out.days.filter((d) => d.items.length);
  // Devre turlarını eşitle (bir devredeki en yüksek set sayısı)
  for (const d of out.days) {
    const groups = {};
    for (const it of d.items) if (it.circuit) (groups[it.circuit] ??= []).push(it);
    for (const g of Object.values(groups)) {
      if (g.length < 2) { g[0].circuit = null; g[0].sets = g[0].circuitRounds || g[0].sets; continue; }
      const rounds = Math.max(...g.map((x) => x.circuitRounds || x.sets || 1));
      const rest = g.find((x) => x.circuitRest != null)?.circuitRest ?? null;
      for (const x of g) { x.circuitRounds = rounds; x.sets = rounds; x.circuitRest = rest; }
    }
  }
  return out;
}

/** Program içindeki toplam hareket/set sayısını özetler (önizleme için). */
export function summarizeDay(day) {
  const sets = day.items.reduce((a, x) => a + (x.sets || 1) * (x.perSide ? 1 : 1), 0);
  return { exercises: day.items.length, sets };
}

/** LLM ya da dış kaynaktan gelen nesneyi güvenli program modeline dönüştürür. */
export function normalizeProgram(p) {
  const out = { title: String(p?.title ?? '').slice(0, 80), days: [], warnings: [] };
  const days = Array.isArray(p?.days) ? p.days : [];
  for (const d of days.slice(0, 14)) {
    const items = [];
    for (const x of (Array.isArray(d?.exercises) ? d.exercises : Array.isArray(d?.items) ? d.items : []).slice(0, 40)) {
      const ex = normalizeExercise(x);
      if (ex) items.push(ex);
    }
    // Devre gruplarını yeniden kimliklendir
    const map = {};
    for (const it of items) if (it.circuit) it.circuit = map[it.circuit] ??= uid();
    if (items.length) out.days.push({ name: String(d?.name ?? `Gün ${out.days.length + 1}`).slice(0, 60), defaultRest: posInt(d?.default_rest_sec ?? d?.defaultRest, 5, 600), items });
  }
  return out;
}

function posInt(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(Math.min(hi, Math.max(lo, n)));
}

export function normalizeExercise(x) {
  if (!x || typeof x !== 'object') return null;
  const name = String(x.name ?? '').trim().slice(0, 60);
  if (!name) return null;
  const phase = ['warmup', 'main', 'cooldown'].includes(x.phase) ? x.phase : 'main';
  const rmin = posInt(x.reps_min ?? x.reps?.min, 1, 100);
  const rmax = posInt(x.reps_max ?? x.reps?.max, 1, 100) ?? rmin;
  const dsec = posInt(x.duration_sec ?? x.duration?.max, 5, 3600);
  const amrap = Boolean(x.amrap) && !dsec;
  const t = x.tempo && typeof x.tempo === 'object' ? x.tempo : null;
  const tnum = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(10, n) : 0; };
  const tempo = t ? { ecc: tnum(t.eccentric_sec ?? t.ecc), pauseBottom: tnum(t.pause_bottom_sec ?? t.pauseBottom), con: tnum(t.concentric_sec ?? t.con), pauseTop: tnum(t.pause_top_sec ?? t.pauseTop) } : null;
  const ex = makeExercise({
    id: typeof x.id === 'string' && x.id ? x.id : uid(),
    name,
    phase,
    sets: posInt(x.sets, 1, 20) ?? 1,
    reps: dsec || amrap ? null : rmin ? { min: Math.min(rmin, rmax), max: Math.max(rmin, rmax) } : { min: 10, max: 10 },
    amrap,
    duration: dsec ? { min: posInt(x.duration_min_sec, 5, 3600) ?? dsec, max: dsec } : null,
    rest: posInt(x.rest_sec ?? x.rest, 0, 600),
    tempo: tempo && tempo.ecc + tempo.con + tempo.pauseBottom + tempo.pauseTop > 0 ? tempo : null,
    perSide: Boolean(x.per_side ?? x.perSide),
    load: String(x.load ?? '').slice(0, 40),
    note: String(x.note ?? '').slice(0, 160),
    circuit: x.circuit_group ? String(x.circuit_group) : x.circuit ? String(x.circuit) : null,
  });
  if (ex.circuit) { ex.circuitRounds = ex.sets; ex.circuitRest = posInt(x.circuit_rest_sec ?? x.circuitRest, 0, 600); }
  return ex;
}
