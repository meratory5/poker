// 1 対 1 のプリフロップを CFR+ で解く（169 分類どうし）。
// フロップ以降は打たない縮めたゲーム: コールで賭けが閉じたら、勝率どおりにポットを分ける（位置と手の性質で少し補正）。
//   - 単位は bb。SB（席 0、ボタン）0.5、BB（席 1）1 を置いた状態から。S = 有効スタック。
//   - 賭け額は 1 種類ずつ: オープン 2、3 ベット 7、4 ベット 16、その先は 2.3 倍。リンプへのレイズ 4、それへの再レイズ 12。
//     残りの 4 割以上を入れる額になったらオールインにする。浅いとき（25bb 以下）は直接のオールインも選べる。
//   - 補正: オールインでないコールは、勝率に「実際に取れる割合」を掛けて分け直す。弱い手・前の位置（BB）は小さく、
//     スーテッド・連結・ペアと後ろの位置（SB）は大きい。「まだ賭けていない分の割合」に比例させる。
//     ここは経験則で、解の正しさはこの補正の範囲まで。
// E = 169×169 の勝率、W = 同時に持てる組み合わせ数。
import { isSuited, isPair, classRanks } from '../core/handclass.js';

const N = 169;

// extraOpen = SB の最初のオープンに足す額（bb の配列、小さい順に x・y・z の字で筋に入る。2026-12-06、7 回目）。表の額（2）以外で SB が入ったときも
// BB が表の答えで受けられるようにする（それまでは src/ai/offtree.js がその場で部分ゲームを解いていた）
export const EXTRA_CH = ['x', 'y', 'z'];
export function buildTree(S, extraOpen = []) {
  const nodes = [];
  const sizeAfter = (raises, limped, cur) => {
    const to = limped ? [4, 12][raises] ?? cur * 2.3 : [2, 7, 16][raises] ?? cur * 2.3;
    return to >= 0.4 * S ? S : Math.min(S, to);
  };
  // bets = [SB, BB] の賭け額。path = ここまでのアクション（r レイズ / a オールイン / c コール・リンプ）
  const make = (player, bets, raises, limped, path) => {
    const node = { path, player, bets: bets.slice(), actions: [], kids: [] }, cur = Math.max(...bets), opp = 1 - player;
    nodes.push(node);
    const term = (kind, b) => ({ terminal: kind, bets: b });
    if (bets[player] < cur) { node.actions.push({ t: 'f' }); node.kids.push(term('fold' + player, bets)); }
    if (bets[player] < cur) {                      // コール
      const b = [cur, cur];
      node.actions.push({ t: 'c' });
      if (path === '') node.kids.push(make(1, b, 0, true, 'c'));        // SB のリンプ → BB に選択が残る
      else node.kids.push(term('show', b));
    } else { node.actions.push({ t: 'c' }); node.kids.push(term('show', bets)); }   // BB のチェック
    if (cur < S) {
      const to = sizeAfter(raises, limped, cur), nb = bets.slice(); nb[player] = to;
      if (to < S) { node.actions.push({ t: 'r', to }); node.kids.push(make(opp, nb, raises + 1, limped, path + 'r')); }
      if (path === '') extraOpen.forEach((x, k) => {
        if (!(x > to && x < 0.4 * S)) return;
        const xb = bets.slice(); xb[player] = x;
        node.actions.push({ t: EXTRA_CH[k], to: x }); node.kids.push(make(opp, xb, raises + 1, limped, path + EXTRA_CH[k]));
      });
      if (to >= S || S <= 25) {
        const ab = bets.slice(); ab[player] = S;
        node.actions.push({ t: 'a', to: S }); node.kids.push(make(opp, ab, raises + 1, limped, path + 'a'));
      }
    }
    return node;
  };
  make(0, [0.5, 1], 0, false, '');
  return nodes;
}

// pct = 分類ごとの強さの順位（0 最強 … 1 最弱）。rLo = 一番弱い手が勝率のうち取れる割合、pos = 位置の差、play = 手の性質の効き
// fixed = ノードを受け取り、平均戦略（分類 × アクション、N*k）を返す関数。渡すと解かずにその戦略を使う（表の値を出すとき。2026-12-16）
export function solvePreflopHU(E, W, S, iters = 1500, { pct = null, rLo = 0.5, pos = 0.1, play = 0.08, extraOpen = [], fixed = null } = {}) {
  if (fixed) iters = 0;
  const nodes = buildTree(S, extraOpen);
  const pl = new Float64Array(N);          // 手の性質の補正（スーテッド・連結・ペアは勝率より少し多く取れる）
  for (let c = 0; c < N; c++) {
    if (isPair(c)) { pl[c] = 0.3; continue; }
    const [hi, lo] = classRanks(c), gap = hi - lo - 1;
    pl[c] = (isSuited(c) ? 1 : -0.4) + (gap === 0 ? 0.5 : gap === 1 ? 0.3 : gap === 2 ? 0.1 : -0.2);
  }
  // 勝率のうち実際に取れる割合。弱い手ほど小さい（当たっても小さくしか勝てず、外れると降ろされる）。rIP = 後ろの位置、rOOP = 前の位置
  const rIP = new Float64Array(N), rOOP = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    const base = (rLo + (1.05 - rLo) * (1 - (pct ? pct[c] : 0.5))) * (1 + play * pl[c]);
    rIP[c] = base * (1 + pos); rOOP[c] = base * (1 - pos);
  }
  for (const n of nodes) {
    const k = n.actions.length;
    n.regret = new Float64Array(N * k); n.sum = new Float64Array(N * k); n.cur = new Float64Array(N * k).fill(1 / k);
  }
  // 終端での「席 p から見た値」のベクトル（相手の到達確率 ro で重みづけ、W 込み、正規化なし）
  const termValue = (t, p, ro, out) => {
    const b = t.bets;
    if (t.terminal !== 'show') {
      const folder = +t.terminal.slice(4), v = folder === p ? -b[p] : b[1 - p];
      for (let i = 0; i < N; i++) { let s = 0; const row = i * N; for (let j = 0; j < N; j++) s += W[row + j] * ro[j]; out[i] = v * s; }
      return;
    }
    const pot = b[0], allIn = pot >= S, f = allIn ? 0 : 1 - pot / S;
    for (let i = 0; i < N; i++) {
      let s = 0; const row = i * N;
      for (let j = 0; j < N; j++) {
        const w = W[row + j] * ro[j];
        if (w === 0) continue;
        // 席 p の（補正後の）勝率。E[i][j] は i が j に勝つ割合
        let e = E[row + j];
        if (f > 0) {             // 取れる割合を掛けて分け直す（合計は 1 のまま）。賭けが深くなるほど（f が小さいほど）素の勝率に近づく
          const ri = 1 + f * ((p === 0 ? rIP[i] : rOOP[i]) - 1), rj = 1 + f * ((p === 0 ? rOOP[j] : rIP[j]) - 1);
          const a = e * ri, b = (1 - e) * rj;
          e = a / (a + b);
        }
        s += w * (2 * e - 1) * pot;
      }
      out[i] = s;
    }
  };
  // 席 p の反実仮想の値を返す。rp = 自分の到達確率（平均戦略の重み用）、ro = 相手の到達確率
  const walk = (n, p, rp, ro, t, mode) => {
    const out = new Float64Array(N);
    if (n.terminal) { termValue(n, p, ro, out); return out; }
    const k = n.actions.length, strat = mode === 'cfr' ? n.cur : n.avg;
    if (n.player === p) {
      const vals = [];
      for (let a = 0; a < k; a++) {
        let nrp = rp;
        if (mode === 'cfr') { nrp = new Float64Array(N); for (let i = 0; i < N; i++) nrp[i] = rp[i] * strat[i * k + a]; }
        vals.push(walk(n.kids[a], p, nrp, ro, t, mode));
      }
      if (mode === 'br') { for (let i = 0; i < N; i++) { let m = -Infinity; for (let a = 0; a < k; a++) if (vals[a][i] > m) m = vals[a][i]; out[i] = m; } return out; }
      for (let i = 0; i < N; i++) { let v = 0; for (let a = 0; a < k; a++) v += strat[i * k + a] * vals[a][i]; out[i] = v; }
      if (mode === 'cfr') for (let i = 0; i < N; i++) for (let a = 0; a < k; a++) {
        const x = i * k + a;
        n.regret[x] = Math.max(0, n.regret[x] + vals[a][i] - out[i]);
        n.sum[x] += t * rp[i] * strat[x];
      }
      return out;
    }
    for (let a = 0; a < k; a++) {
      const nro = new Float64Array(N);
      for (let j = 0; j < N; j++) nro[j] = ro[j] * strat[j * k + a];
      const v = walk(n.kids[a], p, rp, nro, t, mode);
      for (let i = 0; i < N; i++) out[i] += v[i];
    }
    return out;
  };
  const ones = new Float64Array(N).fill(1);
  for (let t = 1; t <= iters; t++) {
    for (let p = 0; p < 2; p++) {
      walk(nodes[0], p, ones, ones, t, 'cfr');
      for (const n of nodes) if (n.player === p) {
        const k = n.actions.length;
        for (let i = 0; i < N; i++) {
          let z = 0; for (let a = 0; a < k; a++) z += n.regret[i * k + a];
          for (let a = 0; a < k; a++) n.cur[i * k + a] = z > 0 ? n.regret[i * k + a] / z : 1 / k;
        }
      }
    }
  }
  for (const n of nodes) {
    const k = n.actions.length; n.avg = new Float64Array(N * k);
    for (let i = 0; i < N; i++) {
      let z = 0; for (let a = 0; a < k; a++) z += n.sum[i * k + a];
      for (let a = 0; a < k; a++) n.avg[i * k + a] = z > 0 ? n.sum[i * k + a] / z : 1 / k;
    }
    if (fixed) { const f = fixed(n); if (f && f.length === N * k) n.avg = Float64Array.from(f); }
  }
  let totalW = 0; for (let i = 0; i < N * N; i++) totalW += W[i];
  const total = v => v.reduce((a, x) => a + x, 0) / totalW;
  const value = total(walk(nodes[0], 0, ones, ones, 0, 'avg'));
  const exploitability = total(walk(nodes[0], 0, ones, ones, 0, 'br')) + total(walk(nodes[0], 1, ones, ones, 0, 'br'));
  // 各ノードで、そこに来る手全体のうち各アクションを選ぶ割合（説明用）
  const rowW = new Float64Array(N); for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) rowW[i] += W[i * N + j];
  const reach = (n, r) => {
    if (n.terminal) return;
    const k = n.actions.length; n.freq = new Array(k).fill(0); let z = 0;
    for (let i = 0; i < N; i++) { z += rowW[i] * r[i]; for (let a = 0; a < k; a++) n.freq[a] += rowW[i] * r[i] * n.avg[i * k + a]; }
    n.freq = n.freq.map(x => (z > 0 ? x / z : 0));
    n.kids.forEach((kid, a) => { if (kid.terminal) return; const nr = kid.player === n.player ? null : r; reachOpp(kid, n, a, r); });
  };
  // 自分の到達確率だけを追う（相手の分類とは独立に見る近似。説明用の割合なのでこれで足りる）
  const own = new Map();
  const reachOpp = (kid, parent, a, r) => {
    const k = parent.actions.length, mine = new Float64Array(N);
    for (let i = 0; i < N; i++) mine[i] = r[i] * parent.avg[i * k + a];
    own.set(kid.path + '|' + parent.player, mine);
    const prev = own.get(parent.path + '|' + kid.player) || ones;
    reach(kid, prev);
  };
  reach(nodes[0], ones);
  // path（'r'・'cr' など）のノードで、手番の人の分類ごとの各アクションの値（bb、ハンドの初めから。相手は平均戦略で打つ）。
  // 相手の到達確率は、根からその筋をたどって相手の平均戦略を掛けたもの。値は「相手の分類の重み（W × 到達確率）」で割った期待値
  const nodeValues = path => {
    let n = nodes[0];
    const ro = new Float64Array(N).fill(1);
    let target = nodes.find(x => x.path === path);
    if (!target) return null;
    for (let d = 0; d < path.length; d++) {
      const next = path.slice(0, d + 1), a = n.kids.findIndex(kid => !kid.terminal && kid.path === next);
      if (a < 0) return null;
      if (n.player !== target.player) { const k = n.actions.length; for (let j = 0; j < N; j++) ro[j] *= n.avg[j * k + a]; }
      n = n.kids[a];
    }
    const q = target.player, norm = new Float64Array(N);
    for (let i = 0; i < N; i++) { let z = 0; for (let j = 0; j < N; j++) z += W[i * N + j] * ro[j]; norm[i] = z; }
    const vals = target.kids.map(kid => walk(kid, q, ones, ro, 0, 'avg'));
    // 手番の人が自分の平均戦略でここまで来る確率（分類ごと）と、両者の「範囲のうちここに来る割合」
    const own = new Float64Array(N).fill(1);
    { let m = nodes[0]; for (let d = 0; d < path.length; d++) { const next = path.slice(0, d + 1), a = m.kids.findIndex(kid => !kid.terminal && kid.path === next), k = m.actions.length; if (m.player === q) for (let i = 0; i < N; i++) own[i] *= m.avg[i * k + a]; m = m.kids[a]; } }
    const share = r => { let z = 0, t = 0; for (let i = 0; i < N; i++) { z += rowW[i] * r[i]; t += rowW[i]; } return z / t; };
    const k = target.actions.length;
    return {
      player: q, actions: target.actions, norm, reach: own, share: share(own), oppShare: share(ro),
      freq: cls => Array.from({ length: k }, (_, a) => target.avg[cls * k + a]),
      value: (cls, a) => (norm[cls] > 0 ? vals[a][cls] / norm[cls] : 0) + 0,
    };
  };
  return { S, nodes, value, exploitability, brOf: p => total(walk(nodes[0], p, ones, ones, 0, 'br')), nodeValues };
}
