// スポット練習のプリフロップ 12〜25bb（1 対 1・近似。2026-12-16）: ノードの値と、出題・採点・成績の保存
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng } from '../src/core/cards.js';
import { solvedAt, makePreSpot, gradePre, addPre, pathText, PRE_PATHS, PRE_GROUPS, MIN_SHARE, MIN_REACH } from '../src/ai/drill-pre.js';
import { loadDrill, emptyDrill } from '../src/ai/drill.js';
import { CLASS_NCOMBOS } from '../src/core/handclass.js';

test('preflop nodeValues: the chosen mix is worth (almost) the best action on reached nodes', () => {
  const r = solvedAt(12, 1500);
  assert.equal(r.nodeValues('zz'), null);
  let checked = 0;
  for (const path of PRE_PATHS) {
    const nv = r.nodeValues(path);
    if (!nv) { assert.ok(path.length >= 2, 'node ' + path); continue; }   // 浅いと再レイズが無い（12bb の rr など）
    assert.equal(nv.player, path.length % 2);   // SB が最初に打つ
    assert.ok(nv.share >= 0 && nv.share <= 1 && nv.oppShare >= 0 && nv.oppShare <= 1);
    if (nv.share < MIN_SHARE || nv.oppShare < MIN_SHARE) continue;
    for (let c = 0; c < CLASS_NCOMBOS.length; c++) {
      if (nv.reach[c] < MIN_REACH) continue;
      const f = nv.freq(c);
      assert.ok(Math.abs(f.reduce((a, b) => a + b, 0) - 1) < 1e-9);
      const v = nv.actions.map((_, a) => nv.value(c, a));
      const mixV = f.reduce((s, x, a) => s + x * v[a], 0);
      assert.ok(Math.max(...v) - mixV < 0.05, `${path} class ${c} gap ${Math.max(...v) - mixV}`);
      checked++;
    }
  }
  assert.ok(checked > 100, 'checked ' + checked);
  // 最初に降りると SB は -0.5bb
  const root = r.nodeValues('');
  const fold = root.actions.findIndex(a => a.t === 'f');
  assert.ok(fold >= 0);
  assert.ok(Math.abs(root.value(0, fold) + 0.5) < 1e-9);
});

test('preflop spot: shape, grading, paths filter and saving', () => {
  const rng = makeRng(5);
  for (let k = 0; k < 4; k++) {
    const spot = makePreSpot(rng, { stacks: [12], iters: 1500 });
    assert.ok(spot);
    assert.equal(spot.S, 12);
    assert.ok(['SB', 'BB'].includes(spot.actor));
    assert.equal(spot.actions.length, spot.values.length);
    assert.equal(spot.labels.length, spot.freq.length);
    assert.ok(Math.abs(spot.rangeFreq.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.equal(typeof pathText(spot.path, 12), 'string');
    const g = gradePre(spot, spot.freq.indexOf(Math.max(...spot.freq)));
    assert.equal(g.verdict, 'ok'); assert.equal(g.loss, 0); assert.ok(g.correct);
    for (let a = 0; a < spot.actions.length; a++) {
      const h = gradePre(spot, a);
      assert.ok(['ok', 'mixed', 'close', 'miss'].includes(h.verdict));
      assert.ok(h.loss >= 0);
      if (h.verdict === 'miss') assert.ok(h.loss >= 0.05 && !h.correct);
    }
  }
  const first = makePreSpot(makeRng(9), { stacks: [12], paths: PRE_GROUPS.first, iters: 1500 });
  assert.equal(first.path, ''); assert.equal(first.actor, 'SB');
  assert.throws(() => gradePre(first, 99));
  const bad = makePreSpot(makeRng(9), { stacks: [999], paths: [''], iters: 1500 });   // 無い深さは全部から選ぶ
  assert.ok([12, 15, 20, 25].includes(bad.S));
  // 成績の保存（前の版の記録には pre が無い）
  let d = loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [], toy: { n: 1, ok: 1 } }) });
  assert.deepEqual(d.pre, { n: 0, ok: 0, loss: 0 });
  d = addPre(d, { correct: false, loss: 0.3 });
  d = addPre(d, { correct: true, loss: 0 });
  assert.deepEqual(d.pre, { n: 2, ok: 1, loss: 0.3 });
  assert.deepEqual(emptyDrill().pre, { n: 0, ok: 0, loss: 0 });
});
