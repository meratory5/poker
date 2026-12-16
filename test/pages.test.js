// 静的なページ（GitHub Pages）の組み立て（tools/build-pages.mjs。2026-12-16）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

test('静的なページ: 要るものだけが入り、相対の参照が全部その中で見つかる', () => {
  const out = mkdtempSync(join(tmpdir(), 'pages-'));
  try {
    execFileSync(process.execPath, [join(root, 'tools/build-pages.mjs'), out], { cwd: root });   // 出力先は絶対パス（cwd がどこでもそこに書く。2026-12-16 に join で cwd の下へ書いていたのを直した）
    for (const f of ['index.html', 'web/index.html', 'web/drill.html', 'web/app.js', 'web/worker.js', 'web/drill-worker.js', 'src/ai/drill-river.js', 'src/ai/drill-pre.js', 'src/ai/drill-turn.js', '.nojekyll']) assert.ok(existsSync(join(out, f)), f);
    // サーバーの部品・テスト・道具・説明は入れない
    for (const f of ['server.js', 'src/server', 'test', 'tools', 'docs', 'CLAUDE.md', 'README.md']) assert.ok(!existsSync(join(out, f)), f);
    let refs = 0;
    for (const f of walk(out)) {
      if (!/\.(js|html)$/.test(f)) continue;
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/(?:from\s*|import\s*\(\s*|new URL\(\s*|src=|href=)["']([^"']+)["']/g)) {
        const u = m[1];
        if (/^(https?:|#|data:|mailto:)/.test(u)) continue;
        // 頭が / のパスは https://<名前>.github.io/ の直下を指してしまい、/poker/ の下では動かない（オンライン対戦の /api/ だけは別。静的なページでは使わない）
        assert.ok(!u.startsWith('/') || u.startsWith('/api/'), `${f}: ${u}`);
        if (u.startsWith('/')) continue;
        refs++;
        assert.ok(existsSync(join(dirname(f), u.split(/[?#]/)[0])), `${f}: ${u}`);
      }
    }
    assert.ok(refs > 50, 'refs ' + refs);
  } finally { rmSync(out, { recursive: true }); }
});
