// スポット練習のターン（1 対 1・その場で解く。2026-12-16）: 根の値と、出題・採点・成績の保存
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveTurn } from '../src/solver/turn.js';
import { makeRng, parseCards } from '../src/core/cards.js';
import { riverRanges } from '../src/ai/drill-river.js';
import { makeTurnSpot, gradeTurn, addTurn, turnHistText } from '../src/ai/drill-turn.js';
import { loadDrill, emptyDrill } from '../src/ai/drill.js';

test('turn rootValues: the average mix is worth (almost) the best action', () => {
  const board = parseCards('Kh 9d 5c 2s');
  const r = solveTurn({ board, ranges: riverRanges(40), pot: 40, stacks: [380, 380], oop: 0, iters: 80, maxHands: 60, betFracs: [0.33, 0.75] });
  const rv = r.rootValues();
  assert.equal(rv.idx.length, 60);
  const gaps = [];
  rv.values.forEach((v, i) => {
    assert.equal(v.length, r.actions.length);
    const f = rv.freq[i];
    assert.ok(Math.abs(f.reduce((a, b) => a + b, 0) - 1) < 1e-6);
    gaps.push(Math.max(...v) - v.reduce((s, x, a) => s + x * f[a], 0));
  });
  gaps.sort((a, b) => a - b);
  assert.ok(gaps[Math.floor(gaps.length * 0.95)] < 0.5, 'gap95 ' + gaps[Math.floor(gaps.length * 0.95)]);   // 0.05bb（チップは 0.1bb）
  // ベットを受ける根では降りると 0
  const f = solveTurn({ board, ranges: riverRanges(40).reverse(), pot: 70, toCall: 30, stacks: [380, 350], raises: 1, oop: 1, iters: 30, maxHands: 40 });
  const fv = f.rootValues();
  assert.equal(f.actions[0].kind, 'fold');
  assert.ok(fv.values.every(v => v[0] === 0));
});

test('turn spot: shape, grading and saving', () => {
  const rng = makeRng(4);
  for (const p of ['first', 'check', 'bet']) {
    const s = makeTurnSpot(rng, { paths: [p], stacks: [40], iters: 30, hands: 50 });
    assert.ok(s, p);
    assert.equal(s.board.length, 4);
    assert.ok(!s.combo.some(c => s.board.includes(c)));
    assert.equal(s.actor, p === 'first' ? 'BB' : 'SB');
    assert.equal(s.hist.length, p === 'first' ? 0 : 1);
    assert.equal(s.actions.length, s.values.length);
    assert.ok(Math.abs(s.rangeFreq.reduce((a, b) => a + b, 0) - 1) < 1e-6);
    if (p === 'bet') { assert.equal(s.actions[0].kind, 'fold'); assert.match(turnHistText(s), /BB ベット/); }
    const g = gradeTurn(s, s.freq.indexOf(Math.max(...s.freq)));
    assert.equal(g.verdict, 'ok'); assert.equal(g.loss, 0);
    for (let a = 0; a < s.actions.length; a++) { const h = gradeTurn(s, a); if (h.verdict === 'miss') assert.ok(h.loss >= 0.1); }
  }
  assert.throws(() => gradeTurn({ actions: [1], values: [0], freq: [1] }, 3));
  let d = loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [], toy: { n: 0, ok: 0 } }) });
  assert.deepEqual(d.turn, { n: 0, ok: 0, loss: 0 });
  d = addTurn(addTurn(d, { correct: true, loss: 0 }), { correct: false, loss: 0.4 });
  assert.deepEqual(d.turn, { n: 2, ok: 1, loss: 0.4 });
  assert.deepEqual(emptyDrill().turn, { n: 0, ok: 0, loss: 0 });
});
