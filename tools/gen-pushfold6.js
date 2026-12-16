// 3〜6 人のプッシュ/フォールドの均衡（近似）を、スタックの深さごとに解いて src/data/pushfold6.js に書く。
// 使い方: node tools/gen-pushfold6.js [反復 既定 8000]   （8000 回で 4 分ほど。2026-12-16 に 400 回から増やした: 受ける側の遠さが最大 0.042 → 下の表の gain）
// 表には、1/255 に丸めた後の戦略で測った遠さ（gainPushFold6 の各位置の最大）も書く
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { solvePushFold6, gainPushFold6 } from '../src/solver/pushfold6.js';
import { W } from '../src/ai/tables.js';

const rowW = new Float64Array(169);
for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) rowW[i] += W[i * 169 + j];
const tot = rowW.reduce((a, b) => a + b), share = w => w.reduce((s, x, i) => s + x * rowW[i], 0) / tot;
const b64 = w => Buffer.from(Uint8Array.from(w, v => Math.round(v * 255))).toString('base64');
const iters = Number(process.argv[2] || 8000);
const stacks = [2, 3, 4, 5, 6, 8, 10, 12], data = { stacks, iters, n: {}, gain: {} };
const q8 = w => Float64Array.from(w, v => Math.round(v * 255) / 255);
for (let n = 3; n <= 6; n++) {
  data.n[n] = []; data.gain[n] = [];
  for (const S of stacks) {
    const r = solvePushFold6(n, S, iters);
    data.n[n].push({ push: r.push.map(b64), call: r.call.map(row => row.map(w => (w ? b64(w) : null))) });
    const g = gainPushFold6(n, S, r.push.map(q8), r.call.map(row => row.map(w => (w ? q8(w) : null))));
    const gp = Math.max(...g.push), gc = Math.max(...g.call.flat().filter(x => x != null));
    data.gain[n].push({ push: +gp.toFixed(5), call: +gc.toFixed(5) });
    console.log(`${n} 人 ${S}bb: 最初に入る率 ${r.push.map(w => (share(w) * 100).toFixed(0) + '%').join(' / ')}   BB が受ける率 ${r.call.map(row => (share(row[n - 1]) * 100).toFixed(0) + '%').join(' / ')}   遠さ 入る ${gp.toFixed(4)} / 受ける ${gc.toFixed(4)}`);
  }
}
const out = fileURLToPath(new URL('../src/data/pushfold6.js', import.meta.url));
writeFileSync(out, `// tools/gen-pushfold6.js が作った表。3〜6 人のプッシュ/フォールドの均衡の近似（仮想プレイ ${iters} 回）。gain = 丸めた後の戦略で測った均衡からの遠さ（bb、その番が来たハンドあたり、位置ごとの最大）。位置は打つ順（最後が BB）。値は 0〜255（÷255 で頻度）、添字は handclass.js の分類番号\nexport default ${JSON.stringify(data)};\n`);
console.log(`書いた: ${out}`);
