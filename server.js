// 画面を配るだけの小さなサーバー（依存なし）。node server.js → http://localhost:8820
// オンライン対戦の口（/api/…）は src/server/online.js。ほかの PC から繋がせるときは環境変数 HOST=0.0.0.0 を付ける。
// https の中継（リバースプロキシ）の後ろに置くときは TRUST_PROXY=1（README「インターネットに出すとき」）。
import { createServer } from 'node:http';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './src/server/online.js';
import { serveFile } from './src/server/static.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 8820);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (await handleApi(req, res, url)) return;
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end('bad request'); return; }   // 壊れた % の並び（前はここで例外が出てサーバーごと落ちた）
    // 画面の中の読み込みは相対パス（静的なページとしても開けるように、2026-12-16）。/ のままだと相対パスが / から解決されるので、/web/ へ送る
    if (path === '/' || path === '/web') { res.writeHead(302, { Location: '/web/' + url.search }).end(); return; }
    if (path === '/web/') path = '/web/index.html';
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || !/^[\\/](web|src)[\\/]/.test(file.slice(ROOT.length - 1))) { res.writeHead(404).end('not found'); return; }
    // gzip と ETag（304）は src/server/static.js（2026-12-06、9 回目。前は毎回そのままの中身を全部送っていた）
    if (!(await serveFile(req, res, file))) res.writeHead(404).end('not found');
  } catch {
    if (!res.headersSent) res.writeHead(400).end('bad request'); else res.end();
  }
});
// 要求の頭と本文を送り終えるまでの時間（ゆっくり送り続けて接続を占める相手を切る）。SSE は要求を受け取った後の応答なので、これには掛からない
server.headersTimeout = 10000;
server.requestTimeout = 15000;
server.listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`http://localhost:${PORT} で動いています（Ctrl+C で終了）${process.env.TRUST_PROXY === '1' ? '。中継の後ろ（TRUST_PROXY=1）: 接続元は X-Forwarded-For の最後の値で数えます' : ''}`));
