// 画面のファイルの配り方（src/server/static.js）: gzip・ETag（304）・無いファイル（2026-12-06、9 回目）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { serveFile } from '../src/server/static.js';

const FILE = fileURLToPath(new URL('../src/data/pair6.js', import.meta.url));
const MISSING = fileURLToPath(new URL('../src/data/no-such-file.js', import.meta.url));

test('静的配信: gzip を受ける客には圧縮して返し、ETag が合えば 304、無いファイルは false', async () => {
  const server = createServer(async (req, res) => { if (!(await serveFile(req, res, req.url === '/x' ? FILE : MISSING))) res.writeHead(404).end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const raw = readFileSync(FILE);
    // fetch は自分で伸ばすので、node:http で生の応答を見る
    const get = headers => new Promise((res, rej) => {
      import('node:http').then(({ request }) => {
        const q = request(base + '/x', { headers }, s => { const b = []; s.on('data', c => b.push(c)); s.on('end', () => res({ status: s.statusCode, headers: s.headers, body: Buffer.concat(b) })); });
        q.on('error', rej); q.end();
      });
    });
    const z = await get({ 'accept-encoding': 'gzip, deflate, br' });
    assert.equal(z.status, 200);
    assert.equal(z.headers['content-encoding'], 'gzip');
    assert.equal(z.headers.vary, 'Accept-Encoding');
    assert.ok(z.body.length < raw.length / 3);
    assert.deepEqual(gunzipSync(z.body), raw);
    const plain = await get({});
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(plain.body, raw);
    const off = await get({ 'accept-encoding': 'gzip;q=0' });
    assert.equal(off.headers['content-encoding'], undefined);
    const etag = z.headers.etag;
    assert.match(etag, /^W\/"/);
    const nm = await get({ 'if-none-match': etag, 'accept-encoding': 'gzip' });
    assert.equal(nm.status, 304);
    assert.equal(nm.body.length, 0);
    assert.equal((await get({ 'if-none-match': 'W/"other"' })).status, 200);
    assert.equal((await fetch(base + '/missing')).status, 404);
  } finally {
    await new Promise(r => server.close(r));
  }
});
