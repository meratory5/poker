// 3〜6 人卓で 1 人が入った後の 2 人の組の表（pair6）・リンプへの答えの表（limp6）と、測定用の 3 ベットの突きのテスト（2026-12-06、9 回目）
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { classIndex } from '../src/core/handclass.js';
import { EQ, W, PCT, preflop6, pair6 } from '../src/ai/tables.js';
import { solvePair6 } from '../src/solver/pair6.js';
import { readPreflop, mwPath } from '../src/ai/ranges.js';
import { decide } from '../src/ai/baseline.js';

const cls = s => { const [a, b] = parseCards(s); return classIndex(a, b); };
const probOf = (r, type) => r.actions.filter(a => a.type === type).reduce((s, a) => s + a.prob, 0);
const deck = '2c 3c 4d 5d 6h 7h 8s 9s Ts Js Qh Kh As Ad 2d 3d 4h 5h';

test('組のゲーム: 入る範囲を固定すると 2 人のゲームになり、遠さはほぼ 0 まで縮む。AA は降りず、72o は 3 ベットに降りる', () => {
  const r = solvePair6(EQ, W, 6, 100, 0, 5, preflop6(6, 100).open(0), { pct: PCT, iters: 300 });
  assert.ok(r.exploit < 0.003, `遠さ ${r.exploit}`);
  const root = r.nodes[0], r3 = r.nodes.find(n => n.path === 'r');
  assert.deepEqual(root.acts.map(a => a[0]), ['f', 'c', 'r']);
  const at = (nd, c) => Array.from(nd.strat.subarray(c * nd.acts.length, (c + 1) * nd.acts.length));
  assert.ok(at(root, cls('As Ad'))[0] < 0.01 && at(r3, cls('As Ad'))[0] < 0.01);
  assert.ok(at(root, cls('7s 2d'))[0] > 0.99);
  // デッドマネー: UTG 対 BB は SB の 0.5 だけ
  assert.equal(r.dead, 0.5);
});

test('組の表: 24bb 以下と表の無い人数は null、深さは一番近い表', () => {
  assert.equal(pair6(6, 20), null);
  assert.equal(pair6(2, 100), null);
  assert.equal(pair6(6, 60).depth, 40);
  assert.equal(pair6(6, 80).depth, 100);
  const nd = pair6(6, 100).node(0, 5, '');
  assert.ok(nd && nd.player === 1 && nd.acts.length === 3);
  const p = nd.prob(cls('Ks Kd'));
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 0.01);
});

test('既定の 6 人卓: オープンへの答えと 3 ベットへの答えを組の表で打ち、レンジも表から読む。adj.pair6 = 0 で前の経験則', () => {
  const h = createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: parseCards(deck) });
  h.payouts = [1];
  applyAction(h, { type: 'raise', to: 44 });       // UTG（席 2）が入る
  let r = decide(h, 3);
  assert.equal(r.info.pair6, true);
  assert.notEqual(decide(h, 3, { adj: { pair6: 0 } }).info.pair6, true);
  for (let s = 3; s <= 4; s++) applyAction(h, { type: 'fold' });
  applyAction(h, { type: 'raise', to: 132 });      // BTN（席 5）が 3 ベット
  const m = mwPath(h, true);
  assert.ok(m && m.p === 2 && m.q === 5 && m.path === 'r');
  applyAction(h, { type: 'fold' }); applyAction(h, { type: 'fold' });
  r = decide(h, 2);                                // UTG が 3 ベットに答える
  assert.equal(r.info.pair6, true);
  const pf = readPreflop(h, true, false, { pair6: 1 });
  assert.ok(pf.range[5].w && pf.range[5].top < 0.15, `3 ベットのレンジ ${pf.range[5].top}`);
  assert.ok(!readPreflop(h, true, false, { pair6: 1, pair6Read: 0 }).range[5].w);
});

test('3 人卓は組の表を使わない（PAIR6_MIN = 4。鏡合わせで悪くなったため）。adj.pair6Min = 3 で使う', () => {
  const h = createHand({ stacks: Array(3).fill(2000), button: 2, sb: 10, bb: 20, deck: parseCards(deck) });
  h.payouts = [1];
  applyAction(h, { type: 'raise', to: 50 });       // BTN（席 0）が入る
  assert.notEqual(decide(h, 1).info.pair6, true);
  assert.equal(decide(h, 1, { adj: { pair6Min: 3 } }).info.pair6, true);
  assert.equal(mwPath(h, 4).pair, false);
  assert.equal(mwPath(h, 3).pair, true);
});

test('測定用の 3 ベットの突き: x3bet はどの手でも 3 ベット、f3bet / c3bet は入った後の 3 ベットに必ず降りる / 受ける', () => {
  const h = createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: parseCards(deck) });
  h.payouts = [1];
  applyAction(h, { type: 'raise', to: 44 });
  const r = decide(h, 3, { adj: { x3: 1 } });
  assert.ok(probOf(r, 'raise') > 0.99, JSON.stringify(r.actions));
  for (let s = 3; s <= 4; s++) applyAction(h, { type: 'fold' });
  applyAction(h, { type: 'raise', to: 132 });
  applyAction(h, { type: 'fold' }); applyAction(h, { type: 'fold' });
  assert.ok(probOf(decide(h, 2, { adj: { f3: 1 } }), 'fold') > 0.99);
  assert.ok(probOf(decide(h, 2, { adj: { c3: 1 } }), 'call') > 0.99);
});

test('組の表の読み替え（10 回目）: 25bb の小さい 3 ベットは表がほぼ選ばないので、オールインを選ぶ手と読み替えて先を解き直してある。レンジの読みも同じで、理由文にそう書く', () => {
  const root = pair6(6, 25).node(0, 1, '');
  const ri = root.acts.findIndex(a => a[0] === 'r'), ai = root.acts.findIndex(a => a[0] === 'a');
  assert.equal(root.acts[ri][2], ai);
  const h = createHand({ stacks: Array(6).fill(500), button: 5, sb: 10, bb: 20, deck: parseCards(deck) });
  h.payouts = [1];
  applyAction(h, { type: 'raise', to: 40 });       // UTG（席 2）が入る
  applyAction(h, { type: 'raise', to: 132 });      // HJ（席 3）が小さい 3 ベット
  for (let i = 0; i < 4; i++) applyAction(h, { type: 'fold' });
  const m = mwPath(h, true);
  assert.deepEqual(m.subbed, [3]);
  // HJ のレンジは「オールインを選ぶ手」: AA は残り、72o は残らない
  assert.ok(m.w[3][cls('As Ad')] > 0.5 && m.w[3][cls('7s 2d')] < 1e-3);
  const r = decide(h, 2);
  assert.equal(r.info.pair6, true);
  assert.ok(r.info.notes.some(t => t.includes('解き直した')), JSON.stringify(r.info.notes));
});

test('組の表の範囲外の手（10 回目）: 来るはずの無い手は近い順位の手の写しではなく、その節の相手のレンジへの最良応答。100bb の UTG の 98o は 3 ベットに降りる', () => {
  const nd = pair6(6, 100).node(0, 1, 'r');
  assert.ok(nd.prob(cls('9s 8d'))[0] > 0.99);
  // 範囲内の AA は降りない
  assert.ok(nd.prob(cls('As Ad'))[0] < 0.01);
});
