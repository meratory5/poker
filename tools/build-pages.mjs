// GitHub Pages などに置く静的なページを作る（2026-12-16）: node tools/build-pages.mjs [出力先 既定 out/pages]
// CPU 戦（web/index.html）とスポット練習（web/drill.html）だけを入れる。サーバーの部品（server.js・src/server/）、
// テスト・道具・説明の md は入れない。パスは全部相対なので、https://<名前>.github.io/poker/ のような下の階層でも動く。
// オンライン対戦はサーバーが要るので、静的なページでは入口が隠れる（web/app.js の refreshTables）。
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(root, 'out', 'pages');
export const PAGE_FILES = ['index.html', 'web', 'src/ai', 'src/core', 'src/data', 'src/solver'];

if (existsSync(out)) rmSync(out, { recursive: true });
mkdirSync(out, { recursive: true });
for (const f of PAGE_FILES) cpSync(join(root, f), join(out, f), { recursive: true });
// Jekyll を通さない（_ で始まるファイルを落とす・時間がかかるため）
writeFileSync(join(out, '.nojekyll'), '');
console.log('wrote ' + out);
