// ゲームをまたいで残す記録（2026-12-16。web/progress.js。画面は web/app.js の「これまでの記録」と「あなたの傾向」の通算の列）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHand, applyAction } from '../src/core/game.js';
import { makeRng } from '../src/core/cards.js';
import { OpponentModel } from '../src/ai/exploit.js';
import { PROGRESS_KEY, MAX_GAMES, emptyProgress, loadProgress, saveProgress, clearProgress, upsertGame, modelSnapshot, restoreModel, summary, trendPoints, sparkSvg } from '../web/progress.js';

const memStore = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };
const game = (i, o = {}) => ({ id: `g${i}`, at: 1e12 + i, n: 6, hands: 30, matchN: 20, matchSum: 14, misses: 1, place: 2, done: true, ...o });

test('記録: 保存して読み直すと同じ中身。壊れた値・別の版・書けない窓では空から始め、遊ぶのは止めない', () => {
  const s = memStore(), p = emptyProgress();
  upsertGame(p, game(1)); p.model.n = 5; p.model.c.vpip = 2;
  assert.equal(saveProgress(s, p), true);
  assert.deepEqual(loadProgress(s), p);
  assert.deepEqual(loadProgress(memStore({ [PROGRESS_KEY]: '{壊れた' })), emptyProgress());
  assert.deepEqual(loadProgress(memStore({ [PROGRESS_KEY]: JSON.stringify({ v: 2, games: [game(1)] }) })), emptyProgress());
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('denied'); } };
  assert.deepEqual(loadProgress(broken), emptyProgress());
  assert.equal(saveProgress(broken, p), false);
  assert.deepEqual(clearProgress(broken), emptyProgress());
  // 数でない値は 0、id の無い行は捨てる
  const odd = loadProgress(memStore({ [PROGRESS_KEY]: JSON.stringify({ v: 1, games: [{ id: 'a', hands: 'x', place: 'y' }, { hands: 3 }], model: { n: 'z' } }) }));
  assert.equal(odd.games.length, 1); assert.equal(odd.games[0].hands, 0); assert.equal(odd.games[0].place, null); assert.equal(odd.model.n, 0);
  clearProgress(s); assert.equal(s.getItem(PROGRESS_KEY), null);
});

test('記録: 同じゲームは毎ハンド書き換え（途中でやめたゲームも残る）、古い順に MAX_GAMES まで', () => {
  const p = emptyProgress();
  upsertGame(p, game(1, { hands: 3, done: false, place: null }));
  upsertGame(p, game(1, { hands: 40, done: true, place: 1 }));
  assert.equal(p.games.length, 1); assert.equal(p.games[0].hands, 40); assert.equal(p.games[0].place, 1);
  for (let i = 2; i <= MAX_GAMES + 5; i++) upsertGame(p, game(i));
  assert.equal(p.games.length, MAX_GAMES); assert.equal(p.games[0].id, 'g6');
});

test('記録: 通算の傾向は OpponentModel の数えを写して戻せる（戻した後も続けて数えられる）', () => {
  const m = new OpponentModel(), rng = makeRng(4);
  for (let i = 0; i < 6; i++) {
    const h = createHand({ stacks: [2000, 2000], button: 1, sb: 10, bb: 20, rng });
    applyAction(h, { type: i % 2 ? 'fold' : 'raise', to: 60 }); if (!h.done) applyAction(h, { type: 'fold' });
    m.observe(h, 1);
  }
  const j = JSON.parse(JSON.stringify(modelSnapshot(m))), back = restoreModel(new OpponentModel(), j);
  assert.equal(back.n, 6);
  for (const k of ['vpip', 'pfr', 'foldBet', 'bet']) assert.equal(back.rate(k), m.rate(k));
  assert.equal(back.ref('vpip'), m.ref('vpip'));
});

test('記録: まとめと推移（一致は判断の数で重みづけ、点はヒントで 5 手以上打ったゲームだけ）', () => {
  const p = emptyProgress();
  upsertGame(p, game(1, { matchN: 10, matchSum: 5, place: 1 }));      // 50%
  upsertGame(p, game(2, { matchN: 30, matchSum: 27, place: 3 }));     // 90%
  upsertGame(p, game(3, { matchN: 2, matchSum: 2, done: false, place: null }));   // 手が少ないので点にしない
  upsertGame(p, game(4, { hands: 0, matchN: 0, matchSum: 0 }));       // 1 ハンドも打っていない
  const s = summary(p);
  assert.equal(s.games, 3); assert.equal(s.hands, 90); assert.equal(s.finished, 2); assert.equal(s.wins, 1);
  assert.ok(Math.abs(s.match.rate - 34 / 42) < 1e-9); assert.equal(s.match.n, 42);
  assert.equal(s.before, null);   // 前の 10 ゲームが無いので比べない
  const pts = trendPoints(p);
  assert.deepEqual(pts.map(x => x.id), ['g1', 'g2']);
  const svg = sparkSvg(pts);
  assert.ok(svg.startsWith('<svg') && (svg.match(/<circle/g) || []).length === 2 && svg.includes('90%（30 手）'), svg);
  assert.equal(sparkSvg(pts.slice(0, 1)), '');   // 1 点では線を引かない
  for (let i = 10; i < 30; i++) upsertGame(p, game(i, { matchN: 10, matchSum: i < 20 ? 6 : 8 }));
  const s2 = summary(p);
  assert.ok(Math.abs(s2.recent.rate - 0.8) < 1e-9 && Math.abs(s2.before.rate - 0.6) < 1e-9, JSON.stringify(s2));
});
