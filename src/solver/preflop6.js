// 3〜6 人卓のプリフロップ（12bb より深いとき）を、縮めたゲームで解く。
// 縮め方:
//   - 最初に入る人（位置 p）は「レイズで入る / 降りる」だけ（リンプなし）。額は 2.2bb（SB は 3bb）。
//   - 後ろの人（位置 q）は順に「降りる / コール / 3 ベット」。誰か 1 人が降りなかったら、残りは全員降りる（3 人目は入らない）。
//   - その後は 2 人だけで、降りる / コール / レイズ（3 ベット → 4 ベット → オールイン）。残りの 4 割以上を入れる額はオールインにする。
//   - コールで賭けが閉じたらフロップ以降は打たず、勝率どおりに分ける。オールインでなければ「実際に取れる割合」で補正（1 対 1 の表と同じ式）。
//   - 相手どうしの札の重なりは見ない（自分の札との重なりだけ）。チップの損得だけ（順位の重みなし）。全員同じスタック S。
// 解き方: 2 人の部分（p, q の組ごとの木）は CFR+、最初に入るかどうかは regret matching+。全部を同時に回す。
// 3 人以上のゲームなので均衡への収束の保証は無い。
// 位置は打つ順: 0 = 最初 … n-3 = BTN、n-2 = SB、n-1 = BB。
import { isSuited, isPair, classRanks } from '../core/handclass.js';

const N = 169;

function pairTree(S, bp, bq, open) {
  const nodes = [], ladder = [open * (bq > 0 ? 4 : 3)];
  ladder.push(ladder[0] * 2.3);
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
      if (to < S && S <= 25) {                      // 浅いときは直接のオールインも選べる
        const ab = bets.slice(); ab[player] = S;
        node.acts.push(['a', S]); node.kids.push(make(1 - player, ab, level + 1, path + 'a'));
      }
    }
    return node;
  };
  make(1, [bp, bq], 0, '');     // 席 0 = 最初に入った人、席 1 = 後ろの人。後ろの人の番から
  return nodes;
}

// E = 169×169 の勝率、W = 同時に持てる組み合わせ数、pct = 強さの順位（0 最強）
export function solvePreflop6(E, W, n, S, iters = 600, { pct, rLo = 0.5, pos = 0.1, play = 0.08, multi = 0, tax = 0, log = null } = {}) {
  const own = p => (p === n - 2 ? 0.5 : p === n - 1 ? 1 : 0), openTo = p => (p === n - 2 ? 3 : 2.2);
  const rowW = new Float64Array(N);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) rowW[i] += W[i * N + j];
  const pl = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    if (isPair(c)) { pl[c] = 0.3; continue; }
    const [hi, lo] = classRanks(c), gap = hi - lo - 1;
    pl[c] = (isSuited(c) ? 1 : -0.4) + (gap === 0 ? 0.5 : gap === 1 ? 0.3 : gap === 2 ? 0.1 : -0.2);
  }
  const rIP = new Float64Array(N), rOOP = new Float64Array(N);
  for (let c = 0; c < N; c++) { const b = (rLo + (1.05 - rLo) * (1 - pct[c])) * (1 + play * pl[c]); rIP[c] = b * (1 + pos); rOOP[c] = b * (1 - pos); }

  const openReg = [], openCur = [], openSum = [], pairs = [];
  for (let p = 0; p < n - 1; p++) {
    openReg.push(new Float64Array(N * 2)); openCur.push(new Float64Array(N).fill(0.3)); openSum.push(new Float64Array(N));
    pairs.push([]);
    for (let q = p + 1; q < n; q++) {
      const nodes = pairTree(S, openTo(p), own(q), openTo(p));
      for (const nd of nodes) { const k = nd.acts.length; nd.reg = new Float64Array(N * k); nd.sum = new Float64Array(N * k); nd.cur = new Float64Array(N * k).fill(1 / k); }
      // フロップ以降で後ろの位置になるのはどちらか: ブラインドでない後ろの人、または SB 対 BB の BB
      pairs[p][q] = { nodes, dead: 1.5 - own(p) - own(q), qIP: q < n - 2 || p === n - 2,
        // 後ろにまだ人が残っている位置でコールすると、その人たちに再レイズされたり多人数になったりして取り分が減る。この縮めたゲームには 3 人目がいないので、取れる割合を「後ろに残る人数 × multi」だけ下げて代える（経験則）
        qPen: 1 - multi * (n - 1 - q) };
    }
  }
  const term = (t, me, ro, P, out) => {
    const b = t.bets, D = P.dead;
    if (t.terminal === 'fold') {
      const v = t.folder === me ? -b[me] : b[1 - me] + D;
      for (let i = 0; i < N; i++) { let s = 0; const row = i * N; for (let j = 0; j < N; j++) s += W[row + j] * ro[j]; out[i] = v * s; }
      return;
    }
    const x = b[0], f = x >= S ? 0 : 1 - x / S, meIP = (me === 1) === P.qIP;
    const rMe = meIP ? rIP : rOOP, rOp = meIP ? rOOP : rIP;
    const penMe = me === 1 ? P.qPen : 1, penOp = me === 1 ? 1 : P.qPen;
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
  // 席 me の反実仮想の値。mode: 'cfr' = いまの戦略で回して regret を足す、'avg' = 平均戦略の値だけ
  const walk = (nd, me, rp, ro, P, t, mode) => {
    const out = new Float64Array(N);
    if (nd.terminal) { term(nd, me, ro, P, out); return out; }
    const k = nd.acts.length, st = mode === 'cfr' ? nd.cur : nd.avg;
    if (nd.player === me) {
      const vals = [];
      for (let a = 0; a < k; a++) {
        const nrp = new Float64Array(N);
        for (let i = 0; i < N; i++) nrp[i] = rp[i] * st[i * k + a];
        vals.push(walk(nd.kids[a], me, nrp, ro, P, t, mode));
      }
      for (let i = 0; i < N; i++) {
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
        const v = walk(nd.kids[a], me, rp, nro, P, t, mode);
        for (let i = 0; i < N; i++) out[i] += v[i];
      }
    }
    return out;
  };
  const refresh = (nodes, who) => {
    for (const nd of nodes) {
      if (nd.player !== who) continue;
      const k = nd.acts.length;
      for (let i = 0; i < N; i++) {
        let s = 0;
        for (let a = 0; a < k; a++) s += nd.reg[i * k + a];
        for (let a = 0; a < k; a++) nd.cur[i * k + a] = s > 0 ? nd.reg[i * k + a] / s : 1 / k;
      }
    }
  };
  const ones = new Float64Array(N).fill(1);
  // 位置 p が手 i でレイズで入ったときの値（bb、ハンドの始めから数えた増減）。strat = 'cur' か 'avg'
  const openEV = (p, U, key) => {
    const ev = new Float64Array(N), none = new Float64Array(N).fill(1), winAll = 1.5 - own(p);
    for (let q = p + 1; q < n; q++) {
      const root = pairs[p][q].nodes[0], k = root.acts.length, st = root[key];
      for (let i = 0; i < N; i++) {
        let fq = 0; const row = i * N;
        for (let j = 0; j < N; j++) fq += W[row + j] * st[j * k];          // アクション 0 = 降りる
        fq /= rowW[i];
        // U = q だけが相手のときの値（q が降りる分も含む）。降りる分を引いて「q が入ってきたとき」の分だけにする
        ev[i] += none[i] * (U[q][i] / rowW[i] - fq * winAll);
        none[i] *= fq;
      }
    }
    // tax = 入った人が、後ろに残る 1 人あたりに払う見えない費用（bb）。3 人目が入ってくる・挟まれる・前の位置でフロップ以降を打つ、といった
    // この縮めたゲームに無い不利をまとめて代える経験則のつまみ。実戦の計測（tools/probe6.js）で合わせる
    for (let i = 0; i < N; i++) ev[i] += none[i] * winAll - tax * (n - 1 - p);
    return ev;
  };
  for (let t = 1; t <= iters; t++) {
    for (let p = 0; p < n - 1; p++) {
      const U = [];
      for (let q = p + 1; q < n; q++) {
        const P = pairs[p][q];
        U[q] = walk(P.nodes[0], 0, openCur[p], ones, P, t, 'cfr'); refresh(P.nodes, 0);
        walk(P.nodes[0], 1, ones, openCur[p], P, t, 'cfr'); refresh(P.nodes, 1);
      }
      // U は「自分の入る率」を掛けていない値が要るので、入る率 1 として取り直す代わりに、反実仮想の値はもともと自分の到達率を含まない（そのまま使える）
      const ev = openEV(p, U, 'cur'), R = openReg[p], C = openCur[p];
      for (let i = 0; i < N; i++) {
        const eo = ev[i], ef = -own(p), v = C[i] * eo + (1 - C[i]) * ef;
        R[i * 2] = Math.max(0, R[i * 2] + eo - v); R[i * 2 + 1] = Math.max(0, R[i * 2 + 1] + ef - v);
        openSum[p][i] += t * C[i];
        const s = R[i * 2] + R[i * 2 + 1];
        C[i] = s > 0 ? R[i * 2] / s : 0.5;
      }
    }
    if (log && t % 100 === 0) log(t);
  }
  // 平均戦略
  const tw = iters * (iters + 1) / 2, open = openSum.map(s => Float64Array.from(s, v => v / tw));
  for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) for (const nd of pairs[p][q].nodes) {
    const k = nd.acts.length; nd.avg = new Float64Array(N * k);
    for (let i = 0; i < N; i++) { let s = 0; for (let a = 0; a < k; a++) s += nd.sum[i * k + a]; for (let a = 0; a < k; a++) nd.avg[i * k + a] = s > 0 ? nd.sum[i * k + a] / s : 1 / k; }
  }
  // 遠さの目安: 平均戦略に対して、位置 p が「入る / 降りる」だけを替えて得られる量（bb、組み合わせ数で重みづけた平均）
  const gain = [];
  for (let p = 0; p < n - 1; p++) {
    const U = [];
    for (let q = p + 1; q < n; q++) U[q] = walk(pairs[p][q].nodes[0], 0, open[p], ones, pairs[p][q], 0, 'avg');
    const ev = openEV(p, U, 'avg');
    let g = 0, tot = 0;
    for (let i = 0; i < N; i++) { const d = ev[i] + own(p); g += rowW[i] * (Math.max(d, 0) - open[p][i] * d); tot += rowW[i]; }
    gain.push(g / tot);
  }
  return { open, pairs: pairs.map(row => row.map(P => P && { qIP: P.qIP, nodes: P.nodes.map(nd => ({ path: nd.path, player: nd.player, acts: nd.acts, strat: nd.avg })) })), gain, rowW };
}
