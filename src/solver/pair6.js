// 3〜6 人卓のプリフロップで「1 人がレイズで入った後」を、入った人 p と後ろの 1 人 q の 2 人のゲームとして解く（2026-12-06、9 回目）。
// src/solver/preflop6.js は最初に入る範囲と 2 人の部分を同時に解いていた（3 人以上のゲームなので収束の保証が無い）。
// ここでは p の入る範囲を「いまの最初に入る範囲の表」（src/data/preflop6.js）で固定して入力にするので、組ごとに 2 人の和が一定のゲームになり、CFR+ で収束する。
// 縮め方（preflop6.js の 2 人の部分と同じ）:
//   - q は「降りる / コール / 3 ベット」（浅いときは直接のオールインも）。p と q の間の人と、q より後ろの人は降りたものとする。
//     降りた人のブラインドはデッドマネーとしてポットに入る。
//   - その後は 2 人で 3 ベット → 4 ベット → オールイン（残りの 4 割以上を入れる額はオールイン。25bb 以下は直接のオールインも選べる）。
//   - コールで閉じたらフロップ以降は打たず、勝率 ×「実際に取れる割合」（1 対 1 の表と同じ式。rLo・pos・play）で分ける。
//     q がコールで閉じたときは、q より後ろに残る人数 × multi だけ q の取れる割合を下げる（後ろから上げられる・多人数になる分の代わり。経験則）。
//   - 相手どうしの札の重なりは見ない。チップの損得だけ。2 人の実効スタック S。
// 返す値: ノード（path・player（0 = p、1 = q）・acts・strat）と、この組のゲームの遠さ（両者の最良応答の得の和、bb / 回）。
import { isSuited, isPair, classRanks } from '../core/handclass.js';

const N = 169;

// ladder3 = 3 ベットの額（open の何倍か）。IP（q がブラインドでない）と OOP（q がブラインド）で分ける
export function pairTree6(S, bp, bq, open, { ip3 = 3, oop3 = 4, mul = 2.3 } = {}) {
  const nodes = [], ladder = [open * (bq > 0 ? oop3 : ip3)];
  ladder.push(ladder[0] * mul);
  const make = (player, bets, level, path) => {
    const node = { path, player, bets: bets.slice(), acts: [], kids: [] }, cur = Math.max(...bets);
    nodes.push(node);
    node.acts.push(['f']); node.kids.push({ terminal: 'fold', folder: player, bets });
    node.acts.push(['c']); node.kids.push({ terminal: 'show', bets: [cur, cur] });
    if (cur < S) {
      let to = level < ladder.length ? ladder[level] : S;
      if (to >= 0.4 * S) to = S;
      const nb = bets.slice(); nb[player] = to;
      node.acts.push([to >= S ? 'a' : 'r', to]); node.kids.push(make(1 - player, nb, level + 1, path + (to >= S ? 'a' : 'r')));
      if (to < S && S <= 25) {
        const ab = bets.slice(); ab[player] = S;
        node.acts.push(['a', S]); node.kids.push(make(1 - player, ab, level + 1, path + 'a'));
      }
    }
    return node;
  };
  make(1, [bp, bq], 0, '');
  return nodes;
}

// リンプへの答えの木（2026-12-06、9 回目）。席 0 = リンプした人 L（1bb 入れてある）、席 1 = 後ろの人 R（自分のブラインド bq）。R から:
//   R が BB: チェック（そのまま勝率で分ける）/ iso まで上げる。R が BB でない: 降りる / コール（リンプで続く）/ iso まで上げる。
//   上げられた L: 降りる / コール / 3 倍に上げ返す（残りの 4 割以上はオールイン。25bb 以下は直接のオールインも）。その先は pairTree6 と同じ
export function limpTree6(S, bq, isBB, iso, { mul = 3 } = {}) {
  const nodes = [];
  const make = (player, bets, level, path) => {
    const node = { path, player, bets: bets.slice(), acts: [], kids: [] }, cur = Math.max(...bets);
    nodes.push(node);
    if (bets[player] < cur) { node.acts.push(['f']); node.kids.push({ terminal: 'fold', folder: player, bets }); }
    node.acts.push(['c']); node.kids.push({ terminal: 'show', bets: [cur, cur] });
    if (cur < S) {
      let to = level === 0 ? iso : cur * mul;
      if (to >= 0.4 * S) to = S;
      const nb = bets.slice(); nb[player] = to;
      node.acts.push([to >= S ? 'a' : 'r', to]); node.kids.push(make(1 - player, nb, level + 1, path + (to >= S ? 'a' : 'r')));
      if (to < S && S <= 25 && level > 0) {
        const ab = bets.slice(); ab[player] = S;
        node.acts.push(['a', S]); node.kids.push(make(1 - player, ab, level + 1, path + 'a'));
      }
    }
    return node;
  };
  make(1, [1, isBB ? 1 : bq], 0, '');
  return nodes;
}

export function realize(pct, { rLo = 0.5, pos = 0.1, play = 0.08 } = {}) {
  const rIP = new Float64Array(N), rOOP = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    let pl;
    if (isPair(c)) pl = 0.3;
    else { const [hi, lo] = classRanks(c), gap = hi - lo - 1; pl = (isSuited(c) ? 1 : -0.4) + (gap === 0 ? 0.5 : gap === 1 ? 0.3 : gap === 2 ? 0.1 : -0.2); }
    const b = (rLo + (1.05 - rLo) * (1 - pct[c])) * (1 + play * pl);
    rIP[c] = b * (1 + pos); rOOP[c] = b * (1 - pos);
  }
  return { rIP, rOOP };
}

// n = 配られた人数、p < q = 位置（打つ順。n-2 = SB、n-1 = BB）、openW = p の入る範囲（分類ごとの頻度）
// limp = { iso }: p はレイズではなくリンプで入った（openW = リンプした手の範囲）。R の上げの額 iso（bb）。limpTree6 の木で解く
// frozen = Map(path → 戦略)。R（席 1）のそのノードを固定して解く（L の最良応答の値 br.p を測るため。gen-limp6.js が使う）
export function solvePair6(E, W, n, S, p, q, openW, { pct, rLo = 0.5, pos = 0.1, play = 0.08, multi = 0.1, iters = 800, sizes = {}, limp = null, frozen = null, noSub = false, fillNear = false } = {}) {
  const own = x => (x === n - 2 ? 0.5 : x === n - 1 ? 1 : 0), open = p === n - 2 ? 3 : 2.2;
  const nodes = limp ? limpTree6(S, own(q), q === n - 1, limp.iso) : pairTree6(S, open, own(q), open, sizes);
  for (const nd of nodes) { const k = nd.acts.length; nd.reg = new Float64Array(N * k); nd.sum = new Float64Array(N * k); nd.cur = new Float64Array(N * k).fill(1 / k); }
  if (frozen) for (const nd of nodes) if (nd.player === 1 && frozen.has(nd.path)) { nd.fixed = frozen.get(nd.path); nd.cur = Float64Array.from(nd.fixed); }
  const D = 1.5 - own(p) - own(q), qIP = q < n - 2 || p === n - 2, qPen = 1 - multi * (n - 1 - q);
  const { rIP, rOOP } = realize(pct, { rLo, pos, play });
  const term = (t, me, ro, out) => {
    const b = t.bets;
    if (t.terminal === 'fold') {
      const v = t.folder === me ? -b[me] : b[1 - me] + D;
      for (let i = 0; i < N; i++) { let s = 0; const row = i * N; for (let j = 0; j < N; j++) s += W[row + j] * ro[j]; out[i] = v * s; }
      return;
    }
    const x = b[0], f = x >= S ? 0 : 1 - x / S, meIP = (me === 1) === qIP;
    const rMe = meIP ? rIP : rOOP, rOp = meIP ? rOOP : rIP, penMe = me === 1 ? qPen : 1, penOp = me === 1 ? 1 : qPen;
    for (let i = 0; i < N; i++) {
      let s = 0; const row = i * N, ri = 1 + f * (rMe[i] * penMe - 1);
      for (let j = 0; j < N; j++) {
        const w = W[row + j] * ro[j];
        if (w === 0) continue;
        let e = E[row + j];
        if (f > 0) { const a = e * ri, c = (1 - e) * (1 + f * (rOp[j] * penOp - 1)); e = a / (a + c); }
        s += w * (e * (2 * x + D) - x);
      }
      out[i] = s;
    }
  };
  const walk = (nd, me, rp, ro, t, mode) => {
    const out = new Float64Array(N);
    if (nd.terminal) { term(nd, me, ro, out); return out; }
    const k = nd.acts.length, st = mode === 'cfr' ? nd.cur : nd.avg;
    if (nd.player === me) {
      const vals = [];
      for (let a = 0; a < k; a++) {
        let nrp = rp;
        if (mode === 'cfr') { nrp = new Float64Array(N); for (let i = 0; i < N; i++) nrp[i] = rp[i] * st[i * k + a]; }
        vals.push(walk(nd.kids[a], me, nrp, ro, t, mode));
      }
      for (let i = 0; i < N; i++) {
        if (mode === 'br') { let m = -Infinity; for (let a = 0; a < k; a++) if (vals[a][i] > m) m = vals[a][i]; out[i] = m; continue; }
        let v = 0;
        for (let a = 0; a < k; a++) v += st[i * k + a] * vals[a][i];
        out[i] = v;
        if (mode === 'cfr') for (let a = 0; a < k; a++) {
          nd.reg[i * k + a] = Math.max(0, nd.reg[i * k + a] + vals[a][i] - v);
          nd.sum[i * k + a] += t * rp[i] * st[i * k + a];
        }
      }
    } else {
      for (let a = 0; a < k; a++) {
        const nro = new Float64Array(N);
        for (let j = 0; j < N; j++) nro[j] = ro[j] * st[j * k + a];
        const v = walk(nd.kids[a], me, rp, nro, t, mode);
        for (let i = 0; i < N; i++) out[i] += v[i];
      }
    }
    return out;
  };
  const refresh = who => {
    for (const nd of nodes) {
      if (nd.player !== who || nd.fixed) continue;
      const k = nd.acts.length;
      for (let i = 0; i < N; i++) {
        let s = 0;
        for (let a = 0; a < k; a++) s += nd.reg[i * k + a];
        for (let a = 0; a < k; a++) nd.cur[i * k + a] = s > 0 ? nd.reg[i * k + a] / s : 1 / k;
      }
    }
  };
  const ones = new Float64Array(N).fill(1), ow = Float64Array.from(openW);
  for (let t = 1; t <= iters; t++) {
    walk(nodes[0], 1, ones, ow, t, 'cfr'); refresh(1);
    walk(nodes[0], 0, ow, ones, t, 'cfr'); refresh(0);
  }
  for (const nd of nodes) {
    const k = nd.acts.length; nd.avg = new Float64Array(N * k);
    if (nd.fixed) { nd.avg.set(nd.fixed); continue; }
    for (let i = 0; i < N; i++) { let s = 0; for (let a = 0; a < k; a++) s += nd.sum[i * k + a]; for (let a = 0; a < k; a++) nd.avg[i * k + a] = s > 0 ? nd.sum[i * k + a] / s : 1 / k; }
  }
  // 遠さ: 平均戦略に対して、それぞれが最良応答に替えて得られる量の和（bb / この組の局面 1 回）
  let tot = 0; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) tot += ow[i] * W[i * N + j];
  const sum = (v, w) => { let s = 0; for (let i = 0; i < N; i++) s += v[i] * w[i]; return s / tot; };
  const vq = sum(walk(nodes[0], 1, ones, ow, 0, 'avg'), ones), vp = sum(walk(nodes[0], 0, ow, ones, 0, 'avg'), ow);
  const bq = sum(walk(nodes[0], 1, ones, ow, 0, 'br'), ones), bp = sum(walk(nodes[0], 0, ow, ones, 0, 'br'), ow);
  // 各ノードに来る手全体のうち、各アクションを選ぶ割合（説明用。自分の到達だけを追う近似）と、両者の到達（reachAll）。
  // 相手がほぼ選ばない上げ（その節に来る手のうち SUB_MIN 未満。例: 25bb の表の小さい 3 ベットは、解では 3 ベットが全部オールインなので 0.5% 未満）の先は、
  // 相手の到達がほぼ 0 のまま解いた答えになり根拠が無い。そこで、その上げの代わりに同じ節で一番よく選ばれる上げ（オールインなど）の到達で相手のレンジを読み替え、
  // その先の部分木だけを解き直す（1 対 1 の offtree.js と同じ考え方。2026-12-06、10 回目）。読み替えた上げは acts の 3 つ目に代わりの番号を書く（ranges.js の mwPath が読む）
  const SUB_MIN = 0.005;
  const rw = new Float64Array(N); for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) rw[i] += W[i * N + j];
  const mass = v => { let z = 0; for (let i = 0; i < N; i++) z += rw[i] * v[i]; return z; };
  const subtree = root => { const out = []; const go = nd => { if (nd.terminal) return; out.push(nd); nd.kids.forEach(go); }; go(root); return out; };
  const resolveSub = (root, r) => {
    const sub = subtree(root);
    for (const nd of sub) { const k = nd.acts.length; nd.reg.fill(0); nd.sum.fill(0); nd.cur.fill(1 / k); }
    const ref = who => { for (const nd of sub) { if (nd.player !== who) continue; const k = nd.acts.length; for (let i = 0; i < N; i++) { let z = 0; for (let a = 0; a < k; a++) z += nd.reg[i * k + a]; for (let a = 0; a < k; a++) nd.cur[i * k + a] = z > 0 ? nd.reg[i * k + a] / z : 1 / k; } } };
    for (let t = 1; t <= iters; t++) { walk(root, 1, r[1], r[0], t, 'cfr'); ref(1); walk(root, 0, r[0], r[1], t, 'cfr'); ref(0); }
    for (const nd of sub) { const k = nd.acts.length; for (let i = 0; i < N; i++) { let z = 0; for (let a = 0; a < k; a++) z += nd.sum[i * k + a]; for (let a = 0; a < k; a++) nd.avg[i * k + a] = z > 0 ? nd.sum[i * k + a] / z : 1 / k; } }
  };
  const freqs = new Map(), reachAll = new Map();
  const reach = (nd, r) => {
    if (nd.terminal) return;
    const k = nd.acts.length, f = new Array(k).fill(0), me = r[nd.player], z = mass(me);
    for (let i = 0; i < N; i++) for (let a = 0; a < k; a++) f[a] += rw[i] * me[i] * nd.avg[i * k + a];
    const fr = f.map(x => (z > 0 ? x / z : 0));
    freqs.set(nd, fr);
    reachAll.set(nd, r);
    nd.kids.forEach((kid, a) => {
      if (kid.terminal) return;
      let row = a;
      if (!noSub && z > 0 && fr[a] < SUB_MIN && 'ra'.includes(nd.acts[a][0])) {
        let b = -1; nd.acts.forEach((x, j) => { if (j !== a && 'ra'.includes(x[0]) && fr[j] >= SUB_MIN && (b < 0 || fr[j] > fr[b])) b = j; });
        if (b >= 0) { row = b; nd.acts[a] = [nd.acts[a][0], nd.acts[a][1], b]; }
      }
      const nr = r.slice(); nr[nd.player] = Float64Array.from(me, (x, i) => x * nd.avg[i * k + row]);
      if (row !== a) resolveSub(kid, nr);
      reach(kid, nr);
    });
  };
  reach(nodes[0], [ow, ones]);
  // そのノードに自分が来ない手（入る範囲の外の手など）は、CFR では一様（1/k）のまま残る。表の外の手で入った人（人や性格の CPU）にも答えを出すため、
  // その節の相手のレンジ（読み替えた後の到達）と、その先の相手の表の打ち方に対する最良応答（その先の自分も最良応答）で埋める（2026-12-06、10 回目）。
  // 9 回目は「来る手のうち強さの順位（pct）が一番近い手の頻度」で埋めていたので、範囲より弱い手が範囲の一番下の手（受けやブラフの 4 ベット）の答えになっていた
  // （例: UTG の 98o が 3 ベットにコール 91%）。相手がほぼ来ない節（どの行動の値もほぼ同じ）だけは前の埋め方。fillNear = 1 で前の埋め方（測定用）
  const filled = nd => {
    const k = nd.acts.length, r = reachAll.get(nd), out = Float64Array.from(nd.avg);
    if (!r) return out;
    const own = r[nd.player], live = []; for (let i = 0; i < N; i++) if (own[i] > 1e-4) live.push(i);
    if (!live.length) return out;
    const vals = fillNear ? null : nd.kids.map(kid => walk(kid, nd.player, ones, r[1 - nd.player], 0, 'br'));
    for (let i = 0; i < N; i++) {
      if (own[i] > 1e-4) continue;
      if (vals) {
        let best = 0, lo = Infinity, hi = -Infinity;
        for (let a = 0; a < k; a++) { const v = vals[a][i]; if (v > vals[best][i] + 1e-12) best = a; lo = Math.min(lo, v); hi = Math.max(hi, v); }
        if (hi - lo > 1e-9) { for (let a = 0; a < k; a++) out[i * k + a] = a === best ? 1 : 0; continue; }
      }
      let b = live[0]; for (const j of live) if (Math.abs(pct[j] - pct[i]) < Math.abs(pct[b] - pct[i])) b = j;
      for (let a = 0; a < k; a++) out[i * k + a] = nd.avg[b * k + a];
    }
    return out;
  };
  return {
    nodes: nodes.map(nd => ({ path: nd.path, player: nd.player, acts: nd.acts.map(a => (a[2] != null ? [a[0], +a[1].toFixed(1), a[2]] : a[1] ? [a[0], +a[1].toFixed(1)] : [a[0]])), strat: filled(nd), freq: freqs.get(nd) })),
    value: { p: vp, q: vq }, br: { p: bp, q: bq }, exploit: (bq - vq) + (bp - vp), brGain: { p: bp - vp, q: bq - vq }, dead: D, qIP,
  };
}
