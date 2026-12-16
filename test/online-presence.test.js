// オンライン対戦: 誰かが切れた・戻った・抜けたとき、同じ卓のほかの人へ「離席」の表示をすぐ送り直す。SSE は write/end を持つ偽物
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, start, attach, detach, leave, _test } from '../src/server/online.js';

function fakeRes() {
  const r = { msgs: [], ended: false };
  r.write = s => { r.msgs.push(JSON.parse(s.replace(/^data: /, ''))); };
  r.end = () => { r.ended = true; };
  r.last = () => r.msgs[r.msgs.length - 1];
  return r;
}

// 送られたものに、他人の手札・山札・トークンが入っていないこと
function assertOwnViewOnly(msg, seat, tokens) {
  assert.equal(msg.type, 'state'); assert.equal(msg.you, seat);
  assert.ok(msg.hand.players[seat].hole);
  for (const p of msg.hand.players) if (p.seat !== seat && !msg.hand.done) assert.ok(!p.hole, '他人の手札');
  assert.ok(!('deck' in msg.hand));
  const text = JSON.stringify(msg);
  assert.ok(!text.includes('"deck"'));
  for (const t of tokens) assert.ok(!text.includes(t), 'トークン');
}

test('離席の表示: 切れたとき・戻ったときに、ほかの人へすぐ送り直す（その席から見える情報だけ）', () => {
  const a = join('たろう', 4), b = join('はなこ', 4), c = join('じろう', 4);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes(), rc = fakeRes();
    attach(a.token, ra); attach(b.token, rb); attach(c.token, rc);
    start(room);
    const tokens = [a.token, b.token, c.token];
    const na = ra.msgs.length, nc = rc.msgs.length;
    detach(b.token, rb);                                   // b が切れた
    assert.equal(ra.msgs.length, na + 1); assert.equal(rc.msgs.length, nc + 1);
    assert.equal(ra.last().tags[b.seat], '離席'); assert.equal(rc.last().tags[b.seat], '離席');
    assertOwnViewOnly(ra.last(), a.seat, tokens); assertOwnViewOnly(rc.last(), c.seat, tokens);
    assert.equal(ra.last().handId, room.handId);
    const rb2 = fakeRes();
    attach(b.token, rb2);                                  // b が戻った
    assert.equal(ra.last().tags[b.seat], ''); assert.equal(rc.last().tags[b.seat], '');
    assertOwnViewOnly(ra.last(), a.seat, tokens); assertOwnViewOnly(rc.last(), c.seat, tokens);
    assertOwnViewOnly(rb2.last(), b.seat, tokens);         // 戻った本人には自分の席の情報
    const nb = rb.msgs.length;
    leave(c.token);                                        // c が自分で抜けた: ほかの人に「退出」が出る（戻れないので「離席」と分ける）
    assert.equal(ra.last().tags[c.seat], '退出'); assert.equal(rb2.last().tags[c.seat], '退出');
    assert.equal(rb.msgs.length, nb);                      // 切れた古い接続には送らない
    assert.ok(rc.ended);
  } finally { _test.close(room); }
});

test('卓の終わり: 同順位つきの places と、終了画面の札（CPU・途中で退出）を送る', () => {
  const a = join('たろう', 4), b = join('はなこ', 4);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    start(room);
    leave(b.token);                                        // b はチップを残したまま抜けた
    assert.equal(ra.last().tags[b.seat], '退出');
    // ハンドを「a のチップがすべて隣の CPU に移った」形で終わらせる → 人が残っていないので卓が終わる
    clearTimeout(room.timer);
    const h = room.hand, to = h.players.find(p => p.seat !== a.seat && p.seat !== b.seat).seat;
    h.players[to].stack += h.players[a.seat].stack + h.players[a.seat].total; h.players[a.seat].stack = 0;
    h.done = true; h.result = { showdown: false, payout: h.players.map(() => 0), net: h.players.map(() => 0), pots: [] };
    for (const s of room.seats) if (s.kind === 'bot') s.bot.endHand = () => {};
    _test.step(room);
    const end = ra.last();
    assert.equal(end.status, 'done');
    assert.equal(end.places.length, 4);
    assert.deepEqual(end.places.map(x => x.seat), end.standings);
    assert.equal(end.endTags[b.seat], '途中で退出');
    assert.equal(end.endTags[a.seat], '');
    for (const s of room.seats) if (s.kind === 'bot') assert.equal(end.endTags[s.seat], 'CPU');
    assert.equal(end.places[end.places.length - 1].seat, a.seat);   // 飛んだのは a だけなので最下位
    assert.equal(end.places[2].seat, b.seat);                       // チップを残して抜けた b は、残っている CPU 2 人の下・飛んだ a の上
    assert.equal(end.places[2].place, 3);
    assert.ok(h);
  } finally { _test.close(room); }
});

test('離席の表示: 始まる前・古い接続の close では state を送らない', () => {
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    detach(b.token, rb);                                   // 始まる前: state は送らない（ロビーは毎秒送られる）
    assert.ok(ra.msgs.every(m => m.type === 'lobby'));
    const rb2 = fakeRes();
    attach(b.token, rb2);
    start(room);
    const n = ra.msgs.length;
    detach(b.token, rb);                                   // 置き換わった古い接続の close: 何も送らない
    assert.equal(ra.msgs.length, n);
  } finally { _test.close(room); }
});
