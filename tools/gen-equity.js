// 169 分類どうしのプリフロップ勝率表をモンテカルロで作り、src/data/equity169.js に書く。
// 使い方: node tools/gen-equity.js [1 組あたりの試行数 既定 2500]
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../src/core/cards.js';
import { evaluate } from '../src/core/evaluator.js';
import { COMBOS, CLASS_COMBOS } from '../src/core/handclass.js';

const N = Number(process.argv[2] || 2500);
const rng = makeRng(20261203);
const E = new Float64Array(169 * 169);
const x = new Array(7), y = new Array(7);
const t0 = Date.now();
for (let i = 0; i < 169; i++) {
  E[i * 169 + i] = 0.5;
  const ci = CLASS_COMBOS[i];
  for (let j = i + 1; j < 169; j++) {
    const cj = CLASS_COMBOS[j];
    let s = 0;
    for (let t = 0; t < N; t++) {
      let a, b;
      do {
        a = COMBOS[ci[(rng() * ci.length) | 0]]; b = COMBOS[cj[(rng() * cj.length) | 0]];
      } while (a[0] === b[0] || a[0] === b[1] || a[1] === b[0] || a[1] === b[1]);
      x[0] = a[0]; x[1] = a[1]; y[0] = b[0]; y[1] = b[1];
      for (let k = 2; k < 7; k++) {
        let c, dup;
        do {
          c = (rng() * 52) | 0;
          dup = c === a[0] || c === a[1] || c === b[0] || c === b[1];
          for (let m = 2; m < k && !dup; m++) dup = x[m] === c;
        } while (dup);
        x[k] = y[k] = c;
      }
      const s1 = evaluate(x), s2 = evaluate(y);
      s += s1 > s2 ? 1 : s1 === s2 ? 0.5 : 0;
    }
    E[i * 169 + j] = s / N; E[j * 169 + i] = 1 - s / N;
  }
}
const u16 = Uint16Array.from(E, v => Math.round(v * 65535));
const b64 = Buffer.from(u16.buffer).toString('base64');
const out = fileURLToPath(new URL('../src/data/equity169.js', import.meta.url));
mkdirSync(fileURLToPath(new URL('../src/data/', import.meta.url)), { recursive: true });
writeFileSync(out, `// tools/gen-equity.js が作った表（1 組 ${N} 試行）。169×169 の勝率を 16 ビットで並べて base64 にしたもの\nexport default '${b64}';\n`);
console.log(`書いた: ${out}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
