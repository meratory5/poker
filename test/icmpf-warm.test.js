// 画面が Worker で先に解いた浅い多人数のプッシュ/フォールドを本体の覚えに入れる口（src/ai/icmpf.js の primeIcmPf。web/app.js の warmIcmPf）
import test from 'node:test';
import assert from 'node:assert/strict';
import { icmPushFold, primeIcmPf, hasIcmPf, solveIcmPushFold, ICMPF_ITERS } from '../src/ai/icmpf.js';

test('ICM のプッシュ/フォールド: 別に解いた答えを覚えに入れると、同じ並び（0.5bb に丸めた）で解き直さずにそれを返す', () => {
  const S = [7.2, 4.9, 9.1], pay = [0.65, 0.35];
  assert.equal(hasIcmPf(S, pay), false);
  const R = [7, 5, 9];
  const s = solveIcmPushFold(R, pay, ICMPF_ITERS), r = { push: s.push, call: s.call, S: R };   // Worker が返すのと同じ形
  primeIcmPf(S, pay, r);
  assert.equal(hasIcmPf(S, pay), true);
  assert.equal(hasIcmPf([7, 5.1, 9], pay), true);          // 丸めると同じ並び
  assert.equal(icmPushFold([7.1, 5.2, 8.9], pay), r);       // 解き直さず、入れた答えそのもの
  assert.equal(hasIcmPf(S, [0.7, 0.3]), false);            // 配分が違えば別
  primeIcmPf([8, 8, 8], pay, null);                        // Worker が落ちた（null）ときは何も入れない
  assert.equal(hasIcmPf([8, 8, 8], pay), false);
});
