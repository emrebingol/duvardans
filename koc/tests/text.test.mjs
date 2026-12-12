import test from 'node:test';
import assert from 'node:assert/strict';
import { normSpeech, wordsToDigits, fold, sayDuration, fmtClock, sayReps } from '../js/text.js';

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
