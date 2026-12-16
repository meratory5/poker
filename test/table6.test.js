// 3〜6 人卓の表（プッシュ/フォールド、最初に入る範囲）と、履歴の当てはめのテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { classIndex } from '../src/core/handclass.js';
import { EQ, W, PCT, pushFold6, preflop6 } from '../src/ai/tables.js';
import { solvePushFold6 } from '../src/solver/pushfold6.js';
import { solvePreflop6 } from '../src/solver/preflop6.js';
import { readPreflop, mwPath } from '../src/ai/ranges.js';
import { decide } from '../src/ai/baseline.js';

const cls = s => { const [a, b] = parseCards(s); return classIndex(a, b); };
const rowW = new Float64Array(169);
for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) rowW[i] += W[i * 169 + j];
const share = w => { let z = 0, t = 0; for (let i = 0; i < 169; i++) { z += w[i] * rowW[i]; t += rowW[i]; } return z / t; };
const probOf = (r, type) => r.actions.filter(a => a.type === type).reduce((s, a) => s + a.prob, 0);

test('3〜6 人のプッシュ/フォールド: 後ろの位置ほど広く押し、AA は必ず押し、遠さは小さい', () => {
  const r = solvePushFold6(6, 10, 200);
  const f = r.push.map(share);
  for (let p = 1; p < f.length; p++) assert.ok(f[p] > f[p - 1], `位置 ${p}: ${f}`);
  assert.ok(f[0] > 0.08 && f[0] < 0.25, `UTG ${f[0]}`);
  assert.ok(r.push[0][cls('As Ad')] > 0.99 && r.push[0][cls('7s 2d')] < 0.01);
  assert.ok(Math.max(...r.gain) < 0.02, `遠さ ${r.gain}`);
  const t = pushFold6(6, 10);                     // 書き出した表も同じ形
  assert.ok(Math.abs(share(t.push[0]) - f[0]) < 0.03);
  assert.equal(pushFold6(2, 10), null);
  assert.equal(pushFold6(6, 20), null);
});

test('3〜6 人卓のプリフロップの表: 後ろの位置ほど広く入り、tax を入れると早い位置が締まる', () => {
  const a = solvePreflop6(EQ, W, 6, 100, 120, { pct: PCT, multi: 0.1 });
  const b = solvePreflop6(EQ, W, 6, 100, 120, { pct: PCT, multi: 0.1, tax: 0.06 });
  const fa = a.open.map(share), fb = b.open.map(share);
  for (let p = 1; p <= 3; p++) assert.ok(fb[p] > fb[p - 1], `位置 ${p}: ${fb}`);
  assert.ok(fb[0] < fa[0] - 0.05, `UTG ${fa[0]} → ${fb[0]}`);
  assert.ok(b.open[0][cls('As Ad')] > 0.99 && b.open[0][cls('7s 2d')] < 0.01);
  const t = preflop6(6, 100);
  assert.ok(t.openFreq[0] > 0.14 && t.openFreq[0] < 0.24, `表の UTG ${t.openFreq[0]}`);
  assert.equal(preflop6(6, 20), null);            // 24bb 以下は使わない
  assert.equal(preflop6(2, 100), null);
});

test('6 人卓の履歴の当てはめ: 最初に入った人のレンジは表から、リンプや 3 人目が入ると外れる', () => {
  const mk = () => createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: parseCards('2c 3c 4d 5d 6h 7h 8s 9s Ts Js Qh Kh As Ad 2d 3d 4h 5h') });
  let h = mk();                                    // 最初に動くのは席 2（UTG）
  assert.equal(decide(h, 2).info.table6, true);    // 最初に入る判断は表から
  applyAction(h, { type: 'raise', to: 44 });
  let m = mwPath(h);
  assert.ok(m && m.p === 2 && m.q === -1 && m.openW);
  const pf = readPreflop(h);
  assert.ok(pf.range[2].w && Math.abs(pf.range[2].top - preflop6(6, 100).openFreq[0]) < 0.02, `UTG のレンジ ${pf.range[2].top}`);
  assert.equal(decide(h, 3).info.pair6, true);     // 受け方は組の表（2026-12-06、9 回目から既定）
  assert.notEqual(decide(h, 3, { adj: { pair6: 0 } }).info.table6, true); // adj.pair6 = 0 なら前の経験則
  applyAction(h, { type: 'call' });
  applyAction(h, { type: 'call' });                // 3 人目が入った → 表の筋から外れる
  assert.equal(mwPath(h), null);
  h = mk();
  applyAction(h, { type: 'call' });                // リンプ → 表に無い
  assert.equal(mwPath(h), null);
});

test('表を使う局面のヒント: 理由の「このハンドは」の行が、実際に出す頻度と食い違わない（順位の重みで入る広さが変わるとき）', () => {
  // 2026-12-05 に画面で見つけた: 6 人卓・UTG・100bb・44 で、棒は「フォールド 100%」なのに理由の行は表のまま「レイズ 100%」だった
  const h = createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: parseCards('2c 3c 4d 5d 6h 7h 8s 9s Ts Js Qh Kh As Ad 2d 3d 4h 5h') });
  h.players[2].hole = parseCards('4d 4h');
  const last = r => r.info.notes.filter(s => s.startsWith('このハンド')).pop();
  let r = decide(h, 2);                            // 賞金 2 人 → 順位の重みで入る広さが狭まり、44 は降りる
  assert.ok(r.info.press > 0 && r.info.table6);
  assert.ok(probOf(r, 'fold') > 0.99, JSON.stringify(r.actions));
  assert.match(last(r), /表では レイズ 100%/);
  assert.match(last(r), /実際の頻度は フォールド 100%$/);
  h.payouts = [1];                                 // 順位の重みなし → 表のまま
  r = decide(h, 2);
  assert.ok(probOf(r, 'raise') > 0.99);
  assert.equal(last(r), 'このハンド（44）は：レイズ 100%');
});
