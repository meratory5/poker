// 3〜6 人のプッシュ/フォールド（最初に入る人はオールインか降りる、後ろは受けるか降りる）の均衡を、仮想プレイ（fictitious play）で近似する。
// 全員同じスタック S（bb）、SB 0.5bb・BB 1bb、アンティなし、チップの損得だけ（順位の重みは入れない）。
// 位置は打つ順: 0 = 最初に打つ人（6 人なら UTG）… n-3 = BTN、n-2 = SB、n-1 = BB。
// 縮めている点: (1) 誰かが受けたら、その後ろは全員降りる（2 人目のコールは無い） (2) 相手どうしの札の重なりは見ない（自分の札との重なりだけ見る）。
// 3 人以上のゲームなので、仮想プレイが均衡に収束する保証は無い。gain = 「いまの平均戦略に対して、1 人だけ打ち方を替えて得られる量」を返すので、それで遠さを見る。
import { eqVsRange, rangeProb } from '../ai/tables.js';

const N = 169;
export function solvePushFold6(n, S, iters = 400) {
  const own = p => (p === n - 2 ? 0.5 : p === n - 1 ? 1 : 0);
  const dead = (p, q) => 1.5 - own(p) - own(q);
  const push = Array.from({ length: n - 1 }, () => new Float64Array(N).fill(0.3));
  const call = Array.from({ length: n - 1 }, (_, p) => Array.from({ length: n }, (_, q) => (q > p ? new Float64Array(N).fill(0.1) : null)));
  // いまの戦略に対する最善の手（0/1）と、その得
  const best = () => {
    const bp = [], bc = [], gain = [];
    for (let p = 0; p < n - 1; p++) {
      const b = new Float64Array(N); let g = 0;
      for (let i = 0; i < N; i++) {
        let none = 1, ev = 0;
        for (let q = p + 1; q < n; q++) {
          const pc = rangeProb(i, call[p][q]);
          if (pc > 1e-9) { const e = eqVsRange(i, call[p][q]); ev += none * pc * (e * (S + dead(p, q)) - (1 - e) * S); }
          none *= 1 - pc;
        }
        ev += none * (1.5 - own(p));
        const d = ev + own(p);                       // 降りる（−own）との差
        b[i] = d > 0 ? 1 : 0;
        g += Math.max(d, 0) - push[p][i] * d;
      }
      bp.push(b); gain.push(g / N);
    }
    for (let p = 0; p < n - 1; p++) {
      bc.push([]);
      for (let q = p + 1; q < n; q++) {
        const b = new Float64Array(N);
        for (let j = 0; j < N; j++) { const e = eqVsRange(j, push[p]); b[j] = e * (S + dead(p, q)) - (1 - e) * S + own(q) > 0 ? 1 : 0; }
        bc[p][q] = b;
      }
    }
    return { bp, bc, gain };
  };
  let last = null;
  for (let t = 1; t <= iters; t++) {
    last = best();
    const a = 1 / (t + 1);
    for (let p = 0; p < n - 1; p++) {
      for (let i = 0; i < N; i++) push[p][i] += a * (last.bp[p][i] - push[p][i]);
      for (let q = p + 1; q < n; q++) for (let i = 0; i < N; i++) call[p][q][i] += a * (last.bc[p][q][i] - call[p][q][i]);
    }
  }
  return { push, call, gain: best().gain };   // gain[p] = 位置 p が最初に入る判断を替えて得られる量（bb、手の種類の単純平均）
}
