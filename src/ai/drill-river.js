// スポット練習: リバー（1 対 1、2026-12-16）。答え合わせはその場でリバーだけを解いた均衡（src/solver/river.js、CFR+）でする。
// 本物の均衡になるのは「リバーの部分ゲーム」の中だけ。前提（画面にも出す）:
//   - プリフロップは SB が 2bb にオープンし BB がコール（1 対 1 の表 src/data/preflop-hu.js の頻度で両者の範囲を作る）。
//     この表自体は縮めたゲームの均衡で、フロップ以降を近似した部分がある。
//   - フロップとターンは両者チェックで回った、と仮定する（範囲はプリフロップのまま。ボードの札と重なる手は除く）。
//   - リバーの賭けの額は 1/3 ポット・3/4 ポット、レイズは 3/4 ポット 1 種類、オールインは残りが 2.5 ポット以下のときだけ。
//   - ポット 4bb、BB が先に打つ。値は「リバーが始まった時点から見た損得（bb）」で、相手が均衡どおりに打つとしたときの期待値。
// 正解の決め方: その手で一番よく選ばれる手を「均衡の答え」、2 番目以降でも 10% 以上選ばれる手は「混ぜる手」として正解。
// それ以外でも、損（一番良いアクションとの値の差）が CLOSE_RIVER 未満なら「ほぼ互角」で正解に数える。
import { solveRiver } from '../solver/river.js';
import { preflopNode } from './tables.js';
import { COMBOS, COMBO_CLASS, className } from '../core/handclass.js';
import { shuffledDeck, cardStr } from '../core/cards.js';

export const RIVER_STACKS = [25, 40, 100];    // プリフロップの表の深さ（bb）
export const RIVER_POT = 4;                   // SB 2bb のオープンに BB がコール
export const RIVER_ITERS = 1000;              // 均衡からの遠さ 0.002bb / ハンド前後（ボードによる）
export const CLOSE_RIVER = 0.1;               // 損がこれ未満なら「ほぼ互角」（bb）
export const MIX_RIVER = 0.1;                 // 10% 以上選ばれるアクションは混ぜる手として正解
// ソルバーは賭け額を整数に丸めるので、0.1bb を 1 として解く（4bb のポットの 1/3 が 1bb に丸まらないように）
const UNIT = 10;
export const MIN_SHARE = 0.05;
// 出す局面（根からのアクションの番号）。BB の最初・BB がチェックした後の SB・BB の賭けを受ける SB・SB の賭けを受ける BB
export const RIVER_PATHS = [[], [0], [1], [2], [0, 1], [0, 2]];
const ACTOR = ['BB', 'SB'];

// 深さ S のプリフロップの範囲（1326 通りの重み）。[BB のコール範囲, SB のオープン範囲]
export function riverRanges(S) {
  const sb = preflopNode(S, ''), bb = preflopNode(S, 'r');
  if (!sb || !bb) throw new Error(S + 'bb のプリフロップの表がありません');
  const ri = sb.acts.findIndex(a => a[0] === 'r'), ci = bb.acts.findIndex(a => a[0] === 'c');
  const rS = new Float64Array(1326), rB = new Float64Array(1326);
  for (let i = 0; i < 1326; i++) { rS[i] = sb.prob(COMBO_CLASS[i])[ri]; rB[i] = bb.prob(COMBO_CLASS[i])[ci]; }
  return [rB, rS];
}

// アクションの呼び名
export function actLabel(a, pot) {
  if (a.kind === 'fold') return '降りる';
  if (a.kind === 'check') return 'チェック';
  if (a.kind === 'call') return `コール ${fmt(a.add)}bb`;
  const name = a.kind === 'bet' ? 'ベット' : 'レイズ';
  return a.allIn ? `オールイン ${fmt(a.add)}bb` : `${name} ${fmt(a.add)}bb${a.kind === 'bet' ? `（ポットの ${Math.round(a.add / pot * 100)}%）` : ''}`;
}
const fmt = x => (Math.round(x * 100) / 100).toString();

// 解いた結果と局面から、1 つの手の問題を作る。node は solveRiver(...).nodeAt(path)
function spotFrom(node, i, base) {
  const ci = node.combos[i], freq = node.freqOf(i), values = node.valuesOf(i).map(v => v / UNIT);
  return {
    ...base, actor: ACTOR[node.actor], hist: node.hist.map(h => ({ ...h, add: h.add / UNIT, who: ACTOR[h.actor] })),
    actions: node.actions.map(a => ({ ...a, add: a.add / UNIT })), combo: COMBOS[ci].slice(), comboIndex: ci, cls: COMBO_CLASS[ci], hand: className(COMBO_CLASS[ci]),
    freq, values, rangeFreq: node.rangeFreq, reach: node.reachOf(i),
  };
}

// 出題。rng は 0..1。opts.stacks / opts.paths で絞る。opts.edge = 値の近い手を出す割合。
// 解くのに 1〜3 秒かかる（画面ではワーカーで呼ぶ）
export function makeRiverSpot(rng = Math.random, opts = {}) {
  let stacks = (opts.stacks || []).filter(s => RIVER_STACKS.includes(s));
  if (!stacks.length) stacks = RIVER_STACKS;   // 無い深さだけを頼まれたら全部から
  const S = stacks[Math.floor(rng() * stacks.length) % stacks.length];
  const ranges = riverRanges(S);
  const board = shuffledDeck(rng).slice(0, 5);
  const iters = opts.iters || RIVER_ITERS;
  const sol = solveRiver({ board, ranges, pot: RIVER_POT * UNIT, stacks: [(S - 2) * UNIT, (S - 2) * UNIT], iters });
  const paths = (opts.paths && opts.paths.length ? opts.paths : RIVER_PATHS);
  const edge = opts.edge == null ? 0.6 : opts.edge;
  // 局面を順に試す（相手がほとんど来ない局面は飛ばす）
  const order = paths.map((p, k) => [rng(), p]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  for (const path of order) {
    const node = sol.nodeAt(path);
    // 両者とも範囲の 5% 以上が来る局面だけ（ほとんど来ない局面は解が揺れていて、答え合わせに使えない）
    if (!node || node.reachShare < MIN_SHARE || node.oppReachShare < MIN_SHARE) continue;
    // 来る重みが大きい手だけ（その手の最大の 25% 以上。小さい所は平均戦略がまだ揺れている）
    const n = node.combos.length;
    let mx = 0;
    for (let i = 0; i < n; i++) mx = Math.max(mx, node.reachOf(i));
    if (mx <= 0) continue;
    const ok = [];
    for (let i = 0; i < n; i++) if (node.reachOf(i) >= 0.25 * mx) ok.push(i);
    if (!ok.length) continue;
    let pool = ok;
    if (rng() < edge) {
      const close = ok.filter(i => { const v = node.valuesOf(i).slice().sort((a, b) => b - a); return v.length > 1 && v[0] - v[1] < 0.5 * UNIT; });
      if (close.length) pool = close;
    }
    // 来る重みで選ぶ
    let tot = 0;
    for (const i of pool) tot += node.reachOf(i);
    let x = rng() * tot, pickI = pool[pool.length - 1];
    for (const i of pool) { x -= node.reachOf(i); if (x <= 0) { pickI = i; break; } }
    return spotFrom(node, pickI, { S, board: board.slice(), pot: RIVER_POT, stacks: [S - 2, S - 2], path, exploitability: sol.exploitability / UNIT, iters });
  }
  return null;
}

// 採点。a = actions の番号
export function gradeRiver(spot, a) {
  if (!(a >= 0 && a < spot.actions.length)) throw new Error('act ' + a);
  const best = Math.max(...spot.values), loss = Math.max(0, best - spot.values[a]);
  let eqA = 0;
  spot.freq.forEach((f, k) => { if (f > spot.freq[eqA]) eqA = k; });
  const verdict = a === eqA ? 'ok' : spot.freq[a] >= MIX_RIVER ? 'mixed' : loss < CLOSE_RIVER ? 'close' : 'miss';
  return { act: a, eqAct: eqA, loss: verdict === 'ok' || verdict === 'mixed' ? 0 : loss, verdict, correct: verdict !== 'miss', best };
}

// 問題文の材料
export const boardText = spot => spot.board.map(cardStr).join(' ');
export const handText = spot => spot.combo.map(cardStr).join(' ');
export function histText(spot) {
  if (!spot.hist.length) return 'BB が先に打つ番';
  return spot.hist.map(h => `${h.who} ${actLabel(h, spot.pot)}`).join(' → ');
}

// 成績に足す（drill.js の成績の river）
export const addRiver = (p, g) => {
  const r = p.river || { n: 0, ok: 0, loss: 0 };
  return { ...p, river: { n: r.n + 1, ok: r.ok + (g.correct ? 1 : 0), loss: r.loss + g.loss } };
};
