// オンライン対戦: 要求数・参加数の上限、中継の後ろでの接続元、卓の名前、決まり文句のチャット（仕様書 9 章）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, start, attach, leave, listTables, chat, clientAddr, handleApi, CHAT, _test } from '../src/server/online.js';

function fakeRes() {
  const r = { msgs: [], ended: false };
  r.write = s => { r.msgs.push(JSON.parse(s.replace(/^data: /, ''))); };
  r.end = () => { r.ended = true; };
  r.last = () => r.msgs[r.msgs.length - 1];
  return r;
}
const closeAll = () => { for (const r of [..._test.rooms.values()]) _test.close(r); _test.fails.clear(); _test.buckets.clear(); };

async function withServer(fn) {
  const server = createServer(async (req, res) => { if (!(await handleApi(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base, server.address().port); } finally {
    closeAll();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
}

test('名前・卓の名前: 制御文字・書式文字を捨て、code point で数えて切る', () => {
  const c = _test.cleanText;
  assert.equal(c('a\u0000b‮c​d\n e', 16), 'abcd e');          // NUL・右から左への切り替え・幅のない空白・改行
  assert.equal(c('  あ   い  ', 16), 'あ い');
  assert.equal(c('😀'.repeat(20), 16), '😀'.repeat(16));                   // サロゲートを割らない
  assert.equal(c(null, 16), ''); assert.equal(c('\u0007\u0008', 16), '');
  try {
    const a = join('た‮ろ\u0000う<b>', 2);
    assert.equal(_test.players.get(a.token).name, 'たろうb');               // < > と制御文字は捨てる（名前は今までどおり < > & " ' 空白も捨てる）
    const b = join('\u0001\u0002', 2);
    assert.equal(_test.players.get(b.token).name, 'ゲスト');
    const long = join('あ'.repeat(30), 2, { create: true });
    assert.equal(_test.players.get(long.token).name, 'あ'.repeat(_test.LIMITS.name));
  } finally { closeAll(); }
});

test('卓の名前: 作るときだけ付く。一覧と待機画面に出る。HTML の字もそのまま文字として返す（画面は textContent）', () => {
  try {
    const a = join('たろう', 4, { create: true, title: ' 金曜の<b>部</b>\u0007\n卓 ' });
    const b = join('はなこ', 4, { create: true });
    const c = join('じろう', 4, { create: true, title: 'x'.repeat(40) });
    const list = listTables();
    assert.equal(list.find(t => t.id === a.room).title, '金曜の<b>部</b> 卓');
    assert.equal(list.find(t => t.id === b.room).title, null);
    assert.equal(list.find(t => t.id === c.room).title.length, _test.LIMITS.title);
    const d = join('ゆき', 4, { room: a.room, title: '書き換え' });        // 入る人の title は使わない
    assert.equal(d.room, a.room); assert.equal(listTables().find(t => t.id === a.room).title, '金曜の<b>部</b> 卓');
    const ra = fakeRes();
    attach(a.token, ra);
    assert.equal(ra.last().type, 'lobby'); assert.equal(ra.last().title, '金曜の<b>部</b> 卓');
    assert.equal(join('空', 2, { create: true, title: ' ​ ' }).room && listTables().find(t => t.names[0] === '空').title, null);
  } finally { closeAll(); }
});

test('上限: サーバー全体の卓の数（503）。終わった卓は数えない', () => {
  const old = _test.LIMITS.rooms;
  _test.LIMITS.rooms = 3;
  try {
    const rs = [1, 2, 3].map(i => join(`p${i}`, 2, { create: true }));
    assert.ok(rs.every(r => r.token));
    const over = join('p4', 2, { create: true });
    assert.equal(over.code, 503); assert.match(over.error, /卓がいっぱい/); assert.ok(!over.token);
    assert.equal(join('p5', 2).room, rs[0].room);                         // おまかせで待っている卓に入るのはできる
    const full = join('p6', 6);                                            // 6 人で待っている卓は無いので作ろうとして断られる
    assert.equal(full.code, 503);
    _test.rooms.get(rs[1].room).status = 'done';                           // 終わって片づけ待ちの卓は数えない
    assert.ok(join('p7', 2, { create: true }).token);
  } finally { _test.LIMITS.rooms = old; closeAll(); }
});

test('上限: 1 つの接続元が持てる席の数（429）。抜ければ空く。ほかの接続元は入れる', () => {
  try {
    const n = _test.LIMITS.seatsPerAddr, mine = [];
    for (let i = 0; i < n; i++) mine.push(join(`me${i}`, 2, { create: true, from: '10.0.0.1' }));
    assert.ok(mine.every(r => r.token));
    const over = join('me', 2, { create: true, from: '10.0.0.1' });
    assert.equal(over.code, 429); assert.match(over.error, new RegExp(`${n} 席まで`));
    assert.ok(join('other', 2, { create: true, from: '10.0.0.2' }).token);
    leave(mine[0].token);
    assert.ok(join('me', 2, { create: true, from: '10.0.0.1' }).token);
    assert.equal(join('me', 2, { create: true, from: '10.0.0.1' }).code, 429);
  } finally { closeAll(); }
});

test('トークンバケツ: ためた分を使い切ると断り、時間で戻る', () => {
  try {
    const { burst, per } = _test.BUCKETS.post, t0 = 1e12;
    for (let i = 0; i < burst; i++) assert.ok(_test.take('a', 'post', t0));
    assert.equal(_test.take('a', 'post', t0), false);
    assert.ok(_test.take('b', 'post', t0));                                // 接続元ごと
    assert.ok(_test.take('a', 'get', t0));                                 // POST と GET は別
    assert.equal(_test.take('a', 'post', t0 + 1000 / per / 2), false);    // まだ 1 つ戻っていない
    assert.ok(_test.take('a', 'post', t0 + 1000 / per + 1));
  } finally { closeAll(); }
});

test('チャット: 決まり文句だけ・始まった卓だけ・3 秒に 1 回。同じ卓の人全員に届く。脱落して観戦中も送れる', () => {
  try {
    const a = join('たろう', 4, { create: true }), b = join('はなこ', 4, { room: undefined });
    assert.equal(b.room, a.room);
    const ra = fakeRes(), rb = fakeRes();
    attach(a.token, ra); attach(b.token, rb);
    assert.equal(chat(a.token, 0).code, 409);                              // 始まる前は送れない
    const room = _test.rooms.get(a.room);
    start(room);
    for (const bad of [-1, CHAT.length, 1.5, '1', null, '<script>']) assert.equal(chat(a.token, bad, 1e12).code, 400);
    assert.equal(chat('nope', 0).code, 404);
    const t = 2e12;
    assert.equal(chat(a.token, 1, t), null);
    for (const r of [ra, rb]) assert.deepEqual(r.last(), { type: 'chat', seat: a.seat, id: 1, text: CHAT[1] });
    const r429 = chat(a.token, 2, t + _test.CHAT_MS - 1);
    assert.equal(r429.code, 429); assert.match(r429.error, /秒おき/);
    assert.equal(chat(b.token, 2, t + 1), null);                            // 人ごとに数える
    assert.equal(chat(a.token, 2, t + _test.CHAT_MS), null);
    room.t.stacks[b.seat] = 0;                                              // 脱落して観戦している人
    assert.equal(chat(b.token, 3, t + 10 * _test.CHAT_MS), null);
    assert.equal(ra.last().text, CHAT[3]);
    leave(b.token);                                                         // 抜けた人はトークンが無効
    assert.equal(chat(b.token, 0, t + 20 * _test.CHAT_MS).code, 404);
    // 決まり文句の中身は自由な文ではない（画面と同じ並び）
    const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
    assert.ok(app.includes(`const CHAT = ${JSON.stringify(CHAT).replace(/"/g, "'").replace(/,/g, ', ')};`), '画面の CHAT がサーバーと同じ並び');
  } finally { closeAll(); }
});

test('中継の後ろ: TRUST_PROXY のときだけ X-Forwarded-For の最後の値を接続元にする', () => {
  const req = (addr, xff) => ({ socket: { remoteAddress: addr }, headers: xff == null ? {} : { 'x-forwarded-for': xff } });
  const old = _test.setTrustProxy(false);
  try {
    assert.equal(clientAddr(req('::ffff:127.0.0.1', '203.0.113.9')), '127.0.0.1');   // 既定: ヘッダーは見ない
    assert.equal(clientAddr(req('::1')), '::1');
    _test.setTrustProxy(true);
    assert.equal(clientAddr(req('127.0.0.1', '1.1.1.1, 203.0.113.9')), '203.0.113.9');   // 最後 = すぐ前の中継が付けた値（客が自分で書いた前の方は使わない）
    assert.equal(clientAddr(req('127.0.0.1', ' 203.0.113.7 ')), '203.0.113.7');
    assert.equal(clientAddr(req('127.0.0.1', '::ffff:198.51.100.2')), '198.51.100.2');
    assert.equal(clientAddr(req('127.0.0.1', '')), '127.0.0.1');                         // 無ければソケット
    assert.equal(clientAddr(req('127.0.0.1')), '127.0.0.1');
  } finally { _test.setTrustProxy(old); }
});

test('HTTP: 本文の大きさ（413）・POST の頻度（429）・SSE のヘッダー・チャットの口・中継の後ろの数え方', async () => {
  await withServer(async (base, port) => {
    const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    // 大きすぎる本文: Content-Length で分かるとき
    let r = await post('/api/join', { name: 'x'.repeat(_test.LIMITS.body + 10) });
    assert.equal(r.status, 413); assert.match((await r.json()).error, /大きすぎ/);
    // Content-Length の無い（chunked）本文でも、読みながら止める
    const chunked = await new Promise((res, rej) => {
      const q = request({ host: '127.0.0.1', port, path: '/api/join', method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, s => {
        let d = ''; s.on('data', c => (d += c)); s.on('end', () => res({ status: s.statusCode, body: d }));
      });
      q.on('error', rej);
      q.write('{"name":"'); q.write('y'.repeat(_test.LIMITS.body)); q.end('"}');
    });
    assert.equal(chunked.status, 413);
    assert.equal(_test.rooms.size, 0);
    _test.buckets.clear();
    // SSE のヘッダー（中継で溜められないように）
    const a = await (await post('/api/join', { name: 'たろう', size: 2, create: true, title: '夜の<i>卓</i>' })).json();
    const ac = new AbortController();
    const ev = await fetch(`${base}/api/events?token=${a.token}`, { signal: ac.signal });
    assert.equal(ev.status, 200);
    assert.match(ev.headers.get('content-type'), /^text\/event-stream/);
    assert.match(ev.headers.get('cache-control'), /no-cache/); assert.match(ev.headers.get('cache-control'), /no-transform/);
    assert.equal(ev.headers.get('x-accel-buffering'), 'no');
    ac.abort();
    assert.equal((await (await fetch(`${base}/api/tables`)).json()).tables[0].title, '夜の<i>卓</i>');
    // チャットの口
    const b = await (await post('/api/join', { name: 'はなこ', size: 2, room: a.room })).json();
    await new Promise(res => setTimeout(res, 400));                         // 満席で始まる（300 ミリ秒後）
    assert.equal(_test.rooms.get(a.room).status, 'playing');
    r = await post('/api/chat', { token: b.token, id: 0 });
    assert.equal(r.status, 200);
    r = await post('/api/chat', { token: b.token, id: 1 });
    assert.equal(r.status, 429);
    r = await post('/api/chat', { token: b.token, id: 'ばか' });
    assert.equal(r.status, 400);
    // POST の頻度: 同じ接続元から一気に送ると 429（Retry-After つき）。ほかの接続元（中継の後ろの別の客）は通る
    _test.buckets.clear();
    const codes = [];
    for (let i = 0; i < _test.BUCKETS.post.burst + 5; i++) codes.push((await post('/api/resume', { token: 'bad' })).status);
    assert.equal(codes.filter(c => c === 404).length, _test.BUCKETS.post.burst);
    assert.equal(codes.filter(c => c === 429).length, 5);
    r = await post('/api/resume', { token: 'bad' });
    assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '2'); assert.match((await r.json()).error, /要求が多すぎ/);
    assert.equal((await post('/api/resume', { token: 'bad' }, { 'X-Forwarded-For': '203.0.113.5' })).status, 429);   // 既定ではヘッダーを信じない
    const old = _test.setTrustProxy(true);
    try {
      assert.equal((await post('/api/resume', { token: 'bad' }, { 'X-Forwarded-For': '203.0.113.5' })).status, 404);
      assert.ok(_test.buckets.has('post 203.0.113.5'));
    } finally { _test.setTrustProxy(old); }
  });
});
