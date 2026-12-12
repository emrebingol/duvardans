import test from 'node:test';
import assert from 'node:assert/strict';
import { detectIntent } from '../js/intents.js';

const days = ['Gün 1 - Göğüs Sırt', 'Gün 2 - Bacak', 'Gün 3 - Omuz Kol'];
const cases = [
  ['Dur', 'work', null, { type: 'stop' }],
  ['devam', 'paused', null, { type: 'resume' }],
  ['hazırım', 'ready', null, { type: 'ready' }],
  ['on iki oldu', 'work', null, { type: 'done', reps: 12 }],
  ['bıraktım', 'work', null, { type: 'done', reps: null }],
  ['kolay geldi', 'rest', 'difficulty', { type: 'difficulty', level: 'easy' }],
  ['çok zorlandım', 'rest', 'difficulty', { type: 'difficulty', level: 'hard' }],
  ['30 saniye daha', 'rest', null, { type: 'addRest', sec: 30 }],
  ['bir dakika daha dinleneyim', 'rest', null, { type: 'addRest', sec: 60 }],
  ['bu hareketi atla', 'ready', null, { type: 'skipExercise' }],
  ['seti atla', 'work', null, { type: 'skipSet' }],
  ['kaç kaldı', 'work', null, { type: 'status', what: 'remaining' }],
  ['daha yavaş say', 'work', null, { type: 'slower' }],
  ['antrenmanı bitir', 'rest', null, { type: 'finish' }],
  ['geri al', 'rest', null, { type: 'undo' }],
  ['ikinci günü yapalım', 'chooseDay', null, { type: 'chooseDay', index: 1 }],
  ['bacak', 'chooseDay', null, { type: 'chooseDay', index: 1 }],
  ['evet', 'rest', 'confirmFinish', { type: 'yes' }],
  ['hayır devam', 'rest', 'confirmFinish', { type: 'no' }],
  ['bu hareketin formu nasıl olmalı', 'rest', null, null],
  // Arka plandaki uzun cümle set bitirmesin
  ['sıradaki hareket geri lunge üç set on tekrar', 'ready', null, null],
];

for (const [text, sub, awaiting, want] of cases) {
  test(`"${text}" (${sub})`, () => {
    assert.deepEqual(detectIntent(text, { sub, awaiting, dayNames: days }), want);
  });
}

test('ağrı her durumda önce gelir; ciddi belirtiler ayrılır', () => {
  assert.deepEqual(detectIntent('dizim ağrıyor', { sub: 'work' }), { type: 'pain', severe: false, text: 'dizim agriyor' });
  assert.equal(detectIntent('göğsüm sıkışıyor', { sub: 'rest' }).severe, true);
  assert.equal(detectIntent('başım dönüyor', { sub: 'rest' }).severe, true);
});
