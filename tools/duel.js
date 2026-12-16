// 1 対 1（毎ハンド 100bb に戻す）で CPU どうしを長く打たせ、bb/100 を出す。搾取の歯止めの検証用。
// 同じ種なら配られる札は同じなので、「自分側の打ち方だけを替えた」比較ができる。
// 使い方: node tools/duel.js [ハンド数 既定 20000] [種] [相手をカンマ区切りで 既定 gto,station,aggro,tight,faker] [歯止めの設定を試す JSON の配列]
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';
// 環境変数 DEPTH = 毎ハンド戻すスタックの深さ（bb、既定 100）。浅い 1 対 1 を測るとき（2026-12-06、4 回目）。例 DEPTH=20
const STACK = Math.round(Number(process.env.DEPTH || 100) * 20);

const N = Number(process.argv[2] || 20000), seed = Number(process.argv[3] || 1);
const heroes = [
  ['バランス（搾取しない）', () => new Bot(0, 'gto', makeRng(seed + 1))],
  ['適応型（歯止めあり）', () => new Bot(0, 'adaptive', makeRng(seed + 1))],
  ['適応型（歯止めあり・ゆらぎ 2）', () => new Bot(0, 'adaptive', makeRng(seed + 1), { wander: 2 })],
  ['適応型（歯止めなし）', () => new Bot(0, 'adaptive', makeRng(seed + 1), { exploiter: { unsafe: true, lambdaMax: 1, k0: 3 } })],
];
// 5 つ目の引数に、試したい歯止めの設定を JSON の配列で渡すと、その適応型も並べて測る（例 '[{"stopK":3},{"stopK":99}]'）
for (const o of JSON.parse(process.argv[5] || '[]')) heroes.push([`適応型 ${JSON.stringify(o)}`, () => new Bot(0, 'adaptive', makeRng(seed + 1), { exploiter: o })]);
const villains = (process.argv[4] || 'gto,station,aggro,tight,faker').split(',');

function play(hero, vStyle) {
  const deal = makeRng(seed), villain = new Bot(1, vStyle, makeRng(seed + 2)), bots = [hero, villain];
  let net = 0, sq = 0, lam = 0; const nets = new Float64Array(N);
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: [STACK, STACK], button: g % 2, sb: 10, bb: 20, rng: deal });
    bots.forEach(b => b.beginHand(h));
    if (hero.ex) lam += hero.ex.entry(1).lambda;
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    bots.forEach(b => b.endHand(h));
    const x = h.result.net[0] / 20;
    net += x; sq += x * x; nets[g] = x;
  }
  const mean = net / N, se = Math.sqrt((sq / N - mean * mean) / N);
  return { bb100: mean * 100, se100: se * 100, nets, lambda: lam / N, stops: hero.ex ? hero.ex.entry(1).stops : 0, rd: villain.rd, pr: villain.pr };
}

console.log(`${N} ハンドずつ。数字は自分側の bb/100（± は標準誤差）。λ = 搾取の度合いの平均`);
for (const v of villains) {
  console.log(`\n相手: ${STYLES[v].label}`);
  let base = null;
  for (const [name, make] of heroes) {
    const r = play(make(), v);
    // 「搾取しない」との差。同じ札なので、ハンドごとの差の平均で出す（対応のある比較）
    let diff = '';
    if (!base) base = r; else {
      let s = 0, q = 0; for (let i = 0; i < N; i++) { const d = r.nets[i] - base.nets[i]; s += d; q += d * d; }
      const m = s / N; diff = `   搾取しないとの差 ${m >= 0 ? '+' : ''}${(m * 100).toFixed(1)} ± ${(Math.sqrt((q / N - m * m) / N) * 100).toFixed(1)}`;
    }
    console.log(`  ${name.padEnd(14, '　')} ${r.bb100 >= 0 ? '+' : ''}${r.bb100.toFixed(1)} ± ${r.se100.toFixed(1)}${name.startsWith('適応') ? `   λ ${r.lambda.toFixed(2)}　損切り ${r.stops} 回` : ''}${diff}${r.rd ? `   相手が受けに回った ${r.rd.traps} 回・${r.rd.trapHands} ハンド` : ''}${r.pr ? `   相手が突いた ${r.pr.ons} 回・${r.pr.onHands} ハンド` : ''}`);
  }
}
