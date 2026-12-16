// スポット練習のリバー（2026-12-16）: ソルバーのノードの値と、出題・採点・成績の保存
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveRiver } from '../src/solver/river.js';
import { makeRng, parseCards } from '../src/core/cards.js';
import { riverRanges, makeRiverSpot, gradeRiver, actLabel, histText, addRiver, RIVER_PATHS, MIN_SHARE } from '../src/ai/drill-river.js';
import { loadDrill, emptyDrill } from '../src/ai/drill.js';

test('river nodeAt: values are consistent with the equilibrium frequencies', () => {
  const board = parseCards('Kh 9d 5c 2s 7h');
  const r = solveRiver({ board, ranges: riverRanges(25), pot: 40, stacks: [230, 230], iters: 600 });
  assert.ok(r.exploitability / 10 < 0.01, 'exploitability ' + r.exploitability);
  for (const path of RIVER_PATHS) {
    const nd = r.nodeAt(path);
    assert.ok(nd, 'node ' + path);
    assert.equal(nd.actor, path.length % 2 === 0 ? 0 : 1);
    assert.ok(nd.reachShare > 0 && nd.reachShare <= 1 && nd.oppReachShare > 0 && nd.oppReachShare <= 1);
    if (nd.reachShare < MIN_SHARE || nd.oppReachShare < MIN_SHARE) continue;   // ほとんど来ない局面は出題しない（解が揺れる）
    let mx = 0;
    for (let i = 0; i < nd.combos.length; i++) mx = Math.max(mx, nd.reachOf(i));
    const gaps = [];
    for (let i = 0; i < nd.combos.length; i++) {
      if (nd.reachOf(i) < 0.25 * mx) continue;
      const f = nd.freqOf(i), v = nd.valuesOf(i);
      assert.ok(Math.abs(f.reduce((a, b) => a + b, 0) - 1) < 1e-9);
      const mixV = f.reduce((s, x, a) => s + x * v[a], 0);
      gaps.push(Math.max(...v) - mixV);
      if (nd.actions[0].kind === 'fold') assert.equal(v[0], 0);   // 降りるのはリバーの始めから見て ±0
    }
    gaps.sort((a, b) => a - b);
    // 来る重みが大きい手では、平均戦略の値は一番良いアクションの値にほぼ届く（チップ。0.1bb = 1）
    assert.ok(gaps[Math.floor(gaps.length * 0.95)] < 0.5, `path ${path} gap95 ${gaps[Math.floor(gaps.length * 0.95)]}`);
  }
  assert.equal(r.nodeAt([9]), null);
  assert.equal(r.nodeAt([0, 0]), null);   // チェック・チェックは終端
});

test('river spot: shape, grading and saving', () => {
  const rng = makeRng(11);
  const spot = makeRiverSpot(rng, { iters: 300, stacks: [25] });
  assert.ok(spot);
  assert.equal(spot.board.length, 5);
  assert.ok(!spot.combo.some(c => spot.board.includes(c)), 'hand overlaps board');
  assert.equal(spot.actions.length, spot.values.length);
  assert.equal(spot.actions.length, spot.freq.length);
  assert.ok(['BB', 'SB'].includes(spot.actor));
  assert.equal(spot.S, 25); assert.equal(spot.pot, 4); assert.deepEqual(spot.stacks, [23, 23]);
  assert.ok(spot.actions.every(a => a.add >= 0 && a.add <= 23));
  // 賭け額は 0.1bb の刻み（1/3 ポットは 1.3bb）
  const bets = spot.actions.filter(a => a.kind === 'bet').map(a => a.add);
  if (bets.length) assert.ok(bets.includes(1.3) || bets.includes(3), JSON.stringify(bets));
  assert.ok(typeof histText(spot) === 'string');
  for (let a = 0; a < spot.actions.length; a++) {
    const g = gradeRiver(spot, a);
    assert.ok(['ok', 'mixed', 'close', 'miss'].includes(g.verdict));
    assert.equal(g.correct, g.verdict !== 'miss');
    if (g.verdict === 'ok') assert.equal(a, g.eqAct);
    if (g.verdict === 'ok' || g.verdict === 'mixed') assert.equal(g.loss, 0);
    if (g.verdict === 'miss') assert.ok(g.loss >= 0.1);
    assert.ok(actLabel(spot.actions[a], spot.pot).length > 0);
  }
  assert.throws(() => gradeRiver(spot, 9));
  // 「ベットを受ける」だけに絞ると、最初のアクションは降りる
  const face = makeRiverSpot(makeRng(5), { iters: 300, stacks: [40], paths: [[1], [2], [0, 1], [0, 2]] });
  assert.equal(face.actions[0].kind, 'fold');
  assert.ok(face.hist.length >= 1 && face.hist[face.hist.length - 1].kind === 'bet');
  // 無い深さだけを頼むと全部の深さから出す
  assert.ok([25, 40, 100].includes(makeRiverSpot(makeRng(2), { iters: 200, stacks: [999] }).S));
  // 成績
  let p = emptyDrill();
  p = addRiver(p, { correct: true, loss: 0 });
  p = addRiver(p, { correct: false, loss: 0.4 });
  assert.deepEqual(p.river, { n: 2, ok: 1, loss: 0.4 });
  const store = { v: JSON.stringify(p), getItem() { return this.v; } };
  assert.deepEqual(loadDrill(store).river, { n: 2, ok: 1, loss: 0.4 });
  // 古い保存（river なし）や壊れた値
  assert.deepEqual(loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [] }) }).river, { n: 0, ok: 0, loss: 0 });
  assert.deepEqual(loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [], river: { n: 2, ok: 5, loss: -1 } }) }).river, { n: 2, ok: 0, loss: 0 });
});
