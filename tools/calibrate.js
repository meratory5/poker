// 基準戦略どうしで打たせて、人数ごとの統計（参加率など）を測る。搾取の「基準値」(exploit.js の REF_BY_N) の出どころ。
// 2 人のときだけ xr（相手がチェックし、すぐこちらが賭けた回りで、相手が上げ返す・コールして勝つ率。bot.js の trapEvents。
// 突き（見て切り替え）= STYLES.prober2 の切り替えの基準）も出す（2026-12-06）
// 使い方: node tools/calibrate.js [人数ごとのハンド数 既定 8000]
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, trapEvents } from '../src/ai/bot.js';
import { OpponentModel } from '../src/ai/exploit.js';

const N = Number(process.argv[2] || 8000), rng = makeRng(3);
for (const n of [2, 3, 4, 5, 6]) {
  const bots = Array.from({ length: n }, (_, i) => new Bot(i, 'gto', rng)), models = bots.map(() => new OpponentModel());
  let xs = 0, xn = 0;
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: Array(n).fill(2000), button: g % n, sb: 10, bb: 20, rng });
    bots.forEach(b => b.beginHand(h));
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    models.forEach((m, i) => m.observe(h, i));
    if (n === 2) for (const s of [0, 1]) for (const y of trapEvents(h, s)) { xs += y; xn++; }
  }
  const c = models.reduce((a, m) => { for (const k in m.c) a[k] = (a[k] || 0) + m.c[k]; a.n = (a.n || 0) + m.n; return a; }, {});
  const f = x => x.toFixed(2);
  console.log(`${n}: { vpip: ${f(c.vpip / c.n)}, pfr: ${f(c.pfr / c.n)}, foldPre: ${f(c.foldPre / c.facedPre)}, foldBet: ${f(c.foldBet / c.facedBet)}, bet: ${f(c.bet / c.betOpp)}${n === 2 ? `, xr: ${(xs / xn).toFixed(3)}` : ''} },${n === 2 ? `   （xr の機会 ${xn} 回）` : ''}`);
}
