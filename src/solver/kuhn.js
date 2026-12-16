// クーンポーカー（3 枚・1 回ベット）を CFR で解く。厳密解が知られているので、CFR の実装が正しいかの検査に使う。
// 既知の解: 先手の期待値は −1/18。後手は J でチェックされたら 1/3 でベット、Q でベットされたら 1/3 でコール。
export function solveKuhn(iters = 20000) {
  const nodes = new Map();
  const node = key => {
    let n = nodes.get(key);
    if (!n) nodes.set(key, n = { regret: [0, 0], sum: [0, 0] });
    return n;
  };
  const strategyOf = n => {
    const a = Math.max(n.regret[0], 0), b = Math.max(n.regret[1], 0);
    return a + b > 0 ? [a / (a + b), b / (a + b)] : [0.5, 0.5];
  };
  // 手番の人から見た期待値を返す。p0, p1 は各自がここへ来る確率
  function cfr(cards, h, p0, p1) {
    const player = h.length % 2, opp = 1 - player;
    if (h.length > 1) {
      const higher = 'JQK'.indexOf(cards[player]) > 'JQK'.indexOf(cards[opp]);   // 文字のままだと K < Q になる
      if (h.endsWith('p')) return h === 'pp' ? (higher ? 1 : -1) : 1;   // 相手が降りた
      if (h.endsWith('bb')) return higher ? 2 : -2;
    }
    const n = node(cards[player] + h), s = strategyOf(n);
    const util = [0, 0];
    let v = 0;
    for (let a = 0; a < 2; a++) {
      const nh = h + (a ? 'b' : 'p');
      util[a] = -(player === 0 ? cfr(cards, nh, p0 * s[a], p1) : cfr(cards, nh, p0, p1 * s[a]));
      v += s[a] * util[a];
    }
    const mine = player === 0 ? p0 : p1, theirs = player === 0 ? p1 : p0;
    for (let a = 0; a < 2; a++) { n.regret[a] += theirs * (util[a] - v); n.sum[a] += mine * s[a]; }
    return v;
  }
  const deals = ['JQ', 'JK', 'QJ', 'QK', 'KJ', 'KQ'];
  let total = 0;
  for (let t = 0; t < iters; t++) for (const d of deals) total += cfr(d, '', 1, 1);
  const strategy = {};
  for (const [k, n] of nodes) { const z = n.sum[0] + n.sum[1]; strategy[k] = { pass: n.sum[0] / z, bet: n.sum[1] / z }; }
  return { strategy, value: total / (iters * deals.length) };
}
