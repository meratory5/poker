// 1 対 1 のプッシュ/フォールド（SB はオールインか降りる、BB は受けるか降りる）を CFR+ で解く。
// E = 169×169 の勝率表、W = 同時に持てる組み合わせ数、S = 有効スタック（bb）。SB 0.5bb・BB 1bb、アンティなし。
export function solvePushFold(E, W, S, iters = 3000) {
  const N = 169;
  const rp = new Float64Array(N), rf = new Float64Array(N), rc = new Float64Array(N), rg = new Float64Array(N);
  const push = new Float64Array(N).fill(0.5), call = new Float64Array(N).fill(0.5);
  const sumP = new Float64Array(N), sumC = new Float64Array(N);
  const rowW = new Float64Array(N);
  let totalW = 0;
  for (let i = 0; i < N; i++) { for (let j = 0; j < N; j++) rowW[i] += W[i * N + j]; totalW += rowW[i]; }

  const evPush = (i, callS) => {
    let ev = 0;
    for (let j = 0; j < N; j++) ev += W[i * N + j] * (callS[j] * (2 * E[i * N + j] - 1) * S + (1 - callS[j]));
    return ev / rowW[i];
  };
  // BB の j について [受けたときの値, 降りたときの値]（SB が押してきた場合だけの合計。重みは正規化しない）
  const evCall = (j, pushS) => {
    let c = 0, f = 0;
    for (let i = 0; i < N; i++) {
      const w = W[i * N + j] * pushS[i];
      c += w * (1 - 2 * E[i * N + j]) * S; f -= w;
    }
    return [c, f];
  };

  for (let t = 1; t <= iters; t++) {
    for (let i = 0; i < N; i++) {
      const ep = evPush(i, call), ef = -0.5, ev = push[i] * ep + (1 - push[i]) * ef;
      rp[i] = Math.max(0, rp[i] + ep - ev); rf[i] = Math.max(0, rf[i] + ef - ev);
    }
    for (let i = 0; i < N; i++) push[i] = rp[i] + rf[i] > 0 ? rp[i] / (rp[i] + rf[i]) : 0.5;
    for (let j = 0; j < N; j++) {
      const [ec, ef] = evCall(j, push), ev = call[j] * ec + (1 - call[j]) * ef;
      rc[j] = Math.max(0, rc[j] + ec - ev); rg[j] = Math.max(0, rg[j] + ef - ev);
    }
    for (let j = 0; j < N; j++) call[j] = rc[j] + rg[j] > 0 ? rc[j] / (rc[j] + rg[j]) : 0.5;
    for (let i = 0; i < N; i++) { sumP[i] += t * push[i]; sumC[i] += t * call[i]; }
  }
  const z = iters * (iters + 1) / 2;
  const avgP = Array.from(sumP, v => v / z), avgC = Array.from(sumC, v => v / z);

  // 相手の平均戦略に対する最善の応手の値を足すと、均衡からの遠さ（bb/ハンド）になる。0 なら厳密な均衡
  let brSB = 0, value = 0;
  for (let i = 0; i < N; i++) {
    const ep = evPush(i, avgC);
    brSB += rowW[i] / totalW * Math.max(ep, -0.5);
    value += rowW[i] / totalW * (avgP[i] * ep + (1 - avgP[i]) * -0.5);
  }
  let brBB = 0;
  for (let i = 0; i < N; i++) brBB += rowW[i] / totalW * (1 - avgP[i]) * 0.5;
  for (let j = 0; j < N; j++) { const [c, f] = evCall(j, avgP); brBB += Math.max(c, f) / totalW; }
  const freq = s => s.reduce((a, v, i) => a + v * rowW[i], 0) / totalW;
  return { push: avgP, call: avgC, value, exploitability: brSB + brBB, pushFreq: freq(avgP), callFreq: freq(avgC) };
}
