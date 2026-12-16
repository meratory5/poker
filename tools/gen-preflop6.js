// 3〜6 人卓のプリフロップ（24bb より深いとき）の表を、深さごとに解いて src/data/preflop6.js に書く。
// 使い方: node tools/gen-preflop6.js [反復回数 既定 600] [multi 既定 0.1] [rLo 既定 0.5] [tax 既定 0.06] [pos 既定 0.1 = 位置の差の効き]   （約 1 分）
// 縮め方と限界は src/solver/preflop6.js の頭に書いてある。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { solvePreflop6 } from '../src/solver/preflop6.js';
import { EQ, W, PCT } from '../src/ai/tables.js';

const iters = Number(process.argv[2] || 600), multi = Number(process.argv[3] || 0.1), rLo = Number(process.argv[4] || 0.5), tax = Number(process.argv[5] || 0.06), pos = Number(process.argv[6] || 0.1);
const b64 = w => Buffer.from(Uint8Array.from(w, v => Math.round(v * 255))).toString('base64');
const depths = [30, 50, 100], data = { depths, multi, rLo, tax, pos, iters, n: {} };
for (let n = 3; n <= 6; n++) {
  data.n[n] = [];
  for (const S of depths) {
    const r = solvePreflop6(EQ, W, n, S, iters, { pct: PCT, multi, rLo, tax, pos });
    const tot = r.rowW.reduce((a, b) => a + b), sh = w => w.reduce((s, x, i) => s + x * r.rowW[i], 0) / tot;
    data.n[n].push({
      open: r.open.map(b64), openFreq: r.open.map(w => +sh(w).toFixed(3)),
      pairs: r.pairs.map(row => row.map(P => P && P.nodes.map(nd => ({ path: nd.path, player: nd.player, acts: nd.acts.map(a => (a[1] ? [a[0], +a[1].toFixed(1)] : [a[0]])), s: b64(nd.strat) })))),
    });
    console.log(`${n} 人 ${S}bb: 入る率 ${r.open.map(w => (sh(w) * 100).toFixed(0) + '%').join(' / ')}   遠さ ${Math.max(...r.gain).toFixed(4)}`);
  }
}
const out = fileURLToPath(new URL('../src/data/preflop6.js', import.meta.url));
writeFileSync(out, `// tools/gen-preflop6.js が作った表（反復 ${iters}、multi ${multi}、rLo ${rLo}、tax ${tax}）。3〜6 人卓のプリフロップを縮めたゲームの均衡の近似。位置は打つ順（最後が BB）。値は 0〜255（÷255 で頻度）\nexport default ${JSON.stringify(data)};\n`);
console.log(`書いた: ${out}`);
