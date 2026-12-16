// 浅い多人数のプッシュ/フォールドを、賞金の圧（ICM）込みで各席の最良応答を反復して近似し（仮想プレイ）、基準戦略と比べる（2026-12-06、8 回目）。
// ゲーム: 3〜6 人、最初に入る人はオールインか降りる、後ろは受けるか降りる。誰かが受けたら残りは降りる（2 人目のコールは無い）。
// 相手どうしの札の重なりは見ない（src/solver/pushfold6.js と同じ縮め方）。スタックは席ごとに違ってよく、値は賞金の取り分（ICM、6 人トーナメントの配分）。
// 局面（スタックの並び）は、6 人トーナメントで実際に出た並び（stackdist の JSON。{ 人数: [[ボタンから数えたスタック bb, …], …] }）から、
// 2 番目に大きいスタックが MAXBB（既定 10）以下のもの（全員の実効スタックが MAXBB 以下 = 基準戦略がプッシュ/フォールドで打つ深さ）を引く。
// 出すもの（どれも 1 ハンドあたり、賞金全体を 1000 とした値 = ‰。1 席の平均）:
//   基準戦略の卓で 1 席だけ最良応答に替えた得（基準戦略の「取られる量」）、仮想プレイの答えの同じ量（均衡からの遠さ）、
//   ほかの席が仮想プレイの答えのとき、自分だけ基準戦略で打つ損。位置ごとの入る率・受ける率（基準戦略と仮想プレイ）。
// 使い方: node tools/icm-pf.js <局面の JSON> <人数> [局面の数 既定 60] [種] [反復 既定 300]
// 環境変数 ADJ='{"icmPf":0}' で、基準戦略に足すずらし（icmPf 0 = 8 回目より前の作り）。MAXBB で深さの上限。PAY='[0.65,0.35]' で賞金の配分（既定 6 人卓）
// 解く部分は src/ai/icmpf.js（基準戦略が対局中に使うものと同じ）
import { readFileSync } from 'fs';
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction, seatsAfter } from '../src/core/game.js';
import { decide } from '../src/ai/baseline.js';
import { icm, PAYOUTS } from '../src/ai/icm.js';
import { solveIcmPushFold, exploitOf, valueOf, makeGame as mk0, shareOf } from '../src/ai/icmpf.js';
import { CLASS_COMBOS, COMBOS } from '../src/core/handclass.js';

const [file, nArg, cArg, sArg, iArg] = process.argv.slice(2);
const n = Number(nArg), NC = Number(cArg || 60), rng = makeRng(Number(sArg || 1)), ITERS = Number(iArg || 300);
const MAXBB = Number(process.env.MAXBB || 10), ADJ = JSON.parse(process.env.ADJ || '{}'), PAY = process.env.PAY ? JSON.parse(process.env.PAY) : PAYOUTS[6];
const K = 169, share = shareOf, makeGame = S => mk0(S, PAY);
const solve = G => solveIcmPushFold(G.S, PAY, ITERS);
const exploit = exploitOf, value = valueOf;

// 基準戦略の頻度を、実際の局面を作って decide から取る（6 席の卓のうち n 席が残っている形。順位の重みは 6 人卓の配分）
const rep = Array.from({ length: K }, (_, c) => COMBOS[CLASS_COMBOS[c][0]]);
let nonAllIn = 0, asked = 0;
function baselineOf(vBtn) {
  const stacks = Array(6).fill(0); for (let i = 0; i < n; i++) stacks[i] = Math.max(1, Math.round(vBtn[i] * 20));
  const mk = () => createHand({ stacks, button: 0, sb: 10, bb: 20, rng: makeRng(1) });
  const h0 = mk(), order = seatsAfter(h0, h0.bbSeat);
  const freq = (st, seat, kind) => {
    const out = new Float64Array(K), me = st.players[seat];
    for (let c = 0; c < K; c++) {
      me.hole = rep[c].slice();
      const r = decide(st, seat, { adj: ADJ, rng: makeRng(7) });
      let x = 0;
      for (const a of r.actions) if (a.type === 'raise' || (kind === 'call' && a.type === 'call')) { x += a.prob; asked++; if (a.type === 'raise' && a.to < me.bet + me.stack) nonAllIn += a.prob; }
      out[c] = x;
    }
    return out;
  };
  const push = [], call = Array.from({ length: n - 1 }, () => Array(n).fill(null));
  for (let p = 0; p < n - 1; p++) {
    const st = mk(); for (let k = 0; k < p; k++) applyAction(st, { type: 'fold' });
    push[p] = freq(st, order[p], 'push');
    for (let q = p + 1; q < n; q++) {
      const s2 = mk(); for (let k = 0; k < p; k++) applyAction(s2, { type: 'fold' });
      const pl = s2.players[order[p]]; applyAction(s2, { type: 'raise', to: pl.bet + pl.stack });
      for (let k = p + 1; k < q; k++) applyAction(s2, { type: 'fold' });
      call[p][q] = s2.done ? new Float64Array(K) : freq(s2, order[q], 'call');
    }
  }
  return { push, call, S: order.map(s => stacks[s] / 20) };
}

const all = JSON.parse(readFileSync(file, 'utf8'))[n].filter(v => { const s = v.slice().sort((a, b) => b - a); return s[1] <= MAXBB && Math.min(...v) >= 1; });
console.log(`${n} 人・2 番目のスタック ${MAXBB}bb 以下の局面 ${all.length} 件から ${NC} 件、反復 ${ITERS}、賞金 ${JSON.stringify(PAY)}${process.env.ADJ ? `、基準戦略に ${process.env.ADJ}` : ''}`);
const acc = { exB: 0, exE: 0, lossB: 0, pushB: new Float64Array(n), pushE: new Float64Array(n), callB: new Float64Array(n), callE: new Float64Array(n), bbU: 0 };
for (let t = 0; t < NC; t++) {
  const v = all[Math.floor(rng() * all.length)];
  const B = baselineOf(v), G = makeGame(B.S), E = solve(G);
  const exB = exploit(G, B.push, B.call), exE = exploit(G, E.push, E.call);
  const vE = value(G, E.push, E.call);
  // 自分だけ基準戦略、ほかは仮想プレイの答え
  let loss = 0;
  for (let me = 0; me < n; me++) {
    const push = E.push.map((w, p) => (p === me ? B.push[me] : w)), call = E.call.map((row, p) => row && row.map((w, q) => (q === me ? B.call[p][me] : w)));
    loss += vE[me] - value(G, push, call)[me];
  }
  // 1bb の値打ち（席の平均、賞金 ‰）: 換算用
  let u = 0; for (let me = 0; me < n; me++) { const up = B.S.slice(), dn = B.S.slice(); up[me] += 1; dn[me] = Math.max(0.01, dn[me] - 1); u += (icm(up, PAY)[me] - icm(dn, PAY)[me]) / 2; }
  acc.bbU += u / n * 1000;
  const mB = exB.reduce((a, b) => a + b) / n * 1000, mE = exE.reduce((a, b) => a + b) / n * 1000;
  acc.exB += mB; acc.exE += mE; acc.lossB += loss / n * 1000;
  for (let p = 0; p < n - 1; p++) { acc.pushB[p] += share(B.push[p]); acc.pushE[p] += share(E.push[p]); acc.callB[p] += share(B.call[p][n - 1]); acc.callE[p] += share(E.call[p][n - 1]); }
  if (process.env.VERBOSE) console.log(`  [${B.S.map(x => x.toFixed(1)).join(', ')}] 基準の取られる量 ${mB.toFixed(2)}‰  仮想プレイ ${mE.toFixed(2)}‰  入る率 基準 ${B.push.map(w => (share(w) * 100).toFixed(0)).join('/')} 解 ${E.push.map(w => (share(w) * 100).toFixed(0)).join('/')}`);
}
const f = x => (x / NC).toFixed(2), pcs = a => Array.from(a.slice(0, n - 1), x => (x / NC * 100).toFixed(0) + '%').join(' / ');
console.log(`1 席・1 ハンドあたり（賞金全体 = 1000）: 基準戦略の卓で 1 人だけ最良応答に替えた得 ${f(acc.exB)}‰、仮想プレイの答えの同じ量 ${f(acc.exE)}‰、ほかが仮想プレイのとき自分だけ基準戦略で打つ損 ${f(acc.lossB)}‰（1bb の値打ち 平均 ${f(acc.bbU)}‰）`);
console.log(`最初に入る率（位置 0 … SB）: 基準 ${pcs(acc.pushB)}   仮想プレイ ${pcs(acc.pushE)}`);
console.log(`BB が受ける率（押した位置ごと）: 基準 ${pcs(acc.callB)}   仮想プレイ ${pcs(acc.callE)}`);
console.log(`基準戦略のオールインでないレイズ（押す・受けるの中の割合の和）: ${nonAllIn.toFixed(2)}（判断 ${asked}）`);
