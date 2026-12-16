// 基準戦略。各局面で「アクションごとの頻度」を返す（CPU はそこから引き、ヒントはそのまま見せる）。
// source の意味:
//   nash       … 計算済みの均衡そのもの（1 対 1 のプッシュ/フォールド）
//   pushfold   … 均衡の表を使った近似（3 人以上のショートスタック）
//   solved     … その場で解いた均衡（1 対 1 のリバー = opts.solve、フロップとターン = opts.solveTurn）。レンジの推定は経験則のまま
//   heuristic  … レンジ推定＋勝率＋ポットオッズの経験則。GTO の近似であって、解いた結果ではない
// adj（相手に合わせたずらし。0 が基準）: open / call / bluff / value / widen[席]
import { legalActions, potOf, seatsAfter } from '../core/game.js';
import { classIndex, className, isSuited } from '../core/handclass.js';
import { PCT, eqVsRange, rangeProb, softTop, nashPush, nashCall, callFreq, pushFold6, preflop6 } from './tables.js';
import { readPreflop, classWeights, comboWeights, openPct, rangeRank, TUNE, TUNE_HU, TUNE_MW, applyActions, applyPolicy, limpNode } from './ranges.js';
import { COMBOS, CLASS_NCOMBOS } from '../core/handclass.js';
import { equityVsRanges } from './equity.js';
import { facingNode } from './offtree.js';
import { icmPushFold, shareOf, blindFlow } from './icmpf.js';
import { PAYOUTS, icm, icmCallNeed } from './icm.js';
import { solveRiver } from '../solver/river.js';
import { solveTurn } from '../solver/turn.js';
import { solveFlop } from '../solver/flop.js';
import { comboIndex } from '../core/handclass.js';
import { explain as pfExplain } from './drill.js';

const sig = x => 1 / (1 + Math.exp(-x));
const round10 = x => Math.max(10, Math.round(x / 10) * 10);
const pc = x => `${Math.round(x * 100)}%`;

// 基準戦略の係数。tools/regret.js と tools/probe.js で測って決める。bot ごとに adj.p で上書きできる（直す前後を戦わせるため）。
// P0 = 2026-12-03 までの値（比較用に残す）。
export const P0 = {
  huOpenMul: 1,                  // 1 対 1 の SB が開ける範囲への倍率
  needBB: 0.03,                  // BB がレイズ 1 回を受けるときの、必要勝率への上乗せ
  need3: 0.04,                   // 3 ベット以上を受けるときの上乗せ
  rLo: 0.70,                     // 勝率のうち実際に取れる割合（一番弱い手で rLo、一番強い手で rLo + 0.35）
  pb3: 0.12, pb3Max: 0.35, pb3Suited: 1,     // 3 ベットのブラフ: 頻度、対象（上位何 % まで）、スーテッドに限るか
  bluff: [0.18, 0.13, 0.1],      // 弱い手で賭ける頻度（フロップ・ターン・リバー）
  bluffAgg: [0.4, 0.28, 0.2],    // 同じく、前の回りで自分が最後に攻めていたとき
  riverMid: 0.3,                 // リバーで勝率 0.2 以上の弱い手はブラフを減らす（ショーダウンで勝てるので）
  margin: [0.04, 0.03, 0],       // 賭けを受けるときの、必要勝率への上乗せ
  pBetStrong: 0.85,              // 強い手（バリューの目安 +0.18 以上）で賭ける頻度。残りはチェックして、チェックする側のレンジを守る
  pBetMid: 0.2,                  // 中くらいの手で小さく賭ける頻度（1 対 1 のフロップとターン）
};
// 周回 1（2026-12-04、直す前の相手に各 10 万ハンド、bb/100 の差）:
//   ブラフを増やす        … アグレッシブ +4.7 ± 2.9、バランス +6.6 ± 2.5、コール好き +5.1 ± 2.9 → 採用
//   3 ベットのブラフを増やす … +4.7 ± 2.8、+8.0 ± 2.4、+3.7 ± 2.9 → 採用
//   1 対 1 の SB を広く開ける（×1.25）… −4.5 ± 2.9、+1.4 ± 2.5、−1.0 ± 3.0 → 不採用
export const P1 = { ...P0, bluff: [0.3, 0.25, 0.28], bluffAgg: [0.55, 0.4, 0.3], pBetStrong: 0.65, pBetMid: 0.45, margin: [0.1, 0.08, 0.03] };
// 周回 4（プリフロップの表を入れた後。バランス / アグレッシブ / コール好き、各 10 万ハンド）:
//   賭けた相手の読みを実測に合わせる（TUNE.betFloor）だけ … −4.6 / +21.6 / −6.7。受ける回数が増えて後の賭けに払いすぎる
//   それに加えて受ける基準の上乗せを [0.1, 0.08, 0.03] に … +1.1 ± 3.5 / +16.2 ± 4.4 / −6.1 ± 3.9 → 採用（最悪の相手への負けが一番小さい）
// 周回 2（直した後の相手に各 10 万ハンド。バランス / アグレッシブ）:
//   3 ベットのブラフをさらに増やす（0.25→0.4、対象 上位 85% まで）… +5.9 ± 2.7 / +7.8 ± 3.1 → 採用
//   ブラフをさらに増やす … +0.8 / −1.9、リバーを軽く受ける … +0.2 / −1.0、BB を広く守る … +0.2 / −4.4、3 ベットに広く受ける … +3.0 / −4.6 → 不採用
// 周回 3（同じ条件。バランス / アグレッシブ）:
//   強い手で賭ける頻度を 0.85→0.65 … +1.9 ± 2.8 / +8.6 ± 3.2 → 採用。中くらいの手で賭ける 0.2→0.45 … +1.0 / +10.3 → 採用
//   リバーのブラフだけ増やす … −0.8 / +3.6 → 不採用
//   3 ベットのブラフをさらに（0.6、全部の手）… +14.2 / +20.1。上げるほど得で止まらない = 受ける側の読みが固定なのが原因。
//   プリフロップの 1 対 1 は係数の調整をやめ、解いた表（src/data/preflop-hu.js）に置き換える。
//   3 ベットのブラフの係数（pb3）は元の値に戻した: 表に乗らない局面と 3 人以上で使われるので、1 対 1 で測った大きな値は使えない
//   （入れたままだと 6 人卓のレイズ率が 17% → 25% に跳ねた）
export const TUNED = P1;
export const BLUFF6 = -0.5, BLUFF4 = -0.8, CALL6 = 0.03, CALLPRE4 = -0.05;
// 3 人以上のハンドでは少し薄くバリューを取る（value −0.04 が 4 人卓 +1.2 ± 0.55（18 本）、6 人卓 +1.45 ± 0.64（12 本）。−0.08 にしても増えない）
export const VALUE6 = -0.08;
// 3〜4 人に配られたハンドのフロップ以降の受けの上乗せ。2026-12-05 に 0.05（4 人卓 100bb のリングで、基準戦略の卓で 1 席だけ固くすると得）にしたが、
// 2026-12-06（8 回目）に多人数の鏡合わせ（tools/regret.js の NP、6 人トーナメントで出るスタックの並び）で測り直すと、受けを固くした卓では弱い手で賭けるのが得
// （降りすぎ）で、CALLPOST4 と下の CALLPOST6 を 0 にすると 3 人卓 43.2 / 36.4 → 38.0 / 30.6、4 人卓 48.9 / 47.2 → 41.8 / 41.1 bb/100（種 2 / 3）、6 人卓は変わらない
// （85.2 / 75.4 → 82.5 / 75.7）。docs/仕様書.md 7 章「8 回目」
export const CALLPOST4 = 0;
// 3 人以上に配られたハンドのフロップ以降の受けの上乗せ（8 回目に CALL6 から分けた。前は CALL6 = 0.03 がプリフロップとフロップ以降の両方に掛かっていた）。
// adj.callPost6 で替えられる（測定用。8 回目より前の打ち方は {"callPost6":0.03,"callPost4":0.05}）。CALL6 はプリフロップだけ
export const CALLPOST6 = 0;
// ただし深い所（ハンドの始めの実効スタックが CALLPOST_DEEP bb より上）は前の値（CALLPOST6_DEEP・CALLPOST4_DEEP）のまま。8 回目に、全員が 0 の卓で 1 席だけ前の値に戻すと
// 4 人卓 100bb で +5.8 / +1.3 ± 2.4（12-05 にも、前の値の卓で 1 席だけ 0 にすると −3.1 ± 1.3）、6 人卓 100bb で +0.6 / +1.8 ± 2.1 だった一方、15・25・40bb では
// 戻しても得とも損とも言えなかった（鏡合わせで下がったのはトーナメントの浅い所の 3〜4 人）。境目の 40 は「戻しても得にならない」と測った一番深い所。
// adj.callPost6 / adj.callPost4 を渡すと深さに関係なくその値（測定用）
export const CALLPOST_DEEP = 40, CALLPOST6_DEEP = 0.03, CALLPOST4_DEEP = 0.05;
export const OPEN6_MID = 0.75;
// 3〜6 人卓で 1 人がレイズで入った後（後ろの人の「降りる / コール / 3 ベット」と、入った人の 3 ベットへの答え・その先）を、
// 組ごとに解いた表（src/data/pair6.js、tools/gen-pair6.js。2026-12-06、9 回目）で打つ。0 で前の経験則（adj.pair6 で替えられる。測定用）
export const PAIR6 = 1;
// 組の表を使う最少の人数。3 人卓は鏡合わせ（regret.js NP=3、2 シード）で前の経験則より悪かったので 4 人以上だけ（adj.pair6Min で替えられる。測定用）
export const PAIR6_MIN = 4;
// adj.pair6Read = 0 で、組の表で打ちつつレンジの読みは前の経験則のまま（測定用）
const pfOpt = adj => ({ ...(adj.limpRead ? { limpRead: adj.limpRead } : {}), pair6: (adj.pair6 ?? PAIR6) && !adj.table6Resp && !adj.noTable6 ? 1 : 0, pair6Min: adj.pair6Min ?? PAIR6_MIN, pair6Read: adj.pair6Read });
// 1 対 1 で強い手が自分から賭ける頻度から引く値（0.65 → 0.35、フロップ・ターンの勝率 0.9 超は 0.5 → 0.2。postflop の説明と docs/仕様書.md 7 章）。
// 12-05 に 0.6 で採用したが、「先に賭ける範囲は最強の手が少ない」と読んで上げ返してくる相手（bot.js の STYLES.prober）に
// 0.6 は約 30 bb/100 取られ、0.3 以下では取られなかったので 0.3 に下げた（同じ日。CPU 4 種への得は減る）
// 2026-12-06（3 回目）に −0.1 にした（強い手の先打ち 0.65 → 0.75、フロップ・ターンの勝率 0.9 超は 0.5 → 0.6。減らすのではなく増やす）。
// 読み（ranges.js の TUNE_HU）を実測に合わせた後で測ると、鏡合わせ（regret.js _h）でターン・リバーの強い手は「大きく賭けるのが最良」に変わり、
// 全員が新しい既定の卓で 1 席だけ 0.3 に戻すと CPU 4 種平均 −12.2 の損、突き 2 種には得、解との食い違い（点の TV）も 2 組で −0.020。
// 解の頻度（先打ち 73〜82%）で止めた。12-05〜12-06 の 2 回目までの「強い手を多く賭けると損」は、古い読みとの組で出ていた。docs/仕様書.md 7 章
export const SLOW_STRONG = -0.1;
// 1 対 1 のふつうのバリュー（バリューの目安〜目安 +0.18）が自分から賭ける頻度から引く値（0.85 → 0.45。2026-12-06）。
// tools/gap.js でソルバーの答えと比べると、勝率 0.6〜0.78 で先に打つ手を経験則は 71〜85% 賭け、解は 31〜58%（ターン・リバーは 3 割台）だった。
// 12-05 に CPU への得だけで測ったときは「上げるほど得で止まらない」ので保留にしたが、解の頻度という止まる所があるので、そこまでで入れた。
// 採用の条件（解との食い違いが種 2 組で下がる・突き 2 種に取られる量が誤差を超えて増えない・CPU 4 種と鏡合わせが悪くならない）は docs/仕様書.md 7 章。adj.slowValue で替えられる（0 で 12-05 の打ち方）
// 2026-12-06（5 回目）に街ごとに分けた: [フロップ, ターン, リバー] = [0.45, 0.68, 0.43]（賭ける頻度 0.40 / 0.17 / 0.42）。解の賭ける割合の帯の平均
// （100bb フロップ 0.40・ターン 0.17・リバー 0.42、20bb 0.34 / 0.18 / 0.40。解はターンだけ大きくチェックに寄る）に合わせた。
// 点の TV 100bb 0.2907 → 0.2828、20bb 0.2885 → 0.2807。突き 2 種には取られず、全員がこの値の卓で 0.4 に戻すと CPU 4 種の平均 −4.7 bb/100。docs/仕様書.md 7 章「5 回目」
export const SLOW_VALUE = [0.45, 0.68, 0.43];
// 1 対 1 で相手の賭け（その回りの最初の賭け）を受けるときに上げる割合を、見積もり勝率の帯と「引き（ドロー）があるか」で決める（2026-12-06）。
// 値は tools/gap.js で集めた局面（種 11〜14・21〜24。その回りの最初の賭けを受けた 1,800 点ほど）で、ソルバーが上げた割合の平均。
// 解はフロップ・ターンの勝率 0.2〜0.78 では、フラッシュドロー・両面のストレートドローを 30〜60% 上げ、引きの無い手は 1 割前後しか上げない。
// 帯の割合だけ合わせて手を選ばずに混ぜると、手ごとの食い違い（点の TV）はむしろ増えた（0.343 → 0.347）ので、引きで選ぶ。
// 経験則の元の形（勝率 0.82 以上で 6 割、必要勝率に届かない手で 2〜5% のブラフ）は、解と比べると強い手の上げが少なく（45〜55% 対 78〜97%）、
// 勝率 0.2〜0.4 の上げが無かった（1% 対 13〜20%）。strong = 勝率 0.78 以上、draw = フラッシュドローか両面（勝率 0.2〜0.78、フロップ・ターン）、
// gut = 片側だけのストレートドロー、none = それ以外を帯（0〜0.2 / 0.2〜0.4 / 0.4〜0.6 / 0.6〜0.78）ごとに。どれも [フロップ, ターン, リバー]
export const RESP_RAISE = {
  strong: [0.97, 0.89, 0.78],
  draw: [0.55, 0.45, 0],
  gut: [0.35, 0.12, 0],
  none: [[0, 0, 0, 0.33], [0, 0, 0, 0], [0.08, 0, 0, 0]],
};
// none は、解の平均（フロップ [0, 0.09, 0.08, 0.33]、ターン [0.03, 0.08, 0.07, 0.14]、リバー [0.08, 0.03, 0.01, 0.04]）のうち 1 割未満の所を 0 にした。
// 引きの無い手のどれを解が上げるかは、いまの手がかり（勝率と引き）では選べず、混ぜると手ごとの食い違いが増える（点の TV: 解の平均のまま −0.003、0 にして −0.009。
// 種 11〜14 の組。docs/仕様書.md 7 章）。リバーの 0〜0.2（何も無い手のブラフの上げ 8%）とフロップの 0.6〜0.78（33%）は、上げる範囲に強い手以外を残すため入れておく
// 引きの種類: 'fd'（自分の札を含めて同じスートが 4 枚）、'oesd'（足すとストレートになるランクが 2 つ以上）、'gut'（1 つ）、無ければ null。リバーは null
export function drawOf(hole, board) {
  if (board.length >= 5) return null;
  const all = [...hole, ...board], sc = [0, 0, 0, 0];
  for (const x of all) sc[x & 3]++;
  if (hole.some(h => sc[h & 3] === 4)) return 'fd';
  let mask = 0;
  for (const x of all) mask |= 1 << (x >> 2);
  const str = m => { for (let h = 12; h >= 4; h--) if (((m >> (h - 4)) & 31) === 31) return true; return (m & 0x100F) === 0x100F; };
  if (str(mask)) return null;
  let outs = 0;
  for (let r = 0; r < 13; r++) if (!((mask >> r) & 1) && str(mask | (1 << r))) outs++;
  return outs >= 2 ? 'oesd' : outs === 1 ? 'gut' : null;
}
export function respRaise(s, eq, draw, tab = RESP_RAISE) {
  if (eq >= 0.78) return tab.strong[s - 1];
  if (eq >= 0.2 && (draw === 'fd' || draw === 'oesd')) return tab.draw[s - 1];
  if (eq >= 0.2 && draw === 'gut') return tab.gut[s - 1];
  return tab.none[s - 1][eq < 0.2 ? 0 : eq < 0.4 ? 1 : eq < 0.6 ? 2 : 3];
}
// 2026-12-06 に既定にした（1）。解との食い違い（点の TV）が種 2 組で 0.343 → 0.334、突き 2 種に取られる量は増えず、全員が 1 の卓で 1 席だけ 0 に戻すと
// CPU 4 種のうち 3 種に損（全員が 1 の打ち方が自分自身に対して安定）、鏡合わせの合計 94.8 → 85.2。docs/仕様書.md 7 章「受けを解に寄せる」
export const RESP_BAND = 1;
// 1 対 1 で、バリューの目安に届かない手が自分から賭ける割合を、手の形で分ける（測定用。adj.leadPol = 重み、既定 0 = 元の形。2026-12-06）。
// gap.js の局面で、解は「自分の札で対になっている手（ショーダウンで勝てる手）」はほとんど賭けず（1 割前後）、何も無い手と引きのある手で
// 3〜5 割賭けていた（賭けを二極にする）。経験則は勝率の帯だけで決めていて、対になった中くらいの手も 45% 小さく賭けていた。
// sd = 自分の札が場の札と対になっている・ポケットペア、draw / gut = 引き（drawOf）、air = それ以外を勝率の帯（0〜0.2 / 0.2〜0.4 / 0.4 以上）ごとに。[フロップ, ターン]。
// リバーは元の形のまま（解の平均 sd 0.1・air [0.45, 0.3, 0.25] に寄せると、点の TV のリバーの分がかえって増えた: 種 11〜14 で 0.325 → 0.338）
// 2026-12-06（3 回目）に測って不採用: 点の TV と鏡合わせ（85.2 → 72.3）は良くなるが、全員が 1 の卓で 1 席だけ 0 に戻すと CPU 4 種とも平均で得（+4.4）、
// 見て切り替える突き（prober2）に取られる量が 4 種とも増える（平均 −11.8）。読み（TUNE）を合わせ直した後に測り直す候補。docs/仕様書.md 7 章
export const LEAD_POL = {
  sd: [0.1, 0.12],
  draw: [0.5, 0.55],
  gut: [0.42, 0.4],
  air: [[0.15, 0.42, 0.45], [0.2, 0.33, 0.35]],
};
export function leadKind(hole, board) {
  const br = new Set(board.map(x => x >> 2));
  if ((hole[0] >> 2) === (hole[1] >> 2) || br.has(hole[0] >> 2) || br.has(hole[1] >> 2)) return 'sd';
  const d = drawOf(hole, board);
  return d === 'fd' || d === 'oesd' ? 'draw' : d === 'gut' ? 'gut' : 'air';
}

// 順位の重みの係数。値は tools/sim.js で賞金の取り分を測って決める（仕様書 7 章）
// 1 万トーナメント（6 人、バランスだけ係数あり）: バランス 0.1853 ± 0.0025、係数なしの適応型 0.1731 ± 0.0025（差 +0.012 ± 0.004）。
// 半分 [0.25,0.04,0.4] は 0.176、倍 [1,0.15,1.5] は 0.184、4 倍 [2,0.3,3] は 0.179（各 2000 回、±0.006）
export const ICM_K = [0.5, 0.08, 0.8];
// 自分と、まだ降りていない一番大きい相手とがスタックを賭け合ったときの「失う賞金 ÷ 得る賞金 − 1」。賞金が 1 人だけの卓・残り 2 人では 0
// 賞金の配分。st.payouts があればそれを使う（毎ハンド元に戻すリング形式の計測では [1] を入れて、順位の重みを切る）
const payoutsOf = st => st.payouts || PAYOUTS[st.n] || [1];
export function tourPressure(st, seat) {
  const payouts = payoutsOf(st), alive = st.players.filter(q => !q.out);
  if (payouts.length < 2 || alive.length <= 2) return 0;
  const me = st.players[seat], stacks = st.players.map(q => (q.out ? 0 : q.stack + q.bet));
  let o = null;
  for (const q of alive) if (q.seat !== seat && !q.folded && (!o || stacks[q.seat] > stacks[o.seat])) o = q;
  if (!o) return 0;
  const eff = Math.min(stacks[seat], stacks[o.seat]);
  if (eff <= 0) return 0;
  const at = d => { const v = stacks.slice(); v[seat] += d; v[o.seat] -= d; return icm(v, payouts)[seat]; };
  const now = at(0), gain = at(eff) - now, loss = now - at(-eff);
  return gain > 0 ? Math.max(0, Math.min(1.5, loss / gain - 1)) : 0;
}

export function decide(st, seat, opts = {}) {
  const adj = { open: 0, call: 0, bluff: 0, value: 0, mdf: 0, widen: {}, ...(opts.adj || {}) };
  const raw = opts.adj || {};      // 性格・搾取のずらしだけ（人数や順位の重みで足す前）。ICM で解いたプッシュ/フォールドに掛けるのに使う
  const me = st.players[seat];
  // 順位の重み（ICM）: 賞金が 2 人以上に出る卓では、チップを失う痛みが得る嬉しさより大きい。
  // その比（バブルファクター − 1）に係数 icmK = [参加, コール, ブラフ] を掛けて、打ち方を固いほうへ寄せる。
  const press = tourPressure(st, seat), K = adj.icmK || ICM_K;
  // 3 人以上に配られたハンドではブラフを減らす。ブラフの係数は 1 対 1 の計測で合わせた値で、6 人卓・100bb では多すぎた
  // （減らすほど得: −0.3 で +1.6、−0.5 で +1.7、−0.8 で +3.2 bb/100、各 ±0.8〜0.9。docs/仕様書.md 7 章）。adj.bluff6 で替えられる（測定用）
  // 3〜4 人の卓はもう一段多すぎた（4 人卓・100bb で、−0.5 からさらに −0.3 すると +2.1 ± 0.65 bb/100、18 本）ので −0.8。
  // 受けも少しだけ固くする（call +0.05 が 6 人卓 +1.0 ± 0.7、4 人卓 +1.3 ± 0.7。半分強の +0.03 を入れる）。adj.call6 で替えられる。
  // 2026-12-06（8 回目）から CALL6 はプリフロップの受け（preflop の callPre）だけに掛け、フロップ以降は CALLPOST6（既定 0。CALLPOST4 の説明）
  const dealt = st.players.filter(q => !q.out).length;
  if (dealt > 2) { adj.bluff += adj.bluff6 ?? (dealt <= 4 ? BLUFF4 : BLUFF6); adj.value += adj.value6 ?? VALUE6; }
  if (press > 0) { adj.open -= K[0] * press; adj.call += K[1] * press; adj.bluff -= K[2] * press; }
  const c = {
    st, seat, me, adj, la: legalActions(st), rng: opts.rng || Math.random, iters: opts.iters || 500,
    opps: st.players.filter(p => !p.folded && p.seat !== seat), pot: potOf(st), list: [], notes: [], info: { source: 'heuristic' },
    // レンジの読みの係数（測定用に bot ごとに adj.tune で替えられる）。1 対 1 に配られたハンドは TUNE_HU、3 人以上は TUNE_MW（と adj.tuneMw）で上書き（ranges.js の説明）
    tune: { ...TUNE, ...(dealt === 2 ? TUNE_HU : { ...TUNE_MW, ...(adj.tuneMw || {}) }), ...(adj.tune || {}) },
    P: adj.p ? { ...TUNED, ...adj.p } : TUNED,
    press, icmCallK: press > 0 ? K[1] * press : 0,
    solve: !!opts.solve, solveTurn: !!opts.solveTurn, budget: opts.budget || 2500, memo: opts.memo || null, raw,
  };
  c.add = (type, p, to) => c.list.push({ type, p, to });
  // 3 人以上に配られたハンドのプリフロップのレイズの回数（2 = 3 ベットのポット）と最後にレイズした席（2026-12-06、10 回目。下の tuneFor・post3 が使う）
  if (dealt > 2 && st.street > 0) { const pr = st.history.filter(h => h.street === 0 && h.type === 'raise'); c.pre = { n: pr.length, agg: pr.length ? pr[pr.length - 1].seat : -1 }; }
  // 席 s のレンジを読む係数。測定用の adj.tuneRole = { min: 2, agg: {…}, call: {…} } は、プリフロップのレイズが min 回以上のポット（既定 2 = 3 ベット以上）で、
  // プリフロップの最後のレイズをした人（agg）とそれを受けた人（call）の読みを分けて上書きする（2026-12-06、10 回目。既定なし）
  c.tuneFor = s => { const tr = adj.tuneRole; if (!tr || !c.pre || c.pre.n < (tr.min ?? 2)) return c.tune; const o = s === c.pre.agg ? tr.agg : tr.call; return o ? { ...c.tune, ...o } : c.tune; };
  if (press >= 0.05 && (K[0] || K[1] || K[2])) { c.info.press = press; c.notes.push(`順位の重み：スタックを失う痛みは、同じ額を得る嬉しさの ${(1 + press).toFixed(2)} 倍（賞金は上位 2 人だけ）。その分、少し固く打つ`); }
  if (st.street === 0) { preflop(c); probe3(c); }
  else if (!(c.opps.length === 1 && ((c.solve && st.street === 3) || (c.solveTurn && (st.street === 1 || st.street === 2))) && streetSolved(c))) postflop(c);
  return { actions: finalize(c), info: { ...c.info, notes: c.notes } };
}

export function sampleAction(actions, rng = Math.random) {
  let r = rng();
  for (const a of actions) { r -= a.prob; if (r <= 0) return a; }
  return actions[0];
}

// 1 つの頻度 p を、額ごとの割合 parts = [[割合, 額 to], …] に分けて c.add する（2026-12-06、10 回目）。
// finalize は 1% 未満の手を落とすので、そのまま分けると、多人数のブラフ（b が 1〜5%）では分けた 1 つずつが 1% 未満になって
// 全部落ち（b < 2.5% でブラフ 0）、2.5〜5% でもポット大の分が落ちて、意図した頻度より少なく賭けていた（画面の担当が見つけた）。
// 落とす前に、1% 未満になる額を一番小さい割合のものから外し、その分を残りの額に割合で配り直す（p の合計は保つ）。
// p 自体が 1% 未満のときは前と同じく finalize が落とす。額は finalize と同じ丸めでまとめてから数える。戻り値 = 実際に残る賭けの割合
const SPLIT_MIN = 0.0101;
function addSplit(c, p, parts) {
  const { la } = c;
  if (!(p > 0)) return 0;
  const norm = to => { if (!la.canRaise) return -1; to = Math.round(to); if (to >= la.maxTo * 0.9) to = la.maxTo; return Math.max(la.minTo, Math.min(la.maxTo, to)); };
  const g = new Map();
  for (const [k, to] of parts) { const t = norm(to); g.set(t, (g.get(t) || 0) + k); }
  const arr = [...g];
  if (!c.adj.splitDrop) {   // adj.splitDrop 1 で前の作り（分けたまま足して finalize に落とさせる。測定用）
    while (arr.length > 1) {
      const ks = arr.reduce((s, x) => s + x[1], 0);
      let mi = 0; for (let i = 1; i < arr.length; i++) if (arr[i][1] < arr[mi][1]) mi = i;
      if (p * arr[mi][1] / ks >= SPLIT_MIN) break;
      arr.splice(mi, 1);
    }
  }
  const ks = arr.reduce((s, x) => s + x[1], 0);
  let kept = 0;
  for (const [to, k] of arr) { const q = p * k / ks; c.add('raise', q, to < 0 ? la.maxTo : to); if (q >= 0.01) kept += q; }
  return kept;
}

function finalize(c) {
  const { la, st, me } = c, m = new Map();
  for (let { type, p, to } of c.list) {
    if (!(p > 0)) continue;
    if (type === 'raise') {
      if (!la.canRaise) type = la.toCall > 0 ? 'call' : 'check';
      else { to = Math.round(to); if (to >= la.maxTo * 0.9) to = la.maxTo; to = Math.max(la.minTo, Math.min(la.maxTo, to)); }
    }
    if (type === 'fold' && la.canCheck) type = 'check';
    if (type === 'call' && la.toCall === 0) type = 'check';
    if (type === 'check' && !la.canCheck) type = 'fold';
    const key = type === 'raise' ? `raise${to}` : type;
    const e = m.get(key) || { type, to: type === 'raise' ? to : undefined, prob: 0 };
    e.prob += p; m.set(key, e);
  }
  let arr = [...m.values()];
  let z = arr.reduce((s, a) => s + a.prob, 0);
  arr = arr.filter(a => a.prob / z >= 0.01);
  z = arr.reduce((s, a) => s + a.prob, 0);
  for (const a of arr) { a.prob /= z; a.label = labelOf(a, la, st, me); }
  return arr.sort((a, b) => b.prob - a.prob);
}

export function labelOf(a, la, st, me) {
  if (a.type === 'fold') return 'フォールド';
  if (a.type === 'check') return 'チェック';
  if (a.type === 'call') return la.toCall >= me.stack ? `コール ${la.toCall}（オールイン）` : `コール ${la.toCall}`;
  if (a.to >= me.bet + me.stack) return `オールイン ${a.to}`;
  return st.currentBet === 0 ? `ベット ${a.to}` : `レイズ ${a.to}`;
}

// 測定用の 3 ベットの突き（bot.js の STYLES.x3bet / f3bet / c3bet だけが使う。既定はどれも無し。2026-12-06、9 回目）。
// adj.x3 = 1 人がレイズで入っただけ（ほかは降りた）の局面で、どの手でもこの割合で 3 ベットする（額は後ろの位置 3 倍・ブラインド 3.6 倍）。
// adj.f3 / adj.c3 = 自分が最初に入った後に 3 ベットされたら、この割合で必ず降りる / 必ず受ける
function probe3(c) {
  const { st, seat, la, adj } = c;
  if (!(adj.x3 || adj.f3 || adj.c3)) return;
  const acts = st.history.filter(h => h.street === 0 && h.type !== 'post' && h.type !== 'fold'), scale = k => { for (const e of c.list) e.p *= 1 - k; };
  if (adj.x3 && acts.length === 1 && acts[0].type === 'raise' && acts[0].seat !== seat && la.canRaise && !acts[0].allIn) {
    const ip = seat !== st.sbSeat && seat !== st.bbSeat;
    scale(adj.x3); c.add('raise', adj.x3, round10(st.currentBet * (ip ? 3 : 3.6)));
  } else if ((adj.f3 || adj.c3) && acts.length === 2 && acts[0].type === 'raise' && acts[0].seat === seat && acts[1].type === 'raise' && la.toCall > 0) {
    if (adj.f3) { scale(adj.f3); c.add('fold', adj.f3); } else { scale(adj.c3); c.add('call', adj.c3); }
  }
}

// ---------- プリフロップ ----------
// 表を使う局面の「このハンドは：…」の行。棒（実際に出す頻度 = by）と食い違わないように、表の値とずらした後の値が違うときは両方を書く（2026-12-05）
// 組の表の「この局面に来る手全体では」の行（文言だけ）: 同じ言葉（額がオールインになる「レイズ」など）はまとめ、0% の手（25bb の表の、ほぼ使わない小さい 3 ベットなど）は書かない
// （2026-12-06、9 回目の画面の確認。前は「…レイズ 0% / オールイン 8%」と出ていた）
function wholeLine(acts, freq, word) {
  const m = new Map();
  acts.forEach((a, i) => m.set(word[a[0]], (m.get(word[a[0]]) || 0) + freq[i]));
  return [...m].filter(([, p]) => p >= 0.005).map(([w, p]) => `${w} ${pc(p)}`).join(' / ');
}

function handLine(c, cls, acts, pr, by, word) {
  const tab = {}, keys = [];
  acts.forEach((a, i) => { if (!(a[0] in tab)) keys.push(a[0]); tab[a[0]] = (tab[a[0]] || 0) + pr[i]; });
  for (const k in by) if (!(k in tab) && by[k] >= 0.005) { keys.push(k); tab[k] = 0; }    // ずらしで表に無い手へ移った分
  const merge = src => { const m = new Map(); for (const k of keys) m.set(word[k], (m.get(word[k]) || 0) + src[k]); return [...m].filter(([, p]) => p >= 0.005).map(([w, p]) => `${w} ${pc(p)}`).join(' / '); };
  const name = className(cls);
  if (keys.every(k => Math.abs(by[k] - tab[k]) < 0.005)) return `このハンド（${name}）は：${merge(tab)}`;
  const why = c.press > 0.005 ? '順位の重み（と、あれば性格・搾取のずらし）' : '性格・搾取のずらし';
  return `このハンド（${name}）は、表では ${merge(tab)}。${why}で動かした後の実際の頻度は ${merge(by)}`;
}

function preflop(c) {
  const { st, seat, me, la, adj, opps, pot } = c, bb = st.bb;
  const cls = classIndex(me.hole[0], me.hole[1]), pct = PCT[cls];
  const pf = readPreflop(st, !adj.noTable, !!adj.table6Resp, pfOpt(adj)), k = pf.k[seat];
  const myTotal = me.stack + me.bet;
  const effBB = Math.min(myTotal, Math.max(...opps.map(o => o.stack + o.bet))) / bb;
  const toCall = la.toCall;
  c.info.cls = className(cls); c.info.effBB = effBB;
  // 5〜6 人に配られた 13〜24bb（表の無い深さ）は、経験則の入る範囲が狭すぎた（2026-12-05。全員バランスの 6 人卓で、広げるほど得:
  // +0.5 で +1.6〜2.0 bb/100、全員を +0.5 にした卓でもさらに +1.0 で +0.9〜1.2。docs/仕様書.md 7 章）。adj.openMid で替えられる（測定用）
  if (effBB > 13 && effBB <= 24 && st.players.filter(q => !q.out).length >= 5) adj.open += adj.openMid ?? OPEN6_MID;
  // 上位の割合は分類の真ん中の位置（AA は 0.2%）なので、四捨五入で 0% にならないよう 0.5% 未満は「1% 以内」と書く（2026-12-06、7 回目）
  c.notes.push(`ハンド ${className(cls)}：全ハンド中の上位 ${pct < 0.005 ? '1% 以内' : pc(pct)}`);
  const alt = la.canCheck ? 'check' : 'fold';

  // 1 対 1・ショートスタック: 計算済みの均衡をそのまま使う
  if (pf.hu && pf.raises === 0 && seat === st.sbSeat && effBB <= 10 && la.canRaise) {
    const p = nashPush(effBB)[cls];
    c.info.source = 'nash';
    c.notes.push(`有効スタック ${effBB.toFixed(1)}bb の 1 対 1。プッシュかフォールドだけに絞ったゲームの均衡では、このハンドは ${pc(p)} でオールイン`);
    // なぜその答えか（スポット練習と同じ数。表の深さに丸めた値。2026-12-16）
    { const S = Math.min(20, Math.max(1, Math.round(effBB))), x = pfExplain('sb', S, cls);
      c.notes.push(`相手が均衡どおりなら、この手でオールインすると相手が降りるのは ${pc(x.fold)}、受けられたときの勝率は ${pc(x.eq)}。オールインが得になる境目の勝率は ${pc(x.need)}（${S}bb の表）`); }
    c.add('raise', p, la.maxTo); c.add('fold', 1 - p);
    return;
  }
  const villain = pf.lastRaiser >= 0 ? st.players[pf.lastRaiser] : null;
  // 3〜4 人の卓はプリフロップの受けが固すぎた（4 人卓・100bb で callPre −0.04 が +3.4 ± 1.0 bb/100、6 本とも正）ので軽くする。adj.callPre4 で替えられる（測定用）
  const few = st.players.filter(q => !q.out).length;
  const callPre = (adj.callPre ?? (adj.call + (few > 2 ? adj.call6 ?? CALL6 : 0))) + (few === 3 || few === 4 ? adj.callPre4 ?? CALLPRE4 : 0);      // プリフロップの受けの軽さは、フロップ以降と別に指定できる（搾取で使う）
  // 10bb より深く、SB のオールインが表の筋に乗っている（表の SB はプッシュ/フォールドだけのゲームより狭くオールインする）ときは、下の表の受けを使う
  // （プッシュ/フォールドの受けは広い押しに対する答えで、表の押しの範囲への最善応手から 100 ハンドあたり 0.05〜0.2bb 離れていた。表の受けは 0.00〜0.03。
  //  2026-12-06、5 回目。adj.tabCall = 0 で前の作り）
  const tabCall = adj.tabCall !== 0 && pf.pre && pf.pre.node && effBB > 10;
  if (pf.hu && pf.raises === 1 && seat === st.bbSeat && effBB <= 20 && !tabCall && villain && (villain.allIn || st.currentBet >= myTotal)
      && st.history.filter(h => h.street === 0 && h.type !== 'post').length === 1) {
    const p = nashCall(effBB)[cls];
    c.info.source = 'nash';
    c.notes.push(`有効スタック ${effBB.toFixed(1)}bb の 1 対 1 でオールインを受けた。均衡では、このハンドは ${pc(p)} でコール`);
    { const S = Math.min(20, Math.max(1, Math.round(effBB))), x = pfExplain('bb', S, cls);
      c.notes.push(`相手の均衡のオールインの範囲に対して、この手の勝率は ${pc(x.eq)}。コールが得になる境目の勝率は ${pc(x.need)}（${S}bb の表）`); }
    c.add('call', p); c.add('fold', 1 - p);
    return;
  }

  // 1 対 1 で 10bb より深いとき: 解いた表（縮めたゲームの均衡）をそのまま使う。表の筋から外れていれば下の経験則へ。
  // 浅い表（25bb 以下）で表に無い額のレイズを受けたときは、その場で小さな部分ゲームを解いた答え（offtree.js）を表と同じ扱いで使う
  // （2026-12-06、5 回目。adj.offTree = 0 で前の作り = 表の額に当てはめるか、外れていれば経験則。6 回目に相手が表の額も選べる形を作ったが、鏡合わせが悪くなったので既定にはしない。adj.offGadget = 1 で使う）
  const preNode = pf.pre && (pf.pre.off && adj.offTree !== 0 && pf.pre.off.p === (seat === st.sbSeat ? 0 : 1) ? facingNode(pf.pre.off, adj.offGadget === 1, adj.offReal || null) : pf.pre.node);
  if (preNode && (preNode.player === 0) === (seat === st.sbSeat) && !adj.noTable) {
    const node = preNode, pr = node.prob(cls), by = { f: 0, c: 0, r: 0, a: 0, x: 0, y: 0, z: 0 }, toOf = {};
    node.acts.forEach((a, i) => { by[a[0]] += pr[i]; toOf[a[0]] = a[1]; });
    // 性格と搾取のずらし（表の頻度のあいだで重みを移す）
    const move = (from, to, share) => { const x = by[from] * Math.max(0, Math.min(1, share)); by[from] -= x; by[to] += x; };
    const rk = toOf.r != null ? 'r' : 'a', first = pf.raises === 0;
    if (first && adj.open > 0) move('f', rk, adj.open), move('c', rk, adj.open * 0.5);
    if (first && adj.open < 0) move(rk, la.canCheck ? 'c' : 'f', -adj.open);
    if (!first && callPre < 0) move('f', 'c', -callPre * 8);
    if (!first && callPre > 0) move('c', 'f', callPre * 8);
    if (!first && adj.bluff > 0 && toOf[rk] != null) move('f', rk, 0.15 * adj.bluff);
    if (!first && adj.bluff < 0) move(rk, 'c', -0.3 * adj.bluff * (pct > 0.1 ? 1 : 0));
    c.info.source = 'presolved'; c.info.depth = node.depth; if (node.offTree) c.info.offTree = true;
    // 浅い表の SB の最初はレイズの額が複数ある（r・x・y・z、7 回目）。そのときは額を添えて分ける
    const multi = node.acts.filter(a => 'rxyz'.includes(a[0])).length > 1;
    const word = { f: 'フォールド', c: toCall > 0 ? 'コール' : 'チェック', r: 'レイズ', a: 'オールイン' };
    for (const a of node.acts) if ('rxyz'.includes(a[0])) word[a[0]] = multi ? `レイズ ${a[1]}bb` : 'レイズ';
    if (node.offTree) c.notes.push(`表に無い額（${pf.pre.off.toBB.toFixed(1)}bb）へのレイズ。${adj.offGadget === 1 ? '相手は表でレイズに入る手のうち、表の額よりこの額のほうが得な手で上げてきたと読み' : '相手は表でレイズに入る手で上げてきたと読み'}、「降りる・受ける・オールイン」だけの小さなゲームを解いた答え（受けた後は勝率で近似）。この局面に来る手全体では：${node.acts.map((a, i) => `${word[a[0]]} ${pc(node.freq[i])}`).join(' / ')}`);
    else c.notes.push(`1 対 1・${node.depth}bb の表（フロップ以降を勝率で近似して縮めたゲームの均衡）。この局面に来る手全体では：${node.acts.map((a, i) => `${word[a[0]]} ${pc(node.freq[i])}`).join(' / ')}`);
    c.notes.push(handLine(c, cls, node.acts, pr, by, word));
    for (const k of 'rxyz') if (toOf[k] != null) c.add('raise', by[k], round10(toOf[k] * bb));
    c.add('raise', by.a, la.maxTo);
    c.add(toCall > 0 ? 'call' : 'check', by.c); c.add('fold', by.f);
    return;
  }

  // 3 人以上で 12bb より深いとき: 3〜6 人卓の表（縮めたゲームの均衡の近似）をそのまま使う。表の筋から外れていれば下の経験則へ
  const mw = pf.mw;
  if (mw && !mw.over && !adj.noTable && !adj.noTable6) {
    const myPos = mw.pos[seat];
    let tab = mw.tab, pr = null, acts = null, what = '', pairNode = null;
    if (mw.p < 0) {                                    // 自分が最初に入るかどうか
      tab = !pf.limpers && seat !== st.bbSeat && la.canRaise ? preflop6(mw.n, effBB) : null;
      const o = tab && tab.open(myPos);
      if (o) { pr = [1 - o[cls], o[cls]]; acts = [['f'], ['r', seat === st.sbSeat ? 3 : 2.2]]; what = `この位置から最初に入る範囲は全体の ${pc(tab.openFreq[myPos])}`; }
    } else if (mw.pair || (tab && adj.table6Resp)) {
      // 受け方: 既定は組ごとに解いた表（mw.pair。2026-12-06、9 回目）。adj.table6Resp は前の表（preflop6 の 2 人の部分。12-05 に経験則に負けた。測定用）
      const node = seat === mw.p || seat === mw.q ? mw.nodeOf(mw.p, mw.q, mw.path) : mw.q < 0 ? mw.nodeOf(mw.p, seat, '') : null;
      if (node && (node.player === 0) === (seat === mw.p)) {
        pr = node.prob(cls); acts = node.acts; pairNode = mw.pair ? node : null;
        what = seat === mw.p ? (mw.path.length >= 3 ? '入った後に 3 ベット・4 ベットと続いて、最後の上げを受けた局面' : '入った後に 3 ベットを受けた局面') : mw.path ? '3 ベットした後に上げ返された局面' : '前の人のレイズを受けた局面';
      }
    }
    if (pr) {
      const by = { f: 0, c: 0, r: 0, a: 0 }, toOf = {};
      acts.forEach((a, i) => { by[a[0]] += pr[i]; toOf[a[0]] = a[1]; });
      const move = (from, to, share) => { const x = by[from] * Math.max(0, Math.min(1, share)); by[from] -= x; by[to] += x; };
      const rk = toOf.r != null ? 'r' : 'a', first = mw.p < 0;
      // 性格・順位の重み・搾取のずらし: 入る範囲の広さを (1 + open) 倍にする。強い順に並べて、境目より上はそのまま、下だけ足す・削る（AA まで一律に降ろさない）
      if (first && adj.open !== 0) {
        const keep = softTop(pct, tab.openFreq[myPos] * (1 + adj.open), 0.04);
        if (adj.open > 0) move('f', rk, keep); else move(rk, 'f', 1 - keep);
      }
      // 組の表（pairNode）では、多人数の卓に一律に足してある定数（CALL6・CALLPRE4・BLUFF4 / BLUFF6）は掛けない（表がもう多人数の卓の答えなので）。
      // 掛けるのは性格・搾取のずらし（raw）と順位の重み（ICM）の分だけ
      const cp = pairNode ? (c.raw.callPre ?? c.raw.call ?? 0) + c.icmCallK : callPre;
      const bl = pairNode ? (c.raw.bluff || 0) + (c.raw.bluffPre || 0) - (c.press > 0 ? (adj.icmK || ICM_K)[2] * c.press : 0) : adj.bluff;
      if (!first && cp < 0) move('f', 'c', -cp * 8);
      if (!first && cp > 0) move('c', 'f', cp * 8);
      if (!first && bl > 0 && toOf[rk] != null) move('f', rk, 0.15 * bl);
      if (!first && bl < 0) move(rk, 'c', -0.3 * bl * (pct > 0.1 ? 1 : 0));
      // 表の額と違う額の上げを受けたとき（測定用 adj.offSize6。2026-12-06、9 回目）: 表は 1 つの額しか持たないので、相手の上げを
      // 「降りれば相手のブラフが得になる割合」= 足した額 ÷（足した額 + 上げの前のポット）の比で、降りる分を受ける分へ（大きい上げなら逆へ）移す
      if (pairNode && adj.offSize6 && mw.path.endsWith('r') && toCall > 0) {
        const parent = mw.nodeOf(mw.p, mw.q, mw.path.slice(0, -1)), tr = parent && parent.acts.find(a => a[0] === 'r');
        const h = st.history.filter(x => x.street === 0 && x.type === 'raise').pop();
        if (tr && h) {
          const prev = h.to - h.add, before = pot - h.add, alpha = r => r / (r + before);
          const sc = alpha(h.add) / alpha(Math.max(1, tr[1] * bb - prev));
          if (sc < 1) move('f', 'c', (1 - sc) * adj.offSize6);
          else if (sc > 1) move('c', 'f', (1 - 1 / sc) * adj.offSize6);
        }
      }
      const depth = pairNode ? pairNode.depth : tab.depth;
      c.info.source = 'presolved'; c.info.depth = depth; c.info.table6 = true; if (pairNode) c.info.pair6 = true;
      const word = { f: 'フォールド', c: 'コール', r: 'レイズ', a: 'オールイン' };
      // 表の上げの額が実際にはオールインになる（残りの 4 割以上）ときは、理由の行も「オールイン」と書く（棒と食い違わないように。9 回目）
      let rTo = null;
      if (toOf.r != null) { rTo = round10(Math.max(toOf.r * bb, first ? 0 : st.currentBet * 2.5)); if (rTo >= 0.4 * myTotal) rTo = la.maxTo; if (rTo >= la.maxTo) word.r = 'オールイン'; }
      if (first && adj.open !== 0) what += `（ずらした後はおよそ ${pc(Math.min(1, tab.openFreq[myPos] * (1 + adj.open)))}）`;
      if (pairNode) c.notes.push(`${mw.n} 人卓・${depth}bb の組の表（最初に入った人の範囲を入る範囲の表で固定し、入った人と後ろの 1 人だけの 2 人のゲームとして解いた均衡。ほかの人は降りたものとし、フロップ以降は勝率で近似）。${what}。この局面に来る手全体では：${wholeLine(acts, pairNode.freq, word)}`);
      else c.notes.push(`${mw.n} 人卓・${tab.depth}bb の表（3 人目は入らない・フロップ以降は勝率で近似、と縮めたゲームを解き、実戦の計測に合わせて調整したもの。本当の均衡とは限らない）。${what}`);
      c.notes.push(handLine(c, cls, acts, pr, by, toCall > 0 ? word : { ...word, c: 'チェック', f: 'チェック' }));
      // 文言だけ（2026-12-06、9 回目の画面の確認）: 表がほとんど通らない局面だと書き添える。頻度は変えない。
      // (1) 自分の手が、ここまでの自分の打ち方では表がほぼ選ばない手（範囲の外。10 回目から表の答えはその節の相手のレンジへの最良応答で埋めてある。src/solver/pair6.js の最後）
      // (2) 相手のここまでの打ち方（この額の 3 ベットなど）が、表ではほぼ選ばれない（25bb の表の小さい 3 ベットは、どの組でも来る手が 0.5% 未満）
      if (pairNode && mw.w) {
        const nc = k => (Math.floor(k / 13) === k % 13 ? 6 : Math.floor(k / 13) > k % 13 ? 4 : 12);
        const opp = seat === mw.p ? mw.q : mw.p, ow = opp >= 0 && opp !== seat ? mw.w[opp] : null, myW = mw.w[seat];
        const reach = w => (w ? w.reduce((s, x, k) => s + x * nc(k), 0) / 1326 : 1), oppReach = reach(ow);
        // 10 回目から、表がほぼ選ばない上げ（25bb の小さい 3 ベットなど）は、表を作るときに同じ節のよく選ぶ上げ（オールイン）を選ぶ手と読み替えて先を解き直してある（mw.subbed）
        const sb = mw.subbed || [];
        if (sb.includes(opp)) c.notes.push('相手のここまでの打ち方（この額の上げ）は、表ではほとんど選ばない筋です（表ではこの上げはオールインで打つ）。相手のレンジを「表でオールインの上げを選ぶ手」と読み、その範囲を相手にこの額の先を解き直した答えです');
        else if (sb.includes(seat)) c.notes.push('自分のここまでの打ち方（この額の上げ）は、表ではほとんど選ばない筋です（表ではこの上げはオールインで打つ）。自分のレンジを「表でオールインの上げを選ぶ手」と読み、この額の先を解き直した答えです');
        else if (reach(myW) < 0.005) c.notes.push('自分のここまでの打ち方（この額の上げ）は、表ではほとんど選ばない筋です。この局面の表の答え（上の「全体では」も）は、ほぼ来ない手について解いたものなので、目安にとどまります');
        else if (oppReach < 0.005) c.notes.push('相手のここまでの打ち方（この額の上げ）は、表ではほとんど選ばない筋です。この局面の表の答えは、ほぼ来ない手を相手にして解いたものなので、目安にとどまります');
        if (myW && myW[cls] < 0.01 && reach(myW) >= 0.005) c.notes.push(`このハンド（${className(cls)}）は、ここまでの自分の打ち方では表がほとんど選ばない手（この局面に来る範囲の外）です。上の答えは、この局面の相手のレンジと、その先の相手の表の打ち方に対して一番得な手（最良応答）を、表のゲーム（フロップ以降は勝率で近似）の中で計算したものです`);
      }
      if (rTo != null) c.add('raise', by.r, rTo);
      if (by.a > 0) c.add('raise', by.a, la.maxTo);
      if (toCall > 0) { c.add('call', by.c); c.add('fold', by.f); } else c.add('check', by.c + by.f);
      return;
    }
  }

  if (limpResp(c, pf, cls, pct)) return;
  if (icmPf(c, pf, cls, pct)) return;

  if (pf.raises === 0) {
    // 上げられない（残りが受ける額以下。受ける = オールイン）ときも同じ計算で、答えは「受ける／降りる」になる
    if (effBB <= 10 && (la.canRaise || toCall > 0)) {
      // 3 人以上のショートスタック: 後ろの各人が均衡のコール範囲（を少し絞ったもの）で受けるとして、プッシュの期待値を出す
      // u(自分の増減, 相手, 相手の増減) = 降りた場合と比べた値（bb 換算）。賞金が 2 人以上に出る卓では賞金の取り分（ICM）で測る
      const payouts = payoutsOf(st);
      const base = st.players.map(q => (q.out ? 0 : q.stack));
      // 来るブラインド（FGS。上の fgsOf）: ハンドの後のチップに、この後のブラインドの出入りを足してから ICM に通す
      const fg = fgsOf(st, adj), ord = fg ? seatsAfter(st, st.bbSeat) : null;
      const at = (dMe, o, dO) => {
        const v = base.slice(); v[seat] += dMe; if (o) v[o.seat] += dO;
        if (fg) { const w = blindFlow(ord.map(s => v[s]), fg.H, fg.ahead); ord.forEach((s, i) => { v[s] = w[i]; }); }
        return icm(v, payouts)[seat];
      };
      // 相手が全員オールイン済み（残りのチップ 0）だと ICM の 1bb の値打ちが 0 になり、期待値が NaN・答えが空になって CPU が止まった（2026-12-07 に tools/fgs.js で見つけた。
      // SB の番で、BB が 1bb に足りないオールイン・もう 1 人がオールインでコール済みの局面）。そのときはチップで測る
      const unitIcm = payouts.length > 1 && st.players.filter(q => !q.out).length > 2 ? (at(bb, null, 0) - at(-Math.min(bb, me.stack), null, 0)) / 2 : 0;
      const useIcm = unitIcm > 1e-9;
      const eFold = useIcm ? at(0, opps[0], pot) : 0, unit = unitIcm;
      const u = (dMe, o, dO) => (useIcm ? (at(dMe, o, dO) - eFold) / unit : dMe / bb);
      // 後ろの人が受ける範囲: 3〜6 人のプッシュ/フォールドの表（位置ごとの均衡の近似）があればそれを使う。無ければ 1 対 1 の均衡の受ける率を絞ったもの
      const act = seatsAfter(st, st.bbSeat), myPos = act.indexOf(seat);
      // 表はチップの損得だけの均衡なので、順位の重みが入る卓（相手が表より固く受ける）では使わない: 測ると表を使うほうが約 1 bb/100 損だった（adj.pf6Icm で強制できる。測定用）
      const t6 = adj.noPf6 || adj.noPf6Push || pf.limpers || (useIcm && !adj.pf6Icm) ? null : pushFold6(act.length, effBB);
      if (t6) c.info.pf6 = t6.depth;
      const xs = opps.map(o => {
        const S = Math.min(myTotal, o.stack + o.bet);
        const cp = Math.min(1, callFreq(S / bb) * (o.seat === st.bbSeat ? 0.9 : 0.7) * (adj.widen[o.seat] || 1));
        const t6o = t6 && t6.call[myPos] && t6.call[myPos][act.indexOf(o.seat)];
        const cw = t6o ? (adj.widen[o.seat] > 1 ? t6o.map(v => Math.min(1, v * adj.widen[o.seat])) : t6o) : classWeights({ top: cp });
        const p = rangeProb(cls, cw), eq = eqVsRange(cls, cw);
        return { p, ev: eq * u(pot + S - o.bet, o, -(S - o.bet)) + (1 - eq) * u(-(S - me.bet), o, pot + S - me.bet) };
      });
      const allFold = xs.reduce((a, x) => a * (1 - x.p), 1);
      let ev = allFold * u(pot, null, 0), used = allFold;
      for (const x of xs) { const p1 = x.p * allFold / Math.max(1e-9, 1 - x.p); ev += p1 * x.ev; used += p1; }
      ev += Math.max(0, 1 - used) * Math.min(...xs.map(x => x.ev));
      const evBB = ev - (la.canCheck ? 0.3 : 0);
      if (useIcm) c.notes.push('期待値は賞金の取り分（ICM）で測って bb に直した値。飛ぶと賞金圏を逃すので、チップだけの計算より慎重になる');
      const p = sig((evBB + adj.open * 0.5) / 0.12);
      c.info.source = 'pushfold';
      if (useIcm && !pf.limpers) fgsNote(c, pct, fg);
      c.notes.push(`有効スタック ${effBB.toFixed(1)}bb。オールインの期待値は降りるのに比べて ${evBB >= 0 ? '+' : ''}${evBB.toFixed(2)}bb（後ろ ${opps.length} 人が${t6 ? `、${act.length} 人・${t6.depth}bb のプッシュ/フォールドの表の範囲` : '均衡に近い範囲'}で受けると仮定）`);
      // 全員が降りる確率（2026-12-16。スポット練習の 3〜6 人の答えと同じ見方。オールインが得になる理由の大きな部分なので、見えるようにする）
      if (opps.length) c.notes.push(`この手だと後ろ ${opps.length} 人が全員降りるのは ${pc(allFold)}（そのときは場の ${(pot / bb).toFixed(1)}bb を取る）`);
      if (la.canRaise) c.add('raise', p, la.maxTo);
      else { c.notes.push('残りが受ける額以下なので、受ける（コール）がそのままオールインになる'); c.add('call', p); }
      c.add(alt, 1 - p);
      return;
    }
    const isBB = la.canCheck;
    const thr = (isBB ? 0.14 : openPct(k, pf.hu) * (pf.hu ? c.P.huOpenMul : 1)) * (1 + adj.open) * (pf.limpers && !isBB ? 0.8 : 1);
    const pR = softTop(pct, thr, 0.04);
    let to = isBB ? bb * (3 + pf.limpers) : seat === st.sbSeat && !pf.hu ? bb * 3 : bb * (pf.hu ? 2 : 2.2) + pf.limpers * bb;
    to = round10(to);
    if (to >= 0.4 * myTotal) to = la.maxTo;
    c.notes.push(`${isBB ? 'BB からレイズする範囲' : 'この位置から最初にレイズする範囲'}：上位 ${pc(Math.min(1, thr))}`);
    c.add('raise', pR, to);
    if (isBB) c.add('check', 1 - pR);
    else if (seat === st.sbSeat) {            // SB は半額で参加できるので、弱すぎない手は時々コールで入る
      const pL = pct < (pf.hu ? 0.95 : 0.7) ? (pf.hu ? 0.5 : 0.6) : 0;
      c.add('call', (1 - pR) * pL); c.add('fold', (1 - pR) * (1 - pL));
    } else c.add('fold', 1 - pR);
    return;
  }

  // レイズを受けている
  let vw = classWeights(pf.range[villain.seat], adj.widen[villain.seat] || 1);
  // 短いスタックが最初にオールインしてきた（前に誰も入っていない）ときは、相手の範囲を 3〜6 人のプッシュ/フォールドの表から取る
  if (!adj.noPf6 && !adj.noPf6Vs && !pf.hu && pf.raises === 1 && !pf.limpers && villain.allIn) {
    const act = seatsAfter(st, st.bbSeat), vp = act.indexOf(villain.seat), t6 = pushFold6(act.length, villain.total / bb);
    if (t6 && t6.push[vp]) {
      const w = adj.widen[villain.seat] || 1;
      vw = w > 1 ? t6.push[vp].map(v => Math.min(1, v * w)) : t6.push[vp];
      c.info.pf6 = t6.depth; c.pf6Call = t6.call[vp] && t6.call[vp][act.indexOf(seat)];
      c.notes.push(`相手は ${(villain.total / bb).toFixed(1)}bb を最初にオールイン。範囲は ${act.length} 人・${t6.depth}bb のプッシュ/フォールドの表（均衡の近似）から取る`);
    }
  }
  const eq = eqVsRange(cls, vw), po = toCall / (pot + toCall);
  const behind = opps.filter(o => !o.allIn && !o.acted && o !== villain).length;
  const order = seatsAfter(st, st.button);
  const ip = order.indexOf(seat) > order.indexOf(villain.seat);
  // 勝率のうち実際に取れる割合。位置が悪いと減り、弱い手ほど減る（当たっても小さくしか勝てず、外れると降ろされる）
  const R = (ip ? 1 : 0.9) * (c.P.rLo + 0.35 * (1 - pct));
  c.info.eq = eq; c.info.potOdds = po;
  // 範囲の大きさ: プッシュ/フォールドの表から取ったときは、その表の範囲の大きさ（組み合わせの数の重み付き）を出す（2026-12-16。前は表を使っても読みの範囲の「上位 X%」を出していて、勝率の計算に使った範囲と食い違っていた）
  const topShown = c.info.pf6 ? vw.reduce((a, v, k) => a + v * CLASS_NCOMBOS[k], 0) / 1326 : Math.min(1, pf.range[villain.seat].top * (adj.widen[villain.seat] || 1));
  c.notes.push(`相手の推定範囲（${c.info.pf6 ? '全体の' : '上位'} ${pc(topShown)}）に対する勝率 ${pc(eq)}`);
  c.notes.push(`コールに必要な勝率（ポットオッズ）${pc(po)}`);

  if (st.currentBet >= 0.4 * myTotal || !la.canRaise) {
    // 実質オールインの勝負: 勝率が必要勝率を上回るかどうか（トーナメントなので少し上乗せ）
    // 賞金が 2 人以上に出る卓では、チップではなく賞金の取り分（ICM）で必要勝率を出す
    const payouts = payoutsOf(st);
    let need = po + 0.02 + 0.02 * behind + callPre;
    if (payouts.length > 1 && st.players.filter(q => !q.out).length > 2) {
      const nIcm = icmCallNeed(st.players.map(q => (q.out ? 0 : q.stack)), payouts, seat, villain.seat, pot, toCall);
      need = nIcm + 0.02 * behind + callPre;
      c.info.icmNeed = nIcm;
      c.notes.push(`賞金に直した必要勝率（ICM）${pc(nIcm)}。チップだけなら ${pc(po)}。負けると賞金圏を逃す分だけ厳しくなる`);
    } else if (c.pf6Call && !adj.noPf6Call && behind === 0 && Math.abs(myTotal - villain.total) <= 0.35 * villain.total) {
      // 順位の重みが無く、スタックがほぼ同じなら、受ける側もプッシュ/フォールドの表（均衡の近似）の頻度で受ける
      const p = Math.max(0, Math.min(1, c.pf6Call[cls] - callPre * 8));
      c.info.source = 'pushfold';
      c.notes.push(`受ける側の表では、このハンドは ${pc(c.pf6Call[cls])} でコール`);
      c.add('call', p); c.add('fold', 1 - p);
      return;
    } else c.notes.push(`残りスタックの大半を賭ける判断。上乗せ込みの必要勝率 ${pc(need)}`);
    const p = sig((eq - need) / 0.02);
    c.add(la.canRaise && !villain.allIn ? 'raise' : 'call', p, la.maxTo); c.add('fold', 1 - p);
    return;
  }
  const need = po + (pf.raises === 1 ? c.P.needBB + (seat === st.bbSeat ? 0 : 0.07) : c.P.need3) + 0.02 * behind + callPre;
  let pC = sig((eq * R - need) / 0.02);
  // 測定用（adj.def3。既定なし。2026-12-06、8 回目）: 3 人以上に配られたハンドで、自分が入った後に 3 ベットを受けたとき、
  // 自分の入った範囲の中の強さ q（上位ほど 1）が「相手が足した額 ÷ ポット」（これより多く降りると、相手はどの 2 枚で 3 ベットしても得）を超える手は受ける、を def3 の重みで混ぜる
  if (adj.def3 > 0 && pf.raises === 2 && !pf.hu && pf.range[seat] && pf.range[seat].label === 'open' && behind === 0) {
    const lr = st.history.filter(h => h.street === 0 && h.type === 'raise').pop(), top = Math.max(0.01, pf.range[seat].top);
    const q = Math.max(0, 1 - pct / top), fs = Math.min(0.9, lr.add / pot);
    const floor = adj.def3 * sig((q - fs) / 0.04);
    if (floor > pC + 0.005) c.notes.push(`3 ベットに降りすぎない：自分が入った範囲の強い側 ${pc(1 - fs)} は受けるか上げ返す（相手が足した額 ÷ ポット = ${pc(fs)} より多く降りると、相手はどの 2 枚で 3 ベットしても得になる）。このハンドは入った範囲の上から ${pc(1 - q)} の位置`);
    if (floor > pC) pC = floor;
  }
  let pRaise, to;
  if (pf.raises === 1) {
    const thr3 = Math.max(0.035, 0.33 * pf.range[villain.seat].top) * (1 + adj.open * 0.5);
    const p3 = softTop(pct, thr3, 0.015) * 0.85;
    const pb = (isSuited(cls) || !c.P.pb3Suited) && pct > thr3 && pct < c.P.pb3Max ? c.P.pb3 * Math.max(0, 1 + adj.bluff + (adj.bluffPre || 0)) : 0;
    pRaise = p3 + (1 - p3) * pb * (1 - pC * 0.5);
    to = round10(st.currentBet * (ip ? 3 : 3.6));
    c.notes.push(`3 ベットで攻める範囲：上位 ${pc(thr3)}（＋スーテッドの一部でブラフ）`);
  } else {
    pRaise = softTop(pct, pf.raises === 2 ? 0.03 : 0.018, 0.01) * 0.9;
    to = round10(st.currentBet * 2.3);
  }
  if (to >= 0.35 * myTotal) to = la.maxTo;
  c.add('raise', pRaise, to); c.add('call', (1 - pRaise) * pC); c.add('fold', (1 - pRaise) * (1 - pC));
}

// 3〜6 人卓で 1 人がリンプで入った後の答え（後ろの人の 降りる / コール / 上げる、BB の チェック / 上げる、上げた後に上げ返されたとき）を、
// リンプする人の範囲 2 通り（強い手を混ぜる型・弱い手だけの型）のどちらにも大きく取られないように解いた表（src/data/limp6.js、tools/gen-limp6.js）で打つ。
// 2026-12-06、9 回目。adj.limp6 = 1 で使う（測定用。既定は LIMP6）
export const LIMP6 = 0;
function limpResp(c, pf, cls, pct) {
  const { st, seat, adj, la, raw } = c;
  if (!(adj.limp6 ?? LIMP6) || pf.hu || pf.limpers !== 1 || pf.raises > 2 || adj.noTable) return false;
  const m = limpNode(st, seat);
  if (!m) return false;
  const { node } = m, pr = node.prob(cls), by = { f: 0, c: 0, r: 0, a: 0 }, toOf = {};
  node.acts.forEach((a, i) => { by[a[0]] += pr[i]; toOf[a[0]] = a[1]; });
  const move = (from, to, share) => { const x = by[from] * Math.max(0, Math.min(1, share)); by[from] -= x; by[to] += x; };
  const first = m.path === '', rk = toOf.r != null ? 'r' : 'a';
  // 性格・搾取・順位の重みのずらし: 最初は入る広さ（open）で上げる側の境目を動かす。上げ返された後は受けの軽さ・ブラフ
  if (first) { const o = (raw.open || 0) - (c.press > 0 ? (adj.icmK || ICM_K)[0] * c.press : 0); if (o > 0) move(la.canCheck ? 'c' : 'f', rk, o * 0.5); if (o < 0) move(rk, la.canCheck ? 'c' : 'f', -o); }
  else {
    const cp = (raw.callPre ?? raw.call ?? 0) + c.icmCallK;
    if (cp < 0) move('f', 'c', -cp * 8); if (cp > 0) move('c', 'f', cp * 8);
  }
  const word = { f: 'フォールド', c: la.toCall > 0 ? 'コール' : 'チェック', r: 'レイズ', a: 'オールイン' };
  c.info.source = 'presolved'; c.info.depth = m.depth; c.info.limp6 = true;
  const posName = i => (i === m.n - 1 ? 'BB' : i === m.n - 2 ? 'SB' : i === m.n - 3 ? 'BTN' : `${i + 1} 番目`);
  c.notes.push(`${m.n} 人卓・${m.depth}bb のリンプへの答えの表（${posName(m.pos[m.L])}のリンプに${posName(m.pos[seat])}が答える。リンプする人の範囲は分からないので、強い手を混ぜる型と弱い手だけの型の両方を相手に、フロップ以降は勝率で近似して解き、どちらにも大きく取られない混ぜ方にしたもの）。${first ? '' : '上げ返された局面。'}この局面に来る手全体では：${node.acts.map((a, i) => `${word[a[0]]} ${pc(node.freq[i])}`).join(' / ')}`);
  c.notes.push(handLine(c, cls, node.acts, pr, by, word));
  if (toOf.r != null) { let to = round10(toOf.r * st.bb); if (!first) to = Math.max(to, round10(st.currentBet * 2.3)); if (to >= 0.4 * (c.me.stack + c.me.bet)) to = la.maxTo; c.add('raise', by.r, to); }
  if (by.a > 0) c.add('raise', by.a, la.maxTo);
  if (la.toCall > 0) { c.add('call', by.c); c.add('fold', by.f); } else c.add('check', by.c + by.f);
  return true;
}

// 3 人以上・賞金が 2 人以上に出る卓で、全員の実効スタックが 10bb 以下（2 番目に大きいスタックが 10bb 以下）のときのプッシュ/フォールド（2026-12-06、8 回目）。
// 各自のスタックのまま賞金の取り分（ICM）で解いた均衡の近似（icmpf.js。仮想プレイ）の頻度で、最初に入る（オールインか降りる）・1 人のオールインを受ける（受けるか降りる）。
// 前の作り（入る側は「後ろが 1 対 1 の均衡の受ける率を絞った範囲で受ける」と仮定した期待値、受ける側はチップだけの表の押す範囲に対する ICM の必要勝率）は、
// 6 人トーナメントの局面で、入るのが狭すぎ（3 人で最初の位置 14% 対 29%、SB 46% 対 80%）・受けるのが広すぎ（BB 45〜47% 対 25〜39%）で、
// 1 人だけ最良応答に替えると 1 席 1 ハンドあたり賞金の 2.9‰（3 人）・1.5‰（4 人）・1.3‰（5 人）取られた（tools/icm-pf.js）。docs/仕様書.md 7 章「8 回目」。
// 表の筋の外（リンプがある、2 人目が受けた後、オールインでない上げ）は前の作り。adj.icmPf = 0 で前の作り（測定用）
export const ICMPF_MAXBB = 10;
// 来るブラインドを降りる価値に入れる（2026-12-07。icmpf.js の blindFlow）: 3 人以上・賞金の圧ありのプッシュ/フォールドで、ハンドの後の値を
// 「この後 FGS ハンド分のブラインドを払い、ポットを等分した後のチップの ICM」で測る。0 で前の作り（1 ハンドを切り離して ICM）。adj.fgs で替えられる（測定用）。
// st.blindsAhead（この後のハンドの BB の大きさ。このハンドの BB = 1。無ければ全部 1）があれば、レベルが上がる分も入れる
export const FGS = 0;
export function fgsOf(st, adj = {}) {
  const H = adj.fgs ?? FGS;
  return H > 0 ? { H, ahead: (st.blindsAhead || []).slice(0, H) } : null;
}
// 自分が BB を払うまでのハンド数（このハンドの打つ順で 0 = 最初に打つ人なら 1。SB は n−1、BB は n）と、その間に降り続けたときのスタック（bb）
function blindsAheadLine(st, seat, fgs) {
  const order = seatsAfter(st, st.bbSeat), n = order.length, pos = order.indexOf(seat);
  if (n < 3 || pos < 0 || pos >= n - 1) return null;
  const k = pos === n - 2 ? n - 1 : pos + 1, ahead = st.blindsAhead || [];
  let left = (st.players[seat].stack) / st.bb;   // 降りたときに残る分（SB はもう払った後）
  for (let h = 0; h < k; h++) { const b = ahead[h] ?? 1, i = (pos + n - 1 - h) % n; if (i === n - 1) left -= b; else if (i === n - 2) left -= b / 2; }
  return { k, left: Math.max(0, left), up: ahead.slice(0, k).some(b => b > 1.001) };
}
// ヒントの行: BB まであと何ハンドか、降り続けると BB を払った後に何 bb 残るか。FGS が入っていれば、答えがそれを入れて測ったものだと書く。
// 自分のスタックが FGS_LINE_BB 以下で、最初に入る判断（前が全員降りた）のときだけ。利用者の案の「残りのハンドの中でこの手が一番良い確率」も添える
// （BB の前に選べる残りのハンドに、この手より上の手（上位 pct）が 1 回も来ない確率 (1 − pct)^m。判断の基準ではなく目安）
// FGS_LINE = 1: FGS を切っていても行を出す（数字は事実なので出す。答えはこれで決めていない、と添える）。adj.fgsLine 0 で出さない
export const FGS_LINE_BB = 6, FGS_LINE = 1;
function fgsNote(c, pct, fgs) {
  const { st, seat, adj } = c;
  if (!(fgs || (adj.fgsLine ?? FGS_LINE)) || st.startStacks[seat] / st.bb > FGS_LINE_BB) return;
  const b = blindsAheadLine(st, seat, fgs);
  if (!b) return;
  const m = b.k - 1, best = Math.pow(1 - Math.min(1, pct), m);
  const head = b.k === 1 ? '次のハンドで BB を払う' : `BB を払うまであと ${b.k} ハンド`;
  c.info.blindsAhead = { k: b.k, left: b.left, best };
  c.notes.push(`${head}${b.up ? '（途中でブラインドが上がる）' : ''}。ここから降り続けると、BB を払った後の残りは ${b.left.toFixed(1)}bb`
    + (m > 0 ? `。それまでに選べるのはあと ${m} ハンドで、その中にこの手より良い手が 1 回も来ない確率は ${pc(best)}（目安）` : '。BB の前に選べるハンドはもう無い')
    + (fgs ? `。この答えは、降りた後の値を、この後 ${fgs.H} ハンドのブラインドを払った後のスタックで測っている（降りても待つほど削られる分を入れた）`
      : '。答え（棒）はこの数字では決めていない（待つ間にほかの人が先に飛んで順位が上がる分もあるため）'));
}
function icmPf(c, pf, cls, pct) {
  const { st, seat, adj, raw, la } = c;
  if (adj.icmPf === 0 || pf.limpers || pf.hu) return false;
  const payouts = payoutsOf(st), alive = st.players.filter(q => !q.out);
  if (payouts.length < 2 || alive.length < 3) return false;
  const order = seatsAfter(st, st.bbSeat), n = order.length, S = order.map(s => st.startStacks[s] / st.bb);
  if (S.slice().sort((a, b) => b - a)[1] > ICMPF_MAXBB) return false;
  const acts = st.history.filter(h => h.street === 0 && h.type !== 'post'), raises = acts.filter(h => h.type !== 'fold');
  const me = order.indexOf(seat);
  let p = -1;
  if (raises.length === 0) { if (me >= n - 1 || !la.canRaise) return false; }
  else if (raises.length === 1 && raises[0].type === 'raise' && raises[0].allIn) p = order.indexOf(raises[0].seat);
  else return false;
  const fgs = fgsOf(st, adj), sol = icmPushFold(S, payouts, undefined, fgs);
  // 性格・搾取のずらし（open・call）は、強さの順で範囲の境目を動かす（強い手は残す）
  const shift = (w, k) => { if (!k) return w[cls]; const t = shareOf(w) * Math.max(0, 1 + k), x = softTop(pct, t, 0.04); return k > 0 ? Math.max(w[cls], x) : Math.min(w[cls], x); };
  const where = ['最初に打つ人', '2 番目', '3 番目', '4 番目'];
  const posName = i => (i === n - 1 ? 'BB' : i === n - 2 ? 'SB' : i === n - 3 ? 'BTN' : where[i] || `${i + 1} 番目`);
  c.info.source = 'pushfold'; c.info.icmPf = true;
  // 上の「順位の重み：…少し固く打つ」は係数で寄せる作りの説明なので、賞金の取り分で直接解いたこの答えの説明に差し替える
  const pi = c.notes.findIndex(t => t.startsWith('順位の重み：'));
  if (pi >= 0) c.notes[pi] = `順位の重み：スタックを失う痛みは、同じ額を得る嬉しさの ${(1 + c.press).toFixed(2)} 倍（賞金は上位 ${payouts.length} 人だけ）。下の答えはそれを係数で寄せずに、賞金の取り分（ICM）で直接計算したもの`;
  c.notes.push(`${n} 人・スタック ${S.map(x => x.toFixed(1)).join(' / ')}bb（打つ順）。全員がプッシュかフォールドの深さなので、各自のスタックのまま賞金の取り分（ICM）で解いたゲーム（誰かが受けたら残りは降りる、と縮めたもの）の均衡の近似で打つ`);
  if (p < 0) {
    fgsNote(c, pct, fgs);
    const w = sol.push[me], x = shift(w, raw.open || 0);
    c.notes.push(`${posName(me)}から最初にオールインで入る範囲は全体の ${pc(shareOf(w))}。このハンドは ${pc(x)} でオールイン`);
    c.add('raise', x, la.maxTo); c.add(la.canCheck ? 'check' : 'fold', 1 - x);
  } else {
    const w = sol.call[p][me], x = shift(w, -4 * ((raw.callPre ?? raw.call) || 0));
    c.notes.push(`${posName(p)}のオールインを、${posName(me)}が受ける範囲は全体の ${pc(shareOf(w))}（相手が入る範囲は全体の ${pc(shareOf(sol.push[p]))}）。賞金の圧があるので、チップだけの計算より固く受ける。このハンドは ${pc(x)} でコール`);
    c.add('call', x); c.add('fold', 1 - x);
  }
  return true;
}

// ---------- フロップ・ターン・リバーの 1 対 1: その場で解く ----------
// ターンはリバーまで通して解くので秒単位かかる（opts.solveTurn。画面では別スレッドから呼ぶ）。
// 双方のレンジは履歴からの推定（経験則）。その前提のもとでの均衡を CFR+ で求め、自分の手の頻度を返す。
function streetSolved(c) {
  const { st, seat, me, la, adj, opps, pot } = c, v = opps[0];
  const pf = readPreflop(st, !adj.noTable, !!adj.table6Resp, pfOpt(adj));
  const cr = adj.carry ? carried(c, v) : null;
  const mine = cr ? cr.mine : comboWeights(st, seat, null, 1, pf, c.tuneFor(seat)), theirs = cr ? cr.theirs : comboWeights(st, v.seat, null, adj.widen[v.seat] || 1, pf, c.tuneFor(v.seat));
  if (cr) c.info.carried = true;
  const my = comboIndex(me.hole[0], me.hole[1]);
  const prune = w => { let m = 0; for (const x of w) if (x > m) m = x; for (let i = 0; i < 1326; i++) if (w[i] < 0.02 * m) w[i] = 0; return m; };
  const count = w => w.reduce((n, x) => n + (x > 0 ? 1 : 0), 0);
  const mMax = prune(mine); prune(theirs);
  mine[my] = Math.max(mine[my], 0.05 * mMax);          // 推定レンジに無い手で来ていても、その手の答えは出す
  const owed = st.currentBet - me.bet, toCall = la.toCall;
  const order = seatsAfter(st, st.button).filter(s => !st.players[s].folded);
  const common = {
    board: st.board, ranges: [mine, theirs], pot: pot - (owed - toCall), toCall, stacks: [me.stack, v.stack],
    checked: toCall === 0 && order[order.length - 1] === seat,
    raises: st.history.filter(h => h.street === st.street && h.type === 'raise').length,
  };
  const r = st.street === 3
    ? solveRiver({ ...common, iters: Math.max(100, Math.min(c.iters >= 1000 ? 400 : 200, Math.round(330000 / (count(mine) + count(theirs))))) })
    : st.street === 2 ? solveTurn({ ...common, oop: order[0] === seat ? 0 : 1, keep: my, budgetMs: c.budget, maxHands: c.budget >= 2000 ? 300 : c.budget >= 600 ? 160 : 70 })
    : solveFlop({ ...common, oop: order[0] === seat ? 0 : 1, keep: my, budgetMs: c.budget, maxHands: c.budget >= 2000 ? 120 : c.budget >= 600 ? 90 : 45 });
  if (st.street === 1) c.notes.push('フロップは先を 1 段だけ読む近似（ターンの賭けまで解き、リバーの賭けは省く）');
  const probs = r.strategyFor(my);
  if (!probs) return false;
  if (c.memo) c.memo.last = r.policy ? { street: st.street, len: st.history.length, board: st.board.slice(), mine: mine.slice(), theirs: theirs.slice(), acts: r.actions, pol: r.policy() } : null;
  const eq = equityVsRanges(me.hole, st.board, [comboWeights(st, v.seat, me.hole, adj.widen[v.seat] || 1, pf, c.tuneFor(v.seat))], 300, c.rng);
  c.info.source = 'solved'; c.info.eq = eq; c.info.street = st.street;
  c.notes.push(`相手の推定レンジに対する勝率 ${pc(eq)}`);
  if (toCall > 0) { c.info.potOdds = toCall / (pot + toCall); c.notes.push(`コールに必要な勝率（ポットオッズ）${pc(c.info.potOdds)}`); }
  const word = { fold: 'フォールド', check: 'チェック', call: 'コール', bet: 'ベット', raise: 'レイズ' };
  const agg = {};
  r.actions.forEach((a, i) => { agg[a.kind] = (agg[a.kind] || 0) + r.rangeFreq[i]; });
  c.notes.push(`あなたの推定レンジ全体では：${Object.entries(agg).filter(([, p]) => p >= 0.005).map(([k, p]) => `${word[k]} ${pc(p)}`).join(' / ')}`);
  c.notes.push(`解の精度：均衡からの遠さはポットの ${(Math.max(0, r.exploitability) / pot * 100).toFixed(1)}%（${r.hands[0]} 通り 対 ${r.hands[1]} 通り${r.iterations ? `、${r.iterations} 回の反復` : ''}）`);
  // リバーとターンは各アクションの値も出す（相手が解どおりに打つとしたときの期待値。2026-12-16）。頻度が混ざる手は値がほぼ同じになる、が見える。
  // 値はこの判断の時点から数える（降りると ±0。ポットは取ったときに足す）。ターンは間引いた手の上での値（自分の手は keep で残る）
  let vals = null;
  if (st.street === 3 && r.nodeAt) { const nd = r.nodeAt([]), k = nd ? nd.index(my) : -1; if (k >= 0) vals = nd.valuesOf(k); }
  else if (st.street === 2 && r.rootValues) { const rv = r.rootValues(), k = rv.idx.indexOf(my); if (k >= 0) vals = rv.values[k]; }
  if (vals) {
    const v = vals, bb = st.bb || 1, best = Math.max(...v);
    const lab = a => a.kind === 'bet' || a.kind === 'raise' ? `${word[a.kind]} ${a.allIn ? 'オールイン' : `${Math.round(a.add / bb * 10) / 10}bb`}` : word[a.kind];
    c.notes.push(`各アクションの値（相手がこの解どおりに打つとき、この判断の時点から）：${r.actions.map((a, i) => `${lab(a)} ${v[i] >= 0 ? '+' : '−'}${Math.abs(v[i] / bb).toFixed(2)}bb${v[i] === best ? '（最大）' : ''}`).join(' / ')}${v.filter(x => best - x < 0.1 * bb).length > 1 ? '。値の差が 0.1bb 未満のアクションどうしは、解では混ぜて打つことが多い' : ''}`);
    c.info.values = r.actions.map((a, i) => ({ kind: a.kind, add: a.add, value: v[i] }));
  }
  r.actions.forEach((a, i) => {
    if (a.kind === 'bet' || a.kind === 'raise') c.add('raise', probs[i], a.allIn ? la.maxTo : me.bet + Math.max(10, Math.round(a.add / 10) * 10));
    else c.add(a.kind, probs[i]);
  });
  return true;
}

// 前に解いた局面（同じハンドの中）から、双方のレンジを引き継ぐ。自分が打ったアクションは解いた自分の頻度で、
// 直後の相手の応じ方は解いた相手の頻度でレンジを絞る。解に無い部分（次の回りで相手が先に打った分など）は経験則で足す。
function carried(c, v) {
  const m = c.memo && c.memo.last, st = c.st, hs = st.history;
  if (!m) return null;
  const a = hs[m.len];
  if (!a || a.seat !== c.seat || a.street !== m.street) return null;
  const pickAct = (acts, h) => {
    if (h.type !== 'raise') return acts.findIndex(x => x.kind === h.type);
    let best = -1, d = Infinity;
    acts.forEach((x, i) => { if (x.kind === 'bet' || x.kind === 'raise') { const e = Math.abs(x.add - h.add); if (e < d) { d = e; best = i; } } });
    return best;
  };
  const ia = pickAct(m.acts, a);
  if (ia < 0) return null;
  const mine = m.mine.slice(), theirs = m.theirs.slice(), n0 = m.pol.idx[0].length, n1 = m.pol.idx[1].length;
  applyPolicy(mine, m.board, m.pol.idx[0], m.pol.weight[0], k => m.pol.mine[ia * n0 + k]);
  let next = m.len + 1;
  const b = hs[next], rs = m.pol.resp[ia];
  if (b && rs && b.seat === v.seat && b.street === m.street) {
    const ib = pickAct(rs.acts, b);
    if (ib >= 0) { applyPolicy(theirs, m.board, m.pol.idx[1], m.pol.weight[1], k => rs.s[ib * n1 + k]); next++; }
  }
  const dead = new Uint8Array(52);
  for (const x of st.board) dead[x] = 1;
  for (let i = 0; i < 1326; i++) if (dead[COMBOS[i][0]] || dead[COMBOS[i][1]]) mine[i] = theirs[i] = 0;
  applyActions(mine, st, c.seat, next, c.tune); applyActions(theirs, st, v.seat, next, c.tune);
  let sm = 0, sv = 0;
  for (let i = 0; i < 1326; i++) { sm += mine[i]; sv += theirs[i]; }
  return sm > 0 && sv > 0 ? { mine, theirs } : null;
}

// ---------- フロップ以降 ----------
function postflop(c) {
  const { st, seat, me, la, adj, opps, pot } = c;
  // 測定用（2026-12-06、10 回目。既定なし）: adj.post3 = { min: 2, agg: {P の上書き}, call: {…} } で、プリフロップのレイズが min 回以上のポット（3 人以上に配られたハンド）だけ、
  // 自分がプリフロップの最後のレイズをした側（agg）か受けた側（call）かで基準戦略の係数（bluff・bluffAgg・pBetMid・margin など）を上書きする
  // 測定用（2026-12-06、10 回目。既定なし）: adj.huPost = k で、3 人以上に配られたハンドでも、プリフロップのレイズが k 回以上で相手が 1 人に減ったフロップ以降は、
  // 1 対 1 に配られたハンドと同じ先打ちの減らし方（SLOW_STRONG・SLOW_VALUE）と受けの上げ（RESP_BAND）で打つ（1 対 1 の解に合わせて決めた値を、2 人に減ったポットにも使う）
  c.huPost = !!(adj.huPost && c.pre && c.pre.n >= adj.huPost && opps.length === 1);
  // adj.huPostTune = 1 なら、そのときの読みも 1 対 1 の TUNE_HU にする（測定用）
  if (c.huPost && adj.huPostTune) c.tune = { ...TUNE, ...TUNE_HU, ...(adj.tune || {}) };
  // slowValue・slowStrong も書ける（その手番の adj に入る。slowStrong も街ごとの配列を受ける）
  if (adj.post3 && c.pre && c.pre.n >= (adj.post3.min ?? 2)) { const o = seat === c.pre.agg ? adj.post3.agg : adj.post3.call; if (o) { const { slowValue, slowStrong, ...pp } = o; c.P = { ...c.P, ...pp }; if (slowValue != null) adj.slowValue = slowValue; if (slowStrong != null) adj.slowStrong = slowStrong; } }
  const pf = readPreflop(st, !adj.noTable, !!adj.table6Resp, pfOpt(adj));
  const ranges = opps.map(o => comboWeights(st, o.seat, me.hole, adj.widen[o.seat] || 1, pf, c.tuneFor(o.seat)));
  const eq = equityVsRanges(me.hole, st.board, ranges, c.iters, c.rng);
  const s = st.street, nO = opps.length, toCall = la.toCall;
  // bluffMw / bluffHu = 相手が 2 人以上 / 1 人のときだけ足すずらし、bluffPre = プリフロップの 3 ベットのブラフだけ（どれも測定用に分けてある）
  const bluffMult = Math.max(0, 1 + adj.bluff + (opps.length > 1 ? adj.bluffMw || 0 : adj.bluffHu || 0));
  const lastAgg = st.history.filter(h => h.type === 'raise' && h.street < s).pop();
  const aggressor = lastAgg && lastAgg.seat === seat;
  c.info.eq = eq;
  c.notes.push(`相手${nO > 1 ? ` ${nO} 人` : ''}の推定レンジに対する勝率 ${pc(eq)}`);
  const betTo = f => { const to = me.bet + round10(f * pot); return to - me.bet >= 0.6 * me.stack ? la.maxTo : to; };

  // 測定用の「突く相手」（bot.js の STYLES.prober）だけが使うずらし。既定はどれも 0。
  // chkValue / chkBluff = 相手がこの回りでチェックしてきたときだけ、バリューの目安に足す値 / ブラフの倍率に足す値（罠を警戒してチェックで回す）
  // xBluff / xValue / xCall = 相手が自分から賭けてきた（toCall 0 からのベット）ときだけ、ブラフレイズに足す頻度 / 価値のレイズの目安から引く値 / 受けの上乗せに足す値
  const oppChecked = st.history.some(h => h.street === s && h.seat !== seat && h.type === 'check');
  const lastBet = st.history.filter(h => h.street === s && h.type === 'raise').pop();
  const firstBet = !!lastBet && lastBet.seat !== seat && lastBet.toCall === 0;
  if (toCall === 0) {
    if (!la.canRaise) { c.add('check', 1); return; }
    const vThr = [0.60, 0.50, 0.44][Math.min(nO, 3) - 1] + (s === 3 ? 0.03 : 0) + adj.value + (oppChecked ? adj.chkValue || 0 : 0);
    if (eq >= vThr) {
      let pBet = eq >= vThr + 0.18 ? (eq > 0.9 && s < 3 ? c.P.pBetStrong - 0.15 : c.P.pBetStrong) : 0.85;
      // 1 対 1 に配られたハンドで、強い手（バリューの目安 +0.18 以上）が自分から賭ける頻度を SLOW_STRONG だけ減らしてチェックに回す（2026-12-05 採用）。
      // 鏡合わせの洗い出し（tools/regret.js gto）で、自分から打つ強い手は「いつもチェック」のほうが 1 回 1〜3bb 得と出たため。docs/仕様書.md 7 章。
      // 減らしすぎると先に賭ける範囲から強い手が消え、上げ返してくる相手（STYLES.prober）に取られる。値は両方を測って決めた（SLOW_STRONG の説明）。
      // adj.slowStrong で替えられる（0 で元に戻る）。2026-12-06 の 3 回目から既定は −0.1（負 = 先打ちを増やす。SLOW_STRONG の説明）。
      // ふつうのバリューは SLOW_VALUE（adj.slowValue）だけ減らす（2026-12-06 から既定 0.4）
      const strong = eq >= vThr + 0.18, pBet0 = pBet;
      // SLOW_VALUE（adj.slowValue）は数か、街ごとの [フロップ, ターン, リバー]（2026-12-06、5 回目）
      const svx = adj.slowValue ?? SLOW_VALUE, sv = Array.isArray(svx) ? svx[s - 1] : svx;
      if (nO === 1 && (st.players.filter(q => !q.out).length === 2 || c.huPost)) pBet = Math.max(0, Math.min(1, pBet - (strong ? (Array.isArray(adj.slowStrong) ? adj.slowStrong[s - 1] : adj.slowStrong ?? SLOW_STRONG) : sv)));
      if (strong && pBet < pBet0 - 0.005) {
        // ヒントの理由: チェックが多いのは「弱い手に払わせる」ためではなく、スロープレイ（罠）のため。棒の頻度と理由が食い違わないように書き分ける（2026-12-05）
        c.notes.push(`強い手（勝率 ${pc(vThr + 0.18)} 以上）。1 対 1 では一部をチェックして、相手に賭けさせる（スロープレイ）。そのぶん先に賭ける頻度を ${pc(pBet0)} → ${pc(pBet)} に減らしてある。チェックの後に相手が賭けてきたら、受けるか上げ返す`);
        c.notes.push(pBet > 0.005 ? '全部をチェックにしないのは、先に賭ける範囲にも強い手を残すため（賭けが弱い手ばかりだと、読まれて上げ返される）。割合は計測で決めた経験則の値で、均衡とは限らない'
          : 'この設定では強い手は先に賭けない。先に賭ける範囲に強い手が無くなるので、読まれると上げ返される（経験則の値で、均衡とは限らない）');
      } else if (!strong && pBet < pBet0 - 0.005) {
        // ふつうのバリューを 1 対 1 で減らしたとき（SLOW_VALUE）。棒（チェックが多い）と理由が食い違わないように書き分ける（2026-12-06）
        c.notes.push(`バリューベットの目安（勝率 ${pc(vThr)} 以上）は満たすが、強い手（${pc(vThr + 0.18)} 以上）ほどではない。1 対 1 では先に賭ける頻度を ${pc(pBet0)} → ${pc(pBet)} に減らしてある`);
        c.notes.push('この強さで賭けると、相手が受けるのはこちらに勝っている手が多くなりやすく、降りるのはもともとこちらに負けている手になりやすい。1 対 1 をその場で解いた答えを多くの局面で平均すると、この強さはフロップとリバーで 6 割前後、ターンで 8 割強チェックしていた。賭ける頻度はその平均に街ごとに合わせてある（割合は経験則の値で、均衡とは限らない）');
      } else if (strong && pBet > pBet0 + 0.005) {
        // SLOW_STRONG が負（強い手の先打ちを増やす。2026-12-06 の 3 回目から既定）のとき
        c.notes.push(`強い手（勝率 ${pc(vThr + 0.18)} 以上）。弱い手に払わせる。1 対 1 では先に賭ける頻度を ${pc(pBet0)} → ${pc(pBet)} に増やしてある${pBet0 < c.P.pBetStrong - 0.005 ? `（勝率 90% を超える手は、フロップ・ターンでは元の頻度をほかの強い手の ${pc(c.P.pBetStrong)} より低くしてある）` : ''}`);
        c.notes.push('1 対 1 をその場で解いた答えを多くの局面で平均すると、この強さは 7〜8 割を自分から賭けていた。一部はチェックで残して、チェックの範囲にも強い手を置く（割合は経験則の値で、均衡とは限らない）');
      } else c.notes.push(`バリューベットの目安（勝率 ${pc(vThr)} 以上）を満たす。弱い手に払わせる${pBet < 0.995 ? `。${pc(1 - pBet)} はチェックで回し、チェックした範囲にも${strong ? '強い' : 'そこそこの'}手を残す（割合は経験則の値で、均衡とは限らない）` : ''}`);
      if (eq >= vThr + 0.18) addSplit(c, pBet, [[0.6, betTo(0.66)], [0.4, betTo(1)]]);
      else addSplit(c, pBet, [[0.5, betTo(0.33)], [0.5, betTo(0.66)]]);
      c.add('check', 1 - pBet);
    } else if ((adj.leadPol || 0) > 0 && s < 3 && nO === 1 && st.players.filter(q => !q.out).length === 2) {
      // 測定用（LEAD_POL の説明）。元の形（下の 2 つの枝）との重みつきの混ぜ
      const k = Math.min(1, adj.leadPol), kind = leadKind(me.hole, st.board), T = adj.leadTab ? { ...LEAD_POL, ...adj.leadTab } : LEAD_POL;
      let b = kind === 'air' ? T.air[s - 1][eq < 0.2 ? 0 : eq < 0.4 ? 1 : 2] : T[kind][s - 1];
      if (kind !== 'sd') b *= Math.max(0, bluffMult + (oppChecked ? adj.chkBluff || 0 : 0));
      b = Math.min(0.9, b);
      let old;
      if (eq >= vThr - 0.2) old = s < 3 ? c.P.pBetMid : 0.08;
      else { old = (aggressor ? c.P.bluffAgg : c.P.bluff)[s - 1] * Math.max(0, bluffMult + (oppChecked ? adj.chkBluff || 0 : 0)); if (s === 3 && eq > 0.2) old *= c.P.riverMid; old = Math.min(old, 0.9); }
      const pB = k * b + (1 - k) * old;
      c.notes.push(kind === 'sd' ? '自分の札で対になっている（ショーダウンで勝てることがある）。賭けると勝っている手にしか受けられにくいので、多くはチェックで安く見る'
        : kind === 'air' ? '役も引きも無い。チェックが基本で、一部をブラフで賭ける（ブラフが無いとバリューベットに降りられてしまう）'
        : '引きがある。チェックのほかに、一部で賭ける（降ろせれば今取れ、受けられても引きで勝てる）');
      c.notes.push(`1 対 1 では、賭けるのを「対になっていない手（何も無い手・引き）」に寄せ、対になった中くらいの手はチェックに回す（この手で賭ける割合 ${pc(pB)}。1 対 1 をその場で解いた答えを多くの局面で平均した値に合わせた経験則で、均衡とは限らない）`);
      if (kind === 'sd') c.add('raise', pB, betTo(0.33));
      else { const m = s < 3 ? [0.4, 0.4, 0.2] : [0.25, 0.45, 0.3]; addSplit(c, pB, [[m[0], betTo(0.33)], [m[1], betTo(0.66)], [m[2], betTo(1)]]); }
      c.add('check', 1 - pB);
    } else if (eq >= vThr - 0.2) {
      const pBet = nO === 1 && s < 3 ? c.P.pBetMid : 0.08;
      c.notes.push('中くらいの強さ。ポットを大きくせず、ショーダウンまで安く行きたい');
      c.add('raise', pBet, betTo(0.33)); c.add('check', 1 - pBet);
    } else {
      let b = (aggressor && nO === 1 ? c.P.bluffAgg : c.P.bluff)[s - 1] * Math.max(0, bluffMult + (oppChecked ? adj.chkBluff || 0 : 0)) / nO ** 1.5;
      if (s === 3 && eq > 0.2) b *= c.P.riverMid;
      b = Math.min(b, 0.9);
      // ブラフの額は、バリューベットが使う額の全部（1/3・2/3・ポット大）に散らす（2026-12-05）。
      // 以前はフロップとターンのポット大が強い手だけ、リバーの 1/3 がブラフなしで、額から強さが読めた。ずらしているかどうかも額の内訳から漏れていた
      // （tools/tell.js。docs/GTOは計算できるか.md）。adj.noSizeBal で元の額に戻して測れる。
      // 分けた 1 つずつが 1% 未満になる額は addSplit が残りの額にまとめる（2026-12-06、10 回目。前は finalize が落とし、多人数の b < 2.5% でブラフが 0 になっていた）
      const parts = adj.noSizeBal ? (s < 3 ? [[0.6, 0.33], [0.4, 0.66]] : [[0.6, 0.66], [0.4, 1]]) : (s < 3 ? [[0.4, 0.33], [0.4, 0.66], [0.2, 1]] : [[0.25, 0.33], [0.45, 0.66], [0.3, 1]]);
      // 理由に出す割合は、実際に残る賭けの割合（addSplit の戻り値。b 自体が 1% 未満なら 0）
      const bShown = addSplit(c, b, parts.map(([k, f]) => [k, betTo(f)]));
      c.notes.push(bShown >= 0.01 ? `弱い手。チェックが基本で、一定の頻度でブラフを混ぜる（ブラフが無いとバリューベットに降りられてしまう。この手で賭ける割合 ${pc(bShown)}${nO > 1 ? `。相手が ${nO} 人いるので、1 人のときより少ない` : ''}）`
        : '弱い手。チェック。この人数と状況では、ブラフをほとんど混ぜない設定になっている（CPU どうしの計測に合わせた値で、均衡とは限らない）');
      c.add('check', 1 - b);
    }
    return;
  }
  // 3〜4 人に配られたハンドは、フロップ以降の受けをもう少し固くする（CALLPOST4。2026-12-05、4 人卓 100bb で +2.3 ± 0.9 と +3.4 ± 1.0 bb/100、30bb は差なし。
  // docs/GTOは計算できるか.md「4 人卓でブラフがほぼ消えている」）。相手の賭けにブラフがほとんど無いことへの合わせ。adj.callPost4 で替えられる
  const nDealt = st.players.filter(q => !q.out).length, dealt34 = nDealt === 3 || nDealt === 4;
  // 深さはハンドの始めのスタック（自分と、配られた相手の一番大きいスタックの小さいほう）。街が進んでも変わらないように
  const deepPost = nDealt > 2 && Math.min(st.startStacks[seat], Math.max(...st.players.map((q, i) => (i !== seat && !q.out ? st.startStacks[i] : 0)))) / st.bb > CALLPOST_DEEP;
  const cp6 = adj.callPost6 ?? (deepPost ? CALLPOST6_DEEP : CALLPOST6), cp4 = adj.callPost4 ?? (deepPost ? CALLPOST4_DEEP : CALLPOST4);
  let po = toCall / (pot + toCall), margin = c.P.margin[s - 1] + 0.03 * (nO - 1) + adj.call + (nDealt > 2 ? cp6 : 0) + (dealt34 ? cp4 : 0) + (firstBet ? adj.xCall || 0 : 0);
  // 測定用（2026-12-06、10 回目。既定なし）: adj.sprMargin = k で、3 人以上に配られたハンドの受けの上乗せ（後の賭けの分）を、受けた後の SPR（残りの実効スタック ÷ 受けた後のポット）が k より小さいほど比例で減らす
  if (adj.sprMargin && nDealt > 2 && margin > 0) { const oMax = Math.max(...opps.map(o => o.stack + o.bet - me.bet)); const spr = Math.max(0, Math.min(me.stack - toCall, oMax - toCall)) / (pot + toCall); margin *= Math.min(1, spr / adj.sprMargin); }
  // 測定用（adj.icmExact）: 順位の重みを「係数 × 圧力」ではなく、このコールの賞金の期待値（ICM）から出した必要勝率に替える。
  // 後の回りの賭けは見ない（このコールで終わるとした計算）。ポットは賭けた相手が全部取るものとして近似する。
  if (adj.icmExact && c.press > 0) {
    const bettor = opps.reduce((x, o) => (o.bet > x.bet ? o : x), opps[0]);
    const nIcm = icmCallNeed(st.players.map(q => (q.out ? 0 : q.stack)), payoutsOf(st), seat, bettor.seat, pot, toCall);
    margin -= c.icmCallK; c.info.icmNeed = nIcm;
    c.notes.push(`賞金に直した必要勝率（ICM）${pc(nIcm)}。チップだけなら ${pc(po)}`);
    po = nIcm;
  }
  let pCont = sig((eq - po - margin) / 0.035);
  // 最小防衛頻度（1 対 1 のみ）。勝率の見積もりは「相手がどれだけブラフするか」の読みに頼るので、読みより多くブラフする相手には降りすぎる。
  // そこで読みと無関係に、自分のレンジの強い側から「ポット ÷（ポット＋ベット）」の割合までは必ず受ける。
  // これより多く降りると、相手はどんな 2 枚で賭けても得をする。フロップとターンは相手のブラフにも勝ち目が残るので、少しだけ多く降りてよい。
  const mdfW = Array.isArray(adj.mdf) ? adj.mdf[s - 1] : adj.mdf;      // 回りごとに強さを変えられる（測定用）
  if (nO === 1 && mdfW > 0) {
    const q = rangeRank(comboWeights(st, seat, null, 1, pf, c.tuneFor(seat)), st.board, me.hole);
    const foldShare = Math.min(0.8, (toCall / pot) * [1.2, 1.1, 1][s - 1]);
    const pMdf = mdfW * sig((q - foldShare) / 0.04);
    c.info.mdf = { rank: q, foldShare };
    c.notes.push(`自分のレンジの中での強さは下から ${pc(q)}。このベットには、レンジの下 ${pc(foldShare)} までしか降りられない（それ以上降りると、相手は何で賭けても得をする）`);
    if (pMdf > pCont) pCont = pMdf;
  }
  const pRv = la.canRaise && eq >= 0.82 + 0.04 * (nO - 1) - (firstBet ? adj.xValue || 0 : 0) ? 0.6 : 0;
  const pRb = la.canRaise && eq < po ? Math.min(0.9, (s < 3 ? 0.05 : 0.02) * bluffMult + (firstBet ? adj.xBluff || 0 : 0)) : 0;
  let to = st.currentBet + round10(0.75 * (pot + toCall));
  if (to - me.bet >= 0.4 * me.stack) to = la.maxTo;
  c.info.potOdds = po;
  c.notes.push(`コールに必要な勝率（ポットオッズ）${pc(po)}${margin > 0.005 ? `。後の賭けの分を見て ${pc(po + margin)} を目安にする` : ''}`);
  let pR = pCont * pRv + (1 - pCont) * pRb, pC = pCont * (1 - pRv), pF = (1 - pCont) * (1 - pRb);
  // 1 対 1 に配られたハンドで、その回りの最初の賭けを受けるとき: 上げる割合を勝率の帯で決める（RESP_BAND。説明は定数のところ）。
  // 上げない残りは、受ける / 降りるを元の pCont で分ける。突き（STYLES.prober）の xValue は帯を引く勝率を上にずらし、xBluff は必要勝率に届かない手に足す
  const kBand = adj.respBand ?? RESP_BAND;
  const nRaiseSt = st.history.filter(h => h.street === s && h.type === 'raise').length;
  if (kBand > 0 && la.canRaise && nO === 1 && (nDealt === 2 || c.huPost) && nRaiseSt === 1) {
    const draw = drawOf(me.hole, st.board);
    let r = respRaise(s, Math.min(1, eq + (firstBet ? adj.xValue || 0 : 0)), draw, adj.respTab ? { ...RESP_RAISE, ...adj.respTab } : RESP_RAISE);
    if (eq < 0.45) r *= bluffMult;
    if (firstBet && eq < po) r += adj.xBluff || 0;
    r = Math.min(1, r);
    const nR = r, nC = (1 - r) * pCont, nF = (1 - r) * (1 - pCont);
    pR = kBand * nR + (1 - kBand) * pR; pC = kBand * nC + (1 - kBand) * pC; pF = kBand * nF + (1 - kBand) * pF;
    if (pR >= 0.05) {
      c.notes.push(eq >= 0.78 ? `強い手。1 対 1 で賭けられたら、多くは上げて大きいポットにする（この強さで上げる割合 ${pc(pR)}。1 対 1 をその場で解いた答えを多くの局面で平均した値に合わせた経験則で、均衡とは限らない）`
        : draw && eq >= 0.2 ? `${draw === 'fd' ? 'フラッシュドロー' : draw === 'oesd' ? '両面のストレートドロー' : '片側のストレートドロー'}がある。受けるか降りるかだけでなく、一部で上げる（この手で ${pc(pR)}）。降ろせれば今取れ、受けられても引きで勝てる${eq < 0.5 ? '（セミブラフ）' : ''}。割合は 1 対 1 をその場で解いた答えの平均に合わせた経験則で、均衡とは限らない`
        : eq < po ? `受けるには勝率が足りない手の一部で上げる（ブラフのレイズ。この強さで ${pc(pR)}）。上げる手が強い手だけだと、上げたときに降りられてしまう。割合は 1 対 1 をその場で解いた答えの平均に合わせた経験則で、均衡とは限らない`
        : `受けられる強さの一部で上げる（この手で ${pc(pR)}）。上げる範囲を強い手とブラフだけにしない（読まれにくくする）。割合は 1 対 1 をその場で解いた答えの平均に合わせた経験則で、均衡とは限らない`);
    }
  }
  c.add('raise', pR, to);
  c.add('call', pC);
  c.add('fold', pF);
}
