// リバー（最後の賭けの回り）の 1 対 1 を、レンジ対レンジで CFR+ で解く。
// 入力: board 5 枚、ranges[0/1] = 1326 通りの重み（0 = いま手番の人）、pot = いま卓に出ている全チップ、
//       toCall = 手番の人がコールに要る額、stacks[0/1] = 残りチップ、checked = 相手が既にチェックしたか。
// ショーダウンは強さ順に並べて累積で数えるので、1 回の計算は手の数に比例する（同じ札を使う組み合わせは引く）。
import { evaluate } from '../core/evaluator.js';
import { COMBOS } from '../core/handclass.js';

export function solveRiver({ board, ranges, pot, toCall = 0, stacks, checked = false, raises = 0, iters = 300,
  betFracs = [0.33, 0.75], raiseFracs = [0.75], maxRaises = 3 }) {
  const B = pot;
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const cards = [0, 0, ...board];
  const H = ranges.map(w => {
    const idx = [];
    for (let i = 0; i < 1326; i++) if (w[i] > 0 && !dead[COMBOS[i][0]] && !dead[COMBOS[i][1]]) idx.push(i);
    const n = idx.length, a = new Uint8Array(n), b = new Uint8Array(n), str = new Int32Array(n), r = new Float64Array(n);
    idx.forEach((ci, k) => {
      a[k] = cards[0] = COMBOS[ci][0]; b[k] = cards[1] = COMBOS[ci][1];
      str[k] = evaluate(cards); r[k] = w[ci];
    });
    const order = Int32Array.from({ length: n }, (_, k) => k).sort((x, y) => str[x] - str[y]);
    return { n, idx, a, b, str, r, order, same: null };
  });
  for (const p of [0, 1]) {
    const pos = new Int32Array(1326).fill(-1);
    H[1 - p].idx.forEach((ci, k) => { pos[ci] = k; });
    H[p].same = Int32Array.from(H[p].idx, ci => pos[ci]);
  }

  // ---- 賭けの木 ----
  const sizes = (fracs, potNow, cap) => {
    const out = [];
    for (const f of fracs) { let x = Math.round(f * potNow); if (x >= 0.7 * cap) x = cap; if (x > 0 && !out.includes(x)) out.push(x); }
    if (cap <= 2.5 * potNow && !out.includes(cap)) out.push(cap);
    return out;
  };
  const term = (type, c, folder) => ({ type, c, folder });
  function build(actor, c, need, r, wasChecked, nRaise) {
    const opp = 1 - actor, acts = [];
    const grow = (kind, add, x, cap) => {
      const c2 = c.slice(), r2 = r.slice();
      c2[actor] += add; r2[actor] -= add;
      acts.push({ kind, add, allIn: x === cap, child: build(opp, c2, x, r2, false, nRaise + 1) });
    };
    if (need > 0) {
      acts.push({ kind: 'fold', add: 0, child: term('fold', c, actor) });
      const cc = c.slice(); cc[actor] += need;
      acts.push({ kind: 'call', add: need, child: term('show', cc) });
      const cap = Math.min(r[actor] - need, r[opp]);
      if (nRaise < maxRaises && cap > 0) for (const x of sizes(raiseFracs, B + c[0] + c[1] + need, cap)) grow('raise', need + x, x, cap);
    } else {
      acts.push({ kind: 'check', add: 0, child: wasChecked ? term('show', c) : build(opp, c, 0, r, true, nRaise) });
      const cap = Math.min(r[actor], r[opp]);
      if (nRaise < maxRaises && cap > 0) for (const x of sizes(betFracs, B + c[0] + c[1], cap)) grow('bet', x, x, cap);
    }
    const m = acts.length * H[actor].n;
    return { type: 'act', actor, acts, regret: new Float64Array(m), sum: new Float64Array(m) };
  }
  const root = build(0, [0, 0], toCall, stacks.slice(), checked, raises);

  // ---- 終端の値（p の各手について、相手の到達重みで足したもの）----
  const cs = new Float64Array(52);
  function termValue(node, p, reachO) {
    const me = H[p], op = H[1 - p], out = new Float64Array(me.n);
    let total = 0;
    cs.fill(0);
    for (let j = 0; j < op.n; j++) { const r = reachO[j]; total += r; cs[op.a[j]] += r; cs[op.b[j]] += r; }
    const nc = new Float64Array(me.n);   // 自分の札と重ならない相手の重みの合計
    for (let i = 0; i < me.n; i++) nc[i] = total - cs[me.a[i]] - cs[me.b[i]] + (me.same[i] >= 0 ? reachO[me.same[i]] : 0);
    const cP = node.c[p], cO = node.c[1 - p];
    if (node.type === 'fold') {
      const pay = node.folder === p ? -cP : B + cO;
      for (let i = 0; i < me.n; i++) out[i] = pay * nc[i];
      return out;
    }
    const win = new Float64Array(me.n), lose = new Float64Array(me.n);
    let sum = 0, j = 0;
    cs.fill(0);
    for (let k = 0; k < me.n; k++) {
      const i = me.order[k], s = me.str[i];
      while (j < op.n && op.str[op.order[j]] < s) { const o = op.order[j++], r = reachO[o]; sum += r; cs[op.a[o]] += r; cs[op.b[o]] += r; }
      win[i] = sum - cs[me.a[i]] - cs[me.b[i]];
    }
    sum = 0; j = op.n - 1; cs.fill(0);
    for (let k = me.n - 1; k >= 0; k--) {
      const i = me.order[k], s = me.str[i];
      while (j >= 0 && op.str[op.order[j]] > s) { const o = op.order[j--], r = reachO[o]; sum += r; cs[op.a[o]] += r; cs[op.b[o]] += r; }
      lose[i] = sum - cs[me.a[i]] - cs[me.b[i]];
    }
    const wp = B + cO, lp = -cP, tp = (B + cP + cO) / 2 - cP;
    for (let i = 0; i < me.n; i++) out[i] = wp * win[i] + lp * lose[i] + tp * (nc[i] - win[i] - lose[i]);
    return out;
  }

  // いまの戦略（後悔が正の分に比例）/ 平均戦略。返すのは [アクション][手] の並び
  function strategyOf(node, avg) {
    const n = H[node.actor].n, nA = node.acts.length, src = avg ? node.sum : node.regret, s = new Float64Array(nA * n);
    for (let i = 0; i < n; i++) {
      let z = 0;
      for (let a = 0; a < nA; a++) z += Math.max(0, src[a * n + i]);
      for (let a = 0; a < nA; a++) s[a * n + i] = z > 0 ? Math.max(0, src[a * n + i]) / z : 1 / nA;
    }
    return s;
  }

  function walk(node, p, reachP, reachO, t) {
    if (node.type !== 'act') return termValue(node, p, reachO);
    const n = H[node.actor].n, nA = node.acts.length, s = strategyOf(node, false);
    const vals = new Float64Array(H[p].n);
    if (node.actor !== p) {
      for (let a = 0; a < nA; a++) {
        const ro = new Float64Array(n);
        for (let i = 0; i < n; i++) ro[i] = reachO[i] * s[a * n + i];
        const v = walk(node.acts[a].child, p, reachP, ro, t);
        for (let i = 0; i < vals.length; i++) vals[i] += v[i];
      }
      return vals;
    }
    const vs = [];
    for (let a = 0; a < nA; a++) {
      const rp = new Float64Array(n);
      for (let i = 0; i < n; i++) rp[i] = reachP[i] * s[a * n + i];
      const v = walk(node.acts[a].child, p, rp, reachO, t);
      vs.push(v);
      for (let i = 0; i < n; i++) vals[i] += s[a * n + i] * v[i];
    }
    for (let a = 0; a < nA; a++) for (let i = 0; i < n; i++) {
      node.regret[a * n + i] = Math.max(0, node.regret[a * n + i] + vs[a][i] - vals[i]);
      node.sum[a * n + i] += t * reachP[i] * s[a * n + i];
    }
    return vals;
  }
  for (let t = 1; t <= iters; t++) for (const p of [0, 1]) walk(root, p, H[p].r, H[1 - p].r, t);

  // ---- 均衡からの遠さ: 相手の平均戦略への最善の応手の値から測る ----
  function best(node, p, reachO) {
    if (node.type !== 'act') return termValue(node, p, reachO);
    const nA = node.acts.length;
    if (node.actor === p) {
      let vals = null;
      for (let a = 0; a < nA; a++) {
        const v = best(node.acts[a].child, p, reachO);
        if (!vals) vals = v; else for (let i = 0; i < v.length; i++) if (v[i] > vals[i]) vals[i] = v[i];
      }
      return vals;
    }
    const n = H[node.actor].n, s = strategyOf(node, true), vals = new Float64Array(H[p].n);
    for (let a = 0; a < nA; a++) {
      const ro = new Float64Array(n);
      for (let i = 0; i < n; i++) ro[i] = reachO[i] * s[a * n + i];
      const v = best(node.acts[a].child, p, ro);
      for (let i = 0; i < vals.length; i++) vals[i] += v[i];
    }
    return vals;
  }
  let M = 0, br = 0;
  {
    const nc = termValue({ type: 'fold', folder: 0, c: [-1, 0] }, 0, H[1].r);   // pay = 1 にして重ならない重みだけ取り出す
    for (let i = 0; i < H[0].n; i++) M += H[0].r[i] * nc[i];
    for (const p of [0, 1]) { const v = best(root, p, H[1 - p].r); for (let i = 0; i < H[p].n; i++) br += H[p].r[i] * v[i]; }
  }
  const exploitability = M > 0 ? (br - B * M) / M : 0;   // チップ / ハンド（両者の合計）

  const avg = strategyOf(root, true), n0 = H[0].n, nA = root.acts.length;
  const total = H[0].r.reduce((x, y) => x + y, 0);
  return {
    actions: root.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })),
    exploitability, hands: [H[0].n, H[1].n],
    rangeFreq: root.acts.map((_, a) => { let s = 0; for (let i = 0; i < n0; i++) s += H[0].r[i] * avg[a * n0 + i]; return s / total; }),
    // 手番の人が comboIndex の手を持っているときの頻度（レンジに無ければ null）
    strategyFor(comboIndex) {
      const i = H[0].idx.indexOf(comboIndex);
      return i < 0 ? null : root.acts.map((_, a) => avg[a * n0 + i]);
    },
    // 木の中の 1 つのノード（path = 根からのアクションの番号の並び）。両者が平均戦略で打ったときの、
    // そのノードの手番の人の手ごとの到達重み・頻度・各アクションの値（2026-12-16、スポット練習のリバー）。
    // 値はリバーが始まった時点から見た損得（チップ）。根で降りる・チェックして相手もチェックで負けるなどを含む。
    // 相手の手と重なる分は引いてあり、相手の到達重みで割った「この手を持っているときの期待値」。
    nodeAt(path = []) { return nodeAt(path); },
  };

  // 両者とも平均戦略で打つときの、p の手ごとの値（相手の到達重みを掛けた合計）
  function evalAvg(node, p, reachO) {
    if (node.type !== 'act') return termValue(node, p, reachO);
    const n = H[node.actor].n, nA = node.acts.length, s = strategyOf(node, true), vals = new Float64Array(H[p].n);
    for (let a = 0; a < nA; a++) {
      if (node.actor === p) {
        const v = evalAvg(node.acts[a].child, p, reachO);
        for (let i = 0; i < n; i++) vals[i] += s[a * n + i] * v[i];
      } else {
        const ro = new Float64Array(n);
        for (let i = 0; i < n; i++) ro[i] = reachO[i] * s[a * n + i];
        const v = evalAvg(node.acts[a].child, p, ro);
        for (let i = 0; i < vals.length; i++) vals[i] += v[i];
      }
    }
    return vals;
  }
  function nodeAt(path) {
    let node = root;
    const reach = [Float64Array.from(H[0].r), Float64Array.from(H[1].r)], hist = [];
    for (const a of path) {
      if (!node || node.type !== 'act' || !node.acts[a]) return null;
      const q = node.actor, n = H[q].n, s = strategyOf(node, true);
      for (let i = 0; i < n; i++) reach[q][i] *= s[a * n + i];
      hist.push({ actor: q, kind: node.acts[a].kind, add: node.acts[a].add, allIn: !!node.acts[a].allIn });
      node = node.acts[a].child;
    }
    if (!node || node.type !== 'act') return null;
    const q = node.actor, o = 1 - q, n = H[q].n, nA = node.acts.length, s = strategyOf(node, true);
    // 相手の、自分の札と重ならない到達重み（1 チップ払う終端で取り出す）
    const nc = termValue({ type: 'fold', folder: o, c: [0, 0] }, q, reach[o]);
    const bPay = B;   // 上の終端は相手が降りて B を取る形なので、B で割り戻す
    const values = node.acts.map(act => evalAvg(act.child, q, reach[o]));
    let reachTot = 0, oppTot = 0;
    for (let i = 0; i < n; i++) reachTot += reach[q][i];
    for (let i = 0; i < H[o].n; i++) oppTot += reach[o][i];
    return {
      actor: q, hist, actions: node.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })),
      reachTotal: reachTot, oppReachTotal: oppTot,
      // ここに来る割合（その人の範囲全体の重みに対する到達重み）。ほとんど来ないノードは平均戦略が収束しない
      reachShare: reachTot / Math.max(1e-12, H[q].r.reduce((x, y) => x + y, 0)), oppReachShare: oppTot / Math.max(1e-12, H[o].r.reduce((x, y) => x + y, 0)),
      rangeFreq: node.acts.map((_, a) => { let z = 0; for (let i = 0; i < n; i++) z += reach[q][i] * s[a * n + i]; return reachTot > 0 ? z / reachTot : 0; }),
      combos: Array.from({ length: n }, (_, i) => H[q].idx[i]),
      reachOf: i => reach[q][i],
      // i は combos の中の番号
      freqOf: i => node.acts.map((_, a) => s[a * n + i]),
      valuesOf: i => { const w = nc[i] / bPay; return values.map(v => (w > 0 ? v[i] / w : 0) + 0); },   // + 0 で −0 を 0 に
      index: comboIndex => H[q].idx.indexOf(comboIndex),
    };
  }
}
