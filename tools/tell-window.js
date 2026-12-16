// 「ずらしているか」を、決まった長さの窓（例 100 ハンド）だけ見て当てるときの誤り率を測る。
// tools/tell.js は長く数えた平均の離れ方を出す。こちらは「普段からゆっくり揺らす（ゆらぎ）」が、短い窓での読みをどれだけ邪魔するかを見る。
// 観察者は、2 つのモードの行動の分布（場面ごとの行動と額の区分）を知っているとして、窓の中の尤度比の合計で判定する。
// 出す数字は「見逃しと誤検出が同じになる閾値での誤り率」（0% = 完全に読める、50% = 当てずっぽう）。分布は同じデータから作るので、少し読める側に甘い。
// 使い方: node tools/tell-window.js [ハンド数 既定 20000] [種 既定 1] [相手 既定 tight] [ゆらぎの倍率をカンマ区切り 既定 0,1,2]
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';

const N = Number(process.argv[2] || 20000), seed = Number(process.argv[3] || 1), vStyle = process.argv[4] || 'tight';
const ks = (process.argv[5] || '0,1,2').split(',').map(Number);
const sizeOf = h => { if (h.allIn) return 'allin'; const f = h.add / Math.max(1, h.potBefore); return f < 0.45 ? 'S' : f < 0.85 ? 'M' : f < 1.5 ? 'L' : 'XL'; };

function play(style, wander) {
  const deal = makeRng(seed), hero = new Bot(0, style, makeRng(seed + 1), { wander }), villain = new Bot(1, vStyle, makeRng(seed + 2)), bots = [hero, villain];
  const seq = [], c = {}; let net = 0, lam = 0;
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: [2000, 2000], button: g % 2, sb: 10, bb: 20, rng: deal });
    bots.forEach(b => b.beginHand(h));
    if (hero.ex) lam += hero.ex.entry(1).lambda;
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    bots.forEach(b => b.endHand(h));
    net += h.result.net[0] / 20;
    const one = [];
    for (const x of h.history) if (x.seat === 0 && x.type !== 'post') {
      const spot = `${x.street}${x.toCall > 0 ? 'f' : 'o'}`, k = x.type + (x.type === 'raise' ? ':' + sizeOf(x) : '');
      one.push([spot, k]); (c[spot] || (c[spot] = {}))[k] = (c[spot][k] || 0) + 1;
    }
    seq.push(one);
  }
  return { seq, c, bb100: net / N * 100, lambda: lam / N };
}

const prob = (c, spot, k, keys) => { const s = c[spot] || {}; let n = 0; for (const v of Object.values(s)) n += v; return ((s[k] || 0) + 0.5) / (n + 0.5 * keys); };
function eer(A, B, W) {
  const nk = spot => new Set([...Object.keys(A.c[spot] || {}), ...Object.keys(B.c[spot] || {})]).size;
  const llr = one => one.reduce((s, [spot, k]) => s + Math.log(prob(B.c, spot, k, nk(spot)) / prob(A.c, spot, k, nk(spot))), 0);
  const win = R => { const out = []; for (let i = 0; i + W <= R.seq.length; i += W) { let s = 0; for (let j = i; j < i + W; j++) s += llr(R.seq[j]); out.push(s); } return out; };
  const a = win(A).sort((x, y) => x - y), b = win(B).sort((x, y) => x - y);
  // 閾値を動かして、誤検出（A なのに閾値以上）と見逃し（B なのに閾値未満）が交わるところを探す
  let best = 1;
  for (const t of [...a, ...b]) {
    const fa = a.filter(x => x >= t).length / a.length, miss = b.filter(x => x < t).length / b.length;
    best = Math.min(best, Math.max(fa, miss));
  }
  return best;
}

console.log(`${N} ハンドずつ、1 対 1、相手 ${STYLES[vStyle].label}。窓の中の行動だけで「適応型がずらしているか」を当てるときの誤り率`);
for (const k of ks) {
  const A = play('gto', k), B = play('adaptive', k);
  console.log(`ゆらぎ ${k}: 誤り率 窓 25 = ${(eer(A, B, 25) * 100).toFixed(1)}% / 50 = ${(eer(A, B, 50) * 100).toFixed(1)}% / 100 = ${(eer(A, B, 100) * 100).toFixed(1)}% / 200 = ${(eer(A, B, 200) * 100).toFixed(1)}%` +
    `   成績 bb/100: ずらさない ${A.bb100.toFixed(1)} / 適応型 ${B.bb100.toFixed(1)}（λ 平均 ${B.lambda.toFixed(2)}）`);
}
