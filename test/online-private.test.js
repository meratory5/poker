// オンライン対戦: 知り合いだけの卓（合言葉つき）。一覧・おまかせに出ない、合言葉で入る、総当たりの締め出し、自動では始まらない
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, start, attach, detach, listTables, handleApi, _test } from '../src/server/online.js';

function fakeRes() {
  const r = { msgs: [], ended: false };
  r.write = s => { r.msgs.push(JSON.parse(s.replace(/^data: /, ''))); };
  r.end = () => { r.ended = true; };
  r.last = () => r.msgs[r.msgs.length - 1];
  return r;
}
const closeAll = () => { for (const r of [..._test.rooms.values()]) _test.close(r); _test.fails.clear(); };

test('合言葉: 紛らわしい字を除いた 6 文字で、一覧にもおまかせにも出ない', () => {
  try {
    const a = join('たろう', 2, { create: true, private: true });
    assert.match(a.pass, /^[A-HJKMNP-Z2-9]{6}$/);
    for (const ch of a.pass) assert.ok(_test.PASS_CHARS.includes(ch));
    assert.ok(!/[01OIL]/.test(_test.PASS_CHARS));
    assert.deepEqual(listTables(), []);                    // 一覧に出ない
    const b = join('はなこ', 2);                           // おまかせでは入らない（新しい卓ができる）
    assert.notEqual(b.room, a.room); assert.ok(!b.pass);
    assert.deepEqual(listTables().map(t => t.id), [b.room]);
    const byId = join('じろう', 2, { room: a.room });      // 番号では入れない（有ることも明かさない）
    assert.equal(byId.code, 404); assert.ok(!byId.token);
    // 合言葉が違うものになるか（同時に開いている卓どうし）
    const passes = new Set([a.pass]);
    for (let i = 0; i < 20; i++) passes.add(join('x', 2, { create: true, private: true }).pass);
    assert.equal(passes.size, 21);
  } finally { closeAll(); }
});

test('合言葉で入る: 合っていれば入れる（小文字・空白も可）、違う・満席・開始済み・閉じた卓は分かる文', () => {
  try {
    const a = join('たろう', 4, { create: true, private: true });
    const b = join('はなこ', 2, { pass: ` ${a.pass.toLowerCase().slice(0, 3)}-${a.pass.slice(3)} `, from: 'p1' });
    assert.equal(b.room, a.room); assert.equal(b.size, 4); assert.equal(b.pass, a.pass); assert.ok(b.token);
    const wrong = join('じろう', 4, { pass: 'ZZZZZZ' === a.pass ? 'YYYYYY' : 'ZZZZZZ', from: 'p1' });
    assert.equal(wrong.code, 404); assert.match(wrong.error, /合言葉/); assert.ok(!wrong.token);
    start(_test.rooms.get(a.room));
    const late = join('おそい', 4, { pass: a.pass, from: 'p1' });
    assert.equal(late.code, 409); assert.match(late.error, /始まり/);
    // 満席
    const two = join('いち', 2, { create: true, private: true });
    join('に', 2, { pass: two.pass, from: 'p2' });
    const full = join('さん', 2, { pass: two.pass, from: 'p2' });
    assert.equal(full.code, 409); assert.match(full.error, /満席/);
    // 閉じた卓の合言葉は使えない
    const gone = two.pass;
    _test.close(_test.rooms.get(two.room));
    assert.ok(!_test.passes.has(gone));
    assert.equal(join('よん', 2, { pass: gone, from: 'p2' }).code, 404);
  } finally { closeAll(); }
});

test('総当たり: 同じ接続元から続けて外れると締め出す（合っていても断る）。ほかの接続元は入れる', () => {
  try {
    const a = join('たろう', 6, { create: true, private: true });
    const bad = a.pass === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    for (let i = 0; i < _test.FAIL_MAX; i++) assert.equal(join('x', 6, { pass: bad, from: 'evil' }).code, 404);
    const locked = join('x', 6, { pass: a.pass, from: 'evil' });
    assert.equal(locked.code, 429); assert.match(locked.error, /秒おいて/); assert.ok(!locked.token);
    const ok = join('はなこ', 6, { pass: a.pass, from: 'friend' });
    assert.equal(ok.room, a.room);
    // 外れが途中で当たりに変わると数え直し
    for (let i = 0; i < _test.FAIL_MAX - 1; i++) join('y', 6, { pass: bad, from: 'p3' });
    assert.equal(join('じろう', 6, { pass: a.pass, from: 'p3' }).room, a.room);
    assert.equal(join('z', 6, { pass: bad, from: 'p3' }).code, 404);   // 締め出されない
  } finally { closeAll(); }
});

test('知り合いだけの卓は自動では始まらない。待機画面に合言葉が届き、「今すぐ始める」で始まる', async () => {
  try {
    const a = join('たろう', 4, { create: true, private: true });
    const room = _test.rooms.get(a.room);
    room.startAt = Date.now() - 1000;                      // 待ち時間を過ぎた扱い
    const ra = fakeRes();
    attach(a.token, ra);
    assert.equal(ra.last().type, 'lobby'); assert.equal(ra.last().pass, a.pass); assert.equal(ra.last().startsIn, null);
    await new Promise(r => setTimeout(r, 1150));           // 毎秒の見回りが 1 回は通る
    assert.equal(room.status, 'waiting');
    start(room);
    assert.equal(room.status, 'playing');
    // 普通の卓は今までどおり待ち時間で始まり、合言葉は送らない
    const b = join('はなこ', 2, { create: true });
    const rb = fakeRes();
    attach(b.token, rb);
    assert.ok(!('pass' in rb.last())); assert.ok(rb.last().startsIn > 0);
    detach(b.token, rb);
  } finally { closeAll(); }
});

test('HTTP: 知り合いだけの卓を作り、一覧に出ず、合言葉で入る（127.0.0.1 の空きポート）', async () => {
  const server = createServer(async (req, res) => { if (!(await handleApi(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const a = await (await post('/api/join', { name: 'たろう', size: 2, create: true, private: true })).json();
    assert.match(a.pass, /^[A-Z2-9]{6}$/);
    assert.deepEqual(await (await fetch(`${base}/api/tables`)).json(), { tables: [] });
    const omakase = await (await post('/api/join', { name: 'じろう', size: 2 })).json();
    assert.notEqual(omakase.room, a.room);
    const bad = await post('/api/join', { name: 'はなこ', size: 2, pass: 'ZZZZZY' === a.pass ? 'ZZZZZX' : 'ZZZZZY' });
    assert.equal(bad.status, 404); assert.ok((await bad.json()).error);
    const ok = await post('/api/join', { name: 'はなこ', size: 6, pass: a.pass });
    assert.equal(ok.status, 200);
    const oj = await ok.json();
    assert.equal(oj.room, a.room); assert.equal(oj.size, 2);
    assert.equal(_test.fails.size, 0);                     // 当たったので 127.0.0.1 の外れは消えた
  } finally {
    closeAll();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
  assert.equal(_test.rooms.size, 0); assert.equal(_test.passes.size, 0);
});
