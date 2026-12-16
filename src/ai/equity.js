// 相手の推定レンジ（1326 通りの重み）に対する勝率をモンテカルロで求める
import { evaluate } from '../core/evaluator.js';
import { COMBOS } from '../core/handclass.js';

export function equityVsRanges(hero, board, ranges, iters = 500, rng = Math.random) {
  const cums = ranges.map(w => {
    const c = new Float64Array(1326);
    let s = 0;
    for (let i = 0; i < 1326; i++) { s += w[i]; c[i] = s; }
    if (s <= 0) { s = 0; for (let i = 0; i < 1326; i++) { s += 1; c[i] = s; } }   // 重みが全部消えたら一様に戻す
    return { c, total: s };
  });
  const used = new Uint8Array(52);
  const mine = new Array(7), theirs = new Array(7);
  const nb = board.length;
  const opp = new Array(ranges.length);
  let score = 0, n = 0;
  for (let it = 0; it < iters; it++) {
    used.fill(0);
    used[hero[0]] = used[hero[1]] = 1;
    for (let i = 0; i < nb; i++) used[board[i]] = 1;
    let ok = true;
    for (let o = 0; o < cums.length && ok; o++) {
      const { c, total } = cums[o];
      let found = false;
      for (let tries = 0; tries < 30 && !found; tries++) {
        const r = rng() * total;
        let lo = 0, hi = 1325;
        while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] > r) hi = m; else lo = m + 1; }
        const cb = COMBOS[lo];
        if (!used[cb[0]] && !used[cb[1]]) { used[cb[0]] = used[cb[1]] = 1; opp[o] = cb; found = true; }
      }
      ok = found;
    }
    if (!ok) continue;
    mine[0] = hero[0]; mine[1] = hero[1];
    for (let i = 0; i < 5; i++) {
      let c;
      if (i < nb) c = board[i];
      else { do { c = (rng() * 52) | 0; } while (used[c]); used[c] = 1; }
      mine[2 + i] = theirs[2 + i] = c;
    }
    const my = evaluate(mine);
    let best = -1, ties = 0;
    for (let o = 0; o < opp.length; o++) {
      theirs[0] = opp[o][0]; theirs[1] = opp[o][1];
      const s = evaluate(theirs);
      if (s > best) { best = s; ties = 1; } else if (s === best) ties++;
    }
    if (my > best) score += 1; else if (my === best) score += 1 / (ties + 1);
    n++;
  }
  return n ? score / n : 0.5;
}
