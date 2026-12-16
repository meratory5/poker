// フロップの 1 対 1 を解く。全部（ターンの札 49 × リバーの札 48 × 賭け）をたどると分単位かかるので、先を 1 段だけ読む:
//   フロップの賭け → ターンの札（49 通り）→ ターンの賭け → リバーは賭けなしでショーダウン。
// リバーの賭けを省いた近似で、「均衡からの遠さ」はこの縮めたゲームの中での値。
// ショーダウンは、ターンの札ごとに作っておく勝ち数の表（手 × 手、リバー 44 通りのうち何通り勝つか）との積で出す。
// 入力は turn.js と同じ。
import { evaluate } from '../core/evaluator.js';
import { COMBOS } from '../core/handclass.js';

// 手を maxHands 個に間引く。強さの順に並べ、重みの累積を等間隔に区切って 1 つずつ取る（重い順に取ると偏る）
export function thinRange(w, board, maxHands, keep = -1) {
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  let idx = [];
  for (let i = 0; i < 1326; i++) if (w[i] > 0 && !dead[COMBOS[i][0]] && !dead[COMBOS[i][1]]) idx.push(i);
  const wt = new Map(idx.map(ci => [ci, w[ci]]));
  if (idx.length > maxHands) {
    const cards = [0, 0, ...board], st = new Map();
    for (const ci of idx) { cards[0] = COMBOS[ci][0]; cards[1] = COMBOS[ci][1]; st.set(ci, evaluate(cards)); }
    idx.sort((x, y) => st.get(x) - st.get(y) || x - y);
    let total = 0;
    for (const ci of idx) total += w[ci];
    const step = total / maxHands;
    wt.clear();
    let cum = 0, next = step / 2;
    for (const ci of idx) { cum += w[ci]; while (next < cum) { wt.set(ci, (wt.get(ci) || 0) + step); next += step; } }
    if (keep >= 0 && w[keep] > 0 && !dead[COMBOS[keep][0]] && !dead[COMBOS[keep][1]] && !wt.has(keep)) wt.set(keep, w[keep]);
    idx = [...wt.keys()].sort((x, y) => x - y);
  }
  return { idx, weight: idx.map(ci => wt.get(ci)) };
}

export function solveFlop({ board, ranges, pot, toCall = 0, stacks, checked = false, raises = 0, oop = 0,
  iters = 400, budgetMs = Infinity, minIters = 10, maxHands = 110, keep = -1,
  betFracs = [0.5], raiseFracs = [0.75], maxRaises = 2, turnBetFracs = [0.66], turnRaiseFracs = [0.75], turnMaxRaises = 1 }) {
  const t0 = Date.now(), B = pot;
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const turnCards = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) turnCards.push(c);
  const NK = turnCards.length;

  const H = ranges.map((w, p) => {
    const { idx, weight } = thinRange(w, board, maxHands, p === 0 ? keep : -1);
    const n = idx.length, a = new Uint8Array(n), b = new Uint8Array(n), r = Float64Array.from(weight);
    idx.forEach((ci, k) => { a[k] = COMBOS[ci][0]; b[k] = COMBOS[ci][1]; });
    const blocked = turnCards.map(tc => Uint8Array.from({ length: n }, (_, i) => (a[i] === tc || b[i] === tc ? 1 : 0)));
    return { n, idx, a, b, r, blocked, same: null };
  });
  const n0 = H[0].n, n1 = H[1].n;
  for (const p of [0, 1]) {
    const pos = new Int32Array(1326).fill(-1);
    H[1 - p].idx.forEach((ci, k) => { pos[ci] = k; });
    H[p].same = Int32Array.from(H[p].idx, ci => pos[ci]);
  }

  // ---- 勝ち数の表: W0[k][i*n1+j] = ターンの札 k のとき、0 の手 i が 1 の手 j にリバーで勝つ割合（W1 は 1 が勝つ割合）----
  const clash = new Uint8Array(n0 * n1);
  for (let i = 0; i < n0; i++) for (let j = 0; j < n1; j++) {
    if (H[0].a[i] === H[1].a[j] || H[0].a[i] === H[1].b[j] || H[0].b[i] === H[1].a[j] || H[0].b[i] === H[1].b[j]) clash[i * n1 + j] = 1;
  }
  const W0 = [], W1 = [];
  {
    const s0 = new Int32Array(n0), s1 = new Int32Array(n1), cards = [0, 0, ...board, 0, 0];
    for (let k = 0; k < NK; k++) {
      const tc = turnCards[k], w0 = new Float32Array(n0 * n1), w1 = new Float32Array(n0 * n1);
      cards[5] = tc;
      for (const rc of turnCards) {
        if (rc === tc) continue;
        cards[6] = rc;
        for (const [p, s] of [[0, s0], [1, s1]]) {
          const h = H[p];
          for (let i = 0; i < h.n; i++) {
            if (h.a[i] === tc || h.b[i] === tc || h.a[i] === rc || h.b[i] === rc) { s[i] = -1; continue; }
            cards[0] = h.a[i]; cards[1] = h.b[i]; s[i] = evaluate(cards);
          }
        }
        for (let i = 0; i < n0; i++) {
          const x = s0[i];
          if (x < 0) continue;
          const base = i * n1;
          for (let j = 0; j < n1; j++) {
            const y = s1[j];
            if (y < 0 || clash[base + j]) continue;
            if (x > y) w0[base + j]++; else if (x < y) w1[base + j]++;
          }
        }
      }
      for (let i = 0; i < w0.length; i++) { w0[i] /= 44; w1[i] /= 44; }
      W0.push(w0); W1.push(w1);
    }
  }
  const prepMs = Date.now() - t0;

  // ---- 賭けの木（turn = ターンの賭けの部分か）----
  const nodes = [];
  const sizes = (fracs, potNow, cap, lim) => {
    const out = [];
    for (const f of fracs) { let x = Math.round(f * potNow); if (x >= 0.7 * cap) x = cap; if (x > 0 && !out.includes(x)) out.push(x); }
    if (cap <= lim * potNow && !out.includes(cap)) out.push(cap);
    return out;
  };
  function build(turn, actor, c, need, r, wasChecked, nRaise) {
    const opp = 1 - actor, acts = [];
    const bf = turn ? turnBetFracs : betFracs, rf = turn ? turnRaiseFracs : raiseFracs, mr = turn ? turnMaxRaises : maxRaises;
    const close = (cc, rr) => (turn ? { type: 'show', c: cc }
      : { type: 'chance', child: Math.min(rr[0], rr[1]) > 0 ? build(true, oop, cc, 0, rr, false, 0) : { type: 'show', c: cc } });
    const grow = (kind, add, x, cap) => {
      const c2 = c.slice(), r2 = r.slice();
      c2[actor] += add; r2[actor] -= add;
      acts.push({ kind, add, allIn: x === cap, child: build(turn, opp, c2, x, r2, false, nRaise + 1) });
    };
    if (need > 0) {
      acts.push({ kind: 'fold', add: 0, child: { type: 'fold', c, folder: actor } });
      const cc = c.slice(), rr = r.slice(); cc[actor] += need; rr[actor] -= need;
      acts.push({ kind: 'call', add: need, child: close(cc, rr) });
      const cap = Math.min(r[actor] - need, r[opp]);
      if (nRaise < mr && cap > 0) for (const x of sizes(rf, B + c[0] + c[1] + need, cap, turn ? 1.5 : 2.5)) grow('raise', need + x, x, cap);
    } else {
      acts.push({ kind: 'check', add: 0, child: wasChecked ? close(c, r) : build(turn, opp, c, 0, r, true, nRaise) });
      const cap = Math.min(r[actor], r[opp]);
      if (nRaise < mr && cap > 0) for (const x of sizes(bf, B + c[0] + c[1], cap, turn ? 1.5 : 2.5)) grow('bet', x, x, cap);
    }
    const m = acts.length * H[actor].n * (turn ? NK : 1);
    const node = { type: 'act', turn, actor, acts, nA: acts.length, regret: new Float32Array(m), sum: new Float32Array(m) };
    nodes.push(node);
    return node;
  }
  const root = build(false, 0, [0, 0], toCall, stacks.slice(), checked, raises);

  const NMAX = Math.max(n0, n1, 1), MAXA = nodes.reduce((m, nd) => Math.max(m, nd.nA), 1), pool = [];
  const lvl = d => pool[d] || (pool[d] = {
    vals: new Float64Array(NMAX), out: new Float64Array(NMAX), r: new Float64Array(NMAX), r2: new Float64Array(NMAX),
    s: new Float32Array(MAXA * NMAX), vs: Array.from({ length: MAXA }, () => new Float64Array(NMAX)),
  });

  const cs = new Float64Array(52);
  function termValue(node, p, reachO, k, out) {
    const me = H[p], op = H[1 - p], n = me.n, same = me.same;
    let total = 0;
    cs.fill(0);
    for (let j = 0; j < op.n; j++) { const r = reachO[j]; if (r > 0) { total += r; cs[op.a[j]] += r; cs[op.b[j]] += r; } }
    const cP = node.c[p], cO = node.c[1 - p];
    if (node.type === 'fold') {
      const pay = node.folder === p ? -cP : B + cO;
      for (let i = 0; i < n; i++) out[i] = pay * (total - cs[me.a[i]] - cs[me.b[i]] + (same[i] >= 0 ? reachO[same[i]] : 0));
      return out;
    }
    const tp = (B + cP + cO) / 2 - cP, dw = B + cO - tp, dl = -cP - tp;
    for (let i = 0; i < n; i++) out[i] = tp * (total - cs[me.a[i]] - cs[me.b[i]] + (same[i] >= 0 ? reachO[same[i]] : 0));
    const win = p === 0 ? W0[k] : W1[k], lose = p === 0 ? W1[k] : W0[k];
    if (p === 0) {
      for (let i = 0; i < n0; i++) {
        let acc = 0;
        const base = i * n1;
        for (let j = 0; j < n1; j++) { const r = reachO[j]; if (r > 0) acc += r * (dw * win[base + j] + dl * lose[base + j]); }
        out[i] += acc;
      }
    } else {
      for (let i = 0; i < n0; i++) {
        const r = reachO[i];
        if (!(r > 0)) continue;
        const base = i * n1;
        for (let j = 0; j < n1; j++) out[j] += r * (dw * win[base + j] + dl * lose[base + j]);
      }
    }
    return out;
  }

  function strategyOf(node, k, avg, s) {
    const n = H[node.actor].n, nA = node.nA, off = node.turn ? k * nA * n : 0, src = avg ? node.sum : node.regret;
    for (let i = 0; i < n; i++) {
      let z = 0;
      for (let a = 0; a < nA; a++) { const v = src[off + a * n + i]; if (v > 0) z += v; }
      if (z > 0) for (let a = 0; a < nA; a++) { const v = src[off + a * n + i]; s[a * n + i] = v > 0 ? v / z : 0; }
      else for (let a = 0; a < nA; a++) s[a * n + i] = 1 / nA;
    }
    return s;
  }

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
    for (let i = 0; i < me.n; i++) out[i] /= 45;   // 2 人の手 4 枚とボード 3 枚を除いた残り
    return out;
  }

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
    const off = node.turn ? k * nA * n : 0, reg = node.regret, sm = node.sum;
    for (let a = 0; a < nA; a++) {
      const v = L.vs[a], base = off + a * n;
      for (let i = 0; i < n; i++) { reg[base + i] += v[i] - vals[i]; sm[base + i] += reachP[i] * s[a * n + i]; }
    }
    return vals;
  }
  while (T < iters) {
    T++;
    for (const p of [0, 1]) walk(root, p, H[p].r, H[1 - p].r, -1, 0);
    const pos = T ** 1.5 / (T ** 1.5 + 1), sd = (T / (T + 1)) ** 2;      // DCFR(1.5, 0, 2)
    for (const nd of nodes) {
      const reg = nd.regret, sm = nd.sum;
      for (let i = 0; i < reg.length; i++) { reg[i] *= reg[i] > 0 ? pos : 0.5; sm[i] *= sd; }
    }
    if (T >= minIters && Date.now() - t0 > budgetMs) break;
  }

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
  const brValue = [0, 0];
  {
    const nc = termValue({ type: 'fold', folder: 0, c: [-1, 0] }, 0, H[1].r, -1, new Float64Array(NMAX));
    for (let i = 0; i < n0; i++) M += H[0].r[i] * nc[i];
    for (const p of [0, 1]) {
      const v = best(root, p, null, H[1 - p].r, -1, 0);
      for (let i = 0; i < H[p].n; i++) brValue[p] += H[p].r[i] * v[i];
      br += brValue[p]; brValue[p] /= M || 1;
    }
  }
  const avg = strategyOf(root, -1, true, new Float32Array(root.nA * n0));
  const total = H[0].r.reduce((x, y) => x + y, 0);
  return {
    actions: root.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })),
    exploitability: M > 0 ? (br - B * M) / M : 0, hands: [n0, n1], iterations: T, brValue, ms: Date.now() - t0, prepMs,
    rangeFreq: root.acts.map((_, a) => { let s = 0; for (let i = 0; i < n0; i++) s += H[0].r[i] * avg[a * n0 + i]; return s / total; }),
    strategyFor(comboIndex) {
      const i = H[0].idx.indexOf(comboIndex);
      return i < 0 ? null : root.acts.map((_, a) => avg[a * n0 + i]);
    },
    // 次の判断にレンジを引き継ぐための材料: 手番の人の全部の手の頻度と、各アクションの直後の相手の応じ方（この回りのうちだけ）
    policy() {
      const n1 = H[1].n;
      return {
        idx: [Array.from(H[0].idx), Array.from(H[1].idx)], weight: [Array.from(H[0].r), Array.from(H[1].r)], mine: avg,
        resp: root.acts.map(({ child }) => (child && child.type === 'act' && child.actor === 1 && !child.turn
          ? { acts: child.acts.map(({ kind, add, allIn }) => ({ kind, add, allIn: !!allIn })), s: strategyOf(child, -1, true, new Float32Array(child.nA * n1)) } : null)),
      };
    },
  };
}
