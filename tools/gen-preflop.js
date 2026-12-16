// 1 対 1 のプリフロップ（縮めたゲーム）を、スタックの深さごとに解いて src/data/preflop-hu.js に書く。1 分ほど。
// 先に tools/gen-equity.js を走らせておくこと。補正の係数（rLo・pos・play）は src/solver/preflop.js の既定値。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import B64 from '../src/data/equity169.js';
import { pairWeights } from '../src/core/handclass.js';
import { PCT } from '../src/ai/tables.js';
import { solvePreflopHU } from '../src/solver/preflop.js';

const raw = new Uint16Array(Uint8Array.from(Buffer.from(B64, 'base64')).buffer);
const E = Float64Array.from(raw, v => v / 65535), W = pairWeights();
// 浅い表（25bb 以下）だけの設定（2026-12-06、7 回目）: 環境変数 SHALLOW_REAL='{"rLo":…,"pos":…,"play":…}'（受けた後に取れる割合の係数）、
// SHALLOW_EXTRA='2.5,3,4'（SB の最初のオープンに足す額）。OUT=<ファイル> で書き出す先を替える（測定用の表を作るとき）
const SR = JSON.parse(process.env.SHALLOW_REAL || '{}'), SX = process.env.SHALLOW_EXTRA ? process.env.SHALLOW_EXTRA.split(',').map(Number) : [];
const DEPTHS = [12, 15, 20, 25, 30, 40, 50, 75, 100, 150], out = { depths: DEPTHS, exploitability: [], value: [], trees: [] };
for (const S of DEPTHS) {
  const r = solvePreflopHU(E, W, S, 2000, { pct: PCT, ...(S <= 25 ? { ...SR, extraOpen: SX } : {}) });
  out.exploitability.push(+r.exploitability.toFixed(5)); out.value.push(+r.value.toFixed(4));
  // 頻度は 0..255 に丸めて base64 にする（分類 × アクション）
  out.trees.push(r.nodes.map(n => ({
    path: n.path, player: n.player, acts: n.actions.map(a => (a.to ? [a.t, +a.to.toFixed(1)] : [a.t])), freq: n.freq.map(x => +x.toFixed(3)),
    s: Buffer.from(Uint8Array.from(n.avg, x => Math.round(x * 255))).toString('base64'),
  })));
  const root = r.nodes[0], vsOpen = r.nodes.find(n => n.path === 'r');
  console.log(`${S}bb: 遠さ ${r.exploitability.toFixed(4)} bb/ハンド  SB の値 ${r.value.toFixed(3)}  SB: ${root.actions.map((a, i) => `${a.t}${a.to || ''} ${(root.freq[i] * 100).toFixed(0)}%`).join(' ')}${vsOpen ? `  BB 対オープン: ${vsOpen.actions.map((a, i) => `${a.t}${a.to || ''} ${(vsOpen.freq[i] * 100).toFixed(0)}%`).join(' ')}` : ''}`);
}
const file = process.env.OUT || fileURLToPath(new URL('../src/data/preflop-hu.js', import.meta.url));
writeFileSync(file, `// tools/gen-preflop.js が作った表。1 対 1 のプリフロップを縮めたゲームの均衡（CFR+ 2000 回）。
// trees[深さ][ノード] = { path（r レイズ / a オールイン / c コール・リンプ）, player（0 SB / 1 BB）, acts, freq（そこに来る手全体での割合）, s（分類 × アクションの頻度、0..255）}
// 浅い表の設定: SHALLOW_REAL ${JSON.stringify(SR)}、SHALLOW_EXTRA ${JSON.stringify(SX)}
export default ${JSON.stringify(out)};
`);
console.log(`書いた: ${file}`);
