// オンライン対戦: 切れた接続の復帰（再読み込み・開き直し）。サーバーは立てず、SSE の代わりに write/end を持つ偽物を渡す
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, start, act, attach, detach, leave, resume, handleApi, _test } from '../src/server/online.js';
import { legalActions } from '../src/core/game.js';

function fakeRes() {
  const r = { msgs: [], ended: false };
  r.write = s => { r.msgs.push(JSON.parse(s.replace(/^data: /, ''))); };
  r.end = () => { r.ended = true; };
  r.last = () => r.msgs[r.msgs.length - 1];
  return r;
}

test('復帰: 繋ぎ直すと同じ席に戻り、その席から見える情報だけが届く', () => {
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes();
    assert.equal(attach(a.token, ra), null); assert.equal(attach(b.token, rb), null);
    assert.equal(ra.last().type, 'lobby');
    start(room);
    detach(a.token, ra);                                   // 再読み込みで切れた
    assert.equal(room.status, 'playing');                  // b が繋がっているので卓は続く
    assert.ok(_test.players.has(a.token));
    const ra2 = fakeRes();
    assert.equal(attach(a.token, ra2), null);              // 同じトークンで繋ぎ直す
    const m = ra2.last();
    assert.equal(m.type, 'state'); assert.equal(m.you, a.seat); assert.equal(m.tags[a.seat], '');
    assert.ok(m.hand.players[a.seat].hole);
    assert.ok(!m.hand.players[b.seat].hole && !m.hand.deck);  // 他人の手札と山札は無い
    assert.ok(room.hand.players[b.seat].hole && room.hand.deck);   // サーバーには有る
    assert.ok(!JSON.stringify(ra2.msgs).includes('"deck"'));
    // 古い接続の close が後から届いても、新しい接続は切れない
    detach(a.token, ra);
    assert.equal(_test.players.get(a.token).res, ra2);
  } finally { _test.close(room); }
});

test('復帰: 別の窓が同じトークンで繋ぐと、前の窓には replaced を送って閉じる', () => {
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    const r1 = fakeRes(), r2 = fakeRes();
    attach(a.token, r1); attach(b.token, fakeRes());
    attach(a.token, r2);
    assert.equal(r1.last().type, 'replaced'); assert.ok(r1.ended); assert.ok(!r2.ended);
  } finally { _test.close(room); }
});

test('復帰: 無効なトークン・終わった卓・自分で抜けた人は戻れない', () => {
  assert.equal(resume('no-such-token').code, 404);
  assert.equal(attach('no-such-token', fakeRes()), '知らない参加者です');
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    assert.equal(resume(a.token).code, 200);
    assert.equal(resume(a.token).seat, a.seat);
    assert.ok(!('hand' in resume(a.token)));
    leave(b.token);                                        // 始まる前に抜けた: 席が空く
    assert.equal(resume(b.token).code, 404);
    assert.equal(room.seats[b.seat], null);
    room.status = 'done';
    assert.equal(resume(a.token).code, 410);
    assert.equal(attach(a.token, fakeRes()), 'この卓は終わりました');
  } finally { _test.close(room); }
  assert.equal(resume(a.token).code, 404);                 // 閉じた卓のトークンは消える
  assert.equal(_test.rooms.size, 0); assert.equal(_test.players.size, 0);
});

test('復帰: 離席の持ち時間（2.5 秒）で待っていた番に戻ると、通常の持ち時間に延びる', () => {
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    start(room);
    const h = room.hand, first = h.toAct === a.seat ? a : b, second = first === a ? b : a;
    const rs = first === a ? rb : ra;
    detach(second.token, rs);                              // 次に打つ人が切れる
    assert.equal(act(first.token, { type: legalActions(h).canCheck ? 'check' : 'call' }), null);
    assert.equal(h.toAct, second.seat);
    assert.ok(room.away && room.deadline - Date.now() <= _test.AWAY_MS);
    const rs2 = fakeRes();
    attach(second.token, rs2);
    assert.ok(!room.away);
    assert.ok(room.deadline - Date.now() > _test.TURN_MS - 1000);
    assert.equal(rs2.last().deadline, room.deadline);
  } finally { _test.close(room); }
});

test('復帰: 誰も繋がっていなくなっても卓はすぐには閉じない（自分で抜けたら閉じる）', () => {
  const a = join('たろう', 2), b = join('はなこ', 2);
  const room = _test.rooms.get(a.room);
  try {
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    start(room);
    detach(a.token, ra); detach(b.token, rb);
    assert.equal(room.status, 'playing'); assert.ok(room.goneTimer);
    attach(a.token, fakeRes());
    leave(a.token);
    assert.equal(room.status, 'playing');                  // b はまだ戻れる（切れているだけ）
    assert.equal(resume(a.token).code, 404);
    assert.equal(resume(b.token).code, 200);
  } finally { _test.close(room); }
  assert.equal(_test.rooms.size, 0);
});

test('復帰: HTTP の /api/resume と /api/events（127.0.0.1 の空きポート）', async () => {
  const server = createServer(async (req, res) => { if (!(await handleApi(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let roomId;
  try {
    assert.equal((await post('/api/resume', { token: 'bad' })).status, 404);
    assert.equal((await fetch(`${base}/api/events?token=bad`)).status, 404);
    const j = await (await post('/api/join', { name: 'たろう', size: 2 })).json();
    roomId = j.room;
    const r = await post('/api/resume', { token: j.token });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).seat, j.seat);
    const ac = new AbortController();
    const ev = await fetch(`${base}/api/events?token=${j.token}`, { signal: ac.signal });
    assert.equal(ev.status, 200);
    const reader = ev.body.getReader();
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /"type":"lobby"/);
    ac.abort();
    await new Promise(res => setTimeout(res, 100));
    assert.equal(_test.players.get(j.token).res, null);    // 切れても席は残る
    assert.equal((await post('/api/leave', { token: j.token })).status, 200);
    assert.equal((await post('/api/resume', { token: j.token })).status, 404);
  } finally {
    const room = _test.rooms.get(roomId);
    if (room) _test.close(room);
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
  assert.equal(_test.rooms.size, 0);
});
