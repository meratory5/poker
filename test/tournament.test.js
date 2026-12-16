import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournament, endHand, placings, standings, prizeShares } from '../src/core/tournament.js';

// endHand に渡すハンドの形だけ作る（players の stack が終わったときのチップ、startStacks が開始時）
const fakeHand = (start, end) => ({ startStacks: start, players: end.map((stack, seat) => ({ seat, stack })) });

test('同じハンドで飛んだ人: 開始時のチップが多い方が上、同じなら同順位', () => {
  const t = createTournament({ nPlayers: 6, rng: () => 0 });
  // ハンド 1: 席 5 だけ飛ぶ（6 位）
  endHand(t, fakeHand([2000, 2000, 2000, 2000, 2000, 2000], [4000, 2000, 2000, 2000, 2000, 0]));
  // ハンド 2: 席 1・2・3 が同じハンドで飛ぶ。開始時 席 1 = 2000、席 2 = 2000、席 3 = 1000 → 席 1・2 が 3 位タイ、席 3 が 5 位
  endHand(t, fakeHand([4000, 2000, 2000, 1000, 2000, 0], [9000, 0, 0, 0, 2000, 0]));
  const p = placings(t);
  assert.deepEqual(p, [
    { seat: 0, place: 1 }, { seat: 4, place: 2 },
    { seat: 1, place: 3 }, { seat: 2, place: 3 }, { seat: 3, place: 5 },
    { seat: 5, place: 6 },
  ]);
  assert.deepEqual(standings(t), [0, 4, 1, 2, 3, 5]);
  assert.deepEqual(t.eliminated, [5, 3, 1, 2]);
});

test('席の番号では順位が決まらない（席 0 と席 1 が同じ額から飛んだら同じ順位）', () => {
  const t = createTournament({ nPlayers: 6, rng: () => 0 });
  for (let i = 0; i < 3; i++) {           // 席 2・3・4 が 1 人ずつ飛ぶ（チップの動きは略）
    const end = [2000, 2000, 2000, 2000, 2000, 2000].map((x, s) => (s >= 2 && s <= 2 + i ? 0 : x));
    const start = end.map((x, s) => (s === 2 + i ? 2000 : x));
    endHand(t, fakeHand(start, end));
  }
  // 席 0・1 が同じハンドで 2000 ずつから飛び、席 5 だけ残る。直す前は席 0 が 3 位、席 1 が 2 位になっていた
  endHand(t, fakeHand([2000, 2000, 0, 0, 0, 2000], [0, 0, 0, 0, 0, 6000]));
  assert.deepEqual(placings(t), [
    { seat: 5, place: 1 }, { seat: 0, place: 2 }, { seat: 1, place: 2 },
    { seat: 4, place: 4 }, { seat: 3, place: 5 }, { seat: 2, place: 6 },
  ]);
});

test('賞金: 同じ順位の人はその順位ぶんの賞金を等分する', () => {
  const pay6 = [0.65, 0.35];
  // 2 位タイが 2 人 → 2 位と 3 位の賞金（35% + 0）を半分ずつ
  const a = prizeShares([{ seat: 3, place: 1 }, { seat: 0, place: 2 }, { seat: 1, place: 2 }, { seat: 2, place: 4 }], pay6, 6);
  assert.deepEqual(a.map(x => Math.round(x * 1000) / 1000), [0.175, 0.175, 0, 0.65, 0, 0]);
  // 1 位タイ（残った 2 人が同じチップで卓が終わった場合など）→ 65% + 35% を半分ずつ
  const b = prizeShares([{ seat: 0, place: 1 }, { seat: 1, place: 1 }, { seat: 2, place: 3 }], [0.7, 0.3], 4);
  assert.deepEqual(b, [0.5, 0.5, 0, 0]);
  // 3 人が同じハンドで飛び、2 位タイ 3 人 → 35% を 3 等分
  const c = prizeShares([{ seat: 2, place: 1 }, { seat: 0, place: 2 }, { seat: 1, place: 2 }, { seat: 3, place: 2 }], pay6, 6);
  assert.ok(Math.abs(c[0] - 0.35 / 3) < 1e-12 && Math.abs(c[3] - 0.35 / 3) < 1e-12 && c[2] === 0.65);
  // 合計は配分の合計のまま
  for (const s of [a, b, c]) assert.ok(Math.abs(s.reduce((x, y) => x + y, 0) - 1) < 1e-12);
});

test('busts の無い古い形の卓も今までどおり並ぶ', () => {
  const t = { n: 4, stacks: [0, 5000, 0, 0], eliminated: [2, 0, 3] };
  assert.deepEqual(standings(t), [1, 3, 0, 2]);
  assert.deepEqual(placings(t).map(x => x.place), [1, 2, 3, 4]);
});

test('チップを残して抜けた人（gone）は、残っている人の下・飛んだ人の上に並ぶ', () => {
  const t = createTournament({ nPlayers: 4, startStack: 2000 });
  t.stacks = [0, 5000, 1000, 2000]; t.eliminated = [0]; t.busts = [{ seat: 0, start: 2000, hand: 3 }];
  assert.deepEqual(placings(t).map(x => x.seat), [1, 3, 2, 0]);
  assert.deepEqual(placings(t, [1]), [{ seat: 3, place: 1 }, { seat: 2, place: 2 }, { seat: 1, place: 3 }, { seat: 0, place: 4 }]);
  assert.deepEqual(standings(t, [1]), [3, 2, 1, 0]);
  const sh = prizeShares(placings(t, [1]), [0.7, 0.3], 4);
  assert.deepEqual(sh, [0, 0, 0.3, 0.7]);
});
