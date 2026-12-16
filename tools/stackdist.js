// 2026-12-06（8 回目）に作った。出力の JSON は tools/regret.js の環境変数 STACKS・tools/icm-pf.js が読む
// 6 人（または 4 人）トーナメントで、人数ごとの実効スタック（自分と、残っている相手の一番大きいスタックの小さいほう、bb）の分布を数える。
// 使い方: node tools/stackdist.js <トーナメント数> <種> <人数 6|4> <性格の並び mixed|gto> <出力 JSON>
import { makeRng } from '../src/core/cards.js';
import { applyAction } from '../src/core/game.js';
import { createTournament, startHand, endHand, isOver } from '../src/core/tournament.js';
import { Bot } from '../src/ai/bot.js';
import { writeFileSync } from 'fs';
const N = +process.argv[2], rng = makeRng(+process.argv[3]), NP = +process.argv[4] || 6, mode = process.argv[5] || 'mixed', out = process.argv[6];
const lineup = mode === 'gto' ? Array(NP).fill('gto') : ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive'].slice(0, NP);
const edges = [5, 10, 15, 20, 25, 30, 40, 60, 100, 1e9];
const H = {}, cnt = {}, vecs = {};
let hands = 0;
for (let g = 0; g < N; g++) {
  const t = createTournament({ nPlayers: NP, rng });
  const order = lineup.slice().sort(() => rng() - 0.5);
  const bots = order.map((s, i) => new Bot(i, s, rng));
  while (!isOver(t)) {
    const h = startHand(t);
    const alive = h.players.filter(p => !p.out), n = alive.length, bb = h.bb;
    cnt[n] = (cnt[n] || 0) + 1; hands++;
    H[n] = H[n] || new Array(edges.length).fill(0);
    for (const p of alive) {
      const mx = Math.max(...alive.filter(q => q !== p).map(q => q.stack + q.bet));
      const eff = Math.min(p.stack + p.bet, mx) / bb;
      H[n][edges.findIndex(e => eff <= e)]++;
    }
    // ボタンから数えた並びでスタック（bb、ブラインドを払う前）を残す
    const v = []; for (let i = 0; i < NP; i++) { const s = (h.button + i) % NP; if (h.startStacks[s] > 0) v.push(+(h.startStacks[s] / bb).toFixed(2)); }
    (vecs[n] = vecs[n] || []).push(v);
    for (const b of bots) if (!h.players[b.seat].out) b.beginHand(h);
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    for (const b of bots) if (h.startStacks[b.seat] > 0) b.endHand(h);
    endHand(t, h);
  }
}
console.log(`${N} トーナメント（${NP} 人・${mode}）/ ${hands} ハンド`);
const lab = ['≤5', '5-10', '10-15', '15-20', '20-25', '25-30', '30-40', '40-60', '60-100', '>100'];
console.log('人数  ハンドの割合  実効スタックの分布（席×ハンド、%）: ' + lab.join(' / '));
for (const n of Object.keys(cnt).sort((a, b) => b - a)) {
  const tot = H[n].reduce((a, b) => a + b, 0);
  console.log(`${n} 人  ${(cnt[n] / hands * 100).toFixed(1)}%  ` + H[n].map(x => (x / tot * 100).toFixed(1)).join(' / '));
}
if (out) writeFileSync(out, JSON.stringify(vecs));
