// スポット練習: ターン（1 対 1、2026-12-16）。その場でターンからリバーの終わりまでを解いた均衡（src/solver/turn.js、DCFR）で答え合わせする。
// 前提（画面にも出す）:
//   - プリフロップは SB が 2bb にオープンし BB がコール（範囲はリバーの練習と同じ src/data/preflop-hu.js の頻度）。フロップは両者チェック。
//   - ポット 4bb、BB が先に打つ。ターンの賭けは 1/3 ポット・3/4 ポット、レイズは 3/4 ポット。リバーの賭けは 2/3 ポット、レイズは 3/4 ポット 1 回。
//   - 速さのため、両者の手を 1 人 120 通りに間引いて解く（強さの順に並べて重みを等分に代表させる。turn.js の maxHands）。これは近似。
//   - BB の最初の判断はそのまま解く。SB の判断（チェックされた後・ベットを受ける）は、まず BB の最初を解いて
//     BB のチェックの範囲・ベットの範囲を取り、その範囲でもう一度解く（部分ゲームを解き直す。これも近似）。
// 値は「この判断の時点から見た損得（bb）」。降りると ±0、ポットは取ったときに足す。相手が均衡どおりに打つとしたときの期待値。
import { solveTurn } from '../solver/turn.js';
import { riverRanges, RIVER_STACKS, actLabel } from './drill-river.js';
import { COMBOS, COMBO_CLASS, className } from '../core/handclass.js';
import { shuffledDeck } from '../core/cards.js';

export const TURN_STACKS = RIVER_STACKS;
export const TURN_POT = 4;
export const TURN_ITERS = 100;          // 1 回 2〜4 秒。根の値の差（平均戦略の混ぜ方 − 一番良いアクション）は手の 95% で 0.02bb 以下
export const TURN_HANDS = 120;
export const CLOSE_TURN = 0.1;
export const MIX_TURN = 0.1;
export const MIN_SHARE = 0.05;          // BB がその筋を範囲の 5% 以上選ぶときだけ、SB の局面として出す
export const TURN_PATHS = ['first', 'check', 'bet'];
const UNIT = 10;
const TREE = { betFracs: [0.33, 0.75], raiseFracs: [0.75], maxRaises: 2, riverBetFracs: [0.66], riverRaiseFracs: [0.75], riverMaxRaises: 1 };

// BB がその筋をほとんど選ばないボード（例: どの手もベットしない）では作れないので、別のボードで 6 回まで試す
export function makeTurnSpot(rng = Math.random, opts = {}) {
  for (let k = 0; k < 6; k++) { const s = turnSpotOnce(rng, opts); if (s) return s; }
  return null;
}
function turnSpotOnce(rng, opts) {
  let stacks = (opts.stacks || []).filter(s => TURN_STACKS.includes(s));
  if (!stacks.length) stacks = TURN_STACKS;
  const S = stacks[Math.floor(rng() * stacks.length) % stacks.length];
  const rem = (S - 2) * UNIT, pot = TURN_POT * UNIT, iters = opts.iters || TURN_ITERS, hands = opts.hands || TURN_HANDS;
  const [rB, rS] = riverRanges(S);
  const board = shuffledDeck(rng).slice(0, 4);
  const paths = opts.paths && opts.paths.length ? opts.paths.filter(p => TURN_PATHS.includes(p)) : TURN_PATHS;
  const path = (paths.length ? paths : TURN_PATHS)[Math.floor(rng() * (paths.length || 3)) % (paths.length || 3)];
  const first = solveTurn({ ...TREE, board, ranges: [rB, rS], pot, stacks: [rem, rem], oop: 0, iters, maxHands: hands });
  let sol = first, hist = [], actor = 'BB', toCall = 0;
  if (path !== 'first') {
    const rv = first.rootValues();
    // BB が選ぶ筋（チェック、またはベットのどれか）。範囲の 5% 未満しか選ばない筋は出さない
    const cand = first.actions.map((a, k) => ({ a, k, f: first.rangeFreq[k] }))
      .filter(x => (path === 'check' ? x.a.kind === 'check' : x.a.kind === 'bet') && x.f >= MIN_SHARE);
    if (!cand.length) return null;
    let tot = cand.reduce((s, x) => s + x.f, 0), x = rng() * tot, pick = cand[cand.length - 1];
    for (const c of cand) { x -= c.f; if (x <= 0) { pick = c; break; } }
    const rBB = new Float64Array(1326);
    rv.idx.forEach((ci, i) => { rBB[ci] = rv.weight[i] * rv.freq[i][pick.k]; });
    const bet = pick.a.kind === 'bet' ? pick.a.add : 0;
    toCall = bet; actor = 'SB';
    hist = [{ who: 'BB', kind: pick.a.kind, add: bet / UNIT, allIn: pick.a.allIn }];
    sol = solveTurn({ ...TREE, board, ranges: [rS, rBB], pot: pot + bet, toCall: bet, stacks: [rem, rem - bet], checked: !bet, raises: bet ? 1 : 0, oop: 1, iters, maxHands: hands });
  }
  const rv = sol.rootValues();
  const n = rv.idx.length;
  const edge = opts.edge == null ? 0.6 : opts.edge;
  let pool = [...Array(n).keys()].filter(i => rv.weight[i] > 0);
  if (rng() < edge) {
    const close = pool.filter(i => { const v = rv.values[i].slice().sort((a, b) => b - a); return v.length > 1 && v[0] - v[1] < 0.3 * UNIT; });
    if (close.length) pool = close;
  }
  let tot = pool.reduce((s, i) => s + rv.weight[i], 0), x = rng() * tot, pickI = pool[pool.length - 1];
  for (const i of pool) { x -= rv.weight[i]; if (x <= 0) { pickI = i; break; } }
  const ci = rv.idx[pickI];
  const total = rv.weight.reduce((a, b) => a + b, 0);
  return {
    street: 'turn', S, board, pot: TURN_POT, stacks: [S - 2, S - 2], path, actor, hist, toCall: toCall / UNIT,
    actions: sol.actions.map(a => ({ ...a, add: a.add / UNIT })),
    combo: COMBOS[ci].slice(), comboIndex: ci, cls: COMBO_CLASS[ci], hand: className(COMBO_CLASS[ci]),
    freq: rv.freq[pickI], values: rv.values[pickI].map(v => v / UNIT),
    rangeFreq: sol.actions.map((_, a) => rv.weight.reduce((s, w, i) => s + w * rv.freq[i][a], 0) / total),
    exploitability: sol.exploitability / UNIT, iters: sol.iterations, hands: sol.hands,
  };
}

export function gradeTurn(spot, a) {
  if (!(a >= 0 && a < spot.actions.length)) throw new Error('act ' + a);
  const best = Math.max(...spot.values), loss = Math.max(0, best - spot.values[a]);
  let eqA = 0;
  spot.freq.forEach((f, k) => { if (f > spot.freq[eqA]) eqA = k; });
  const verdict = a === eqA ? 'ok' : spot.freq[a] >= MIX_TURN ? 'mixed' : loss < CLOSE_TURN ? 'close' : 'miss';
  return { act: a, eqAct: eqA, loss: verdict === 'ok' || verdict === 'mixed' ? 0 : loss, verdict, correct: verdict !== 'miss', best };
}

export const turnHistText = spot => spot.hist.map(h => `${h.who} ${actLabel(h, spot.pot)}`).join(' → ');

export const addTurn = (p, g) => {
  const r = p.turn || { n: 0, ok: 0, loss: 0 };
  return { ...p, turn: { n: r.n + 1, ok: r.ok + (g.correct ? 1 : 0), loss: r.loss + g.loss } };
};
