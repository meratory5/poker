// 3〜6 人卓の「1 人がレイズで入った後」の 2 人の組ごとの表（src/solver/pair6.js）を解いて src/data/pair6.js に書く（2026-12-06、9 回目）。
// 入った人の範囲は、いまの最初に入る範囲の表（src/data/preflop6.js。その深さに一番近い表）で固定する。
// 使い方: node tools/gen-pair6.js [反復 既定 800]
//   環境変数 COEF='{"rLo":0.3,"pos":0.2,"play":0.16}' = 「実際に取れる割合」の係数（既定は 1 対 1 の表と同じ rLo 0.5・pos 0.1・play 0.08）、
//   MULTI = q がコールしたときの後ろの人数あたりの割引（既定 0.1）、DEPTHS='[25,40,100]'、OUT = 書き出し先（既定 src/data/pair6.js）
// 6 人・3 つの深さ・3〜6 人の全部の組（34 組 × 3）で 2 分ほど。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { solvePair6 } from '../src/solver/pair6.js';
import { EQ, W, PCT, preflop6 } from '../src/ai/tables.js';

const iters = Number(process.argv[2] || 800);
const coef = { rLo: 0.5, pos: 0.1, play: 0.08, ...JSON.parse(process.env.COEF || '{}') }, multi = Number(process.env.MULTI ?? 0.1);
const depths = JSON.parse(process.env.DEPTHS || '[25,40,100]');
// 頻度は 0〜255 の 1 バイト。最後のアクションは 255 から残りを引けば出るので書かない（大きさを 3〜4 割減らす）
const b64 = (strat, k) => { const out = new Uint8Array(169 * (k - 1)); for (let c = 0; c < 169; c++) for (let a = 0; a < k - 1; a++) out[c * (k - 1) + a] = Math.round(strat[c * k + a] * 255); return Buffer.from(out).toString('base64'); };
const data = { depths, coef, multi, iters, n: {} };
let worst = 0;
for (let n = 3; n <= 6; n++) {
  data.n[n] = [];
  for (const S of depths) {
    const tab = preflop6(n, S), pairs = [];
    for (let p = 0; p < n - 1; p++) {
      pairs.push([]);
      for (let q = p + 1; q < n; q++) {
        const r = solvePair6(EQ, W, n, S, p, q, tab.open(p), { pct: PCT, iters, multi, ...coef });
        worst = Math.max(worst, r.exploit);
        pairs[p][q] = r.nodes.map(nd => ({ path: nd.path, player: nd.player, acts: nd.acts, freq: nd.freq.map(x => +x.toFixed(3)), s: b64(nd.strat, nd.acts.length) }));
        const root = r.nodes[0], r3 = r.nodes.find(x => x.path === 'r' || x.path === 'a');
        console.log(`${n} 人 ${S}bb（入る範囲は ${tab.depth}bb の表） p${p} q${q}: q ${root.acts.map((a, i) => a[0] + Math.round(root.freq[i] * 100)).join(' ')}  3 ベットに p ${r3 ? r3.acts.map((a, i) => a[0] + Math.round(r3.freq[i] * 100)).join(' ') : '-'}  遠さ ${r.exploit.toFixed(4)}`);
      }
    }
    data.n[n].push({ openDepth: tab.depth, pairs });
  }
}
const out = process.env.OUT || fileURLToPath(new URL('../src/data/pair6.js', import.meta.url));
const text = `// tools/gen-pair6.js が作った表（反復 ${iters}、rLo ${coef.rLo}・pos ${coef.pos}・play ${coef.play}、multi ${multi}）。3〜6 人卓で 1 人がレイズで入った後の、入った人 p と後ろの人 q の 2 人の組ごとの縮めたゲームの均衡。\n// 位置は打つ順（最後が BB）。s は分類ごとに最後のアクション以外の頻度（0〜255、÷255）。最後のアクションは 1 − 残りの和\nexport default ${JSON.stringify(data)};\n`;
writeFileSync(out, text);
console.log(`書いた: ${out}（${(text.length / 1024).toFixed(0)}KB）。一番大きい遠さ ${worst.toFixed(4)}bb`);
