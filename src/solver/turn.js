// ターンの 1 対 1 を、リバーまで通して CFR+ で解く。
// 木: ターンの賭け → リバーの札（ボードに無い 48 枚）→ リバーの賭け → ショーダウン。
// リバーの賭けの木は札ごとに同じ形なので 1 つだけ作り、後悔の表を札の数だけ持つ。
// 反復は DCFR（古い後悔と古い戦略を割り引く CFR。同じ精度に要る回数が CFR+ の数分の 1）。algo: 'cfr+' で CFR+ にもできる。
// 入力は river.js と同じ（0 = いま手番の人）に加えて、oop = リバーで先に動く人、budgetMs = かけてよい時間、
// keep = 手番の人の実際の手（手の数を絞るときも残す）。
import { evaluate } from '../core/evaluator.js';
import { COMBOS } from '../core/handclass.js';

export function solveTurn({ board, ranges, pot, toCall = 0, stacks, checked = false, raises = 0, oop = 0,
  iters = 300, budgetMs = Infinity, minIters = 12, maxHands = 220, keep = -1,
  betFracs = [0.66], raiseFracs = [0.75], maxRaises = 2, riverBetFracs = [0.66], riverRaiseFracs = [0.75], riverMaxRaises = 1, algo = 'dcfr' }) {
  const t0 = Date.now(), B = pot;
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const riverCards = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) riverCards.push(c);
  const NK = riverCards.length;

  const H = ranges.map((w, p) => {
    let idx = [];
    for (let i = 0; i < 1326; i++) if (w[i] > 0 && !dead[COMBOS[i][0]] && !dead[COMBOS[i][1]]) idx.push(i);
    const wt = new Map(idx.map(ci => [ci, w[ci]]));
    if (idx.length > maxHands) {
      // 手を間引く。重みの大きい順に取ると偏る（重みがほぼ平らなレンジでは、わずかな差で弱い手ばかり残る）ので、
      // いまの強さの順に並べ、重みの累積を等間隔に区切って 1 つずつ取る。取られた手が区間ぶんの重みを代表する
      const cards6 = [0, 0, ...board], st = new Map();
      for (const ci of idx) { cards6[0] = COMBOS[ci][0]; cards6[1] = COMBOS[ci][1]; st.set(ci, evaluate(cards6)); }
      idx.sort((x, y) => st.get(x) - st.get(y) || x - y);
      let total = 0;
      for (const ci of idx) total += w[ci];
      const step = total / maxHands;
      wt.clear();
      let cum = 0, next = step / 2;
      for (const ci of idx) {
        cum += w[ci];
        while (next < cum) { wt.set(ci, (wt.get(ci) || 0) + step); next += step; }
      }
      if (p === 0 && keep >= 0 && w[keep] > 0 && !wt.has(keep)) wt.set(keep, w[keep]);
      idx = [...wt.keys()].sort((x, y) => x - y);
    }
    const n = idx.length, a = new Uint8Array(n), b = new Uint8Array(n), r = new Float64Array(n);
    idx.forEach((ci, k) => { a[k] = COMBOS[ci][0]; b[k] = COMBOS[ci][1]; r[k] = wt.get(ci); });
    const str = [], order = [], blocked = [], cards = [0, 0, ...board, 0];
    for (const rc of riverCards) {
      const s = new Int32Array(n), bl = new Uint8Array(n), list = [];
      cards[6] = rc;
      for (let i = 0; i < n; i++) {
        if (a[i] === rc || b[i] === rc) { bl[i] = 1; continue; }
        cards[0] = a[i]; cards[1] = b[i]; s[i] = evaluate(cards); list.push(i);
      }
      list.sort((x, y) => s[x] - s[y]);
      str.push(s); order.push(Int32Array.from(list)); blocked.push(bl);
    }
    return { n, idx, a, b, r, str, order, blocked, same: null };
  });
  for (const p of [0, 1]) {
    const pos = new Int32Array(1326).fill(-1);
    H[1 - p].idx.forEach((ci, k) => { pos[ci] = k; });
    H[p].same = Int32Array.from(H[p].idx, ci => pos[ci]);
  }

  // ---- 賭けの木 ----
  const sizes = (fracs, potNow, cap, lim) => {
    const out = [];
    for (const f of fracs) { let x = Math.round(f * potNow); if (x >= 0.7 * cap) x = cap; if (x > 0 && !out.includes(x)) out.push(x); }
    if (cap <= lim * potNow && !out.includes(cap)) out.push(cap);   // 浅いときだけオールインの額も足す
    return out;
  };
  const nodes = [], plus = algo === 'cfr+';
  function build(river, actor, c, need, r, wasChecked, nRaise) {
    const opp = 1 - actor, acts = [];
    const bf = river ? riverBetFracs : betFracs, rf = river ? riverRaiseFracs : raiseFracs, mr = river ? riverMaxRaises : maxRaises;
    // 賭けが閉じたとき: リバーならショーダウン、ターンならリバーの札へ（どちらかが残り 0 なら賭けは無し）
    const close = (cc, rr) => (river ? { type: 'show', c: cc }
      : { type: 'chance', child: Math.min(rr[0], rr[1]) > 0 ? build(true, oop, cc, 0, rr, false, 0) : { type: 'show', c: cc } });
    const grow = (kind, add, x, cap) => {
      const c2 = c.slice(), r2 = r.slice();
      c2[actor] += add; r2[actor] -= add;
      acts.push({ kind, add, allIn: x === cap, child: build(river, opp, c2, x, r2, false, nRaise + 1) });
    };
    if (need > 0) {
      acts.push({ kind: 'fold', add: 0, child: { type: 'fold', c, folder: actor } });
      const cc = c.slice(), rr = r.slice(); cc[actor] += need; rr[actor] -= need;
      acts.push({ kind: 'call', add: need, child: close(cc, rr) });
      const cap = Math.min(r[actor] - need, r[opp]);
      if (nRaise < mr && cap > 0) for (const x of sizes(rf, B + c[0] + c[1] + need, cap, river ? 1.5 : 2.5)) grow('raise', need + x, x, cap);
    } else {
      acts.push({ kind: 'check', add: 0, child: wasChecked ? close(c, r) : build(river, opp, c, 0, r, true, nRaise) });
      const cap = Math.min(r[actor], r[opp]);
      if (nRaise < mr && cap > 0) for (const x of sizes(bf, B + c[0] + c[1], cap, river ? 1.5 : 2.5)) grow('bet', x, x, cap);
    }
    const m = acts.length * H[actor].n * (river ? NK : 1);
    const node = { type: 'act', river, actor, acts, nA: acts.length, regret: new Float32Array(m), sum: new Float32Array(m) };
    nodes.push(node);
    return node;
  }
  const root = build(false, 0, [0, 0], toCall, stacks.slice(), checked, raises);

  // 作業用の配列は深さごとに 1 組だけ持って使い回す（毎回作ると、それだけで時間の 4 割を使う）
  const NMAX = Math.max(H[0].n, H[1].n, 1), MAXA = nodes.reduce((m, nd) => Math.max(m, nd.nA), 1), pool = [];
  const lvl = d => pool[d] || (pool[d] = {
    vals: new Float64Array(NMAX), out: new Float64Array(NMAX), r: new Float64Array(NMAX), r2: new Float64Array(NMAX),
    s: new Float32Array(MAXA * NMAX), vs: Array.from({ length: MAXA }, () => new Float64Array(NMAX)),
  });

  // ---- 終端の値。k = リバーの札の番号（ターンで降りた場合は -1）----
  const cs = new Float64Array(52);
  function termValue(node, p, reachO, k, out) {
    const me = H[p], op = H[1 - p], n = me.n;
    let total = 0;
    cs.fill(0);
    for (let j = 0; j < op.n; j++) { const r = reachO[j]; if (r > 0) { total += r; cs[op.a[j]] += r; cs[op.b[j]] += r; } }
    const cP = node.c[p], cO = node.c[1 - p], same = me.same;
    if (node.type === 'fold') {
      const pay = node.folder === p ? -cP : B + cO;
      for (let i = 0; i < n; i++) out[i] = pay * (total - cs[me.a[i]] - cs[me.b[i]] + (same[i] >= 0 ? reachO[same[i]] : 0));
      return out;
    }
    const wp = B + cO, lp = -cP, tp = (B + cP + cO) / 2 - cP;
    const mo = me.order[k], oo = op.order[k], ms = me.str[k], os = op.str[k], m = mo.length, q = oo.length;
    for (let i = 0; i < n; i++) out[i] = 0;
    for (let x = 0; x < m; x++) { const i = mo[x]; out[i] = tp * (total - cs[me.a[i]] - cs[me.b[i]] + (same[i] >= 0 ? reachO[same[i]] : 0)); }
    let sum = 0, j = 0;
    cs.fill(0);
    for (let x = 0; x < m; x++) {
      const i = mo[x], s = ms[i];
      while (j < q && os[oo[j]] < s) { const o = oo[j++], r = reachO[o]; sum += r; cs[op.a[o]] += r; cs[op.b[o]] += r; }
      out[i] += (wp - tp) * (sum - cs[me.a[i]] - cs[me.b[i]]);
    }
    sum = 0; j = q - 1; cs.fill(0);
    for (let x = m - 1; x >= 0; x--) {
      const i = mo[x], s = ms[i];
      while (j >= 0 && os[oo[j]] > s) { const o = oo[j--], r = reachO[o]; sum += r; cs[op.a[o]] += r; cs[op.b[o]] += r; }
      out[i] += (lp - tp) * (sum - cs[me.a[i]] - cs[me.b[i]]);
    }
    return out;
  }

  function strategyOf(node, k, avg, s) {
    const n = H[node.actor].n, nA = node.nA, off = node.river ? k * nA * n : 0, src = avg ? node.sum : node.regret;
    for (let i = 0; i < n; i++) {
      let z = 0;
      for (let a = 0; a < nA; a++) { const v = src[off + a * n + i]; if (v > 0) z += v; }
      if (z > 0) for (let a = 0; a < nA; a++) { const v = src[off + a * n + i]; s[a * n + i] = v > 0 ? v / z : 0; }
      else for (let a = 0; a < nA; a++) s[a * n + i] = 1 / nA;
    }
    return s;
  }

  // リバーの札ごとに下を呼んで足す。札を持っている手は、その札の分には入らない
  function chance(node, p, reachP, reachO, d, fn) {
    const me = H[p], op = H[1 - p], L = lvl(d), out = L.vals, ro = L.r, rp = reachP ? L.r2 : null;
    for (let i = 0; i < me.n; i++) out[i] = 0;
    for (let k = 0; k < NK; k++) {
      const bo = op.blocked[k], bp = me.blocked[k];
      for (let j = 0; j < op.n; j++) ro[j] = bo[j] ? 0 : reachO[j];
      if (rp) for (let i = 0; i < me.n; i++) rp[i] = bp[i] ? 0 : reachP[i];
      const v = fn(node.child, p, rp, ro, k, d + 1);
      for (let i = 0; i < me.n; i++) if (!bp[i]) out[i] += v[i];
    }
    for (let i = 0; i < me.n; i++) out[i] /= 44;   // 2 人の手 4 枚とボード 4 枚を除いた残り
    return out;
  }

  // 返す配列は深さ d の作業用。呼んだ側は、同じ深さを次に呼ぶ前に使い切る
  let T = 0;
  function walk(node, p, reachP, reachO, k, d) {
    if (node.type === 'chance') return chance(node, p, reachP, reachO, d, walk);
    const L = lvl(d);
    if (node.type !== 'act') return termValue(node, p, reachO, k, L.out);
    const n = H[node.actor].n, nA = node.nA, s = strategyOf(node, k, false, L.s), vals = L.vals, np = H[p].n, r = L.r;
    for (let i = 0; i < np; i++) vals[i] = 0;
    if (node.actor !== p) {
      for (let a = 0; a < nA; a++) {
        for (let i = 0; i < n; i++) r[i] = reachO[i] * s[a * n + i];
        const v = walk(node.acts[a].child, p, reachP, r, k, d + 1);
        for (let i = 0; i < np; i++) vals[i] += v[i];
      }
      return vals;
    }
    for (let a = 0; a < nA; a++) {
      for (let i = 0; i < n; i++) r[i] = reachP[i] * s[a * n + i];
      const v = walk(node.acts[a].child, p, r, reachO, k, d + 1), keepV = L.vs[a];
      for (let i = 0; i < n; i++) { keepV[i] = v[i]; vals[i] += s[a * n + i] * v[i]; }
    }
    const off = node.river ? k * nA * n : 0, reg = node.regret, sm = node.sum, w = plus ? T : 1;
    for (let a = 0; a < nA; a++) {
      const v = L.vs[a], base = off + a * n;
      for (let i = 0; i < n; i++) {
        const x = reg[base + i] + v[i] - vals[i];
        reg[base + i] = plus && x < 0 ? 0 : x;
        sm[base + i] += w * reachP[i] * s[a * n + i];
      }
    }
    return vals;
  }
  while (T < iters) {
    T++;
    for (const p of [0, 1]) walk(root, p, H[p].r, H[1 - p].r, -1, 0);
    if (!plus) {                                   // DCFR(1.5, 0, 2)
      const pos = T ** 1.5 / (T ** 1.5 + 1), sd = (T / (T + 1)) ** 2;
      for (const nd of nodes) {
        const reg = nd.regret, sm = nd.sum;
        for (let i = 0; i < reg.length; i++) { reg[i] *= reg[i] > 0 ? pos : 0.5; sm[i] *= sd; }
      }
    }
    if (T >= minIters && Date.now() - t0 > budgetMs) break;
  }

  // ---- 均衡からの遠さ: 相手の平均戦略への最善の応手の値から測る ----
  function best(node, p, _rp, reachO, k, d) {
    if (node.type === 'chance') return chance(node, p, null, reachO, d, best);
    const L = lvl(d);
    if (node.type !== 'act') return termValue(node, p, reachO, k, L.out);
    const nA = node.nA, vals = L.vals, np = H[p].n;
    if (node.actor === p) {
      for (let a = 0; a < nA; a++) {
        const v = best(node.acts[a].child, p, null, reachO, k, d + 1);
        if (a === 0) for (let i = 0; i < np; i++) vals[i] = v[i];
        else for (let i = 0; i < np; i++) if (v[i] > vals[i]) vals[i] = v[i];
      }
      return vals;
    }
    const n = H[node.actor].n, s = strategyOf(node, k, true, L.s), r = L.r;
    for (let i = 0; i < np; i++) vals[i] = 0;
    for (let a = 0; a < nA; a++) {
      for (let i = 0; i < n; i++) r[i] = reachO[i] * s[a * n + i];
      const v = best(node.acts[a].child, p, null, r, k, d + 1);
      for (let i = 0; i < np; i++) vals[i] += v[i];
    }
    return vals;
  }
  let M = 0, br = 0;
  const brValue = [0, 0];   // 相手の平均戦略に最善で応じたときの値（1 ハンドあたりのチップ）
  {
    const nc = termValue({ type: 'fold', folder: 0, c: [-1, 0] }, 0, H[1].r, -1, new Float64Array(NMAX));
    for (let i = 0; i < H[0].n; i++) M += H[0].r[i] * nc[i];
    for (const p of [0, 1]) {
      const v = best(root, p, null, H[1 - p].r, -1, 0);
      for (let i = 0; i < H[p].n; i++) brValue[p] += H[p].r[i] * v[i];
      br += brValue[p]; brValue[p] /= M || 1;
    }
  }
  // 両者が平均戦略で打つときの値（2026-12-16、スポット練習のターン用）。best と同じ形で、自分の番も平均戦略で混ぜる
  function evalAvg(node, p, _rp, reachO, k, d) {
    if (node.type === 'chance') return chance(node, p, null, reachO, d, evalAvg);
    const L = lvl(d);
    if (node.type !== 'act') return termValue(node, p, reachO, k, L.out);
    const n = H[node.actor].n, nA = node.nA, vals = L.vals, np = H[p].n, s = strategyOf(node, k, true, L.s), r = L.r;
    for (let i = 0; i < np; i++) vals[i] = 0;
    for (let a = 0; a < nA; a++) {
      if (node.actor === p) {
        const v = evalAvg(node.acts[a].child, p, null, reachO, k, d + 1);
        for (let i = 0; i < np; i++) vals[i] += s[a * n + i] * v[i];
      } else {
        for (let i = 0; i < n; i++) r[i] = reachO[i] * s[a * n + i];
        const v = evalAvg(node.acts[a].child, p, null, r, k, d + 1);
        for (let i = 0; i < np; i++) vals[i] += v[i];
      }
    }
    return vals;
  }
  const n0 = H[0].n, avg = strategyOf(root, -1, true, new Float32Array(root.nA * n0));
  const total = H[0].r.reduce((x, y) => x + y, 0);
  return {
    actions: root.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })),
    exploitability: M > 0 ? (br - B * M) / M : 0, hands: [H[0].n, H[1].n], iterations: T, brValue, ms: Date.now() - t0,
    rangeFreq: root.acts.map((_, a) => { let s = 0; for (let i = 0; i < n0; i++) s += H[0].r[i] * avg[a * n0 + i]; return s / total; }),
    // 手番の人の手ごとに、根の各アクションの値（チップ。相手が平均戦略で打つとき。相手の手と重ならない重みで割る）。
    // 値はこの判断の時点から数える（降りると 0。ポットは取ったときに足す）。返すのは { idx, weight, values[i][a], freq[i][a] }
    rootValues() {
      const den = termValue({ type: 'fold', folder: 0, c: [-1, 0] }, 0, H[1].r, -1, new Float64Array(NMAX)).slice(0, n0);
      const per = root.acts.map(({ child }) => evalAvg(child, 0, null, H[1].r, -1, 1).slice(0, n0));
      return {
        idx: Array.from(H[0].idx), weight: Array.from(H[0].r),
        values: Array.from({ length: n0 }, (_, i) => per.map(v => (den[i] > 0 ? v[i] / den[i] : 0) + 0)),
        freq: Array.from({ length: n0 }, (_, i) => root.acts.map((_, a) => avg[a * n0 + i])),
      };
    },
    strategyFor(comboIndex) {
      const i = H[0].idx.indexOf(comboIndex);
      return i < 0 ? null : root.acts.map((_, a) => avg[a * n0 + i]);
    },
    // 次の判断にレンジを引き継ぐための材料: 手番の人の全部の手の頻度と、各アクションの直後の相手の応じ方（この回りのうちだけ）
    policy() {
      const n1 = H[1].n;
      return {
        idx: [Array.from(H[0].idx), Array.from(H[1].idx)], weight: [Array.from(H[0].r), Array.from(H[1].r)], mine: avg,
        resp: root.acts.map(({ child }) => (child && child.type === 'act' && child.actor === 1 && !child.river
          ? { acts: child.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })), s: strategyOf(child, -1, true, new Float32Array(child.nA * n1)) } : null)),
      };
    },
  };
}
