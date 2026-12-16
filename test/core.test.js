import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, makeRng } from '../src/core/cards.js';
import { evaluate, category } from '../src/core/evaluator.js';
import { createHand, applyAction, legalActions, potOf } from '../src/core/game.js';
import { classIndex, className, CLASS_NCOMBOS, COMBOS } from '../src/core/handclass.js';
import { solveKuhn } from '../src/solver/kuhn.js';

const ev = s => evaluate(parseCards(s));

test('役の種類', () => {
  const cases = [
    ['As Ks Qs Js Ts 2d 3c', 8], ['9h 9d 9s 9c Kd 2s 3s', 7], ['Kh Kd Ks 2c 2d 7s 8s', 6],
    ['Ah 9h 7h 4h 2h Kd Ks', 5], ['5c 6d 7h 8s 9c Ad Ah', 4], ['Ac 2d 3h 4s 5c Kd Qh', 4],
    ['Qh Qd Qs 2c 7d 9s Ts', 3], ['Jh Jd 4s 4c 9d 2s As', 2], ['Th Td 4s 5c 9d 2s As', 1], ['Ah Jd 4s 5c 9d 2s 7h', 0],
  ];
  for (const [s, cat] of cases) assert.equal(category(ev(s)), cat, s);
});

test('役の強弱とキッカー', () => {
  assert.ok(ev('Ah Ad Kc 7d 2s 3h 9c') > ev('Ah Ad Qc 7d 2s 3h 9c'));
  assert.ok(ev('6c 2d 3h 4s 5c Kd Qh') > ev('Ac 2d 3h 4s 5c Kd Qh'));          // 6 ハイ > A-5
  assert.equal(ev('Ah Kd Qc Js Ts 2h 3c'), ev('Ad Kh Qs Jc Td 2h 3c'));        // 引き分け
  assert.ok(ev('Kh Kd Ks 3c 3d 2s 2h') === ev('Kh Kd Ks 3c 3d 7s 8h'));        // フルハウスは 5 枚だけ
  assert.ok(ev('Ah Ad Ac Kd Ks Kh 2c') > ev('Kd Ks Kh Ah Ad 2c 3c'));
  assert.ok(ev('Jh Jd 4s 4c 2d 2s As') > ev('Jh Jd 4s 4c 2d 2s Ks'));          // 3 つ目のペアはキッカーにならない
});

test('169 分類', () => {
  assert.equal(CLASS_NCOMBOS.reduce((a, b) => a + b), 1326);
  assert.equal(COMBOS.length, 1326);
  const [a, b] = parseCards('As Ks');
  assert.equal(className(classIndex(a, b)), 'AKs');
  assert.equal(className(classIndex(...parseCards('7d 7h'))), '77');
  assert.equal(className(classIndex(...parseCards('2c Td'))), 'T2o');
});

// 配られる順に並べた札から deck を作る（deck は末尾から引く）
const deckOf = s => parseCards(s).reverse();

test('サイドポット: 短いオールインは自分が出した分までしか取れない', () => {
  // 3 人。ボタン = 席 0、SB = 1、BB = 2。配る順は 席 1, 2, 0
  const deck = deckOf('Ah Ad  Kh Kd  Qh Qd   2c 7d 9s  3h  4c');
  const h = createHand({ stacks: [1000, 100, 1000], button: 0, sb: 10, bb: 20, deck });
  assert.equal(h.toAct, 0);
  applyAction(h, { type: 'raise', to: 300 });   // 席 0（QQ）
  applyAction(h, { type: 'call' });             // 席 1（AA）100 でオールイン
  applyAction(h, { type: 'call' });             // 席 2（KK）
  while (!h.done) applyAction(h, { type: 'check' });
  assert.deepEqual(h.players.map(p => p.stack), [700, 300, 1100]);   // AA はメイン 300、KK がサイド 400
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 2100);
});

test('応じられなかった分は戻る / 全員降りたら終わり', () => {
  const h = createHand({ stacks: [500, 500, 500], button: 0, sb: 10, bb: 20, rng: makeRng(1) });
  applyAction(h, { type: 'raise', to: 500 });
  applyAction(h, { type: 'fold' });
  applyAction(h, { type: 'fold' });
  assert.ok(h.done);
  assert.deepEqual(h.players.map(p => p.stack), [530, 490, 480]);
});

test('1 対 1 はボタンが SB で先に動き、フロップ以降は BB が先', () => {
  const h = createHand({ stacks: [500, 0, 500], button: 0, sb: 10, bb: 20, rng: makeRng(2) });
  assert.equal(h.sbSeat, 0); assert.equal(h.bbSeat, 2); assert.equal(h.toAct, 0);
  applyAction(h, { type: 'call' });
  assert.equal(h.toAct, 2);            // BB にはチェックかレイズの権利がある
  applyAction(h, { type: 'check' });
  assert.equal(h.street, 1); assert.equal(h.toAct, 2);
});

test('でたらめに打ってもチップの合計は変わらない', () => {
  const rng = makeRng(7);
  for (let g = 0; g < 3000; g++) {
    const n = 2 + Math.floor(rng() * 5);
    const stacks = Array.from({ length: n }, () => 20 + Math.floor(rng() * 3000));
    const total = stacks.reduce((a, b) => a + b);
    const h = createHand({ stacks, button: Math.floor(rng() * n), sb: 10, bb: 20, rng });
    let steps = 0;
    while (!h.done) {
      const la = legalActions(h), r = rng();
      assert.equal(potOf(h) + h.players.reduce((s, p) => s + p.stack, 0), total);
      if (la.canRaise && r < 0.3) applyAction(h, { type: 'raise', to: la.minTo + Math.floor(rng() * (la.maxTo - la.minTo + 1)) });
      else if (la.canCheck) applyAction(h, { type: 'check' });
      else if (r < 0.75) applyAction(h, { type: 'call' });
      else applyAction(h, { type: 'fold' });
      assert.ok(++steps < 500);
    }
    assert.equal(h.players.reduce((s, p) => s + p.stack, 0), total);
    assert.ok(h.players.every(p => p.stack >= 0));
  }
});

test('CFR がクーンポーカーの既知の解に届く', () => {
  const { strategy, value } = solveKuhn(20000);
  assert.ok(Math.abs(value - -1 / 18) < 0.003, `値 ${value}`);
  assert.ok(Math.abs(strategy['Jp'].bet - 1 / 3) < 0.03);   // 後手 J、チェックされた → 1/3 でブラフ
  assert.ok(Math.abs(strategy['Qb'].bet - 1 / 3) < 0.03);   // 後手 Q、ベットされた → 1/3 でコール
  assert.ok(strategy['Kb'].bet > 0.99 && strategy['Jb'].bet < 0.01);
  assert.ok(Math.abs(strategy['K'].bet - 3 * strategy['J'].bet) < 0.03);   // 先手は K のベットが J のブラフの 3 倍
});
