import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram, parseLine } from '../js/parser.js';

const SAMPLE = `Gün 1 – Göğüs / Sırt
Isınma: 5 dk ip atlama
Dumbbell Bench Press 4 × 12-15 · 3-4 sn iniş
Tek kol dumbbell row 4 × 10 her kol, dinlenme 90 sn
Şınav 3 × maks.
Plank 3 × 45 sn
Soğuma: 5 dk esneme

Gün 2 – Bacak
Goblet Squat 4 × 12 · tempo 3-1-1-0
Romanian Deadlift 3 × 10 · 20 kg
Geri lunge 3 × 10/10
Set arası dinlenme: 60-90 sn`;

test('çok günlü program ayrıştırılır', () => {
  const p = parseProgram(SAMPLE);
  assert.equal(p.days.length, 2);
  const [d1, d2] = p.days;
  assert.deepEqual(d1.items.map((x) => x.phase), ['warmup', 'main', 'main', 'main', 'main', 'cooldown']);
  const bench = d1.items[1];
  assert.equal(bench.sets, 4);
  assert.deepEqual(bench.reps, { min: 12, max: 15 });
  assert.equal(bench.tempo.ecc, 3.5);
  const row = d1.items[2];
  assert.equal(row.name, 'Tek kol dumbbell row');
  assert.equal(row.perSide, true);
  assert.equal(row.rest, 90);
  assert.equal(d1.items[3].amrap, true);
  assert.deepEqual(d1.items[4].duration, { min: 45, max: 45 });
  assert.equal(d2.defaultRest, 75);
  assert.deepEqual(d2.items[0].tempo, { ecc: 3, pauseBottom: 1, con: 1, pauseTop: 0 });
  assert.match(d2.items[1].load, /20 kg/);
  assert.equal(d2.items[2].perSide, true);
});

test('tablolar ve devreler', () => {
  const table = parseProgram('| Hareket | Set | Tekrar | Dinlenme |\n|---|---|---|---|\n| Squat | 4 | 8-10 | 120 sn |\n| Row | 3 | 12 | 60 sn |');
  assert.equal(table.days[0].items.length, 2);
  assert.equal(table.days[0].items[0].rest, 120);
  const circ = parseProgram('3 tur:\n10 burpee\n15 squat\n30 sn mountain climber\nTur arası 60 sn');
  const items = circ.days[0].items;
  assert.equal(items.length, 3);
  assert.ok(items.every((x) => x.circuit && x.circuit === items[0].circuit));
  assert.equal(items[0].circuitRounds, 3);
});

test('tek satır: belirsiz satırlar ve birleştirme', () => {
  assert.deepEqual(parseLine('3 x 45 sn plank').duration, { min: 45, max: 45 });
  const merged = parseProgram('Squat\n4x12');
  assert.equal(merged.days[0].items.length, 1);
  assert.equal(merged.days[0].items[0].sets, 4);
});
