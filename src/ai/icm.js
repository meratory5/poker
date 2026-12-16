// ICM（Independent Chip Model）。チップの量を「賞金の取り分の期待値」に直す。
// 1 位になる確率はチップの割合、2 位以下は残った人のあいだで同じことを繰り返す（Malmuth-Harville）。
// トーナメントではチップ 2 倍が賞金 2 倍にならないので、オールインを受ける基準がチップだけの計算より厳しくなる。

// 卓の人数ごとの賞金の配分（合計 1）。2 人以下に払う卓だけが ICM の対象になる
export const PAYOUTS = { 2: [1], 3: [1], 4: [0.7, 0.3], 5: [0.65, 0.35], 6: [0.65, 0.35] };

export function icm(stacks, payouts) {
  const n = stacks.length, eq = new Array(n).fill(0);
  const rec = (used, prob, place, total) => {
    if (place >= payouts.length || total <= 0) return;
    for (let i = 0; i < n; i++) {
      if (used & (1 << i) || stacks[i] <= 0) continue;
      const p = prob * stacks[i] / total;
      eq[i] += p * payouts[place];
      rec(used | (1 << i), p, place + 1, total - stacks[i]);
    }
  };
  rec(0, 1, 0, stacks.reduce((a, b) => a + Math.max(0, b), 0));
  return eq;
}

// オールインを受けるのに必要な勝率。stacks = いまの各自の残り、me / villain = 席、pot = いまのポット、toCall = コール額
export function icmCallNeed(stacks, payouts, me, villain, pot, toCall) {
  const at = (mine, theirs) => { const s = stacks.slice(); s[me] = mine; s[villain] = theirs; return icm(s, payouts)[me]; };
  const fold = at(stacks[me], stacks[villain] + pot);
  const win = at(stacks[me] + pot, stacks[villain]);
  const lose = at(stacks[me] - toCall, stacks[villain] + pot + toCall);
  return win > lose ? (fold - lose) / (win - lose) : 1;
}
