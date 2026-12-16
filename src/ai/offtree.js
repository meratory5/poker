// 1 対 1・浅いとき（表 12〜25bb）に、表に無い額のレイズを受けた側の答えを、小さな部分ゲームを解いて出す（2026-12-06、5 回目）。
// それまでは表に無い額（表の額の 0.55〜1.8 倍の外）を受けると経験則に戻り、相手のレンジを強く読みすぎて降りすぎていた:
// 15bb で SB が 2bb で入った後に BB が 5bb に上げると、経験則の SB は 56% 降りる（その額を足して解いた均衡では 12%）。
// BB がその額を使うと 100 ハンドあたり 11bb 取れた（リンプへの 2bb のレイズは 5〜14bb）。docs/仕様書.md 7 章「5 回目」。
//
// 部分ゲーム: 受ける側 P が [降りる, 受ける, オールイン]、オールインされた相手 Q が [降りる, 受ける]。
// 受けた後（オールインでないとき）は、表を作ったソルバー（src/solver/preflop.js）と同じ「勝率 × 実際に取れる割合」で分ける近似。
// 相手 Q のレンジは「表でその場面にレイズ（どの額でも）を選ぶ手」。
// 2026-12-06（6 回目）: Q はその手ごとに「この額で上げる」か「表の額で上げる（その後は表どおり）」かを選べる形にした（altValue。
// 解き直しで相手の別の選択肢の値を残す gadget の考え方）。前の形はレンジを固定していたので、SB が 2.5〜4bb で入ると BB が
// 降りすぎ・オールインしすぎ（25bb で降りる 45% / 受ける 25% / オールイン 30%。均衡は 40 / 38 / 22）になり、SB がその額を使うと
// 100 ハンドあたり 6〜7bb 取れた。この形で 12〜25bb の 9 通りの額のどれも 0.33bb 以下（縮めたゲームの中では）。
// ただし実際に打たせた鏡合わせ（regret.js _h、15・25bb）では合計が悪くなり（25bb 28.9 / 27.3 → 32.1 / 28.5）、25bb で SB が 2.5bb で入る筋は
// BB が受けを増やした分だけ SB の得が増えた（フロップ以降を勝率で近似する所が、実際の打ち合いより BB に甘いと思われる。推測）。
// そのため既定にはせず、adj.offGadget = 1 のときだけ使う（測定用）。docs/仕様書.md 7 章「6 回目」。
// 2026-12-06（7 回目）: 実戦で測ると、BB がオープンを受けた後に取る割合は縮めたゲームより 0.04〜0.14 低かった（上の推測どおり）。
// ただ、表に額を足して解き直した表（tools/gen-preflop.js の SHALLOW_EXTRA）も係数を替えた表も、実戦の鏡合わせでは SB の 2.5bb のオープンに
// この既定（相手のレンジ固定）より弱かったので、既定はこのまま。docs/仕様書.md 7 章「7 回目」
import { EQ, W, PCT, preflopNode } from './tables.js';
import { isSuited, isPair, classRanks } from '../core/handclass.js';

const N = 169;
// 取れる割合（src/solver/preflop.js の rIP / rOOP と同じ式・同じ既定値 rLo 0.5・pos 0.1・play 0.08）。
// 測定用（2026-12-06、7 回目）: adj.offReal = { rLo, pos, play } で係数を替えられる（実戦で測った「受けた後に取れる割合」と比べるため）
const realTabs = new Map();
function realTab(prm) {
  const rLo = prm?.rLo ?? 0.5, pos = prm?.pos ?? 0.1, play = prm?.play ?? 0.08, key = `${rLo}|${pos}|${play}`;
  let t = realTabs.get(key);
  if (!t) {
    const rIP = new Float64Array(N), rOOP = new Float64Array(N);
    for (let c = 0; c < N; c++) {
      let pl;
      if (isPair(c)) pl = 0.3;
      else { const [hi, lo] = classRanks(c), gap = hi - lo - 1; pl = (isSuited(c) ? 1 : -0.4) + (gap === 0 ? 0.5 : gap === 1 ? 0.3 : gap === 2 ? 0.1 : -0.2); }
      const base = (rLo + (1.05 - rLo) * (1 - PCT[c])) * (1 + play * pl);
      rIP[c] = base * (1 + pos); rOOP[c] = base * (1 - pos);
    }
    t = { rIP, rOOP, key }; realTabs.set(key, t);
  }
  return t;
}
let rIP, rOOP;
({ rIP, rOOP } = realTab(null));
// realEq = P（受ける側、分類 i）から見た「受けて勝負」の実効勝率（pot = 1 人あたりの賭け額。S まで入ればそのままの勝率）
const realEq = (p, i, j, pot, S) => { const e = EQ[i * N + j], f = Math.max(0, 1 - pot / S); if (!(f > 0)) return e; const ri = 1 + f * ((p === 0 ? rIP[i] : rOOP[i]) - 1), rj = 1 + f * ((p === 0 ? rOOP[j] : rIP[j]) - 1); return e * ri / (e * ri + (1 - e) * rj); };

// Q の「表の額で上げる」筋の値（Q の分類ごと、P のレンジ wP の重み込み、P の賭け額を失う所を 0 とする値）。qNode = 表で Q が打った場面、path = そこまでの筋。
// 表のレイズ（無ければオールイン）を選んだ後は、P は表の答え（上げ返しはオールインと見なす）、P のオールインには Q も表の答え
export function altValue(p, bets, S, wP, qNode, path) {
  if (!qNode) return null;
  const me = bets[p];
  let ti = qNode.acts.findIndex(a => a[0] === 'r'); if (ti < 0) ti = qNode.acts.findIndex(a => a[0] === 'a');
  if (ti < 0) return null;
  const t = qNode.acts[ti][0], a = t === 'a' ? S : Math.min(S, qNode.acts[ti][1]);
  const pNode = preflopNode(S, path + t); if (!pNode) return null;
  const pf = pNode.acts.findIndex(x => x[0] === 'f'), pc = pNode.acts.findIndex(x => x[0] === 'c');
  const qN = preflopNode(S, path + t + 'a');
  const qc = qN ? qN.acts.findIndex(x => x[0] === 'c') : -1;
  const v = new Float64Array(N);
  for (let j = 0; j < N; j++) {
    const qcall = qN && qc >= 0 ? qN.prob(j)[qc] : 1;
    let s = 0;
    for (let i = 0; i < N; i++) {
      const w = W[i * N + j] * wP[i]; if (!w) continue;
      const pr = pNode.prob(i); let tot = 0; for (const x of pr) tot += x; if (!(tot > 0)) continue;
      const fo = pf >= 0 ? pr[pf] / tot : 0, ca = pc >= 0 ? pr[pc] / tot : 0, sh = Math.max(0, 1 - fo - ca);
      const eAll = EQ[i * N + j];
      let val = fo * me;
      if (a >= S * 0.999) val += ca * (1 - 2 * eAll) * S + sh * (1 - 2 * eAll) * S;   // Q がオールインした筋
      else val += ca * (1 - 2 * realEq(p, i, j, a, S)) * a + sh * (qcall * (1 - 2 * eAll) * S - (1 - qcall) * a);
      s += w * val;
    }
    v[j] = s;
  }
  return v;
}

// p = 受ける側（0 SB、1 BB）、bets = [SB の額, BB の額]（bb。受ける側の額 < 相手の額）、S = 有効スタック（bb）、
// wP / wQ = 受ける側 / 相手のレンジ（分類ごとの重み）、alt = 相手が表の額を選んだときの値（altValue。null なら相手はいつもこの額）。
// 返り値: 分類ごとの [降りる, 受ける, オールイン]（Float64Array 169×3）
export function solveFacing(p, bets, S, wP, wQ, iters = 200, alt = null) {
  const me = bets[p], opp = bets[1 - p];
  const canShove = opp < S * 0.999;
  const M = new Float64Array(N * N), C = new Float64Array(N * N);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    if (!(W[i * N + j] * wQ[j])) continue;
    M[i * N + j] = (2 * EQ[i * N + j] - 1) * S;
    C[i * N + j] = (2 * realEq(p, i, j, opp, S) - 1) * opp;
  }
  const k = canShove ? 3 : 2;
  const rP = new Float64Array(N * k), sP = new Float64Array(N * k), cur = new Float64Array(N * k).fill(1 / k);
  const rQ = new Float64Array(N * 2), call = new Float64Array(N).fill(0.5), vs = new Float64Array(3);
  const rU = new Float64Array(N * 2), u = new Float64Array(N).fill(alt ? 0.5 : 1);
  for (let t = 1; t <= iters; t++) {
    for (let i = 0; i < N; i++) {
      let zf = 0, zc = 0, za = 0;
      for (let j = 0; j < N; j++) {
        const w = W[i * N + j] * wQ[j] * u[j]; if (!w) continue;
        zf += w; zc += w * C[i * N + j];
        if (canShove) za += w * (call[j] * M[i * N + j] + (1 - call[j]) * opp);
      }
      vs[0] = -me * zf; vs[1] = zc; vs[2] = za;
      let ev = 0; for (let a = 0; a < k; a++) ev += cur[i * k + a] * vs[a];
      let z = 0;
      for (let a = 0; a < k; a++) { const x = i * k + a; rP[x] = Math.max(0, rP[x] + vs[a] - ev); z += rP[x]; sP[x] += t * cur[x]; }
      for (let a = 0; a < k; a++) cur[i * k + a] = z > 0 ? rP[i * k + a] / z : 1 / k;
    }
    for (let j = 0; j < N; j++) {
      if (!wQ[j]) continue;
      let vc = 0, vf = 0, vx = 0;
      for (let i = 0; i < N; i++) {
        const w = W[i * N + j] * wP[i]; if (!w) continue;
        const f = cur[i * k], c = cur[i * k + 1], s = canShove ? cur[i * k + 2] : 0;
        vx += w * (f * me - c * C[i * N + j] + s * (call[j] * -M[i * N + j] + (1 - call[j]) * -opp));
        if (s) { vc -= w * s * M[i * N + j]; vf -= w * s * opp; }
      }
      if (canShove) {
        const ev = call[j] * vc + (1 - call[j]) * vf;
        rQ[j * 2] = Math.max(0, rQ[j * 2] + vc - ev); rQ[j * 2 + 1] = Math.max(0, rQ[j * 2 + 1] + vf - ev);
        const z = rQ[j * 2] + rQ[j * 2 + 1]; call[j] = z > 0 ? rQ[j * 2] / z : 0.5;
      }
      if (alt) {
        const ev = u[j] * vx + (1 - u[j]) * alt[j];
        rU[j * 2] = Math.max(0, rU[j * 2] + vx - ev); rU[j * 2 + 1] = Math.max(0, rU[j * 2 + 1] + alt[j] - ev);
        const z = rU[j * 2] + rU[j * 2 + 1]; u[j] = z > 0 ? Math.max(0.02, rU[j * 2] / z) : 0.5;   // 0 にしない（その手が全く来ない読みにすると、P の答えが決まらなくなる）
      }
    }
  }
  const out = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) {
    let z = 0; for (let a = 0; a < k; a++) z += sP[i * k + a];
    for (let a = 0; a < k; a++) out[i * 3 + a] = z > 0 ? sP[i * k + a] / z : 1 / k;
  }
  return out;
}

// 同じ局面（表の深さ・筋・額・スタック）は同じ答えなので覚えておく（1 回 50〜250 ミリ秒。6 回目の形（gadget）は decide 1 回で 130〜190 ミリ秒、2 回目から 1〜4 ミリ秒）
const cache = new Map();
export function facingNode({ key, p, bets, S, wP, wQ, depth, path, qNode }, gadget = false, real = null) {
  const tab = realTab(real);
  const ck = key + (gadget ? '|g' : '') + (real ? '|' + tab.key : '');
  let r = cache.get(ck);
  if (!r) {
    ({ rIP, rOOP } = tab);
    const alt = gadget && qNode ? altValue(p, bets, S, wP, qNode, path) : null;
    const s = solveFacing(p, bets, S, wP, wQ, 200, alt);
    const freq = [0, 0, 0]; let z = 0;
    for (let c = 0; c < N; c++) { let n = 0; for (let j = 0; j < N; j++) n += W[c * N + j]; const w = n * wP[c]; z += w; for (let a = 0; a < 3; a++) freq[a] += w * s[c * 3 + a]; }
    const canShove = bets[1 - p] < S * 0.999;
    r = { depth, player: p, offTree: true, acts: canShove ? [['f'], ['c'], ['a', S]] : [['f'], ['c']], freq: freq.slice(0, canShove ? 3 : 2).map(x => (z > 0 ? x / z : 0)),
      prob: cls => (canShove ? [s[cls * 3], s[cls * 3 + 1], s[cls * 3 + 2]] : [s[cls * 3], s[cls * 3 + 1]]) };
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    cache.set(ck, r);
  }
  return r;
}
