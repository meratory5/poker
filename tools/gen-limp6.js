// 3〜6 人卓で「1 人がリンプで入った後」の、後ろの 1 人 R の答え（BB はチェック / 上げる、ほかは 降りる / コール / 上げる）の表を作る（2026-12-06、9 回目）。
// 基準戦略は SB 以外ではリンプしない（人や性格の CPU はする）ので、リンプする人の範囲は分からない。そこで 2 通りの範囲を相手にする:
//   A = 強い手を混ぜる型（上位 65% を全部リンプ）、B = 弱い手だけの型（上位 12〜65%。強い手は上げて入る）。
// 縮めたゲーム（src/solver/pair6.js の limpTree6。フロップ以降は勝率 × 取れる割合）をそれぞれ解き、R の答え σA・σB を λ : 1 − λ で混ぜたもののうち、
// 「リンプした人がその型のまま最良応答したときに、その型の均衡より多く取れる量」の大きいほうが一番小さい λ を選ぶ（どちらの型にも大きく取られない答え）。
// 使い方: node tools/gen-limp6.js [反復 既定 600]   環境変数 COEF・MULTI・DEPTHS・OUT は gen-pair6.js と同じ。ISO = 上げの額（既定 '{"ip":4,"oop":5}'）
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { solvePair6 } from '../src/solver/pair6.js';
import { EQ, W, PCT } from '../src/ai/tables.js';

const iters = Number(process.argv[2] || 600);
const coef = { rLo: 0.5, pos: 0.1, play: 0.08, ...JSON.parse(process.env.COEF || '{}') }, multi = Number(process.env.MULTI ?? 0.1);
const depths = JSON.parse(process.env.DEPTHS || '[25,40,100]'), iso = { ip: 4, oop: 5, ...JSON.parse(process.env.ISO || '{}') };
// リンプする人の範囲の型。A = 強い手を混ぜる（上位 65% を全部）、B = 弱い手だけ（上位 12〜65%）、C = 強い手だけ（上位 15%。基準戦略どうしの鏡合わせで得と出た「強い手でリンプする」打ち方）。
// 環境変数 LTYPES（既定 'A,B'）で相手にする型を選ぶ
const TYPES = { A: x => x < 0.65, B: x => x >= 0.12 && x < 0.65, C: x => x < 0.15 };
const types = (process.env.LTYPES || 'A,B').split(','), rangeOf = t => Float64Array.from(PCT, x => (TYPES[t](x) ? 1 : 0));
// 型の数ぶんの重み（0.1 刻み、和 1）の組を全部
const simplex = k => { if (k === 1) return [[1]]; const out = []; for (let i = 0; i <= 10; i++) for (const r of simplex(k - 1)) if (r.reduce((a, b) => a + b, 0) * 10 + i <= 10 + 1e-9) out.push([i / 10, ...r]); return out.filter(w => Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9); };
const b64 = (strat, k) => { const out = new Uint8Array(169 * (k - 1)); for (let c = 0; c < 169; c++) for (let a = 0; a < k - 1; a++) out[c * (k - 1) + a] = Math.round(strat[c * k + a] * 255); return Buffer.from(out).toString('base64'); };
const rowW = new Float64Array(169); for (let i = 0; i < 169; i++) for (let j = 0; j < 169; j++) rowW[i] += W[i * 169 + j];
const data = { depths, coef, multi, iters, iso, types, ranges: { A: 'pct<0.65', B: '0.12<=pct<0.65', C: 'pct<0.15' }, n: {} };
for (let n = 3; n <= 6; n++) {
  data.n[n] = [];
  for (const S of depths) {
    // 解くゲームはリンプした人の位置 p には、SB かどうか（デッドマネーが変わる）でしか依らないので、(q, p が SB か) ごとに 1 回だけ解き、pairs[p][q] はその番号にする
    const pairs = [], uniq = [], seen = new Map();
    for (let p = 0; p < n - 1; p++) {
      pairs.push([]);
      for (let q = p + 1; q < n; q++) {
        const key = q + '|' + (p === n - 2);
        if (seen.has(key)) { pairs[p][q] = seen.get(key); continue; }
        const opt = { pct: PCT, iters, multi, ...coef, limp: { iso: q >= n - 2 ? iso.oop : iso.ip } };
        const sol = types.map(t => solvePair6(EQ, W, n, S, p, q, rangeOf(t), opt)), ra = sol[0];
        const mix = lam => new Map(ra.nodes.filter(nd => nd.player === 1).map(nd => {
          const parts = sol.map(r => r.nodes.find(x => x.path === nd.path).strat);
          return [nd.path, Float64Array.from(nd.strat, (_, j) => parts.reduce((z, st, i) => z + lam[i] * st[j], 0))];
        }));
        // gains[i] = R の答えを固定したとき、型 i のリンプする人が最良応答で、その型の均衡より多く取れる量
        const gains = fr => types.map((t, i) => solvePair6(EQ, W, n, S, p, q, rangeOf(t), { ...opt, iters: 1, frozen: fr }).br.p - sol[i].value.p);
        let best = null;
        for (const lam of simplex(types.length)) {
          const fr = mix(lam), g = gains(fr);
          if (!best || Math.max(...g) < Math.max(...best.g)) best = { lam, g, fr };
        }
        // 型ごとの答えのまま、ほかの型に取られる量も記録する
        const pure = types.map((_, i) => gains(mix(types.map((__, j) => (i === j ? 1 : 0)))));
        const nodes = ra.nodes.filter(nd => nd.player === 1).map(nd => {
          const st = best.fr.get(nd.path), k = nd.acts.length;
          // 説明用の割合: 最初のノードは R の全部の手で、その先は最初の型を相手にしたときの到達で数えた値（近似）
          let freq = nd.freq;
          if (nd.path === '') { freq = new Array(k).fill(0); let z = 0; for (let c = 0; c < 169; c++) { z += rowW[c]; for (let a = 0; a < k; a++) freq[a] += rowW[c] * st[c * k + a]; } freq = freq.map(x => x / z); }
          return { path: nd.path, player: 1, acts: nd.acts, freq: freq.map(x => +x.toFixed(3)), s: b64(st, k) };
        });
        seen.set(key, uniq.length); pairs[p][q] = uniq.length;
        uniq.push({ lam: best.lam, gain: best.g.map(x => +x.toFixed(4)), nodes });
        const root = nodes[0], f3 = x => x.toFixed(3);
        console.log(`${n} 人 ${S}bb p${p} q${q}: 重み ${types.map((t, i) => t + ' ' + best.lam[i]).join(' / ')}  取られる量 ${types.map((t, i) => t + ' ' + f3(best.g[i])).join(' / ')}（型ごとの答えのまま: ${types.map((t, i) => t + 'の答え ' + pure[i].map(f3).join(',')).join('  ')}）  R ${root.acts.map((a, i) => a[0] + Math.round(root.freq[i] * 100)).join(' ')}`);
      }
    }
    data.n[n].push({ pairs, uniq });
  }
}
const out = process.env.OUT || fileURLToPath(new URL('../src/data/limp6.js', import.meta.url));
const text = `// tools/gen-limp6.js が作った表（反復 ${iters}、rLo ${coef.rLo}・pos ${coef.pos}・play ${coef.play}、multi ${multi}、上げの額 ${iso.ip} / ${iso.oop}bb）。3〜6 人卓で 1 人がリンプで入った後の、後ろの人 R の答え。\n// リンプした人の範囲 ${types.join('・')}（A 強い手を混ぜる・B 弱い手だけ・C 強い手だけ）のどれにも大きく取られない混ぜ方。位置は打つ順（最後が BB）。pairs[p][q] = uniq の番号。s は最後のアクション以外の頻度（0〜255）\nexport default ${JSON.stringify(data)};\n`;
writeFileSync(out, text);
console.log(`書いた: ${out}（${(text.length / 1024).toFixed(0)}KB）`);
