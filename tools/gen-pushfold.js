// 1 対 1 のプッシュ/フォールドの均衡を 1〜20bb について解き、src/data/pushfold.js に書く。
// 先に tools/gen-equity.js を走らせておくこと。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import B64 from '../src/data/equity169.js';
import { pairWeights } from '../src/core/handclass.js';
import { solvePushFold } from '../src/solver/pushfold.js';

const raw = new Uint16Array(Uint8Array.from(Buffer.from(B64, 'base64')).buffer);
const E = Float64Array.from(raw, v => v / 65535);
const W = pairWeights();
const r3 = a => a.map(v => Math.round(v * 1000) / 1000);
const data = { stacks: [], push: [], call: [], pushFreq: [], callFreq: [], exploitability: [] };
for (let S = 1; S <= 20; S++) {
  const r = solvePushFold(E, W, S, 4000);
  data.stacks.push(S); data.push.push(r3(r.push)); data.call.push(r3(r.call));
  data.pushFreq.push(+r.pushFreq.toFixed(4)); data.callFreq.push(+r.callFreq.toFixed(4));
  data.exploitability.push(+r.exploitability.toFixed(5));
  console.log(`${S}bb: プッシュ ${(r.pushFreq * 100).toFixed(1)}%  コール ${(r.callFreq * 100).toFixed(1)}%  均衡からの遠さ ${r.exploitability.toFixed(5)} bb/ハンド`);
}
const out = fileURLToPath(new URL('../src/data/pushfold.js', import.meta.url));
writeFileSync(out, `// tools/gen-pushfold.js が作った表。1 対 1 プッシュ/フォールドの均衡（CFR+ 4000 回）。添字は handclass.js の分類番号\nexport default ${JSON.stringify(data)};\n`);
console.log(`書いた: ${out}`);
