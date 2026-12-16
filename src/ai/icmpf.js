// 浅い多人数のプッシュ/フォールドを、賞金の取り分（ICM）で、席ごとに違うスタックのまま解く（仮想プレイ。2026-12-06、8 回目）。
// ゲーム: n 人（3〜6）、最初に入る人はオールインか降りる、後ろは受けるか降りる。誰かが受けたら残りは降りる（2 人目のコールは無い）。
// 相手どうしの札の重なりは見ない（src/solver/pushfold6.js と同じ縮め方）。SB 0.5bb・BB 1bb、アンティなし。
// 位置は打つ順: 0 = 最初に打つ人 … n-2 = SB、n-1 = BB。S = 位置ごとのスタック（bb、ブラインドを払う前）、pay = 賞金の配分。
// 3 人以上のゲームなので収束の保証は無い。tools/icm-pf.js で、1 人だけ最良応答に替えた得（遠さ）を測った（6 人トーナメントの局面で 1 席 0.1‰ 前後）。
import { icm } from './icm.js';
import { eqVsRange, W, EQ } from './tables.js';

const K = 169;
const rowW = new Float64Array(K);
for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) rowW[i] += W[i * K + j];
const totW = rowW.reduce((a, b) => a + b);
export const PRIOR = Float64Array.from(rowW, x => x / totW);
export const shareOf = w => w.reduce((s, x, i) => s + x * PRIOR[i], 0);

// 来るブラインド（2026-12-07。FGS = Future Game Simulation の一番軽い形）: このハンドの後のチップ v（このハンドの打つ順の並び。0 = 最初に打つ人 … n-1 = BB）に、
// この後 H ハンド分のブラインドの出入りを足した並びを返す。各ハンドで SB・BB が払い（足りなければ持っている分だけ）、そのポットを残っている人で等分する
// （誰が取るかは見ない、の近似。全員が同じ打ち方なら 1 周で出入りは 0 になる）。ボタンは tournament.js と同じく、飛んだ人を飛ばして次の席へ。
// ahead[h] = h ハンド後のブラインド（このハンドの BB を 1 とした大きさ。レベルが上がるなら 2 など。無ければ 1）。
// 降りる・勝つ・負けるのどの結果にも同じ形で掛ける。チップだけで測るとき（賞金が 1 人）は、出入りが結果によらず同じなので答えは変わらない（ICM の曲がりを通してだけ効く）
export function blindFlow(v, H, ahead = []) {
  const n = v.length, w = Array.from(v);
  if (!(H > 0) || n < 3) return w;
  const cw = [n - 2, n - 1]; for (let i = 0; i < n - 2; i++) cw.push(i);   // 時計回りの並び（このハンドの SB から）。最後がこのハンドのボタン
  let btn = n - 1;
  for (let h = 0; h < H; h++) {
    const live = cw.filter(p => w[p] > 0);
    if (live.length < 2) break;
    const next = i => { do i = (i + 1) % n; while (w[cw[i]] <= 0); return i; };
    btn = next(btn);
    const sbI = live.length === 2 ? btn : next(btn), bbI = next(sbI), b = ahead[h] ?? 1;
    const a = Math.min(b / 2, w[cw[sbI]]), c = Math.min(b, w[cw[bbI]]);
    w[cw[sbI]] -= a; w[cw[bbI]] -= c;
    for (const p of live) w[p] += (a + c) / live.length;
  }
  return w;
}

// fgs = { H, ahead }（省けば 1 ハンドだけを切り離して解く前の作り）
export function makeGame(S, pay, fgs = null) {
  const n = S.length, SB = n - 2, BB = n - 1, blind = p => (p === SB ? Math.min(0.5, S[p]) : p === BB ? Math.min(1, S[p]) : 0);
  const I = fgs && fgs.H > 0 ? v => icm(blindFlow(v, fgs.H, fgs.ahead), pay) : v => icm(v, pay);
  const walk = I(S.map((x, p) => x - blind(p) + (p === BB ? blind(SB) + blind(BB) : 0)));
  const allFold = [], win = [], lose = [];
  for (let p = 0; p < n - 1; p++) {
    const dead = q => S.reduce((a, _, r) => a + (r !== p && r !== q ? blind(r) : 0), 0);
    allFold[p] = I(S.map((x, r) => (r === p ? x + dead(-1) : x - blind(r))));
    win[p] = []; lose[p] = [];
    for (let q = p + 1; q < n; q++) {
      const E = Math.min(S[p], S[q]), d = dead(q);
      win[p][q] = I(S.map((x, r) => (r === p ? x + E + d : r === q ? x - E : x - blind(r))));
      lose[p][q] = I(S.map((x, r) => (r === q ? x + E + d : r === p ? x - E : x - blind(r))));
    }
  }
  return { n, S, walk, allFold, win, lose };
}
// 範囲 w に対する、分類ごとの「相手がその範囲にいる確率」と「勝率」を一度に出す（tables.js の rangeProb・eqVsRange と同じ値）
function probEq(w) {
  const pc = new Float64Array(K), eq = new Float64Array(K);
  for (let i = 0; i < K; i++) {
    let num = 0, den = 0; const o = i * K;
    for (let j = 0; j < K; j++) { const x = w[j] * W[o + j]; if (x) { den += x; num += x * EQ[o + j]; } }
    pc[i] = den / rowW[i]; eq[i] = den > 0 ? num / den : 0.5;
  }
  return { pc, eq };
}
// いまの戦略から、受ける範囲ごとの表（押す人から見た確率・勝率）と、押す範囲ごとの勝率（受ける人から見た）を作る
function prep(G, push, call) {
  const n = G.n, C = [], P = [];
  for (let p = 0; p < n - 1; p++) { C[p] = []; for (let q = p + 1; q < n; q++) C[p][q] = probEq(call[p][q]); P[p] = probEq(push[p]).eq; }
  return { C, P };
}
// 押した人 p が分類 i のとき、from より後ろの受ける人を見た結果（各席の ICM の期待値）
function pushOutcome(G, X, p, i, from = p + 1) {
  const n = G.n, v = new Float64Array(n); let none = 1;
  for (let q = from; q < n; q++) {
    const pc = X.C[p][q].pc[i];
    if (pc > 1e-12) { const e = X.C[p][q].eq[i], wq = G.win[p][q], lq = G.lose[p][q]; for (let r = 0; r < n; r++) v[r] += none * pc * (e * wq[r] + (1 - e) * lq[r]); }
    none *= 1 - pc;
  }
  const af = G.allFold[p]; for (let r = 0; r < n; r++) v[r] += none * af[r];
  return v;
}
// 位置 k より前が全員降りた後の期待値。F[n-1] = BB が取る。PO[k][i] = k が分類 i で押した後の結果
function contValues(G, X, push, PO) {
  const n = G.n, F = []; F[n - 1] = Float64Array.from(G.walk);
  for (let k = n - 2; k >= 0; k--) {
    const v = new Float64Array(n);
    for (let i = 0; i < K; i++) {
      const pp = push[k][i], po = PO[k][i];
      for (let r = 0; r < n; r++) v[r] += PRIOR[i] * ((1 - pp) * F[k + 1][r] + pp * po[r]);
    }
    F[k] = v;
  }
  return F;
}
const outcomes = (G, X) => Array.from({ length: G.n - 1 }, (_, k) => Array.from({ length: K }, (_, i) => pushOutcome(G, X, k, i)));
export const valueOf = (G, push, call) => { const X = prep(G, push, call); return contValues(G, X, push, outcomes(G, X))[0]; };
// 席 me の最良応答（ほかは固定）。X・PO・F は今の戦略から作ったもの（無ければ作る）
export function bestResponse(G, push, call, me, X = prep(G, push, call), PO = outcomes(G, X), F = contValues(G, X, push, PO)) {
  const n = G.n, bp = push.slice(), bc = call.map(row => row && row.slice());
  if (me < n - 1) {
    const b = new Float64Array(K), fold = F[me + 1][me];
    for (let i = 0; i < K; i++) b[i] = PO[me][i][me] > fold ? 1 : 0;
    bp[me] = b;
  }
  for (let p = 0; p < me; p++) {
    let z = 0; for (let i = 0; i < K; i++) z += push[p][i] * PRIOR[i];
    if (z <= 0) continue;
    let fold = 0; for (let i = 0; i < K; i++) { const wi = push[p][i] * PRIOR[i]; if (wi > 0) fold += wi / z * pushOutcome(G, X, p, i, me + 1)[me]; }
    const b = new Float64Array(K), e = X.P[p], lw = G.lose[p][me][me], ww = G.win[p][me][me];
    for (let j = 0; j < K; j++) b[j] = e[j] * lw + (1 - e[j]) * ww > fold ? 1 : 0;
    bc[p][me] = b;
  }
  return { push: bp, call: bc };
}
export function solveIcmPushFold(S, pay, iters = 200, fgs = null) {
  const G = makeGame(S, pay, fgs), n = G.n;
  const push = Array.from({ length: n - 1 }, () => new Float64Array(K).fill(0.3));
  const call = Array.from({ length: n - 1 }, (_, p) => Array.from({ length: n }, (_, q) => (q > p ? new Float64Array(K).fill(0.2) : null)));
  for (let t = 1; t <= iters; t++) {
    const X = prep(G, push, call), PO = outcomes(G, X), F = contValues(G, X, push, PO);
    const brs = Array.from({ length: n }, (_, me) => bestResponse(G, push, call, me, X, PO, F)), a = 1 / t;   // 1 回目で最初の仮の値（押す 0.3・受ける 0.2）を全部置き換える
    for (let me = 0; me < n; me++) {
      if (me < n - 1) for (let i = 0; i < K; i++) push[me][i] += a * (brs[me].push[me][i] - push[me][i]);
      for (let p = 0; p < me; p++) for (let i = 0; i < K; i++) call[p][me][i] += a * (brs[me].call[p][me][i] - call[p][me][i]);
    }
  }
  return { G, push, call };
}
// 1 人だけ最良応答に替えた得（席ごと、賞金全体 = 1）
export function exploitOf(G, push, call) {
  const X = prep(G, push, call), PO = outcomes(G, X), base = contValues(G, X, push, PO)[0];
  return Array.from({ length: G.n }, (_, me) => { const b = bestResponse(G, push, call, me, X, PO); return valueOf(G, b.push, b.call)[me] - base[me]; });
}
// 対局中に使う版: スタックを 0.5bb に丸めた並びと配分ごとに覚えておく（同じ局面を何度も解かない）
const cache = new Map();
// 反復の回数: 40 回で 1 席の遠さ 3 人 0.20‰・4 人 0.30‰・6 人 0.31‰（120 回なら 0.07〜0.11‰。前の作りは 1.3〜2.9‰）、1 回の解く時間は 3 人 25ms 前後・6 人 100ms 前後（8 回目、計測を 5 本回している最中）
export const ICMPF_ITERS = 40;
const fgsKey = f => (f && f.H > 0 ? `|f${f.H}:${(f.ahead || []).slice(0, f.H).join(',')}` : '');
const keyOf = (S, pay, iters, fgs) => { const R = S.map(x => Math.max(0.5, Math.round(x * 2) / 2)); return { R, key: `${R.join(',')}|${pay.join(',')}|${iters}${fgsKey(fgs)}` }; };
// 別のスレッド（画面の Worker）で解いた答えを、この覚えに入れる（2026-12-06、8 回目の画面の確認で足した。web/app.js の warmIcmPf）。
// 画面は CPU とヒントのプリフロップを本体のスレッドで打つので、ハンドの始めに Worker で解いておき、本体では解かずに済ませる
export function primeIcmPf(S, pay, r, iters = ICMPF_ITERS, fgs = null) {
  const { key } = keyOf(S, pay, iters, fgs);
  if (!r || cache.has(key)) return;
  if (cache.size >= 300) cache.delete(cache.keys().next().value);
  cache.set(key, r);
}
export const hasIcmPf = (S, pay, iters = ICMPF_ITERS, fgs = null) => cache.has(keyOf(S, pay, iters, fgs).key);
export function icmPushFold(S, pay, iters = ICMPF_ITERS, fgs = null) {
  const { R, key } = keyOf(S, pay, iters, fgs);
  let r = cache.get(key);
  if (!r) {
    r = solveIcmPushFold(R, pay, iters, fgs);
    r = { push: r.push, call: r.call, S: R };
    if (cache.size >= 300) cache.delete(cache.keys().next().value);
    cache.set(key, r);
  }
  return r;
}
