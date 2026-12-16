// オンラインの CPU をワーカー（src/server/cpu.js）で考えさせる作りのテスト。
// 1. 打ち方が変わらない: 同じ種なら、前の作り（本体の Bot に卓の全部を渡す）とワーカー（その席から見える情報だけを渡す）で同じ手を打つ
// 2. 逃げ道: ワーカーが落ちる・固まる・考えている間に卓が閉じる、で卓が止まらない
import test from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from '../src/ai/bot.js';
import { applyAction, viewFor } from '../src/core/game.js';
import { createTournament, startHand, endHand, isOver } from '../src/core/tournament.js';
import { makeRng } from '../src/core/cards.js';
import { makeBots, _cpu } from '../src/server/cpu.js';
import { join, start, act, leave, _test } from '../src/server/online.js';

const STYLES = ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let roomNo = 9000;

// 同じ札・同じ種で、前の作り（本体）とワーカーを同じ局面に並べて打たせ、毎手を比べる。打つのは前の作りの手
async function lockstep(n, seed, maxHands) {
  const t = createTournament({ nPlayers: n, rng: makeRng(seed) });
  const specs = Array.from({ length: n }, (_, i) => ({ seat: i, style: STYLES[(i + seed) % STYLES.length] }));
  const old = specs.map(sp => new Bot(sp.seat, sp.style, makeRng(seed * 100 + sp.seat), { solve: true }));
  const room = ++roomNo, remote = makeBots(room, specs, { seed: seed * 100 });
  assert.ok(remote.every(b => b.remote), 'ワーカーで動いている');
  let decisions = 0, rivers = 0;
  for (let k = 0; k < maxHands && !isOver(t); k++) {
    const h = startHand(t);
    for (let i = 0; i < n; i++) if (!h.players[i].out) { old[i].beginHand(h); remote[i].beginHand(viewFor(h, i)); }
    while (!h.done) {
      const s = h.toAct, live = h.players.filter(p => !p.folded).length;
      const a = old[s].act(h), b = await remote[s].act(viewFor(h, s));
      assert.deepEqual(b, a, `種 ${seed} ハンド ${k + 1} 席 ${s} 回り ${h.street}`);
      if (h.street === 3 && live === 2) rivers++;
      decisions++;
      applyAction(h, a);
    }
    for (let i = 0; i < n; i++) if (h.startStacks[i] > 0) { old[i].endHand(h); remote[i].endHand(viewFor(h, i)); }
    endHand(t, h);
  }
  return { decisions, rivers };
}

test('CPU（ワーカー）: 同じ種なら前の作りと同じ手を打つ（6 人卓と 1 対 1、全性格、リバーのソルバー込み）', { timeout: 240000 }, async () => {
  let d = 0, r = 0;
  for (const [n, seed, hands] of [[6, 1, 25], [6, 2, 25], [2, 3, 40], [2, 4, 40]]) {
    const x = await lockstep(n, seed, hands); d += x.decisions; r += x.rivers;
  }
  assert.ok(d > 300, `判断の数 ${d}`);
  assert.ok(r >= 5, `1 対 1 のリバー（ソルバーを使う局面）の数 ${r}`);
  console.log(`# 比べた判断 ${d} 回（うち 1 対 1 のリバー ${r} 回）`);
});

test('CPU（ワーカー）: 落ちたら本体で計算して続ける', async () => {
  const room = ++roomNo, specs = [{ seat: 0, style: 'gto' }, { seat: 1, style: 'adaptive' }];
  const bots = makeBots(room, specs, { seed: 7 });
  const rec = _cpu.workers.find(w => w.bots.has(bots[0]));
  assert.ok(rec);
  const t = createTournament({ nPlayers: 2, rng: makeRng(7) }), h = startHand(t);
  bots.forEach((b, i) => b.beginHand(viewFor(h, i)));
  const crashes = _cpu.stats.crashes;
  _cpu.crash(rec);                                   // 次の act より先に落ちる知らせが届く
  const a = await bots[h.toAct].act(viewFor(h, h.toAct));
  assert.ok(a && ['fold', 'check', 'call', 'raise'].includes(a.type), '本体で計算した手が返る');
  assert.equal(_cpu.stats.crashes, crashes + 1);
  assert.ok(bots.every(b => !b.remote), 'その卓の CPU は本体に移る');
  assert.ok(!_cpu.workers.includes(rec), '落ちたワーカーはプールから外れる');
  applyAction(h, a);
  if (!h.done) assert.ok(await bots[h.toAct].act(viewFor(h, h.toAct)));   // 移った後も打てる
  _cpu.resetCrashes();
});

test('CPU（ワーカー）: 固まったら（応答が無いまま HANG_MS）見切って本体で計算する', async () => {
  const old = _cpu.setHangMs(300);
  try {
    const room = ++roomNo, bots = makeBots(room, [{ seat: 0, style: 'gto' }, { seat: 1, style: 'tight' }], { seed: 8 });
    const rec = _cpu.workers.find(w => w.bots.has(bots[0]));
    const t = createTournament({ nPlayers: 2, rng: makeRng(8) }), h = startHand(t);
    bots.forEach((b, i) => b.beginHand(viewFor(h, i)));
    _cpu.busy(rec, 5000);                            // 5 秒固まる
    const t0 = Date.now(), p = bots[h.toAct].act(viewFor(h, h.toAct));
    await sleep(450);
    _cpu.checkHang();                                // 見回り（本番は 2 秒ごと）
    const a = await p;
    assert.ok(a && a.type, '本体で計算した手が返る');
    assert.ok(Date.now() - t0 < 3000, `固まりが解けるのを待っていない（${Date.now() - t0}ms）`);
    assert.ok(!_cpu.workers.includes(rec) && bots.every(b => !b.remote));
  } finally { _cpu.setHangMs(old); _cpu.resetCrashes(); }
});

// オンラインの卓で、CPU の番になるまで人（a）はコールかチェックで進める
function untilBot(room, a) {
  for (let i = 0; i < 50; i++) {
    const h = room.hand;
    if (h.done || room.seats[h.toAct].kind === 'bot') return;
    const p = h.players[h.toAct];
    act(a.token, { type: h.currentBet > p.bet ? 'call' : 'check' });
  }
}

test('CPU（ワーカー）: オンラインの卓で CPU が打ち進める・考えている間に卓が閉じても何も起きない', async () => {
  const a = join('たろう', 4, { create: true });
  const room = _test.rooms.get(a.room);
  try {
    start(room);
    assert.ok(room.seats.filter(s => s.kind === 'bot').every(s => s.bot.remote), 'CPU はワーカーで動く');
    untilBot(room, a);
    const h = room.hand, n = h.history.length;
    for (let i = 0; i < 40 && h.history.length === n && !h.done; i++) await sleep(100);
    assert.ok(h.history.length > n || h.done, 'CPU が打った');
    // CPU の番で卓を閉じる（人が全員抜けた）→ 返ってきた手は捨てられる
    // ハンドが終わっていれば次のハンド（NEXT_MS 後）を待って、CPU の番を作る
    for (let i = 0; i < 100; i++) { untilBot(room, a); if (!room.hand.done) break; await sleep(100); }
    assert.ok(!room.hand.done && room.seats[room.hand.toAct].kind === 'bot', 'CPU の番になった');
    const h2 = room.hand, n2 = h2.history.length;
    leave(a.token);
    assert.equal(room.status, 'closed');
    await sleep(1500);
    assert.equal(h2.history.length, n2, '閉じた卓には手を当てない');
    assert.ok(!_cpu.workers.some(w => w.rooms.has(room.id)), 'ワーカーからその卓を外した');
  } finally { if (room.status !== 'closed') _test.close(room); }
});

test('CPU（ワーカー）: 考えている間にワーカーが落ちても卓は進む', async () => {
  const a = join('たろう', 6, { create: true });
  const room = _test.rooms.get(a.room);
  try {
    start(room);
    untilBot(room, a);
    const h = room.hand, n = h.history.length;
    const rec = _cpu.workers.find(w => w.rooms.has(room.id));
    _cpu.crash(rec);
    for (let i = 0; i < 40 && h.history.length === n && !h.done; i++) await sleep(100);
    assert.ok(h.history.length > n || h.done, '落ちた後も CPU が打った');
    assert.ok(room.seats.filter(s => s.kind === 'bot').every(s => !s.bot.remote), 'その卓は本体で続ける');
  } finally { _test.close(room); _cpu.resetCrashes(); }
});

test('CPU（ワーカー）: CPU_WORKERS=0 相当なら前と同じく本体で同期に計算する', async () => {
  const old = _cpu.setSize(0);
  const a = join('たろう', 2, { create: true });
  const room = _test.rooms.get(a.room);
  try {
    start(room);
    const bot = room.seats.find(s => s.kind === 'bot');
    assert.equal(bot.bot.remote, false);
    untilBot(room, a);
    const h = room.hand, n = h.history.length;
    for (let i = 0; i < 40 && h.history.length === n && !h.done; i++) await sleep(100);
    assert.ok(h.history.length > n || h.done, '本体の CPU が打った');
  } finally { _test.close(room); _cpu.setSize(old); }
});
