// CPU どうしでトーナメントを回し、落ちないこと・チップが合うこと・性格ごとの平均順位を見る。
// 使い方: node tools/sim.js [トーナメント数 既定 100] [種]（環境変数 SOLVE=1 でリバーのソルバーも使う。SOLVE=2 でフロップとターンも。かなり遅くなる。BUDGET=200 で 1 回の解く時間をミリ秒で指定。ICMK='[0.5,0.08,0.8]' / ICMX=1 でバランスだけ順位の重みの入れ方を替える。GTOADJ='{"open":-0.3}' でバランスだけ固定のずらしを足す。ALLADJ='{"slowValue":0}' で全員に足す）
import { makeRng } from '../src/core/cards.js';
import { applyAction } from '../src/core/game.js';
import { createTournament, startHand, endHand, isOver, placings, prizeShares } from '../src/core/tournament.js';
import { Bot, STYLES } from '../src/ai/bot.js';
import { PAYOUTS } from '../src/ai/icm.js';

if (process.env.ICMK) STYLES.gto = { ...STYLES.gto, adj: { icmK: JSON.parse(process.env.ICMK) } };   // バランスだけ順位の重みの係数を替える（適応型が比べる相手になる）
if (process.env.ICMX) STYLES.gto = { ...STYLES.gto, adj: { ...(STYLES.gto.adj || {}), icmExact: 1 } };   // バランスだけ、フロップ以降の受けを ICM の必要勝率で決める（測定用）
if (process.env.GTOADJ) STYLES.gto = { ...STYLES.gto, adj: { ...(STYLES.gto.adj || {}), ...JSON.parse(process.env.GTOADJ) } };   // バランスだけ固定のずらしを足す（測定用。例 GTOADJ='{"open":-0.3}'）
// 全員（性格つきも適応型も）に同じずらしを足す（測定用。基準戦略の既定を変えた卓を、コードを書き換えずに作る。例 ALLADJ='{"slowValue":0}'。2026-12-06）
if (process.env.ALLADJ) { const x = JSON.parse(process.env.ALLADJ); for (const k of ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive']) STYLES[k] = { ...STYLES[k], adj: { ...(STYLES[k].adj || {}), ...x } }; }
// 性格ごとに別のずらしを足す（測定用。ALLADJ の後に重ねる。例 STYLEADJ='{"tight":{"tuneMw":…}}'。2026-12-06 の 5 回目）
if (process.env.STYLEADJ) for (const [k, x] of Object.entries(JSON.parse(process.env.STYLEADJ))) STYLES[k] = { ...STYLES[k], adj: { ...(STYLES[k].adj || {}), ...x } };
// 自分自身に対する安定をトーナメントの形で測る（2026-12-06 の 5 回目）: MIRROR='<JSON>' で 6 席とも基準戦略（バランス。ALLADJ も効く）にし、
// 毎回ランダムな 1 席だけに MIRROR のずらしを足す。全員が同じなら取り分は 1/6 = 0.1667。ずらした席が 1/6 より下 = ずらすと損 = 既定が自分自身に対して安定
if (process.env.MIRROR) STYLES._dev = { label: 'ずらした席', adj: { ...(STYLES.gto.adj || {}), ...JSON.parse(process.env.MIRROR) } };
// AHEAD=1: 毎ハンド st.blindsAhead（この後 6 ハンドの BB の大きさ。このハンドの BB = 1）を入れる。基準戦略の来るブラインド（FGS）がレベルの上がりを見る（2026-12-07）
const AHEAD = !!process.env.AHEAD;
export const aheadOf = t => Array.from({ length: 6 }, (_, k) => { const L = x => t.levels[Math.min(t.levels.length - 1, Math.floor(x / t.handsPerLevel))][1]; return L(t.handNo + 1 + k) / L(t.handNo); });
const N = Number(process.argv[2] || 100), rng = makeRng(Number(process.argv[3] || 1));
const MIR = !!process.env.MIRROR;
// LINEUP='gto,tight,loose,aggro,station,adaptive'（6 つ）で卓の顔ぶれを替える。ADAPTEX='{"tilt":1}' で適応型の Exploiter の設定を足す（2026-12-07、チルトの 1 回目）
const lineup = MIR ? ['_dev', 'gto', 'gto', 'gto', 'gto', 'gto'] : process.env.LINEUP ? process.env.LINEUP.split(',') : ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive'];
const ADAPTEX = process.env.ADAPTEX ? JSON.parse(process.env.ADAPTEX) : null;
const styles = MIR ? ['_dev', 'gto'] : [...new Set(lineup)], seatsOf = s => lineup.filter(x => x === s).length;
const place = Object.fromEntries(styles.map(s => [s, 0])), wins = Object.fromEntries(styles.map(s => [s, 0]));
const prize = Object.fromEntries(styles.map(s => [s, 0])), prizeSq = Object.fromEntries(styles.map(s => [s, 0])), pay = PAYOUTS[6];
let hands = 0, decisions = 0;
const t0 = Date.now();
for (let g = 0; g < N; g++) {
  const t = createTournament({ nPlayers: 6, rng });
  const order = lineup.slice().sort(() => rng() - 0.5);
  const bots = order.map((s, i) => new Bot(i, s, rng, { solve: !!process.env.SOLVE, solveTurn: process.env.SOLVE === '2', ...(ADAPTEX && s === 'adaptive' ? { exploiter: ADAPTEX } : {}) }));
  if (process.env.BUDGET) for (const x of bots) x.budget = Number(process.env.BUDGET);   // フロップ・ターンのソルバーにかける時間（ミリ秒）
  const total = t.stacks.reduce((a, b) => a + b);
  while (!isOver(t)) {
    const h = startHand(t);
    if (AHEAD) h.blindsAhead = aheadOf(t);
    for (const b of bots) if (!h.players[b.seat].out) b.beginHand(h);
    while (!h.done) { applyAction(h, bots[h.toAct].act(h)); decisions++; }
    for (const b of bots) if (h.startStacks[b.seat] > 0) b.endHand(h);
    endHand(t, h);
    hands++;
    if (t.stacks.reduce((a, b) => a + b) !== total) throw new Error('チップの合計が合わない');
  }
  // 同じ順位は等分（tournament.js の placings / prizeShares。12-05 より前は standings の並び順で 1 人に寄せていた）
  const pl = placings(t), share = prizeShares(pl, pay, t.n);
  const tot = {};
  for (const { seat, place: k } of pl) { const s = order[seat]; place[s] += k; if (k === 1) wins[s]++; const x = share[seat]; prize[s] += x; tot[s] = (tot[s] || 0) + x; }
  for (const s in tot) prizeSq[s] += tot[s] * tot[s];
}
console.log(`${N} トーナメント / ${hands} ハンド / ${decisions} 判断 / ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
// 賞金は 1 位 65%・2 位 35%（icm.js の PAYOUTS）。全員が互角なら 1 人あたり 0.1667
// MIRROR のときバランスは 5 席の平均（1 席あたり）。誤差はトーナメントごとの 5 席の合計から出すので 1 席の誤差より小さめ
for (const s of styles) { const k = seatsOf(s), m = prize[s] / N / k, se = Math.sqrt((prizeSq[s] / N - (prize[s] / N) ** 2) / N) / k;
  console.log(`${STYLES[s].label.padEnd(8, '　')} 平均順位 ${(place[s] / N / k).toFixed(2)}  優勝 ${wins[s]}  賞金 ${m.toFixed(4)} ± ${se.toFixed(4)}`); }
