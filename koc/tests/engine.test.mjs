import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, speakable } from '../js/engine.js';
import { parseProgram } from '../js/parser.js';

function setup(text, settings = {}) {
  let T = 0;
  const said = [];
  const e = new Engine({ now: () => T, say: (t) => said.push(t), settings: { defaultRest: 20, ...settings } });
  e.load(parseProgram(text).days[0], { addWarmup: false });
  e.start();
  const run = (sec) => { const end = T + sec; while (T < end) { T = +(T + 0.1).toFixed(2); e.speechIdle = true; e.tick(); } };
  return { e, said, run };
}

test('tekrar sayacı aralığın altında hatırlatır, üstünde seti bitirir', () => {
  const { e, said, run } = setup('Squat 2 x 3-4, dinlenme 20 sn');
  assert.equal(e.sub, 'ready');
  e.ready();
  run(3.2); // 3-2-1
  assert.equal(e.sub, 'work');
  run(13);
  assert.equal(e.sub, 'rest');
  assert.ok(said.some((s) => /^3, devam edebiliyorsan/.test(s)), said.join(' | '));
  // Son sayı ayrı söylenmez (dinlenme duyurusu onu keserdi), duyurunun başına eklenir.
  assert.ok(said.some((s) => /^4! Set tamam\. 20 saniye dinlen/.test(s)), said.join(' | '));
  assert.equal(e.log[0].reps, 4);
});

test('süreli sette yarı, son 10 saniye ve 3-2-1 uyarıları', () => {
  const { e, said, run } = setup('Plank 1 x 30 sn');
  e.ready();
  run(3.2);
  run(31);
  const s = said.join(' | ');
  assert.match(s, /Yarıladın/);
  assert.match(s, /Son 10 saniye/);
  assert.match(s, /3 \| 2 \| 1/);
  assert.equal(e.status, 'done');
});

test('dur/devam saati dondurur; zor geri bildirimi dinlenmeyi uzatır', () => {
  const { e, run } = setup('Row 3 x 10');
  e.ready(); run(3.2); run(5);
  const rep = e.rep;
  e.pause(); run(30);
  assert.equal(e.rep, rep);
  e.resume(); e.done(8);
  assert.equal(e.sub, 'rest');
  const before = e.dur;
  e.feedback('hard');
  assert.equal(e.dur, before + 30);
});

test('set duyuruları rakamla değil kelimeyle sıra söyler', () => {
  const { e, said, run } = setup('Squat 3 x 2, dinlenme 5 sn');
  assert.match(said[0], /^Squat\. 3 set, 2 tekrar/);
  e.ready(); run(3.2); run(8); run(6);
  assert.ok(said.includes('İkinci set. Hazır olunca söyle.'), said.join(' | '));
  e.ready(); run(3.2); run(8); run(6);
  assert.ok(said.includes('Son set. Hazır olunca söyle.'), said.join(' | '));
  assert.ok(!said.some((s) => /\d\/\d/.test(s)), 'kesirli "2/3" ifadesi okunmamalı');
});

test('atla ve geri al', () => {
  const { e } = setup('Squat 2 x 10\nRow 2 x 10');
  e.skipExercise();
  assert.equal(e.ex.name, 'Row');
  e.undo();
  assert.equal(e.ex.name, 'Squat');
});

test('hazır durumdayken "12 oldu" seti kaydeder', () => {
  const { e } = setup('Squat 2 x 12');
  assert.equal(e.done(12), true);
  assert.equal(e.log[0].reps, 12);
  assert.equal(e.sub, 'rest');
});

test('notlar sesli okunabilir hale gelir', () => {
  assert.equal(speakable('3-4 sn iniş'), '3 ile 4 saniye iniş');
  assert.equal(speakable('tempo 3-1-1-0'), 'tempo: 3 saniye iniş, 1 saniye altta bekle, 1 saniye kalkış');
  assert.equal(speakable('20 kg'), '20 kilo');
});

test('son setin son tekrarı bitiş duyurusuyla birlikte söylenir', () => {
  const { e, said, run } = setup('Squat 1 x 2');
  e.ready();
  run(3.2);
  run(10);
  assert.equal(e.status, 'done');
  assert.ok(said.some((s) => /^2! Antrenman tamamlandı/.test(s)), said.join(' | '));
  assert.ok(!said.some((s) => /^2, tamam/.test(s)));
});
