// 3〜6 人のプッシュ/フォールドの均衡（近似）を、スタックの深さごとに解いて src/data/pushfold6.js に書く。
// 使い方: node tools/gen-pushfold6.js   （1 分ほど）
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { solvePushFold6 } from '../src/solver/pushfold6.js';
import { W } from '../src/ai/tables.js';

const rowW = new Float64Array(169);
for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) rowW[i] += W[i * 169 + j];
const tot = rowW.reduce((a, b) => a + b), share = w => w.reduce((s, x, i) => s + x * rowW[i], 0) / tot;
const b64 = w => Buffer.from(Uint8Array.from(w, v => Math.round(v * 255))).toString('base64');
const stacks = [2, 3, 4, 5, 6, 8, 10, 12], data = { stacks, n: {} };
for (let n = 3; n <= 6; n++) {
  data.n[n] = [];
  for (const S of stacks) {
    const r = solvePushFold6(n, S, 400);
    data.n[n].push({ push: r.push.map(b64), call: r.call.map(row => row.map(w => (w ? b64(w) : null))) });
    console.log(`${n} 人 ${S}bb: 最初に入る率 ${r.push.map(w => (share(w) * 100).toFixed(0) + '%').join(' / ')}   BB が受ける率 ${r.call.map(row => (share(row[n - 1]) * 100).toFixed(0) + '%').join(' / ')}   遠さ ${Math.max(...r.gain).toFixed(4)}`);
  }
}
const out = fileURLToPath(new URL('../src/data/pushfold6.js', import.meta.url));
writeFileSync(out, `// tools/gen-pushfold6.js が作った表。3〜6 人のプッシュ/フォールドの均衡の近似（仮想プレイ 400 回）。位置は打つ順（最後が BB）。値は 0〜255（÷255 で頻度）、添字は handclass.js の分類番号\nexport default ${JSON.stringify(data)};\n`);
console.log(`書いた: ${out}`);
