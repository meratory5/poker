// 搾取のずらしを 1 つずつ試す道具。自分側に固定のずらしを与えて相手と 1 対 1 で打たせ、「ずらさない」との差を出す。
// 同じ札を配るので、差はハンドごとの差の平均（対応のある比較）で出す。ふつうの比較より誤差がずっと小さい。
// 使い方: node tools/probe.js <相手の性格> <ハンド数> '<JSON の配列。例 [{"call":-0.06},{"widen":1.3}]>' [種] ['<相手の性格に足すずらし>'] ['<比べる元（既定はずらしなし）>']
// 例（基準戦略の直しの前後を比べる。相手は直す前のまま）: node tools/probe.js aggro 40000 '[{}]' 1 '{"mdf":0}' '{"mdf":0}'
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';
import { OpponentModel } from '../src/ai/exploit.js';
import { P0 } from '../src/ai/baseline.js';
// 環境変数 DEPTH = 毎ハンド戻すスタックの深さ（bb、既定 100）。浅い 1 対 1 を測るとき（2026-12-06、4 回目）。例 DEPTH=20
const STACK = Math.round(Number(process.env.DEPTH || 100) * 20);

const vStyle = process.argv[2] || 'aggro', N = Number(process.argv[3] || 20000), variants = JSON.parse(process.argv[4] || '[]'), seed = Number(process.argv[5] || 1);
// 'OLD' と書くと「2026-12-03 までの基準戦略」（係数 P0、チェックの読みも元の値）になる
const OLD = { p: P0, tune: { chk: [0.45, 3], betFloor: [0.2, 0.14, 0.1] }, noTable: true }, arg = x => (x === 'OLD' ? OLD : JSON.parse(x || '{}'));
const vExtra = arg(process.argv[6]), baseAdj = arg(process.argv[7]);
// 相手に足すずらし（vExtra）は、突き（見て切り替え）なら突いているときのずらし（probeOn）にも足す（2026-12-06。前は普段の打ち方にだけ足していた）
STYLES._v = { ...STYLES[vStyle], adj: { ...STYLES[vStyle].adj, ...vExtra }, probe: STYLES[vStyle].probe && { ...STYLES[vStyle].probe, ...vExtra }, cycle: STYLES[vStyle].cycle && STYLES[vStyle].cycle.map(([a, n]) => [{ ...a, ...vExtra }, n]),
  probeOn: STYLES[vStyle].prober && { ...STYLES.prober.probe, ...vExtra } };

function run(adj) {
  const a = { ...adj }; if (a.widen) a.widen = { 1: a.widen };
  const solve = a.solve; delete a.solve;      // {"solve":1} = リバーの 1 対 1 をソルバーで解いて打つ（遅い。2 万ハンドで 20 分ほど）
  STYLES._probe = { label: 'probe', adj: { widen: {}, ...a } };
  const deal = makeRng(seed), hero = new Bot(0, '_probe', makeRng(seed + 1)), villain = new Bot(1, '_v', makeRng(seed + 2)), m = new OpponentModel();
  if (solve) hero.solve = true;
  if (solve >= 2) { hero.solveTurn = true; hero.budget = a.budget || 200; }   // {"solve":2,"budget":200} = フロップとターンも粗く解いて打つ（とても遅い）
  delete a.budget;
  const nets = new Float64Array(N);
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: [STACK, STACK], button: g % 2, sb: 10, bb: 20, rng: deal });
    hero.beginHand(h); villain.beginHand(h);
    while (!h.done) applyAction(h, (h.toAct === 0 ? hero : villain).act(h));
    hero.endHand(h); villain.endHand(h);     // 読み返し・突き（見て切り替え）の相手は、ここで相手を数える
    m.observe(h, 1);
    nets[g] = h.result.net[0] / 20;
  }
  return { nets, m, pr: villain.pr };
}
const stat = xs => { let s = 0, q = 0; for (const x of xs) { s += x; q += x * x; } const mean = s / xs.length; return [mean * 100, Math.sqrt((q / xs.length - mean * mean) / xs.length) * 100]; };
// 相手が突き（見て切り替え）なら、突いた回数・ハンド数と、見ている率の平均を出す
const prInfo = pr => (pr ? `   突き: ${pr.ons} 回・${pr.onHands} ハンド、率の平均 ${(pr.sum / Math.max(1, pr.hands)).toFixed(3)}（機会 ${pr.n}）` : '');
const base = run(baseAdj), [b, bse] = stat(base.nets), d = base.m.deviations(12);
console.log(`相手 ${vStyle}  ${N} ハンド  ${STACK / 20}bb  ずらさない: ${b.toFixed(1)} ± ${bse.toFixed(1)} bb/100${prInfo(base.pr)}`);
console.log('相手の基準からのずれ: ' + ['vpip', 'pfr', 'foldPre', 'foldBet', 'bet'].map(k => `${k} ${d[k] >= 0 ? '+' : ''}${d[k].toFixed(3)}`).join('  '));
for (const v of variants) {
  const r = run(v), diff = r.nets.map((x, i) => x - base.nets[i]), [dm, dse] = stat(diff);
  console.log(`${JSON.stringify(v).padEnd(34)} 差 ${dm >= 0 ? '+' : ''}${dm.toFixed(1)} ± ${dse.toFixed(1)}${prInfo(r.pr)}`);
}
