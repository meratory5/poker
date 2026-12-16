// 基準戦略がどの局面で負けているかを切り分ける。1 対 1（毎ハンド 100bb）で打たせ、自分側の損益を「位置 × 終わり方」に分けて合計する。
// 相手を gto にした結果（鏡合わせ）と見比べると、相手の性格に取られている場所が分かる。
// 使い方: node tools/leak.js <相手の性格> [ハンド数 既定 40000] [種] [自分の性格 既定 gto]
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot } from '../src/ai/bot.js';

const vStyle = process.argv[2] || 'aggro', N = Number(process.argv[3] || 40000), seed = Number(process.argv[4] || 1), hStyle = process.argv[5] || 'gto';
const deal = makeRng(seed), hero = new Bot(0, hStyle, makeRng(seed + 1)), villain = new Bot(1, vStyle, makeRng(seed + 2));
const cat = new Map(), ST = ['プリ', 'フロップ', 'ターン', 'リバー'];
let total = 0;
for (let g = 0; g < N; g++) {
  const h = createHand({ stacks: [2000, 2000], button: g % 2, sb: 10, bb: 20, rng: deal });
  hero.beginHand(h); villain.beginHand(h);
  while (!h.done) applyAction(h, (h.toAct === 0 ? hero : villain).act(h));
  const net = h.result.net[0] / 20, last = h.history[h.history.length - 1];
  const pos = h.sbSeat === 0 ? 'SB' : 'BB';
  const end = h.result.showdown ? 'ショーダウン' : `${ST[last.street]}で${last.seat === 0 ? '自分' : '相手'}が降りる`;
  // ポットの大きさ（自分が入れた額）で 3 段に分ける
  const size = h.players[0].total <= 60 ? '小' : h.players[0].total <= 400 ? '中' : '大';
  for (const k of [`${pos} ${end}`, `全体 ${end}`, `ポット${size} ${end.startsWith('ショー') ? 'ショーダウン' : last.seat === 0 ? '自分が降りる' : '相手が降りる'}`]) {
    const c = cat.get(k) || { n: 0, sum: 0 }; c.n++; c.sum += net; cat.set(k, c);
  }
  total += net;
}
console.log(`自分 ${hStyle} 対 相手 ${vStyle}  ${N} ハンド  合計 ${(total / N * 100).toFixed(1)} bb/100`);
console.log('分類'.padEnd(26) + '回数の割合   bb/100 への寄与   1 回あたり bb');
for (const [k, c] of [...cat].sort((a, b) => a[0].localeCompare(b[0], 'ja')))
  console.log(k.padEnd(26, '　') + `${(c.n / N * 100).toFixed(1).padStart(6)}%   ${(c.sum / N * 100).toFixed(1).padStart(8)}   ${(c.sum / c.n).toFixed(2).padStart(8)}`);
