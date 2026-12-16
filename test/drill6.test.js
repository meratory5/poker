// 3〜6 人のプッシュ/フォールドの練習（src/ai/drill6.js。2026-12-16）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MULTI_N, MULTI_STACKS, spotValues6, grade6, makeSpot6, spotText6, posName, addMulti } from '../src/ai/drill6.js';
import { loadDrill, addResult, emptyDrill } from '../src/ai/drill.js';
import { makeRng } from '../src/core/cards.js';

test('3〜6 人の練習: 値が表の頻度と食い違わない（全局面・全手で 0.002bb 以内）', () => {
  let n6 = 0;
  for (const n of MULTI_N) for (const S of MULTI_STACKS) for (let p = 0; p < n - 1; p++) for (const q of [null, ...Array.from({ length: n - 1 - p }, (_, k) => p + 1 + k)]) for (let c = 0; c < 169; c++) {
    const v = spotValues6(n, S, p, q, c), d = v.ev[0] - v.ev[1];
    if (v.freq > 0.98) assert.ok(d > -0.002, `${n} ${S} ${p} ${q} ${c} ${d}`);
    if (v.freq < 0.02) assert.ok(d < 0.002, `${n} ${S} ${p} ${q} ${c} ${d}`);
    n6++;
  }
  assert.equal(n6, 64896);
});

test('3〜6 人の練習: 値の形（降りる = 置いたブラインドを失う、受ける境目の勝率）', () => {
  // 6 人 10bb、UTG（位置 0）が最初に入る: 降りる値は 0、AA は押す
  const aa = 12 * 14, v = spotValues6(6, 10, 0, null, aa);
  assert.equal(v.ev[1], 0); assert.ok(v.ev[0] > 1 && v.freq > 0.99);
  // SB（位置 4）がオールイン、BB（位置 5）が受ける: 降りる値は −1、境目は (S − 1) / 2S
  const w = spotValues6(6, 10, 4, 5, aa);
  assert.equal(w.ev[1], -1); assert.ok(Math.abs(w.need - 9 / 20) < 1e-12);
  // BTN（位置 3）がオールイン、BB が受ける: SB の 0.5 が死に金。境目は (10 − 1) / (20 + 0.5)
  assert.ok(Math.abs(spotValues6(6, 10, 3, 5, aa).need - 9 / 20.5) < 1e-12);
  assert.equal(posName(6, 0), 'UTG'); assert.equal(posName(3, 0), 'BTN'); assert.equal(posName(4, 3), 'BB');
  assert.throws(() => spotValues6(6, 7, 0, null, aa));
});

test('3〜6 人の練習: 出題・採点・成績の保存', () => {
  const rng = makeRng(5);
  let rec = emptyDrill();
  for (let i = 0; i < 200; i++) {
    const s = makeSpot6(rng, { n: [4], kind: i % 2 ? 'call' : 'open' });
    assert.equal(s.n, 4); assert.ok(MULTI_STACKS.includes(s.S));
    assert.equal(s.q == null, i % 2 === 0);
    if (s.q != null) assert.ok(s.q > s.p && s.q < 4);
    assert.match(spotText6(s), /4 人卓/);
    const v = spotValues6(s.n, s.S, s.p, s.q, s.cls), best = v.ev[0] >= v.ev[1] ? v.acts[0] : v.acts[1];
    const g = grade6(s, best);
    assert.ok(g.correct && g.loss === 0, JSON.stringify([s, g.verdict]));
    rec = addMulti(rec, grade6(s, v.acts[1]));
  }
  assert.equal(rec.multi.n, 200);
  // 1 対 1 の記録を足しても multi は残る。読み直しても残り、壊れた値は 0 に戻す
  rec = addResult(rec, { role: 'sb', S: 10, cls: 0 }, { act: 'fold', loss: 0, verdict: 'ok' });
  const store = { v: JSON.stringify(rec), getItem() { return this.v; } };
  assert.deepEqual(loadDrill(store).multi, rec.multi);
  assert.deepEqual(loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [], multi: { n: 3, ok: 9, loss: -1 } }) }).multi, { n: 3, ok: 0, loss: 0 });
  assert.deepEqual(loadDrill({ getItem: () => JSON.stringify({ v: 1, log: [] }) }).multi, { n: 0, ok: 0, loss: 0 });
});

test('ゲームのヒント: 3〜6 人のプッシュ/フォールドで「後ろが全員降りる確率」を出す（チップだけの卓）', async () => {
  const { createHand } = await import('../src/core/game.js');
  const { decide } = await import('../src/ai/baseline.js');
  const st = createHand({ stacks: Array(6).fill(160), button: 5, sb: 10, bb: 20, rng: makeRng(3) });
  st.payouts = [1];   // 勝者総取り = 順位の重みなし
  const r = decide(st, st.toAct);
  assert.equal(r.info.source, 'pushfold');
  assert.ok(r.info.notes.some(n => /後ろ 5 人が全員降りるのは \d+%（そのときは場の 1\.5bb を取る）/.test(n)), r.info.notes.join('\n'));
});
