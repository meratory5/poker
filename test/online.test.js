import test from 'node:test';
import assert from 'node:assert/strict';
import { join, start, act, _test } from '../src/server/online.js';
import { legalActions, viewFor } from '../src/core/game.js';

test('オンライン: 参加・開始・番の検査・他人の手札を送らない', () => {
  const a = join('<b>たろう</b>', 2), b = join('はなこ', 2);
  assert.equal(a.room, b.room); assert.notEqual(a.seat, b.seat);
  const room = _test.rooms.get(a.room);
  try {
    assert.ok(!/[<>]/.test(room.seats[a.seat].name));           // 名前からタグの記号を除く
    start(room);
    assert.equal(room.status, 'playing');
    const h = room.hand, turn = h.toAct === a.seat ? a : b, other = turn === a ? b : a;
    assert.equal(act('no-such-token', { type: 'fold' }), '知らない参加者です');
    assert.equal(act(other.token, { type: 'fold' }), 'あなたの番ではありません');
    assert.equal(act(turn.token, { type: 'dance' }), '知らないアクションです');
    assert.ok(act(turn.token, { type: 'raise', to: 1 }));        // 最小額に届かないレイズは断る
    const v = viewFor(h, a.seat);
    assert.ok(v.players[a.seat].hole && !v.players[b.seat].hole && !v.deck);
    const la = legalActions(h);
    assert.equal(act(turn.token, { type: la.canCheck ? 'check' : 'call' }), null);
    assert.ok(h.history.some(x => x.seat === turn.seat && x.type !== 'post'));
  } finally { _test.close(room); }
  assert.equal(_test.rooms.size, 0); assert.equal(_test.players.size, 0);
});
