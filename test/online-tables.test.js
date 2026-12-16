// オンライン対戦: 待っている卓の一覧（部屋を選ぶ画面の口）と、誰も繋がっていない卓が閉じる時間。SSE は write/end を持つ偽物
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, start, attach, detach, resume, listTables, handleApi, _test } from '../src/server/online.js';

function fakeRes() {
  const r = { msgs: [], ended: false };
  r.write = s => { r.msgs.push(JSON.parse(s.replace(/^data: /, ''))); };
  r.end = () => { r.ended = true; };
  return r;
}
const closeAll = () => { for (const r of [..._test.rooms.values()]) _test.close(r); };

test('一覧: 待っている卓だけが出て、トークンや手札は入らない', () => {
  try {
    const a = join('たろう', 6), b = join('はなこ', 6), c = join('じろう', 2);
    assert.equal(a.room, b.room);
    const list = listTables();
    assert.equal(list.length, 2);
    const six = list.find(t => t.id === a.room);
    assert.deepEqual(Object.keys(six).sort(), ['count', 'id', 'names', 'size', 'startsIn', 'title']);   // title は卓の名前（無ければ null。test/online-limits.test.js）
    assert.equal(six.size, 6); assert.equal(six.count, 2); assert.deepEqual(six.names, ['たろう', 'はなこ']);
    assert.ok(six.startsIn > 0 && six.startsIn <= 20);
    const text = JSON.stringify(list);
    for (const t of [a.token, b.token, c.token]) assert.ok(!text.includes(t));
    start(_test.rooms.get(c.room));                        // 始まった卓は出ない
    assert.deepEqual(listTables().map(t => t.id), [a.room]);
    assert.ok(!JSON.stringify(listTables()).includes('hole'));
  } finally { closeAll(); }
  assert.deepEqual(listTables(), []);
});

test('選んで入る: その卓に入る・満席・開始済み・無い卓・新しい卓を作る', () => {
  try {
    const a = join('たろう', 4);
    const b = join('はなこ', 2, { room: a.room });         // 人数は卓のほうに合わせる
    assert.equal(b.room, a.room); assert.equal(b.size, 4); assert.ok(b.token);
    const c = join('じろう', 4, { create: true });          // 同じ人数で待っている卓があっても新しく作る
    assert.notEqual(c.room, a.room);
    assert.equal(listTables().length, 2);
    const d = join('ゆき', 4);                              // おまかせは今までどおり待っている卓に入る
    assert.ok([a.room, c.room].includes(d.room));
    // 満席
    const two = join('いち', 2, { create: true });
    join('に', 2, { room: two.room });
    const full = join('さん', 2, { room: two.room });
    assert.equal(full.code, 409); assert.match(full.error, /満席|始まり/); assert.ok(!full.token);
    // 開始済み
    start(_test.rooms.get(a.room));
    const late = join('おそい', 4, { room: a.room });
    assert.equal(late.code, 409); assert.match(late.error, /始まり/);
    // 無い卓
    const none = join('なし', 4, { room: 99999 });
    assert.equal(none.code, 404);
  } finally { closeAll(); }
});

test('誰も繋がっていない卓は GONE_MS で閉じる。その前に戻れば続く', async () => {
  const old = _test.setGoneMs(150);
  try {
    const a = join('たろう', 2), b = join('はなこ', 2);
    const room = _test.rooms.get(a.room);
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    start(room);
    detach(a.token, ra); detach(b.token, rb);
    await new Promise(r => setTimeout(r, 80));
    const ra2 = fakeRes();
    attach(a.token, ra2);                                  // 間に合った: 閉じない
    await new Promise(r => setTimeout(r, 250));
    assert.equal(room.status, 'playing'); assert.equal(resume(a.token).code, 200);
    detach(a.token, ra2);                                  // また誰もいなくなった
    await new Promise(r => setTimeout(r, 80));
    assert.equal(room.status, 'playing');
    await new Promise(r => setTimeout(r, 200));
    assert.equal(room.status, 'closed');
    assert.ok(!_test.rooms.has(a.room));
    assert.equal(resume(a.token).code, 404); assert.equal(resume(b.token).code, 404);
  } finally { _test.setGoneMs(old); closeAll(); }
});

test('HTTP: GET /api/tables と、選んで入る POST /api/join（127.0.0.1 の空きポート）', async () => {
  const server = createServer(async (req, res) => { if (!(await handleApi(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let r = await fetch(`${base}/api/tables`);
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { tables: [] });
    const a = await (await post('/api/join', { name: 'たろう', size: 2, create: true })).json();
    r = await (await fetch(`${base}/api/tables`)).json();
    assert.equal(r.tables.length, 1); assert.equal(r.tables[0].id, a.room); assert.deepEqual(r.tables[0].names, ['たろう']);
    assert.ok(!JSON.stringify(r).includes(a.token));
    const b = await post('/api/join', { name: 'はなこ', size: 6, room: a.room });
    assert.equal(b.status, 200);
    const bj = await b.json();
    assert.equal(bj.room, a.room); assert.equal(bj.size, 2);
    const c = await post('/api/join', { name: 'じろう', size: 2, room: a.room });
    assert.equal(c.status, 409); assert.ok((await c.json()).error);
    assert.equal((await post('/api/join', { name: 'じろう', size: 2, room: 424242 })).status, 404);
  } finally {
    closeAll();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
  assert.equal(_test.rooms.size, 0);
});
