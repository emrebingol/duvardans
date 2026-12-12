// "Koçla Planla" modu için çevrimdışı planlayıcı: kısa görüşme cevabını çözümler ve
// süre / yer / ekipman / odak / ağrı bilgisine göre ısınma + ana bölüm + soğumadan oluşan bir program kurar.
// Yapay zekâ anahtarı varsa bu iş koça bırakılır; yoksa (ya da hata olursa) bu planlayıcı kullanılır.

import { normSpeech, clamp } from './text.js';
import { makeExercise } from './parser.js';
import { uid } from './text.js';

const has = (t, rx) => rx.test(t);
const W = (p) => new RegExp(`(?<![a-z0-9])(?:${p})(?![a-z])`);

/** Görüşme cevabını çözümler. Eksik bilgiler `missing` içinde döner. */
export function parseInterview(text, prev = {}) {
  const t = normSpeech(text);
  const r = { minutes: prev.minutes ?? null, location: prev.location ?? null, equipment: new Set(prev.equipment ?? []), focus: prev.focus ?? null, avoid: new Set(prev.avoid ?? []), noJump: prev.noJump ?? false, equipmentKnown: prev.equipmentKnown ?? false };

  // Süre
  let m = t.match(/(\d+(?:\.\d+)?)\s*saat\w*/);
  if (m) r.minutes = Math.round(Number(m[1]) * 60);
  m = t.match(/(\d+(?:\.\d+)?)\s*(?:dakika\w*|dakka\w*|dk)(?![a-z])/);
  if (m) r.minutes = Math.round(Number(m[1]) + (r.minutes && /saat/.test(t) ? r.minutes : 0));
  if (/ceyrek saat/.test(t)) r.minutes = 15;
  if (r.minutes == null) { m = t.match(/(?<![\d.])(\d{2,3})(?![\d.])/); if (m && Number(m[1]) >= 10 && Number(m[1]) <= 180) r.minutes = Number(m[1]); }

  // Yer
  if (has(t, W('salon\\w*|spor salon\\w*|gym|fitness|spor merkez\\w*'))) r.location = 'gym';
  else if (has(t, W('ev\\w*|oda\\w*|salonda degil'))) r.location = 'home';
  else if (has(t, W('park\\w*|disari\\w*|acik hava\\w*|bahce\\w*|sahil\\w*'))) r.location = 'outdoor';
  else if (has(t, W('otel\\w*'))) r.location = 'hotel';
  else if (has(t, W('ofis\\w*|is yeri\\w*|isyeri\\w*'))) r.location = 'office';

  // Ekipman
  const eq = [
    ['dumbbell', 'dambil\\w*|dumbbell\\w*|dambel\\w*|agirlik\\w*'],
    ['barbell', 'halter\\w*|barbell\\w*|olimpik bar'],
    ['kettlebell', 'kettlebell\\w*|kettle\\w*|girya\\w*'],
    ['band', 'lastik\\w*|direnc bandi\\w*|band\\w*|bant\\w*|elastik\\w*'],
    ['pullup', 'barfiks\\w*|pull ?up\\w*|asilma demir\\w*'],
    ['bench', 'bench|sehpa\\w*|bank\\w*|sandalye\\w*|basamak\\w*|step\\w*'],
    ['rope', 'atlama ipi\\w*|ip atla\\w*|ip'],
    ['machine', 'makine\\w*|kablo\\w*|cable'],
    ['mat', 'mat|minder\\w*|yoga mati\\w*'],
  ];
  for (const [k, p] of eq) if (has(t, W(p))) { r.equipment.add(k); r.equipmentKnown = true; }
  if (has(t, W('ekipman yok|ekipmansiz|malzeme yok|hicbir sey yok|hicbir ekipman|hic yok|yok|vucut agirligi\\w*|sadece vucut'))) r.equipmentKnown = true;
  if (r.location === 'gym' && !r.equipmentKnown) { for (const k of ['dumbbell', 'barbell', 'machine', 'bench', 'pullup', 'kettlebell', 'mat']) r.equipment.add(k); r.equipmentKnown = true; }

  // Ağrı / kaçınılacak bölgeler
  const painCtx = has(t, W('agri\\w*|sakat\\w*|sorun\\w*|hassas\\w*|ameliyat\\w*|incin\\w*|zorlaniyor|rahatsiz\\w*|fitik\\w*|menisk\\w*'));
  const parts = [['knee', 'diz\\w*|menisk\\w*'], ['back', 'bel\\w*|fitik\\w*|sirtim\\w*'], ['shoulder', 'omuz\\w*'], ['wrist', 'bilek\\w*'], ['neck', 'boyn\\w*|boyun\\w*']];
  if (painCtx) for (const [k, p] of parts) if (has(t, W(p))) r.avoid.add(k);
  if (has(t, W('sessiz\\w*|komsu\\w*|ziplamadan|ziplamasiz|ziplama olmasin|alt kat\\w*'))) r.noJump = true;

  // Odak
  if (has(t, W('ust vucut|gogus\\w*|sirt\\w*|omuz\\w*|kol\\w*|biceps|triceps|pazi'))) r.focus = painCtx && r.avoid.has('shoulder') ? r.focus : 'upper';
  if (has(t, W('bacak\\w*|alt vucut|kalca\\w*|basen\\w*|baldir\\w*|glute\\w*'))) r.focus = r.focus === 'upper' ? 'full' : 'lower';
  if (has(t, W('karin\\w*|core|merkez bolge\\w*|six pack'))) r.focus = r.focus ?? 'core';
  if (has(t, W('kardiyo\\w*|yag yak\\w*|kondisyon\\w*|terlemek|nabiz\\w*'))) r.focus = 'cardio';
  if (has(t, W('tum vucut|full body|her yer\\w*|genel'))) r.focus = 'full';

  const missing = [];
  if (r.minutes == null) missing.push('minutes');
  if (r.location == null && !r.equipmentKnown) missing.push('location');
  return { ...r, equipment: [...r.equipment], avoid: [...r.avoid], missing };
}

// --- Hareket kütüphanesi --------------------------------------------------------------
// eq: gereken ekipmanlardan biri (boş = ekipmansız). all: hepsi gerekir.
// risk: kaçınılacak bölge etiketleri. jump: zıplamalı.
const LIB = [
  { n: 'Vücut ağırlığıyla squat', p: 'squat', reps: [12, 15], risk: ['knee'], note: 'Topuklar yerde, dizler ayak uçlarıyla aynı yönde.' },
  { n: 'Goblet squat', p: 'squat', eq: ['dumbbell', 'kettlebell'], reps: [10, 12], ecc: 3, risk: ['knee'], note: 'Ağırlığı göğsünde tut, gövde dik; 3 saniyede in.' },
  { n: 'Barbell squat', p: 'squat', eq: ['barbell'], reps: [6, 8], rest: 120, risk: ['knee', 'back'], note: 'Isınma setleriyle başla; sırt nötr.' },
  { n: 'Leg press', p: 'squat', eq: ['machine'], reps: [10, 12], risk: ['knee'], note: 'Belini koltuktan kaldırma.' },
  { n: 'Geri lunge', p: 'lunge', reps: [8, 10], side: true, risk: ['knee'], note: 'Ön diz ayak bileğinin üstünde kalsın.' },
  { n: 'Dambılla geri lunge', p: 'lunge', eq: ['dumbbell'], reps: [8, 10], side: true, risk: ['knee'], note: 'Gövde dik, adımlar kontrollü.' },
  { n: 'Step-up', p: 'lunge', eq: ['bench'], reps: [8, 10], side: true, risk: ['knee'], note: 'Sağlam bir basamak/sandalye kullan; topuktan it.' },
  { n: 'Glute bridge', p: 'hinge', reps: [12, 15], top: 1, note: 'Tepede kalçayı 1 saniye sık.' },
  { n: 'Dambıl Romanian deadlift', p: 'hinge', eq: ['dumbbell', 'kettlebell'], reps: [10, 12], ecc: 3, risk: ['back'], note: 'Sırt düz, kalçayı geriye it, ağırlık bacaklara yakın.' },
  { n: 'Kettlebell swing', p: 'hinge', eq: ['kettlebell'], reps: [15, 15], risk: ['back'], note: 'Gücü kalçadan al, kollarla kaldırma.' },
  { n: 'Barbell Romanian deadlift', p: 'hinge', eq: ['barbell'], reps: [8, 10], ecc: 3, rest: 90, risk: ['back'], note: 'Sırt nötr, bar bacaklara yakın.' },
  { n: 'Lastikle good morning', p: 'hinge', eq: ['band'], reps: [12, 15], risk: ['back'], note: 'Kalçadan menteşe hareketi, sırt düz.' },
  { n: 'Tek bacak glute bridge', p: 'hinge2', reps: [8, 10], side: true, note: 'Kalça seviyesini koru.' },
  { n: 'Şınav', p: 'push', reps: [8, 12], risk: ['shoulder', 'wrist'], note: 'Gövde düz bir çizgi; zorlanırsan dizde yap.' },
  { n: 'Dambıl bench press', p: 'push', eq: ['dumbbell'], all: ['dumbbell', 'bench'], reps: [8, 12], ecc: 3, risk: ['shoulder'], note: 'Kürek kemiklerini sıkıştır, 3 saniyede indir.' },
  { n: 'Dambıl floor press', p: 'push', eq: ['dumbbell'], reps: [10, 12], risk: ['shoulder'], note: 'Dirsekler yere hafifçe değsin, gövdeye 45° açı.' },
  { n: 'Lastikle göğüs press', p: 'push', eq: ['band'], reps: [12, 15], risk: ['shoulder'], note: 'Lastiği arkandan sabitle, kontrollü it.' },
  { n: 'Bench press', p: 'push', eq: ['barbell'], all: ['barbell', 'bench'], reps: [6, 8], rest: 120, risk: ['shoulder'], note: 'Isınma setleriyle başla; mümkünse yanında biri olsun.' },
  { n: 'Makinede chest press', p: 'push', eq: ['machine'], reps: [10, 12], risk: ['shoulder'], note: 'Omuzlar geride, kontrollü dönüş.' },
  { n: 'Dambıl omuz press', p: 'vpush', eq: ['dumbbell', 'kettlebell'], reps: [8, 10], risk: ['shoulder', 'back'], note: 'Karnı sık, beli kavislendirme.' },
  { n: 'Pike şınav', p: 'vpush', reps: [6, 10], risk: ['shoulder', 'wrist'], note: 'Kalça yukarıda, baş ellerin arasına iner.' },
  { n: 'Tek kol dambıl row', p: 'pull', eq: ['dumbbell', 'kettlebell'], reps: [10, 12], side: true, top: 1, note: 'Dirseği kalçana doğru çek, omuz kulaktan uzak.' },
  { n: 'Lastikle row', p: 'pull', eq: ['band'], reps: [12, 15], top: 1, note: 'Tepede kürek kemiklerini 1 saniye sık.' },
  { n: 'Kablo row', p: 'pull', eq: ['machine'], reps: [10, 12], top: 1, note: 'Gövde sabit, dirsekler geriye.' },
  { n: 'Barbell row', p: 'pull', eq: ['barbell'], reps: [8, 10], risk: ['back'], note: 'Sırt düz, bar göbeğe doğru.' },
  { n: 'Yüzüstü Y-T kaldırma', p: 'pull', reps: [10, 12], top: 1, note: 'Başparmaklar yukarı, kollar kontrollü.' },
  { n: 'Barfiks (gerekirse negatif)', p: 'vpull', eq: ['pullup'], reps: [4, 8], risk: ['shoulder'], note: 'Çekemiyorsan zıplayıp 3-4 saniyede in.' },
  { n: 'Lat pulldown', p: 'vpull', eq: ['machine'], reps: [10, 12], note: 'Barı göğsün üst kısmına çek.' },
  { n: 'Lastikle pull-apart', p: 'vpull', eq: ['band'], reps: [15, 15], note: 'Kollar düz, kürek kemiklerini sık.' },
  { n: 'Dambıl biceps curl', p: 'arm', eq: ['dumbbell'], reps: [10, 12], ecc: 3, note: 'Dirsekler gövdeye yakın, sallanmadan.' },
  { n: 'Lastikle biceps curl', p: 'arm', eq: ['band'], reps: [12, 15], note: 'Dirsekler sabit.' },
  { n: 'Sandalye dips', p: 'arm2', eq: ['bench'], reps: [8, 12], risk: ['shoulder', 'wrist'], note: 'Omuzlar kulaktan uzak, dirsekler geriye.' },
  { n: 'Dambıl lateral raise', p: 'arm2', eq: ['dumbbell'], reps: [12, 15], risk: ['shoulder'], note: 'Hafif ağırlık, omuz hizasına kadar.' },
  { n: 'Plank', p: 'core', dur: 40, risk: ['wrist'], note: 'Ön kollar yerde, kalça düşmesin.' },
  { n: 'Dead bug', p: 'core2', reps: [8, 10], side: true, note: 'Bel yere yapışık, yavaş uzat.' },
  { n: 'Yan plank', p: 'core3', dur: 25, side: true, risk: ['shoulder'], note: 'Kalça yukarıda, vücut tek çizgi.' },
  { n: 'Bird dog', p: 'core3', reps: [8, 10], side: true, note: 'Kalça sabit, yavaş uzan.' },
  { n: 'Asılı diz çekme', p: 'core2', eq: ['pullup'], reps: [8, 12], risk: ['shoulder'], note: 'Sallanmadan, karından çek.' },
  { n: 'Jumping jack', p: 'cardio', dur: 30, jump: true, risk: ['knee'], note: 'Rahat bir ritim.' },
  { n: 'Mountain climber', p: 'cardio', dur: 30, risk: ['wrist', 'shoulder'], note: 'Kalça omuz hizasında.' },
  { n: 'Burpee', p: 'cardio', reps: [8, 10], jump: true, risk: ['knee', 'back', 'wrist'], note: 'Kendi temponda, iniş yumuşak.' },
  { n: 'Yerinde yüksek diz yürüyüşü', p: 'cardio', dur: 40, note: 'Zıplamadan, kollar aktif.' },
  { n: 'İp atlama', p: 'cardio', eq: ['rope'], dur: 45, jump: true, risk: ['knee'], note: 'Ayak uçlarında, alçak zıpla.' },
];

const WARMUP = [
  { n: 'Yerinde yürüyüş, kollar serbest', dur: 60 },
  { n: 'Kol çevirme (ileri ve geri)', dur: 30 },
  { n: 'Kalça çevirme', dur: 30 },
  { n: 'Kedi-deve', dur: 30, risk: ['wrist'] },
  { n: 'Hafif tempolu squat', dur: 30, risk: ['knee'] },
  { n: 'Jumping jack', dur: 30, jump: true, risk: ['knee'] },
  { n: 'Inchworm (yürüyerek plank)', dur: 30, risk: ['wrist', 'back'] },
  { n: 'Yerinde yüksek diz yürüyüşü', dur: 30 },
  { n: 'Göğüs açma (kollar yana)', dur: 30 },
];
const COOLDOWN = [
  { n: 'Kalça fleksör esneme', dur: 30, side: true },
  { n: 'Arka bacak (hamstring) esneme', dur: 30, side: true },
  { n: 'Göğüs ve omuz esneme', dur: 30 },
  { n: 'Çocuk pozu', dur: 45 },
  { n: 'Derin nefes, yavaş nefes ver', dur: 60 },
  { n: 'Quadriceps esneme', dur: 30, side: true },
];

const ORDER = {
  full: ['squat', 'push', 'hinge', 'pull', 'lunge', 'core', 'vpush', 'core2', 'vpull', 'arm'],
  upper: ['push', 'pull', 'vpush', 'vpull', 'arm', 'core', 'arm2', 'core2'],
  lower: ['squat', 'hinge', 'lunge', 'hinge2', 'core', 'core2', 'squat', 'core3'],
  core: ['core', 'squat', 'core2', 'push', 'core3', 'hinge', 'pull'],
  cardio: ['cardio', 'squat', 'push', 'cardio', 'hinge', 'core', 'cardio', 'pull'],
};

function available(e, eqSet) {
  if (e.all && !e.all.every((x) => eqSet.has(x))) return false;
  if (!e.eq || e.eq.length === 0) return true;
  return e.eq.some((x) => eqSet.has(x));
}
function allowed(e, avoid, noJump) {
  if (noJump && e.jump) return false;
  return !(e.risk ?? []).some((r) => avoid.has(r));
}

/**
 * @param {{minutes:number, location?:string, equipment?:string[], focus?:string, avoid?:string[], noJump?:boolean}} info
 * @returns program (tek gün)
 */
export function buildPlan(info) {
  const minutes = clamp(Math.round(info.minutes ?? 30), 8, 120);
  const eqSet = new Set(info.equipment ?? []);
  const avoid = new Set(info.avoid ?? []);
  const noJump = Boolean(info.noJump) || info.location === 'hotel' || info.location === 'office';
  const focus = ORDER[info.focus] ? info.focus : 'full';

  const warmMin = clamp(Math.round(minutes * 0.15), 3, 8);
  const coolMin = clamp(Math.round(minutes * 0.1), 2, 5);
  const mainSec = (minutes - warmMin - coolMin) * 60;
  const items = [];

  // Isınma
  const warm = WARMUP.filter((e) => allowed(e, avoid, noJump)).slice(0, clamp(Math.round(warmMin * 1.2), 3, 6));
  const each = Math.max(30, Math.round((warmMin * 60) / warm.length / 15) * 15);
  warm.forEach((e, i) => {
    items.push(makeExercise({ name: e.n, phase: 'warmup', sets: 1, duration: { min: each, max: each }, rest: 0, note: i === 0 ? 'Rahat bir tempo; nabzı yavaşça yükselt.' : '' }));
  });
  let left;

  // Ana bölüm: hareketleri seç
  const circuitMode = minutes <= 20 || focus === 'cardio';
  const baseRest = info.location === 'gym' ? 90 : 60;
  const nTarget = circuitMode ? (minutes <= 12 ? 4 : 5) : clamp(Math.round(mainSec / (3 * (45 + baseRest))), 3, 7);
  const chosen = [];
  const usedNames = new Set();
  const pick = (pattern) => {
    const c = LIB.filter((e) => e.p === pattern && !usedNames.has(e.n) && available(e, eqSet) && allowed(e, avoid, noJump));
    // Ekipmanlı varyantı tercih et (yük artırılabilir)
    c.sort((a, b) => (b.eq?.length ? 1 : 0) - (a.eq?.length ? 1 : 0));
    return c[0];
  };
  for (const p of ORDER[focus]) {
    if (chosen.length >= nTarget) break;
    let e = pick(p);
    if (!e && p === 'squat') e = pick('hinge') ?? pick('hinge2');
    if (!e && p === 'lunge') e = pick('hinge2');
    if (!e && p === 'push') e = pick('core2');
    if (e) { chosen.push(e); usedNames.add(e.n); }
  }
  // Gerekirse çekirdek hareketlerle tamamla
  for (const p of ['core', 'core2', 'core3', 'hinge2', 'pull', 'hinge']) {
    if (chosen.length >= nTarget) break;
    const e = pick(p);
    if (e) { chosen.push(e); usedNames.add(e.n); }
  }

  const gym = info.location === 'gym';
  if (circuitMode) {
    const per = chosen.length * (45 + 15) + 60;
    const rounds = clamp(Math.round(mainSec / per), 2, 5);
    const cid = uid();
    for (const e of chosen) {
      items.push(toExercise(e, { circuit: cid, circuitRounds: rounds, sets: rounds, circuitRest: 60, rest: 15, short: true }));
    }
  } else {
    const perEx = mainSec / chosen.length;
    for (const e of chosen) {
      const rest = e.rest ?? (gym ? 90 : 60);
      const sets = clamp(Math.floor(perEx / (45 + rest)), 3, 4);
      items.push(toExercise(e, { sets, rest }));
    }
  }

  // Soğuma
  left = coolMin * 60;
  for (let i = 0; left > 0; i++) {
    const e = COOLDOWN[i % COOLDOWN.length];
    const d = Math.min(e.dur, left);
    if (d < 20) break;
    items.push(makeExercise({ name: e.n, phase: 'cooldown', sets: 1, duration: { min: d, max: d }, perSide: Boolean(e.side), rest: 0 }));
    left -= e.side ? d * 2 : d;
  }

  const focusName = { full: 'Tüm vücut', upper: 'Üst vücut', lower: 'Alt vücut', core: 'Merkez bölge', cardio: 'Kondisyon' }[focus];
  return {
    title: `${focusName} · ${minutes} dk`,
    days: [{ name: `${focusName} · ${minutes} dk`, defaultRest: gym ? 90 : 60, items }],
    warnings: [],
    meta: { minutes, warmMin, coolMin, circuit: circuitMode },
  };
}

function toExercise(e, o) {
  const ex = makeExercise({
    name: e.n,
    phase: 'main',
    sets: o.sets,
    reps: e.reps ? { min: e.reps[0], max: e.reps[1] } : null,
    duration: e.dur ? { min: e.dur, max: e.dur } : null,
    rest: o.rest,
    perSide: Boolean(e.side),
    tempo: e.ecc || e.top ? { ecc: e.ecc ?? 0, pauseBottom: 0, con: 0, pauseTop: e.top ?? 0 } : null,
    note: e.note ?? '',
  });
  if (o.circuit) Object.assign(ex, { circuit: o.circuit, circuitRounds: o.circuitRounds, circuitRest: o.circuitRest });
  return ex;
}

/** Planı tek cümleyle anlatır. */
export function describePlan(prog) {
  const d = prog.days[0];
  const main = d.items.filter((x) => x.phase === 'main');
  const warm = prog.meta?.warmMin;
  const cool = prog.meta?.coolMin;
  const names = main.map((x) => x.name.toLocaleLowerCase('tr-TR'));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} ve ${names.at(-1)}` : names[0];
  const body = prog.meta?.circuit
    ? `${main[0]?.circuitRounds ?? 3} tur devre: ${list}`
    : `${main.length} hareket: ${list}`;
  return `Planım şöyle: ${warm ? `${warm} dakika ısınma, ` : ''}ardından ${body}${cool ? `, sonunda ${cool} dakika esneme` : ''}.`;
}
