// 1 卓の短時間トーナメント（最後の 1 人になるまで。数ハンドごとにブラインドが上がる）
import { createHand } from './game.js';

export const DEFAULT_LEVELS = [
  [10, 20], [20, 40], [30, 60], [40, 80], [50, 100], [80, 160], [100, 200],
  [150, 300], [200, 400], [300, 600], [400, 800], [500, 1000], [800, 1600], [1000, 2000],
];

export function createTournament({ nPlayers = 6, startStack = 2000, levels = DEFAULT_LEVELS, handsPerLevel = 6, rng = Math.random } = {}) {
  return {
    n: nPlayers, stacks: new Array(nPlayers).fill(startStack), button: Math.floor(rng() * nPlayers),
    handNo: 0, levels, handsPerLevel, eliminated: [], busts: [], rng,
  };
}

export const levelOf = t => Math.min(t.levels.length - 1, Math.floor(t.handNo / t.handsPerLevel));
export const blindsOf = t => t.levels[levelOf(t)];
export const liveSeats = t => t.stacks.map((s, i) => (s > 0 ? i : -1)).filter(i => i >= 0);
export const isOver = t => liveSeats(t).length <= 1;

export function startHand(t, deck) {
  const [sb, bb] = blindsOf(t);
  return createHand({ stacks: t.stacks, button: t.button, sb, bb, rng: t.rng, deck });
}

// ハンドの結果を反映する。同じハンドで飛んだ人は、開始時のチップが少ない方が下の順位。開始時のチップが同じなら同じ順位（placings）。
// t.eliminated は飛んだ順の席（同じハンドの中は開始時の少ない順）、t.busts は同じ順で { seat, start: ハンド開始時のチップ, hand: そのハンドの番号 }
export function endHand(t, hand) {
  const busted = hand.players.filter(p => hand.startStacks[p.seat] > 0 && p.stack === 0)
    .sort((a, b) => hand.startStacks[a.seat] - hand.startStacks[b.seat]);
  t.stacks = hand.players.map(p => p.stack);
  if (!t.busts) t.busts = [];
  for (const p of busted) { t.eliminated.push(p.seat); t.busts.push({ seat: p.seat, start: hand.startStacks[p.seat], hand: t.handNo }); }
  t.handNo++;
  for (let i = 1; i <= t.n; i++) {
    const s = (t.button + i) % t.n;
    if (t.stacks[s] > 0) { t.button = s; break; }
  }
  return busted.map(p => p.seat);
}

// 順位（1 位から）: [{ seat, place }]。残っている人はチップの多い順、そのあと飛んだ順の逆。
// 同じハンドで飛んだ人は開始時のチップが多い方が上で、同じ額なら同じ順位（5 位・5 位のあとは 7 位）。残っている人も同じチップなら同じ順位
// gone（席の番号の配列。省ける）: チップを残したまま卓を抜けた人。残っている人の下、飛んだ人の上に、チップの多い順で並べる
// （オンラインで人が誰もいなくなって途中で終わったとき、抜けた人がチップの量で 1 位にならないように）
export function placings(t, gone = []) {
  const out = [];
  const push = (seat, tie) => out.push({ seat, place: tie ? out[out.length - 1].place : out.length + 1 });
  const g = s => (gone.includes(s) ? 1 : 0);
  const live = liveSeats(t).sort((a, b) => g(a) - g(b) || t.stacks[b] - t.stacks[a]);
  live.forEach((s, i) => push(s, i > 0 && g(s) === g(live[i - 1]) && t.stacks[s] === t.stacks[live[i - 1]]));
  // busts が無い（古い形の）ときは、1 人ずつ別のハンドで飛んだ扱い
  const info = t.busts && t.busts.length === t.eliminated.length ? t.busts : t.eliminated.map((seat, i) => ({ seat, start: 0, hand: -1 - i }));
  for (let i = info.length - 1; i >= 0;) {
    let j = i;
    while (j > 0 && info[j - 1].hand === info[i].hand) j--;
    const grp = info.slice(j, i + 1).sort((a, b) => b.start - a.start);
    grp.forEach((x, k) => push(x.seat, k > 0 && x.start === grp[k - 1].start));
    i = j - 1;
  }
  return out;
}

// 順位表（1 位から、席の並び）。同じ順位の人は席の番号の小さい順
export const standings = (t, gone) => placings(t, gone).map(x => x.seat);

// 賞金の取り分（席ごと、賞金全体を 1 とした割合）。同じ順位の人は、その人数ぶんの順位の賞金を足して等分する
// 例: 6 人卓（65% / 35%）で 2 人が同じハンドで同じ額から飛んで 2 位タイ → 2 位と 3 位の賞金（35% + 0）を 2 人で 17.5% ずつ
export function prizeShares(places, payouts, n) {
  const share = new Array(n).fill(0);
  for (let i = 0; i < places.length;) {
    let j = i, sum = 0;
    while (j < places.length && places[j].place === places[i].place) sum += payouts[j++] || 0;
    for (let k = i; k < j; k++) share[places[k].seat] = sum / (j - i);
    i = j;
  }
  return share;
}
