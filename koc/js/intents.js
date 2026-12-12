// Yerel (çevrimdışı, anında) sesli komut tanıma. Ağ ya da yapay zekâ beklemeden çalışır;
// "dur", "devam", "hazırım", "bitti", "12 oldu", "atla", "kolay/zor", "ağrı" gibi komutları yakalar.
// Tanınmayan cümleler (soru, program değişikliği vb.) yapay zekâ koçuna iletilir.

import { normSpeech, fold, ORDINALS } from './text.js';

const w = (p) => new RegExp(`(?<![a-z0-9])(?:${p})(?![a-z])`);

const P = {
  painSevere: w(String.raw`gogs\w*|gogus\w*|bayil\w*|nefes alamiyorum|nefesim kesil\w*|carpinti\w*|kalbim\w*|basim don\w*|bas donme\w*|basim donuyor|gozum karar\w*|gozlerim karar\w*|midem bulan\w*|kusacag\w*`),
  pain: w(String.raw`agri\w*|aciyor|aci var|acidi|sizl\w*|sakat\w*|incin\w*|burk\w*|kramp\w*|tutuldu|kasildi|zonkl\w*|koptu|yirtil\w*|batiyor|uyustu|uyusuyor|uyusma\w*|cok kotu hissed\w*`),
  undo: w(String.raw`geri al|geri alalim|vazgectim|yanlis oldu|yanlislikla|onu geri al`),
  status: w(String.raw`kac|kacinci|kac tane|kac tekrar|kac set|kac saniye|kac dakika|ne kadar|siradaki ne|sonraki ne|siradaki hangisi|sonraki hangisi|ne yapiyoruz|hangi hareket|neredeyiz|nerdeyiz|durum ne|durumum ne|kalan sure`),
  faster: w(String.raw`(?:daha )?hizli say\w*|hizlan\w*|tempoyu artir\w*|biraz hizli|daha hizli`),
  slower: w(String.raw`(?:daha )?yavas say\w*|yavasla\w*|tempoyu dusur\w*|biraz yavas|daha yavas`),
  restMore: w(String.raw`daha|ek sure|sure ekle|uzat\w*`),
  restWords: w(String.raw`dinlen\w*|bekle\w*|mola|sure|saniye|sn|dakika|dk|zaman|nefes`),
  finish: w(String.raw`antrenmani (?:bitir\w*|sonlandir\w*|kapat\w*)|bitir|bitirelim|bitiriyorum|bugunluk bu kadar|bugun bu kadar|bu kadar yeter|sonlandir\w*|cikis yap\w*`),
  hush: w(String.raw`sus|sessiz ol|konusma|kes sesini|yeter konustun`),
  stop: w(String.raw`dur|durdur|duralim|dursun|durun|durakla\w*|bekle|bekleyin|bekle bi|beklet|mola|mola ver\w*|ara ver\w*|stop|pause|1 saniye|bi saniye|1 dakika|bi dakika|dur bi`),
  skip: w(String.raw`atla\w*|gec|gecelim|gecebilir miyiz|pas gec|pas|sonraki harekete gec\w*|siradaki harekete gec\w*|bunu yapmayalim|bunu yapamam|yapmak istemiyorum|bunu istemiyorum`),
  repeat: w(String.raw`tekrar (?:et|soyle\w*|eder misin)|tekrarla\w*|1 daha soyle\w*|ne dedin|anlamadim|duyamadim|duymadim|efendim|pardon`),
  doneWord: w(String.raw`bitti|bitirdim|biraktim|birakiyorum|tamamladim|tamamdir|yaptim|yapamiyorum|yapamadim|yapamam|tukendim|daha yapamam|bu kadar|yeter|set bitti|oldu|indirdim`),
  doneNum: /(?<![\d.])(\d{1,3})\s*(?:oldu|yaptim|tane|tekrar|yapabildim|da biraktim|de biraktim|ta biraktim|te biraktim|ta kaldim|te kaldim|da kaldim|de kaldim|tamam|bitti)(?![a-z])/,
  ready: w(String.raw`hazirim|hazir|haziriz|hazirlandim|basla|baslayalim|basliyorum|baslat|baslayabiliriz|hadi|haydi|hadi bakalim|go|geldim|tamam basla|basla bakalim|gidelim|yerimi aldim|pozisyondayim|pozisyon aldim`),
  resume: w(String.raw`devam|devam et|devam edelim|devam ediyorum|surdur|kaldigimiz yerden|tamam devam|geri geldim|dondum|basla|baslayalim|hazirim`),
  easy: w(String.raw`kolay\w*|cok kolay|rahat\w*|hafif\w*|basit\w*|zorlanmadim|zorlanmadan|sorun yok|1 sey olmadi|daha agir olabilir`),
  hard: w(String.raw`zor\w*|zorlan\w*|cok zor|agir|agirdi|agir geldi|cok agir|yoruldum|yorucu|zar zor|ancak yaptim|tukendim|mahvoldum|cok yoruldum|olduruyor|bitirdi beni`),
  normal: w(String.raw`normal\w*|iyi|iyiydi|idare eder|orta|fena degil|guzel|tamam|ok|eh iste|yerinde|uygun`),
  yes: w(String.raw`evet|olur|tamam|aynen|tabii|tabi|he|eyvallah|onayla\w*|onayliyorum|bitir|bitirelim|kapat|evet bitir`),
  no: w(String.raw`hayir|yok|vazgec\w*|iptal|devam|istemiyorum|bitirme|kalsin`),
  help: w(String.raw`ne diyebilirim|komutlar|yardim|nasil kullan\w*|ne soyleyebilirim`),
  last: w(String.raw`son|sonuncu|en son`),
};

function secondsIn(t) {
  const m = t.match(/(\d+(?:\.\d+)?)\s*(saniye|sn|dakika|dk)(?![a-z])/);
  if (!m) return null;
  const n = Number(m[1]);
  return /^d/.test(m[2]) ? Math.round(n * 60) : Math.round(n);
}

/**
 * @param {string} text  konuşmadan gelen metin
 * @param {{sub?:string, awaiting?:string|null, dayNames?:string[]}} ctx
 *   sub: 'interview'|'chooseDay'|'ready'|'lead'|'work'|'rest'|'paused'|'done'|'idle'
 * @returns {object|null}
 */
export function detectIntent(text, ctx = {}) {
  const t = normSpeech(text);
  if (!t) return null;
  const sub = ctx.sub ?? 'idle';
  const awaiting = ctx.awaiting ?? null;
  const words = t.split(' ');
  const short = words.length <= 4;

  // 1) Güvenlik her şeyden önce gelir.
  if (P.painSevere.test(t)) return { type: 'pain', severe: true, text: t };
  if (P.pain.test(t)) return { type: 'pain', severe: false, text: t };

  // 2) Bekleyen onay
  if (awaiting === 'confirmFinish') {
    if (P.no.test(t)) return { type: 'no' };
    if (P.yes.test(t)) return { type: 'yes' };
  }

  if (P.undo.test(t)) return { type: 'undo' };
  if (P.hush.test(t) && short) return { type: 'hush' };
  if (P.faster.test(t)) return { type: 'faster' };
  if (P.slower.test(t)) return { type: 'slower' };

  // 3) Ek dinlenme: "30 saniye daha", "1 dakika daha", "biraz daha dinleneyim"
  if (P.restMore.test(t) && (P.restWords.test(t) || /biraz daha|az daha/.test(t)) && !/daha (?:hizli|yavas|agir|kolay|zor)/.test(t)) {
    if (sub === 'rest' || sub === 'ready' || sub === 'paused' || /dinlen|mola|bekle/.test(t)) {
      return { type: 'addRest', sec: secondsIn(t) ?? 30 };
    }
  }

  if (P.status.test(t)) {
    const what = /kaldi|ne kadar|kalan/.test(t) ? 'remaining' : /sirada|sonraki/.test(t) ? 'next' : 'position';
    return { type: 'status', what };
  }

  if (P.finish.test(t)) return { type: 'finish' };

  // 4) Atla / geç
  if (P.skip.test(t)) {
    if (/dinlen|mola|bekleme/.test(t)) return { type: 'skipRest' };
    if (/(?<![a-z])set(?:i|ini|leri)?(?![a-z])/.test(t)) return { type: 'skipSet' };
    if (/hareket|egzersiz|bunu|harekete/.test(t)) return { type: 'skipExercise' };
    if (sub === 'rest') return { type: 'skipRest' };
    if (sub === 'interview' || sub === 'idle') return { type: 'skipInterview' };
    return { type: 'skipExercise' };
  }

  if (P.repeat.test(t) || t === '1 daha') return { type: 'repeat' };

  // 5) Gün seçimi
  if (sub === 'chooseDay' || awaiting === 'chooseDay') {
    const idx = matchDay(t, ctx.dayNames ?? []);
    if (idx != null) return { type: 'chooseDay', index: idx };
  }

  // 6) Set içi: "bitti", "12 oldu", "bıraktım"
  if (sub === 'work' || sub === 'lead') {
    const m = t.match(P.doneNum);
    if (m) return { type: 'done', reps: Number(m[1]) };
    if (P.doneWord.test(t) || (short && /^(?:tamam|yeter|ok)$/.test(t))) return { type: 'done', reps: null };
  } else {
    const m = t.match(P.doneNum);
    if (m && sub !== 'interview' && short) return { type: 'done', reps: Number(m[1]) };
  }

  if (P.stop.test(t) && short) return { type: 'stop' };

  if (sub === 'paused') {
    if (P.resume.test(t)) return { type: 'resume' };
  }

  // 7) Zorluk geri bildirimi (dinlenmede ya da sorulduğunda)
  const feedbackTime = awaiting === 'difficulty' || sub === 'rest' || sub === 'ready';
  if (P.easy.test(t) && (feedbackTime || /geldi|gecti|oldu/.test(t))) return { type: 'difficulty', level: 'easy' };
  if (P.hard.test(t) && (feedbackTime || /geldi|zorlandim/.test(t)) && sub !== 'work') return { type: 'difficulty', level: 'hard' };

  if (sub === 'ready' || sub === 'rest' || sub === 'lead') {
    if (P.ready.test(t) && short) return { type: 'ready' };
    if (P.resume.test(t) && short) return { type: 'ready' };
  }
  if (sub === 'chooseDay' && P.ready.test(t) && short) return { type: 'ready' };

  if (awaiting === 'difficulty' && P.normal.test(t) && short) return { type: 'difficulty', level: 'normal' };

  if (P.help.test(t)) return { type: 'help' };

  // Kısa ve belirsiz ifadeler ("tamam", "iyi") bağlam dışında komut sayılmaz.
  return null;
}

/** "ikinci", "gün 2", "2", "bacak", "son" gibi ifadeleri gün indeksine çevirir. */
export function matchDay(t, dayNames) {
  if (!dayNames.length) return null;
  const words = t.split(' ');
  for (const wd of words) if (Object.hasOwn(ORDINALS, wd) && ORDINALS[wd] <= dayNames.length) return ORDINALS[wd] - 1;
  if (P.last.test(t)) return dayNames.length - 1;
  const g = t.match(/(?:gun|day|antrenman|program)\s*(\d+)|(\d+)\s*(?:\.|inci|nci|uncu|ncu)?\s*(?:gun|day)/);
  if (g) { const n = Number(g[1] ?? g[2]); if (n >= 1 && n <= dayNames.length) return n - 1; }
  // İsim eşleşmesi
  const stop = new Set(['gun', 'gunu', 'day', 'antrenman', 'program', 've', 'ile', 'bugun', 'yapalim', 'olsun', 'yapacagim', 'istiyorum', 'bence', 'su', 'bu']);
  const tw = new Set(words.filter((x) => !stop.has(x) && x.length > 1));
  let best = null;
  let bestScore = 0;
  dayNames.forEach((name, i) => {
    const nw = fold(name).split(' ').filter((x) => !stop.has(x) && x.length > 1 && !/^\d+$/.test(x));
    let sc = 0;
    for (const x of nw) for (const y of tw) if (x === y || (x.length > 3 && y.startsWith(x.slice(0, 4)))) sc++;
    // "a gunu", "b gunu"
    const letter = fold(name).match(/(?:^|\s)([a-e])(?:\s|$)/);
    if (letter && new RegExp(`(?:^|\\s)${letter[1]}(?:\\s|$)`).test(t)) sc += 2;
    if (sc > bestScore) { bestScore = sc; best = i; }
  });
  if (best != null) return best;
  const only = words.length <= 2 && t.match(/^(\d+)$/);
  if (only) { const n = Number(only[1]); if (n >= 1 && n <= dayNames.length) return n - 1; }
  return null;
}

export const HELP_TEXT = 'Şunları diyebilirsin: "hazırım", "bitti" ya da "12 oldu", "dur", "devam", "atla", "30 saniye daha", "kaç kaldı", "daha yavaş say", "kolay" ya da "zor", "tekrar et", "antrenmanı bitir".';
