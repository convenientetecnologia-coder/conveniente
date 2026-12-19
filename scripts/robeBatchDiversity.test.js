'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const v5 = require('./robeV5');
function fixture(cities, counts = { P: 5, M: 3, G: 2 }) {
  const cfg = { robe: { cidadesExtrasGlobais: cities } }, state = { lastBlock: { rows: cities.map(city => ({ city, count: 10 })) } };
  const slots = cities.flatMap(city => Object.entries(counts).flatMap(([size, n]) => Array.from({ length: n }, () => ({ city, size }))));
  v5.installBlock(state, { queue: slots, planGeneratedAt: Date.now() });
  return { state, cfg };
}
test('batch alternates only assigned cities without rebuilding account assignments', () => {
  const { state, cfg } = fixture(['A', 'B', 'C']), batch = { cities: [] };
  const first = v5.take(state, cfg, ['account'], 'account', { batch }); batch.cities.push(first.city);
  const plan = state.v5.plan;
  for (let i = 1; i < 9; i++) {
    const next = v5.take(state, cfg, ['account'], 'account', { batch });
    assert.notEqual(next.city, batch.cities.at(-1)); batch.cities.push(next.city);
    assert.equal(state.v5.plan, plan);
  }
  assert.equal(new Set(batch.cities.slice(0, 3)).size, 3);
});
test('balanced P/M/G gives diversity while consuming exact fleet quotas through full cycles', () => {
  const equal = fixture(['A'], { P: 1, M: 1, G: 1 }), batch = { cities: [] };
  const sizes = Array.from({ length: 3 }, () => v5.take(equal.state, equal.cfg, ['account'], 'account', { batch }).size);
  assert.equal(new Set(sizes).size, 3);
  const unequal = fixture(['A']), counts = { P: 0, M: 0, G: 0 };
  for (let i = 0; i < 100; i++) counts[v5.take(unequal.state, unequal.cfg, ['account'], 'account', { batch }).size]++;
  assert.deepEqual(counts, { P: 50, M: 30, G: 20 });
});
