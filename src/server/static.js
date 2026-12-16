// 画面のファイル（web/・src/）を配る。依存なし（node の標準の zlib だけ）。
// - gzip: 客が Accept-Encoding で gzip を受けると言えば、圧縮して返す（2026-12-06、9 回目の画面の確認で足した。src/data/ の表が大きく、
//   組の表 pair6.js 176KB が 27KB になる。ページが読む全体で 約 1MB → 約 0.3MB）。圧縮した中身はファイルの更新時刻と大きさごとに覚えて、2 回目からは圧縮しない。
// - ETag: 前は Cache-Control: no-cache だけで照合の手がかり（ETag・Last-Modified）が無く、ページの読み込みのたびと Worker 2 本の立ち上げのたびに
//   同じ表を全部送り直していた。ETag を付けて If-None-Match が合えば 304 を返す（no-cache のままなので、ファイルを直せば次の読み込みで新しい中身になる）。
// brotli は既定の強さだと 1 ファイル 0.1〜0.3 秒かかるので使っていない。
import { readFile, stat } from 'node:fs/promises';
import { gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';
import { extname } from 'node:path';

const gzip = promisify(gzipCb);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const ZIP = new Set(['.html', '.js', '.css', '.svg', '.json']);
const MIN_ZIP = 1024;                     // これより小さいファイルは圧縮しない（得が無い）
const cache = new Map();                  // file → { key, body, gz }

// Accept-Encoding に gzip があり、q=0（受けない）でなければ圧縮する
const wantsGzip = req => String(req.headers['accept-encoding'] || '').split(',').some(x => {
  const [name, ...ps] = x.trim().toLowerCase().split(';');
  if (name.trim() !== 'gzip') return false;
  const q = ps.map(p => p.trim()).find(p => p.startsWith('q='));
  return !q || Number(q.slice(2)) > 0;
});

// 返すのは true（配った）/ false（ファイルが無い・読めない。呼び手が 404 を返す）
export async function serveFile(req, res, file) {
  let s;
  try { s = await stat(file); } catch { return false; }
  if (!s.isFile()) return false;
  const key = `${s.size}-${Math.floor(s.mtimeMs)}`, etag = `W/"${key}"`;
  const ext = extname(file), zip = ZIP.has(ext) && s.size >= MIN_ZIP, gz = zip && wantsGzip(req);
  const head = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, ...(zip ? { Vary: 'Accept-Encoding' } : {}) };
  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').some(x => x.trim() === etag)) { res.writeHead(304, head).end(); return true; }
  let c = cache.get(file);
  if (!c || c.key !== key) {
    let body;
    try { body = await readFile(file); } catch { return false; }
    c = { key, body, gz: null };
    cache.set(file, c);
  }
  if (gz && !c.gz) c.gz = await gzip(c.body);
  const body = gz ? c.gz : c.body;
  res.writeHead(200, { ...head, ...(gz ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
