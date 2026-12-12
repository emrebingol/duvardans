import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInterview, buildPlan } from '../js/planner.js';

test('görüşme cevabı çözümlenir', () => {
  const i = parseInterview('Yarım saatim var, evdeyim, iki dambıl var');
  assert.equal(i.minutes, 30);
  assert.equal(i.location, 'home');
  assert.ok(i.equipment.includes('dumbbell'));
  assert.deepEqual(i.missing, []);
  assert.deepEqual(parseInterview('merhaba').missing, ['minutes', 'location']);
});

test('plan süreye ve kısıtlara uyar', () => {
  const plan = buildPlan(parseInterview('15 dk, ekipman yok, dizim ağrıyor, sessiz olsun'));
  const items = plan.days[0].items;
  const main = items.filter((x) => x.phase === 'main');
  assert.ok(main.length >= 2);
  assert.ok(main.every((x) => !/jump|zıpla|burpee|lunge/i.test(x.name)), main.map((x) => x.name).join(', '));
  const big = buildPlan(parseInterview('45 dakika salondayım bacak çalışalım'));
  const bigMain = big.days[0].items.filter((x) => x.phase === 'main');
  assert.ok(bigMain.length >= 4 && bigMain.length <= 7);
  assert.ok(bigMain.every((x) => x.sets >= 3 && x.sets <= 4));
});
