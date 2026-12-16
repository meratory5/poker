// ごく浅いスタックで、来るブラインドを降りる価値に入れる（2026-12-07。src/ai/icmpf.js の blindFlow、baseline.js の fgsOf・fgsNote）
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { COMBOS, CLASS_COMBOS, classIndex } from '../src/core/handclass.js';
import { PCT } from '../src/ai/tables.js';
import { blindFlow, solveIcmPushFold, shareOf, icmPushFold, hasIcmPf, primeIcmPf } from '../src/ai/icmpf.js';
import { decide, fgsOf } from '../src/ai/baseline.js';

const close = (a, b) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-9, `${a} / ${b}`));

test('来るブラインド: blindFlow はボタンを回してブラインドを払わせ、ポットを残りの人で等分する', () => {
  // 3 人（打つ順 = BTN / SB / BB）。次のハンドは BTN が BB、BB が SB
  close(blindFlow([2, 5, 8], 1), [1.5, 5.5, 8]);
  close(blindFlow([2, 5, 8], 2), [1.5, 5, 8.5]);
  close(blindFlow([2, 5, 8], 3), [2, 5, 8]);                 // 1 周で出入りは 0
  close(blindFlow([2, 0, 8], 1), [1.75, 0, 8.25]);           // SB が飛んだら 1 対 1（ボタンが SB）
  close(blindFlow([1, 5, 8, 4], 1), [0.375, 5.375, 8.375, 3.875]);   // 4 人: 最初に打つ人が次の BB。1bb しか無ければ全部払う
  close(blindFlow([2, 5, 8], 1, [2]), [1, 6, 8]);            // 次のハンドで BB が 2 倍
  close(blindFlow([2, 5, 8], 0), [2, 5, 8]);                 // 0 ハンドは何もしない
});

test('来るブラインド: 次に BB を払う 2bb は、1 ハンドを切り離した ICM より広く押す（3 人 2 / 8 / 10bb）', () => {
  const pay = [0.65, 0.35];
  const off = solveIcmPushFold([2, 8, 10], pay, 150), on = solveIcmPushFold([2, 8, 10], pay, 150, { H: 1 });
  assert.ok(shareOf(off.push[0]) < 0.3, `切り離し ${shareOf(off.push[0])}`);
  assert.ok(shareOf(on.push[0]) > 0.4, `FGS ${shareOf(on.push[0])}`);
  // 覚えの鍵は FGS の設定ごとに別（画面の Worker で先に解いて入れる口も同じ）
  const S = [3.1, 6.2, 9.4];
  assert.equal(hasIcmPf(S, pay, undefined, { H: 1 }), false);
  const r = icmPushFold(S, pay, undefined, null);
  assert.equal(hasIcmPf(S, pay), true);
  assert.equal(hasIcmPf(S, pay, undefined, { H: 1 }), false);
  primeIcmPf(S, pay, r, undefined, { H: 1, ahead: [] });
  assert.equal(hasIcmPf(S, pay, undefined, { H: 1 }), true);
  assert.equal(hasIcmPf(S, pay, undefined, { H: 1, ahead: [2] }), false);   // レベルが上がるなら別
});

// 6 席の卓で席 3（BTN）・4（SB）・5（BB）だけ生きている形。BB 100
function threeHanded(stacks, cls) {
  const h = createHand({ stacks: [0, 0, 0, ...stacks], button: 3, sb: 50, bb: 100, rng: makeRng(1) });
  h.players[h.toAct].hole = COMBOS[CLASS_COMBOS[cls][0]].slice();
  return h;
}

test('来るブラインド: ヒントの行の数字（BB までのハンド数・払った後の残り・この手より良い手が来ない確率）と棒が食い違わない', () => {
  const c = classIndex(...[COMBOS[CLASS_COMBOS[100][0]]][0]);
  const h = threeHanded([200, 800, 1000], c);
  const fg = fgsOf(h, { fgs: 1 });
  assert.deepEqual(fg, { H: 1, ahead: [] });
  const r = decide(h, h.toAct, { adj: { fgs: 1 } });
  const line = r.info.notes.find(t => t.includes('BB を払う'));
  assert.ok(line && line.includes('次のハンドで BB を払う') && line.includes('1.0bb') && line.includes('選べるハンドはもう無い'), line);
  assert.equal(r.info.blindsAhead.k, 1);
  // 押す範囲の行の「このハンドは X% でオールイン」と棒が同じ
  const push = r.actions.filter(a => a.type === 'raise').reduce((s, a) => s + a.prob, 0);
  const m = r.info.notes.join('\n').match(/このハンドは (\d+)% でオールイン/);
  assert.ok(m && Math.abs(Number(m[1]) - Math.round(push * 100)) <= 1, `${m && m[1]} / ${push}`);
  // 4 人・最初に打つ人より 1 つ後ろ（BTN）: BB まで 2 ハンド、選べるのはあと 1 ハンド → この手より良い手が来ない確率 = 1 − 上位の割合
  const h4 = createHand({ stacks: [0, 0, 1000, 300, 900, 800], button: 3, sb: 50, bb: 100, rng: makeRng(2) });
  applyAction(h4, { type: 'fold' });   // 最初に打つ人（席 2）が降りる → BTN（席 3）の番
  assert.equal(h4.toAct, 3);
  h4.players[3].hole = COMBOS[CLASS_COMBOS[c][0]].slice();
  const r4 = decide(h4, 3, { adj: { fgs: 1 } });
  const l4 = r4.info.notes.find(t => t.includes('BB を払う'));
  assert.ok(l4 && l4.includes('あと 2 ハンド') && l4.includes('残りは 2.0bb'), l4);
  assert.ok(l4.includes(`${Math.round((1 - PCT[c]) * 100)}%（目安）`), l4);
  // 既定（FGS は切）でも行は出す（答えはこの数字で決めていない、と添える）。adj.fgsLine 0 で出さない。7bb なら出さない
  const d0 = decide(h, h.toAct, {}).info.notes.find(t => t.includes('BB を払う'));
  assert.ok(d0 && d0.includes('答え（棒）はこの数字では決めていない') && !d0.includes('この後 1 ハンドのブラインド'), d0);
  assert.ok(!decide(h, h.toAct, { adj: { fgsLine: 0 } }).info.notes.some(t => t.includes('BB を払う')));
  assert.ok(!decide(threeHanded([700, 800, 1000], c), 3, {}).info.notes.some(t => t.includes('BB を払う')));
});

test('相手が全員オールイン済みで SB が受けるだけの局面でも、答えが空にならない（2026-12-07 に tools/fgs.js で見つけた NaN）', () => {
  const h = createHand({ stacks: [0, 0, 560, 480, 0, 10960], button: 3, sb: 400, bb: 800, rng: makeRng(3) });
  applyAction(h, { type: 'call' });           // 席 3 が 480 でオールインのコール（BB の席 2 は 560 でオールイン）
  assert.equal(h.toAct, 5);
  const r = decide(h, 5, {});
  assert.ok(r.actions.length > 0);
  assert.ok(Math.abs(r.actions.reduce((s, a) => s + a.prob, 0) - 1) < 1e-9);
});
