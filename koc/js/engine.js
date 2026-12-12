// Antrenman motoru: tüm zamanlama (geri sayım, tempo sayacı, dinlenme, set geçişleri) burada,
// yerel ve deterministik olarak çalışır. Yapay zekâ gecikmesi sayımı asla bozmaz; koç (LLM) yalnızca
// programı düzenler ve sorulara cevap verir.
//
// Durumlar (sub):
//   ready  : kullanıcıdan "hazırım" bekleniyor (ana bölüm setleri)
//   intro  : hareket anonsu (ısınma/soğuma/devre geçişlerinde otomatik başlar)
//   lead   : 3-2-1-başla
//   work   : tekrar sayımı ya da süreli çalışma
//   switch : tek taraflı harekette taraf değişimi
//   rest   : dinlenme
//   done   : tamamlandı

import { PHASE_LABEL, makeExercise } from './parser.js';
import { sayDuration, sayReps, repsText, clamp, ordinalWord, capFirst } from './text.js';

const LEAD_SEC = 3;
const SWITCH_SEC = 2;

/** Notu sesli okunabilir hale getirir: "3-4 sn iniş" -> "3 ile 4 saniye iniş". */
export function speakable(s) {
  return String(s ?? '')
    .replace(/(?:tempo\s*:?\s*)?(?<![\d-])(\d|x)\s*[-–]\s*(\d|x)\s*[-–]\s*(\d|x)\s*[-–]\s*(\d|x)(?![\d-])(?:\s+tempo(?![a-zçğıöşü]))?/gi, sayTempo)
    .replace(/(\d+)\s*[-–]\s*(\d+)/g, '$1 ile $2')
    .replace(/(\d)\s*(?:sn|s)\b\.?/gi, '$1 saniye')
    .replace(/(\d)\s*dk\b\.?/gi, '$1 dakika')
    .replace(/(\d)\s*kg\b/gi, '$1 kilo')
    .replace(/(\d)\s*[x×]\s*(\d)/gi, '$1 kere $2')
    .replace(/\s*[·•|]\s*/g, '. ')
    .replace(/\bRPE\b/g, 'R P E')
    .trim();
}

/** "3-1-1-0" -> "tempo: 3 saniye iniş, 1 saniye altta bekle, 1 saniye kalkış" */
function sayTempo(_, a, b, c, d) {
  const sec = (v) => (/x/i.test(v) ? 0 : Number(v));
  const parts = [
    sec(a) > 0 ? `${a} saniye iniş` : '',
    sec(b) > 0 ? `${b} saniye altta bekle` : '',
    /x/i.test(c) ? 'patlayıcı kalkış' : sec(c) > 0 ? `${c} saniye kalkış` : '',
    sec(d) > 0 ? `${d} saniye üstte bekle` : '',
  ].filter(Boolean);
  return `tempo: ${parts.join(', ')}`;
}

function estimateSpeech(text) {
  return clamp(String(text).length * 0.068 + 0.4, 1.2, 9);
}

export class Engine {
  /**
   * @param {object} o
   * @param {() => number} [o.now]   saniye cinsinden monoton saat
   * @param {(text:string, prio?:number, opts?:object) => void} [o.say]
   * @param {(kind:string) => void} [o.beep]
   * @param {() => void} [o.onChange]
   * @param {object} [o.settings]
   */
  constructor(o = {}) {
    this.now = o.now ?? (() => performance.now() / 1000);
    this.sayFn = o.say ?? (() => {});
    this.beep = o.beep ?? (() => {});
    this.onChange = o.onChange ?? (() => {});
    this.onDone = o.onDone ?? (() => {});
    this.settings = { defaultRest: 60, countReps: true, repSec: 3, autoStart: false, ...(o.settings ?? {}) };
    this.reset();
  }

  reset() {
    this.status = 'idle';
    this.sub = 'idle';
    this.exercises = [];
    this.queue = [];
    this.completed = new Set();
    this.skipped = new Set();
    this.log = [];
    this.adj = {};
    this.paceScale = 1;
    this.pausedTotal = 0;
    this.pauseStart = null;
    this.startedAt = null;
    this.cues = new Set();
    this.undoSnap = null;
    this.awaiting = null;
    this.dayName = '';
    this.defaultRest = null;
    this.t0 = 0;
    this.dur = 0;
    this.rep = 0;
    this.side = 1;
    this.sideReps = null;
    this.lastExId = null;
    this.speechIdle = true;
    this.lastSaid = '';
  }

  say(text, prio = 1, opts = {}) {
    if (!text) return;
    // Son tekrarın sayısı, hemen ardından gelen duyuruya eklenir; ayrı söylenirse o duyuru onu keser ve sayı hiç duyulmaz.
    if (this.carry && prio >= 1) { text = `${this.carry} ${text}`; this.carry = null; }
    if (prio >= 1) this.lastSaid = text;
    this.sayFn(text, prio, opts);
  }

  clock() {
    const n = this.status === 'paused' ? this.pauseStart : this.now();
    return n - this.pausedTotal;
  }

  elapsed() { return this.clock() - this.t0; }

  exById(id) { return this.exercises.find((x) => x.id === id); }

  get step() { return this.queue[0] ?? null; }
  get ex() { return this.step ? this.exById(this.step.exId) : null; }

  // ---------------------------------------------------------------- kurulum

  /**
   * @param {{name:string, defaultRest?:number|null, items:object[]}} day
   * @param {{addWarmup?:boolean}} [opts]
   */
  load(day, opts = {}) {
    this.reset();
    this.dayName = day.name ?? '';
    this.defaultRest = day.defaultRest ?? null;
    this.exercises = day.items.map((x) => ({ ...x }));
    if (opts.addWarmup && !this.exercises.some((x) => x.phase === 'warmup')) {
      this.exercises.unshift(
        makeExercise({ name: 'Yerinde yürüyüş, kollar serbest', phase: 'warmup', duration: { min: 60, max: 60 }, rest: 0, note: 'Programında ısınma yoktu; kısa bir ısınma ekledim. İstersen "atla" de.', autoAdded: true }),
        makeExercise({ name: 'Kol ve omuz çevirme', phase: 'warmup', duration: { min: 45, max: 45 }, rest: 0, autoAdded: true }),
        makeExercise({ name: 'Kalça çevirme ve hafif squat', phase: 'warmup', duration: { min: 45, max: 45 }, rest: 0, autoAdded: true }),
      );
    }
    this.rebuild();
    this.onChange();
  }

  buildSteps() {
    const exs = this.exercises;
    const steps = [];
    let i = 0;
    while (i < exs.length) {
      const ex = exs[i];
      if (ex.circuit) {
        const g = [];
        let j = i;
        while (j < exs.length && exs[j].circuit === ex.circuit) g.push(exs[j++]);
        const rounds = Math.max(...g.map((x) => x.circuitRounds || x.sets || 1));
        for (let r = 1; r <= rounds; r++) {
          g.forEach((x, k) => {
            if ((x.circuitRounds || x.sets || rounds) < r) return;
            steps.push({ key: `${x.id}:${r}`, exId: x.id, set: r, of: rounds, circuit: x.circuit, roundStart: k === 0, roundEnd: k === g.length - 1 });
          });
        }
        i = j;
      } else {
        for (let s = 1; s <= ex.sets; s++) steps.push({ key: `${ex.id}:${s}`, exId: ex.id, set: s, of: ex.sets });
        i++;
      }
    }
    return steps;
  }

  /** Programdan kalan adımları yeniden kurar; tamamlanan ve atlanan setler çıkarılır. */
  rebuild() {
    const cur = this.step?.key;
    this.queue = this.buildSteps().filter((s) => !this.completed.has(s.key) && !this.skipped.has(s.exId));
    return cur !== this.step?.key;
  }

  // ---------------------------------------------------------------- hedefler

  target(ex = this.ex) {
    if (!ex) return null;
    const a = this.adj[ex.id] ?? {};
    if (ex.duration) {
      const d = a.dur ?? 0;
      return { type: 'time', min: Math.max(10, ex.duration.min + d), max: Math.max(10, ex.duration.max + d) };
    }
    if (ex.amrap) return { type: 'amrap', min: 1, max: 50 };
    const r = ex.reps ?? { min: 10, max: 10 };
    const b = a.reps ?? 0;
    return { type: 'reps', min: Math.max(1, r.min + b), max: Math.max(1, r.max + b) };
  }

  /** Tempo fazları (saniye). Tempo notu yoksa varsayılan ritim kullanılır. */
  phases(ex = this.ex) {
    const t = ex?.tempo;
    let ecc;
    let pb;
    let con;
    let pt;
    if (t && t.ecc + t.con + t.pauseBottom + t.pauseTop > 0) {
      ecc = t.ecc || 1.5;
      pb = t.pauseBottom || 0;
      con = t.con || 1;
      pt = t.pauseTop || 0;
    } else {
      const base = this.settings.repSec;
      ecc = base * 0.55;
      con = base * 0.45;
      pb = 0;
      pt = 0;
    }
    const k = this.paceScale;
    ecc *= k; pb *= k; con *= k; pt *= k;
    return { ecc, pb, con, pt, total: ecc + pb + con + pt, slow: ecc >= 2.5 };
  }

  restAfter(prev, next) {
    const ex = this.exById(prev.exId);
    const nx = next ? this.exById(next.exId) : null;
    if (!nx) return 0;
    if (ex.phase !== 'main' && nx.phase !== 'main') return 0;
    if (ex.phase === 'warmup' && nx.phase === 'main') return 0;
    if (ex.phase === 'main' && nx.phase === 'cooldown') return 0;
    const def = this.defaultRest ?? this.settings.defaultRest;
    let r;
    if (prev.circuit) {
      if (next.circuit === prev.circuit && !prev.roundEnd) r = ex.rest ?? 15;
      else r = ex.circuitRest ?? def;
    } else r = ex.rest ?? def;
    r += this.adj[ex.id]?.rest ?? 0;
    return clamp(Math.round(r), 0, 900);
  }

  // ---------------------------------------------------------------- akış

  start() {
    if (!this.queue.length) return;
    this.status = 'running';
    this.startedAt = this.now();
    this.pausedTotal = 0;
    this.enterStep({ first: true });
  }

  isNewExercise() {
    return this.step && this.lastExId !== this.step.exId;
  }

  exerciseIntro(first) {
    const st = this.step;
    const ex = this.ex;
    const tg = this.target(ex);
    const parts = [];
    const prevPhase = this.lastExId ? this.exById(this.lastExId)?.phase : null;
    const phaseItems = this.exercises.filter((x) => x.phase === ex.phase && !this.skipped.has(x.id));
    const pos = phaseItems.findIndex((x) => x.id === ex.id) + 1;

    if (ex.phase === 'warmup' && (first || prevPhase !== 'warmup')) {
      const total = phaseItems.reduce((a, x) => a + (x.duration?.max ?? 30) * (x.perSide ? 2 : 1) * (x.sets || 1), 0);
      parts.push(`Önce ${Math.max(1, Math.round(total / 60))} dakikalık ısınma.`);
    } else if (ex.phase === 'main' && prevPhase && prevPhase !== 'main') {
      parts.push('Ana bölüme geçiyoruz.');
    } else if (ex.phase === 'cooldown' && prevPhase !== 'cooldown') {
      parts.push(prevPhase ? 'Ana bölüm bitti, şimdi soğuma ve esneme.' : 'Soğuma ve esneme.');
    }

    if (ex.phase === 'main') {
      const mains = phaseItems.length;
      const what = tg.type === 'time' ? sayDuration(tg.max) : tg.type === 'amrap' ? 'yapabildiğin kadar tekrar' : `${sayReps(tg)} tekrar`;
      const setsTxt = st.circuit ? (st.set === 1 && st.roundStart ? `${st.of} tur devre. ` : '') : `${st.of} set, `;
      const which = st.circuit ? '' : pos === 1 ? (mains > 1 ? `${mains} hareketin ilki: ` : '') : pos === mains ? 'Son hareket: ' : `${capFirst(ordinalWord(pos))} hareket: `;
      parts.push(`${which}${ex.name}. ${capFirst(`${setsTxt}${what}${ex.perSide ? ', her taraf için' : ''}`)}.`);
      if (ex.load) parts.push(speakable(ex.load) + '.');
      if (ex.note && !st.circuit) parts.push(speakable(ex.note).replace(/\.?$/, '.'));
    } else {
      const what = tg.type === 'time' ? sayDuration(tg.max) : `${sayReps(tg)} tekrar`;
      parts.push(`${ex.name}, ${what}${ex.perSide ? ' her taraf' : ''}.`);
      if (ex.note && pos === 1) parts.push(speakable(ex.note).replace(/\.?$/, '.'));
    }
    return parts.join(' ');
  }

  /**
   * Kuyruğun başındaki adıma geç.
   * @param {{first?:boolean, go?:boolean}} [opts] go: "hazırım" zaten söylendi, beklemeden 3-2-1'e geç.
   */
  enterStep(opts = {}) {
    const first = Boolean(opts.first);
    const st = this.step;
    if (!st) { this.finish(); return; }
    const ex = this.ex;
    this.cues.clear();
    this.rep = 0;
    this.side = 1;
    this.sideReps = null;
    this.t0 = this.clock();
    const newEx = this.isNewExercise();
    const auto = opts.go || ex.phase !== 'main' || this.settings.autoStart || (st.circuit && !(st.set === 1 && st.roundStart));
    let text;
    if (newEx) text = this.exerciseIntro(first);
    else if (st.circuit) text = `${ex.name}${st.roundStart ? `, ${st.set === st.of ? 'son tur' : `${ordinalWord(st.set)} tur`}` : ''}.`;
    else {
      const tg = this.target(ex);
      const changed = this.adj[ex.id]?.announce;
      text = `${st.set === st.of ? 'Son set' : `${capFirst(ordinalWord(st.set))} set`}.${changed ? ` Hedef ${tg.type === 'time' ? sayDuration(tg.max) : `${sayReps(tg)} tekrar`}.` : ''}`;
      if (this.adj[ex.id]) this.adj[ex.id].announce = false;
    }
    this.lastExId = st.exId;
    if (auto) {
      this.sub = 'intro';
      // speechPad: doğal ses önce sentezlendiği için konuşma biraz geç başlar; konuşma biterse zaten hemen geçilir.
      this.dur = estimateSpeech(text) + (this.settings.speechPad || 0);
      this.speechIdle = false;
      this.say(text, 2);
    } else {
      this.sub = 'ready';
      this.awaiting = this.awaiting === 'difficulty' ? 'difficulty' : null;
      this.say(`${text} Hazır olunca söyle.`, 2);
    }
    this.onChange();
  }

  startLead() {
    this.sub = 'lead';
    this.t0 = this.clock();
    this.cues.clear();
    this.onChange();
  }

  startWork() {
    const tg = this.target();
    this.sub = 'work';
    this.t0 = this.clock();
    this.cues.clear();
    this.rep = 0;
    this.dur = tg.type === 'time' ? tg.max : 0;
    this.onChange();
  }

  startRest(dur, intro, next = 'step') {
    this.sub = 'rest';
    this.t0 = this.clock();
    this.dur = dur;
    this.restNext = next;
    this.cues.clear();
    if (intro) this.say(intro, 2);
    this.onChange();
  }

  /** Bir taraf ya da set bitti. */
  finishWork(reps) {
    const ex = this.ex;
    if (ex.perSide && this.side === 1) {
      this.sideReps = reps;
      this.side = 2;
      this.sub = 'switch';
      this.t0 = this.clock();
      this.cues.clear();
      this.say('Diğer taraf.', 2);
      this.onChange();
      return;
    }
    this.completeSet(reps);
  }

  completeSet(reps, skipped = false) {
    const st = this.step;
    const ex = this.ex;
    const tg = this.target(ex);
    const workTime = this.sub === 'work' ? this.elapsed() : 0;
    if (!skipped) {
      this.log.push({
        exId: ex.id, name: ex.name, phase: ex.phase, set: st.set, of: st.of,
        reps: tg.type === 'time' ? null : reps, sideReps: this.sideReps,
        time: tg.type === 'time' ? Math.round(reps ?? workTime) : Math.round(workTime),
        target: tg.type === 'time' ? `${tg.max} sn` : tg.type === 'amrap' ? 'maks.' : repsText(tg),
        difficulty: null,
      });
    }
    this.completed.add(st.key);
    this.queue.shift();
    if (!this.queue.length) { this.finish(); return; }
    const rest = skipped ? 0 : this.restAfter(st, this.step);
    if (rest <= 0) { this.enterStep(); return; }

    let intro = skipped ? '' : ex.phase === 'main' ? (st.circuit ? '' : 'Set tamam. ') : '';
    if (st.circuit && st.roundEnd) intro = `${st.set === st.of ? 'Son tur' : `${capFirst(ordinalWord(st.set))} tur`} tamam. `;
    intro += `${sayDuration(rest)} dinlen.`;
    const askFeedback = !skipped && ex.phase === 'main' && !st.circuit && st.set === 1 && st.of > 1;
    if (askFeedback) { intro += ' Nasıldı: kolay, normal, zor?'; this.awaiting = 'difficulty'; }
    else if (st.set < st.of && reps != null && tg.type === 'reps' && reps < tg.min && !skipped && ex.phase === 'main') {
      intro += ` ${reps} tekrarda kaldın; zorlandıysan söyle, dinlenmeyi uzatayım.`;
      this.awaiting = 'difficulty';
    }
    this.startRest(rest, intro);
  }

  finish() {
    this.sub = 'done';
    const wasRunning = this.status !== 'idle';
    this.status = 'done';
    this.awaiting = null;
    if (wasRunning) {
      const s = this.summary();
      const mins = Math.max(1, Math.round(s.seconds / 60));
      this.say(`Antrenman tamamlandı. ${mins} dakikada ${s.mainSets} set yaptın. Su içmeyi ve esnemeyi unutma.`, 2);
    }
    this.onChange();
    this.onDone(this.summary());
  }

  summary() {
    const end = this.status === 'paused' ? this.pauseStart : this.now();
    const seconds = this.startedAt != null ? end - this.startedAt - this.pausedTotal : 0;
    const main = this.log.filter((l) => l.phase === 'main');
    const fb = { easy: 0, normal: 0, hard: 0 };
    for (const l of main) if (l.difficulty) fb[l.difficulty]++;
    const names = [...new Set(main.map((l) => l.name))];
    return { seconds: Math.max(0, seconds), mainSets: main.length, totalSteps: this.log.length, exercises: names, feedback: fb, log: this.log.slice(), day: this.dayName };
  }

  // ---------------------------------------------------------------- zamanlayıcı

  tick() {
    if (this.status !== 'running') return;
    const e = this.elapsed();
    switch (this.sub) {
      case 'ready':
        if (e > 30 && !this.cues.has('remind')) { this.cues.add('remind'); this.say('Hazır olduğunda "hazırım" demen yeterli.', 1); }
        break;
      case 'intro':
        if (e >= this.dur || (this.speechIdle && e >= 1.2)) this.startLead();
        break;
      case 'lead': this.tickLead(e); break;
      case 'switch':
        if (e >= SWITCH_SEC) this.startLead();
        break;
      case 'work': this.tickWork(e); break;
      case 'rest': this.tickRest(e); break;
      default: break;
    }
    this.onChange();
  }

  cue(key, fn) {
    if (this.cues.has(key)) return false;
    this.cues.add(key);
    fn();
    return true;
  }

  tickLead(e) {
    const words = ['Üç', 'İki', 'Bir'];
    // Gecikmeli tick'te yalnızca en güncel sayıyı söyle.
    const k = Math.min(3, Math.floor(e));
    for (let i = 0; i < k; i++) this.cues.add(`l${i}`);
    if (k < 3) this.cue(`l${k}`, () => { this.beep('tick'); this.say(words[k], 0); });
    if (e >= LEAD_SEC) {
      this.beep('go');
      this.say('Başla.', 0);
      this.startWork();
    }
  }

  tickWork(e) {
    const ex = this.ex;
    const tg = this.target(ex);
    if (tg.type === 'time') {
      const rem = this.dur - e;
      const main = ex.phase === 'main';
      if (this.dur >= (main ? 30 : 60) && rem <= this.dur / 2 && rem > 10.5) this.cue('half', () => this.say('Yarıladın.', 1));
      if (tg.min < tg.max && e >= tg.min && rem > 10.5) this.cue('min', () => this.say('Alt hedef tamam; zorlanırsan "bitti" de.', 1));
      if (this.dur >= 25 && rem <= 10 && rem > 4) this.cue('t10', () => this.say('Son 10 saniye.', 1));
      for (const n of [3, 2, 1]) {
        if (rem <= n && rem > n - 1) this.cue(`c${n}`, () => { this.beep('tick'); this.say(String(n), 0); });
      }
      if (rem <= 0) {
        this.beep('end');
        this.finishWork(this.dur);
      }
      return;
    }
    if (!this.settings.countReps) return; // kullanıcı kendisi sayıyor; "bitti" bekleniyor

    const ph = this.phases(ex);
    const doneAt = ph.ecc + ph.pb + ph.con; // ilk tekrarın tamamlandığı an
    const completed = e < doneAt ? 0 : Math.floor((e - doneAt) / ph.total) + 1;
    const cap = tg.type === 'amrap' ? 50 : tg.max;
    // Tekrar içi ritim sesleri (yavaş iniş)
    const k = Math.floor(e / ph.total);
    const pos = e - k * ph.total;
    if (ph.slow && k < cap) {
      const sec = Math.floor(pos);
      if (pos < ph.ecc && sec >= 1) this.cue(`tk${k}:${sec}`, () => this.beep('soft'));
      if (pos >= ph.ecc + ph.pb && pos < doneAt) this.cue(`up${k}`, () => this.beep('up'));
    }
    if (completed > this.rep) {
      const n = Math.min(completed, cap);
      this.rep = n;
      if (n >= cap) {
        this.carry = tg.type === 'amrap' ? `${n}, bırakabilirsin.` : `${n}!`;
        this.finishWork(n);
        if (this.carry) { const c = this.carry; this.carry = null; this.say(c === `${n}!` ? `${n}, tamam.` : c, 1); }
        return;
      }
      if (tg.type === 'reps' && tg.min < tg.max && n === tg.min) {
        this.cue('range', () => this.say(`${n}, devam edebiliyorsan sürdür; yoksa "bitti" de.`, 1));
      } else {
        this.say(String(n), 0);
      }
    }
  }

  tickRest(e) {
    const rem = this.dur - e;
    if (this.dur >= 60 && rem <= this.dur / 2 && rem > 12) this.cue('half', () => this.say('Dinlenmenin yarısı geçti.', 1));
    if (this.dur >= 20 && rem <= 10 && rem > 4) this.cue('t10', () => this.say(`Son 10 saniye. Sıradaki: ${this.preview(true)}.`, 1));
    for (const n of [3, 2, 1]) {
      if (rem <= n && rem > n - 1) this.cue(`c${n}`, () => { this.beep('tick'); this.say(String(n), 0); });
    }
    if (rem <= 0) {
      this.beep('end');
      if (this.restNext === 'lead') this.startLead();
      else this.enterStep();
    }
  }

  /** Sıradaki adımın kısa önizlemesi (dinlenme sırasında). */
  preview(spoken = false) {
    const st = this.step;
    if (!st) return 'bitiş';
    const ex = this.ex;
    const tg = this.target(ex);
    const what = tg.type === 'time' ? sayDuration(tg.max) : tg.type === 'amrap' ? 'maksimum tekrar' : `${sayReps(tg)} tekrar`;
    if (st.exId === this.lastExId && !st.circuit) {
      if (!spoken) return `set ${st.set}/${st.of}, ${what}`;
      return `${st.set === st.of ? 'son set' : `${ordinalWord(st.set)} set`}, ${what}`;
    }
    return `${ex.name}, ${what}`;
  }

  // ---------------------------------------------------------------- komutlar

  pause() {
    if (this.status !== 'running') return false;
    this.status = 'paused';
    this.pauseStart = this.now();
    this.onChange();
    return true;
  }

  resume() {
    if (this.status !== 'paused') return false;
    this.pausedTotal += this.now() - this.pauseStart;
    this.pauseStart = null;
    this.status = 'running';
    if (this.sub === 'work' && this.target()?.type !== 'time' && this.settings.countReps) {
      // Yarım kalan tekrarı baştan başlat.
      const ph = this.phases();
      this.t0 = this.clock() - this.rep * ph.total;
      this.cues = new Set([...this.cues].filter((c) => !c.startsWith('tk') && !c.startsWith('up')));
      this.say(this.rep ? `Devam. ${capFirst(ordinalWord(this.rep + 1))} tekrardan sürdürüyoruz.` : 'Devam.', 2);
    } else if (this.sub === 'lead') {
      this.startLead();
      this.say('Devam.', 2);
    } else {
      this.say('Devam.', 2);
    }
    this.onChange();
    return true;
  }

  /** "hazırım" / "başla" */
  ready() {
    if (this.status === 'paused') return this.resume();
    if (this.status !== 'running') return false;
    if (this.sub === 'ready' || this.sub === 'intro') { this.startLead(); return true; }
    if (this.sub === 'rest') {
      // Dinlenmeyi erken bitir ve beklemeden 3-2-1'e geç.
      this.beep('end');
      this.enterStep({ go: true });
      return true;
    }
    return false;
  }

  /** "bitti", "12 oldu" */
  done(reps = null) {
    if (this.status !== 'running') return false;
    if (this.sub === 'work' || this.sub === 'lead') {
      const tg = this.target();
      let n;
      if (tg.type === 'time') n = Math.round(this.elapsed());
      else n = reps ?? (this.settings.countReps ? this.rep : null);
      this.say(tg.type === 'time' ? 'Tamam.' : n != null ? `${n} tekrar, tamam.` : 'Tamam.', 2);
      this.finishWork(n);
      return true;
    }
    if (this.sub === 'ready' || this.sub === 'intro') {
      // Sayaç başlatılmadan yapılan set: doğrudan kaydet.
      this.say(reps != null ? `${reps} tekrar, tamam.` : 'Tamam.', 2);
      this.completeSet(reps);
      return true;
    }
    if (reps != null && this.sub === 'rest' && this.log.length) {
      // Dinlenmede "12 yaptım" -> son seti düzelt
      this.log[this.log.length - 1].reps = reps;
      return true;
    }
    return false;
  }

  feedback(level) {
    const last = [...this.log].reverse().find((l) => l.phase === 'main');
    if (!last) return 'Önce bir set yapalım.';
    last.difficulty = level;
    this.awaiting = null;
    const ex = this.exById(last.exId);
    const a = (this.adj[ex.id] ??= {});
    const tg = this.target(ex);
    const remaining = this.queue.some((s) => s.exId === ex.id);
    const weighted = Boolean(ex.load) || /dambıl|dambil|dumbbell|halter|barbell|kettlebell|makine|machine|kablo|cable|press|pulldown|leg press|smith|row/i.test(ex.name);
    let msg;
    if (level === 'easy') {
      if (!remaining) msg = 'Not aldım; bir dahaki sefere bu hareketi biraz zorlaştırırız.';
      else if (tg.type === 'time') { a.dur = Math.min(30, (a.dur ?? 0) + 10); a.announce = true; msg = 'Not aldım. Sonraki sette süreyi 10 saniye artırıyorum.'; }
      else if (weighted) msg = `Not aldım. Sonraki sette ağırlığı biraz artırabilirsin${tg.min < tg.max ? ' ya da aralığın üst sınırına git' : ''}.`;
      else { a.reps = Math.min(6, (a.reps ?? 0) + 2); a.announce = true; msg = 'Not aldım. Sonraki sette hedefi 2 tekrar artırıyorum.'; }
    } else if (level === 'hard') {
      const add = (a.rest ?? 0) < 60 ? 30 : 0;
      a.rest = (a.rest ?? 0) + add;
      if (this.sub === 'rest' && add) this.dur += add;
      const failed = last.reps != null && tg.type === 'reps' && last.reps < tg.min;
      if (!remaining) msg = 'Not aldım. Bir dahaki sefere bu hareketi biraz hafifletiriz.';
      else if (tg.type === 'time') { a.dur = Math.max(-30, (a.dur ?? 0) - 10); a.announce = true; msg = `Not aldım. ${add ? 'Dinlenmeyi 30 saniye uzattım, ' : ''}sonraki sette süreyi 10 saniye kısaltıyorum.`; }
      else if (failed && weighted) msg = `Not aldım. ${add ? 'Dinlenmeyi 30 saniye uzattım. ' : ''}Sonraki sette ağırlığı yüzde 5 ile 10 azaltmanı öneririm.`;
      else if (failed) { a.reps = Math.max(-6, (a.reps ?? 0) - 2); a.announce = true; msg = `Not aldım. ${add ? 'Dinlenmeyi 30 saniye uzattım, ' : ''}hedefi 2 tekrar azaltıyorum.`; }
      else msg = add ? 'Not aldım. Dinlenmeyi 30 saniye uzattım; formu korumaya odaklan.' : 'Not aldım. Formu korumaya odaklan; gerekirse ağırlığı azalt.';
    } else {
      msg = 'Tamam, böyle devam.';
    }
    this.onChange();
    return msg;
  }

  addRest(sec = 30) {
    sec = clamp(Math.round(sec), 5, 300);
    if (this.status === 'paused') this.resume();
    if (this.sub === 'rest') { this.dur += sec; this.onChange(); return `Tamam, ${sayDuration(sec)} ekledim.`; }
    if (this.sub === 'ready' || this.sub === 'intro') { this.startRest(sec, null, 'step-same'); return `Tamam, ${sayDuration(sec)} daha dinlen.`; }
    return null;
  }

  snapshotForUndo(label) {
    this.undoSnap = { label, queue: this.queue.slice(), skipped: new Set(this.skipped), completed: new Set(this.completed), lastExId: this.lastExId, log: this.log.length };
  }

  skipRest() {
    if (this.sub !== 'rest') return false;
    this.dur = 0;
    this.tick();
    return true;
  }

  skipSet() {
    if (!this.step || this.status === 'done') return false;
    if (this.status === 'paused') this.resume();
    this.snapshotForUndo('set');
    if (this.sub === 'rest') { this.sub = 'ready'; }
    this.say('Bu seti geçiyorum.', 2);
    this.completeSet(null, true);
    return true;
  }

  skipExercise(exId = null) {
    if (this.status === 'done') return null;
    if (this.status === 'paused') this.resume();
    let id = exId;
    if (!id) {
      // Dinlenmedeysek ve sıradaki adım aynı hareketse onu; değilse az önce bitirilen değil, sıradakini atla.
      id = this.step?.exId;
    }
    const ex = this.exById(id);
    if (!ex) return null;
    this.snapshotForUndo('exercise');
    // Otomatik eklenen ısınmada "atla" tüm ısınmayı geçer.
    const ids = ex.autoAdded ? this.exercises.filter((x) => x.autoAdded).map((x) => x.id) : [id];
    ids.forEach((x) => this.skipped.add(x));
    this.queue = this.queue.filter((s) => !ids.includes(s.exId));
    if (!this.queue.length) { this.finish(); return ex.name; }
    this.say(ex.autoAdded ? 'Tamam, ısınmayı atladım.' : `Tamam, ${ex.name} atlandı. Yanlışlıkla olduysa "geri al" de.`, 2);
    this.enterStep();
    return ex.name;
  }

  undo() {
    const s = this.undoSnap;
    if (!s) return false;
    this.queue = s.queue;
    this.skipped = s.skipped;
    this.completed = s.completed;
    this.lastExId = s.lastExId;
    this.log.length = Math.min(this.log.length, s.log);
    this.undoSnap = null;
    if (this.status === 'done') this.status = 'running';
    this.say('Geri aldım.', 2);
    this.enterStep();
    return true;
  }

  faster() { this.paceScale = clamp(this.paceScale * 0.85, 0.5, 2); this.reanchor(); this.onChange(); }
  slower() { this.paceScale = clamp(this.paceScale * 1.15, 0.5, 2); this.reanchor(); this.onChange(); }

  /** Tempo değişince sayım tekrar sayısını korusun. */
  reanchor() {
    if (this.sub !== 'work' || this.target()?.type === 'time') return;
    const ph = this.phases();
    this.t0 = this.clock() - this.rep * ph.total;
    this.cues = new Set([...this.cues].filter((c) => !c.startsWith('tk') && !c.startsWith('up')));
  }

  // ---------------------------------------------------------------- program düzenleme (koç araçları)

  /** Hareket alanlarını günceller. patch: {name, sets, reps_min, reps_max, duration_sec, rest_sec, note, load} */
  updateExercise(id, patch) {
    const ex = this.exById(id === 'current' || !id ? this.step?.exId ?? this.lastExId : id);
    if (!ex) return { ok: false, error: 'Hareket bulunamadı.' };
    const p = patch ?? {};
    if (p.name) ex.name = String(p.name).slice(0, 60);
    if (p.note != null) ex.note = String(p.note).slice(0, 160);
    if (p.load != null) ex.load = String(p.load).slice(0, 40);
    if (Number.isFinite(p.rest_sec) && p.rest_sec >= 0) { ex.rest = clamp(Math.round(p.rest_sec), 0, 600); if (this.adj[ex.id]) this.adj[ex.id].rest = 0; }
    if (Number.isFinite(p.duration_sec) && p.duration_sec > 0) {
      ex.duration = { min: clamp(Math.round(p.duration_sec), 5, 3600), max: clamp(Math.round(p.duration_sec), 5, 3600) };
      ex.reps = null; ex.amrap = false;
      if (this.adj[ex.id]) this.adj[ex.id].dur = 0;
    }
    if (Number.isFinite(p.reps_min) || Number.isFinite(p.reps_max)) {
      const lo = clamp(Math.round(p.reps_min ?? p.reps_max), 1, 100);
      const hi = clamp(Math.round(p.reps_max ?? p.reps_min), 1, 100);
      ex.reps = { min: Math.min(lo, hi), max: Math.max(lo, hi) };
      ex.duration = null; ex.amrap = false;
      if (this.adj[ex.id]) this.adj[ex.id].reps = 0;
    }
    if (Number.isFinite(p.sets) && p.sets >= 1) {
      const n = clamp(Math.round(p.sets), 1, 20);
      if (ex.circuit) ex.circuitRounds = n;
      ex.sets = n;
    }
    if (p.per_side != null) ex.perSide = Boolean(p.per_side);
    if (this.adj[ex.id]) this.adj[ex.id].announce = false;
    const changedCurrent = this.rebuild();
    if (!this.queue.length && this.status === 'running') this.finish();
    else if (changedCurrent && (this.sub === 'ready' || this.sub === 'intro')) this.enterStep();
    this.onChange();
    return { ok: true, id: ex.id };
  }

  /** Hareketi başka bir hareketle değiştirir (tamamlanan setler korunur). */
  replaceExercise(id, data) {
    const ex = this.exById(id === 'current' || !id ? this.step?.exId ?? this.lastExId : id);
    if (!ex) return { ok: false, error: 'Hareket bulunamadı.' };
    const keep = { id: ex.id, phase: ex.phase, circuit: ex.circuit, circuitRounds: ex.circuitRounds, circuitRest: ex.circuitRest };
    Object.assign(ex, { ...data, ...keep });
    if (this.adj[ex.id]) delete this.adj[ex.id];
    this.rebuild();
    if (this.step?.exId === ex.id && (this.sub === 'ready' || this.sub === 'intro')) { this.lastExId = null; this.enterStep(); }
    this.onChange();
    return { ok: true, id: ex.id };
  }

  /** Yeni hareket ekler: after = hareket id'si ya da 'current' / 'end'. */
  addExercise(data, after = 'end') {
    let idx = this.exercises.length;
    if (after && after !== 'end') {
      const ref = this.exById(after === 'current' ? this.step?.exId ?? this.lastExId : after);
      if (ref) {
        idx = this.exercises.indexOf(ref) + 1;
        while (ref.circuit && this.exercises[idx]?.circuit === ref.circuit) idx++;
      }
    } else {
      // Soğumadan önce ekle
      const c = this.exercises.findIndex((x) => x.phase === 'cooldown');
      if (c >= 0 && data.phase !== 'cooldown') idx = c;
    }
    this.exercises.splice(idx, 0, data);
    this.rebuild();
    if (this.status === 'done') { this.status = 'running'; this.enterStep(); }
    this.onChange();
    return { ok: true, id: data.id };
  }

  // ---------------------------------------------------------------- durum metinleri

  statusText(what = 'position') {
    if (this.status === 'done') return 'Antrenman tamamlandı.';
    const st = this.step;
    const ex = this.ex;
    if (!st) return 'Henüz başlamadık.';
    const tg = this.target(ex);
    const setsLeft = this.queue.filter((s) => this.exById(s.exId)?.phase === 'main').length;
    if (what === 'next') return `Sıradaki: ${this.preview(true)}.`;
    if (what === 'remaining') {
      if (this.sub === 'rest') return `Dinlenmenin bitmesine ${sayDuration(Math.max(0, this.dur - this.elapsed()))} var.`;
      if (this.sub === 'work' && tg.type === 'time') return `${sayDuration(Math.max(0, this.dur - this.elapsed()))} kaldı.`;
      if (this.sub === 'work') return `${this.rep ? `${capFirst(ordinalWord(this.rep))} tekrardasın` : 'Daha yeni başladın'}, hedef ${sayReps(tg)}.`;
      return `Ana bölümde ${setsLeft} set kaldı.`;
    }
    const mains = this.exercises.filter((x) => x.phase === ex.phase && !this.skipped.has(x.id));
    const pos = mains.findIndex((x) => x.id === ex.id) + 1;
    const where = ex.phase === 'main'
      ? `${mains.length} hareketlik ana bölümün ${ordinalWord(pos)} hareketi.`
      : `Şu an ${PHASE_LABEL[ex.phase].toLocaleLowerCase('tr-TR')} bölümündeyiz.`;
    return `${ex.name}, ${ordinalWord(st.set)} set, toplam ${st.of} set. ${where} Ana bölümde ${setsLeft} set kaldı.`;
  }

  /** Arayüz için görünüm modeli. */
  view() {
    const st = this.step;
    const ex = this.ex;
    const e = this.elapsed();
    const v = {
      status: this.status, sub: this.sub, paused: this.status === 'paused',
      phase: '', phaseKey: '', order: '', set: 0, of: 0, bars: [], name: '', note: '', metric: null, tempo: null, side: null, next: '',
    };
    if (this.status === 'done') {
      return { ...v, phase: 'Tamamlandı', phaseKey: 'done', name: 'Antrenman tamamlandı', metric: { kind: 'done' } };
    }
    if (!st || !ex) return v;
    const tg = this.target(ex);
    const items = this.exercises.filter((x) => x.phase === ex.phase && !this.skipped.has(x.id));
    const pos = items.findIndex((x) => x.id === ex.id) + 1;
    v.phaseKey = this.sub === 'rest' ? 'rest' : ex.phase;
    v.phase = this.sub === 'rest' ? 'Dinlenme' : PHASE_LABEL[ex.phase];
    v.order = `${ex.phase === 'main' ? 'Hareket' : PHASE_LABEL[ex.phase]} ${pos}/${items.length}`;
    v.set = st.set;
    v.of = st.of;
    v.circuit = Boolean(st.circuit);
    for (let i = 1; i <= st.of; i++) v.bars.push(i < st.set ? 'done' : i === st.set ? (this.sub === 'rest' ? 'next' : 'active') : 'todo');
    v.name = ex.name;
    v.note = ex.note || '';
    if (ex.load) v.note = [ex.load, v.note].filter(Boolean).join(' · ');
    if (ex.perSide) v.side = this.side === 1 ? '1. taraf' : '2. taraf';

    if (this.sub === 'rest') {
      v.metric = { kind: 'clock', value: Math.max(0, this.dur - e), total: this.dur, label: 'Dinlenme' };
      v.next = `Sıradaki: ${this.preview()}`;
      v.note = v.next;
    } else if (this.sub === 'work') {
      if (tg.type === 'time') v.metric = { kind: 'clock', value: Math.max(0, this.dur - e), total: this.dur, label: ex.perSide ? v.side : 'Kalan süre' };
      else if (!this.settings.countReps) v.metric = { kind: 'stopwatch', value: e, target: tg.type === 'amrap' ? 'maks.' : repsText(tg), label: 'Bitince "bitti" de' };
      else {
        v.metric = { kind: 'reps', value: this.rep, target: tg.type === 'amrap' ? 'maks.' : repsText(tg), label: ex.perSide ? v.side : 'Tekrar' };
        const ph = this.phases(ex);
        const k = Math.floor(e / ph.total);
        const pos2 = e - k * ph.total;
        v.tempo = pos2 < ph.ecc ? { kind: 'down', p: pos2 / ph.ecc } : pos2 < ph.ecc + ph.pb ? { kind: 'hold', p: 1 } : pos2 < ph.ecc + ph.pb + ph.con ? { kind: 'up', p: (pos2 - ph.ecc - ph.pb) / ph.con } : { kind: 'hold', p: 1 };
        v.tempo.slow = ph.slow;
      }
    } else if (this.sub === 'lead') {
      v.metric = { kind: 'lead', value: Math.max(1, Math.ceil(LEAD_SEC - e)) };
    } else if (this.sub === 'switch') {
      v.metric = { kind: 'text', value: 'Taraf değiştir' };
    } else {
      v.metric = { kind: 'target', value: tg.type === 'time' ? `${tg.max} sn` : tg.type === 'amrap' ? 'Maks.' : repsText(tg), label: tg.type === 'time' ? 'Süre' : 'Hedef tekrar', hint: this.sub === 'ready' ? '"Hazırım" de ya da dokun' : '' };
    }
    return v;
  }

  /** Koça (LLM) gönderilecek kısa durum özeti. */
  snapshot() {
    const lines = [];
    lines.push(`Gün: ${this.dayName || '-'}; durum: ${this.status}/${this.sub}${this.awaiting ? `; beklenen cevap: ${this.awaiting}` : ''}`);
    const st = this.step;
    const ex = this.ex;
    if (st && ex) {
      const tg = this.target(ex);
      lines.push(`Şu anki: [${ex.id}] ${ex.name} (${PHASE_LABEL[ex.phase]}), set ${st.set}/${st.of}, hedef ${tg.type === 'time' ? `${tg.max} sn` : tg.type === 'amrap' ? 'maks.' : `${repsText(tg)} tekrar`}${ex.perSide ? ' her taraf' : ''}${ex.load ? `, yük ${ex.load}` : ''}${this.sub === 'work' && tg.type !== 'time' ? `, şu an ${this.rep}. tekrar` : ''}`);
      if (this.sub === 'rest') lines.push(`Dinlenmede, kalan ${Math.round(this.dur - this.elapsed())} sn`);
    }
    lines.push('Program (id: hareket — set × hedef, dinlenme, tamamlanan):');
    for (const x of this.exercises) {
      const done = this.log.filter((l) => l.exId === x.id).length;
      const tg = this.target(x);
      const skipped = this.skipped.has(x.id) ? ' [atlandı]' : '';
      lines.push(`- ${x.id}: ${x.name} (${PHASE_LABEL[x.phase]}) — ${x.circuit ? x.circuitRounds : x.sets} × ${tg.type === 'time' ? `${tg.max} sn` : tg.type === 'amrap' ? 'maks.' : repsText(tg)}${x.perSide ? ' her taraf' : ''}, dinlenme ${x.rest ?? this.defaultRest ?? this.settings.defaultRest} sn, tamamlanan ${done}${skipped}${x.note ? `; not: ${x.note}` : ''}`);
    }
    const recent = this.log.slice(-6).map((l) => `${l.name} set ${l.set}: ${l.reps ?? `${l.time} sn`}${l.difficulty ? ` (${l.difficulty})` : ''}`);
    if (recent.length) lines.push(`Son setler: ${recent.join('; ')}`);
    return lines.join('\n');
  }
}
