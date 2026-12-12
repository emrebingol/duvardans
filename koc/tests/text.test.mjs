import test from 'node:test';
import assert from 'node:assert/strict';
import { normSpeech, wordsToDigits, fold, sayDuration, fmtClock, sayReps, ordinalWord, forSpeech } from '../js/text.js';

test('konuşma metni normalleştirilir: sayı kelimeleri rakama döner', () => {
  assert.equal(normSpeech('On iki oldu'), '12 oldu');
  assert.equal(normSpeech('Üç, iki, bir!'), '3 2 1');
  assert.equal(normSpeech('bir buçuk dakika daha'), '1.5 dakika daha');
  assert.equal(wordsToDigits(fold('İKİ YÜZ YİRMİ')), '220');
});

test('süreler doğal Türkçe okunur', () => {
  assert.equal(sayDuration(30), '30 saniye');
  assert.equal(sayDuration(90), '1 buçuk dakika');
  assert.equal(sayDuration(75), '1 dakika 15 saniye');
  assert.equal(fmtClock(75), '1:15');
  assert.equal(sayReps({ min: 12, max: 15 }), '12 ile 15');
});

test('sıra sayıları ve seslendirme düzeltmeleri', () => {
  assert.equal(ordinalWord(2), 'ikinci');
  assert.equal(ordinalWord(12), 'on ikinci');
  assert.equal(ordinalWord(20), 'yirminci');
  assert.equal(forSpeech('Gün 1 – Göğüs / Sırt'), 'Gün 1, Göğüs ve Sırt');
  assert.equal(forSpeech('Dumbbell Bench Press'), 'dambıl benç pres');
  assert.equal(forSpeech('Goblet Squat 3 x 8'), 'Goblet skuat 3 kere 8');
  assert.equal(forSpeech('Kürek çekme'), 'Kürek çekme'); // Türkçe kelimelere dokunmaz
});
