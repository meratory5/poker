// 相手のアクションの履歴から、持っていそうな手の範囲（レンジ）を推定する。
// ここは解いた結果ではなく経験則（v0）。ソルバーの出力に置き換えるのが次の段階。
import { PCT, softTop, pushFreq, preflopNode, preflop6, pair6, limp6 } from './tables.js';
import { COMBOS, COMBO_CLASS } from '../core/handclass.js';
import { evaluate } from '../core/evaluator.js';
import { seatsAfter } from '../core/game.js';

// 後ろに残っている人数 k ごとの、最初にレイズする範囲（上位何割か）
const OPEN = [0.14, 0.45, 0.42, 0.27, 0.20, 0.16, 0.14, 0.12, 0.11];
export const openPct = (k, hu) => (hu ? 0.8 : OPEN[Math.min(k, 8)]);
const PUSH_SCALE = [1, 1, 0.62, 0.45, 0.36, 0.30, 0.26, 0.23, 0.2];
export const pushPct = (S, k) => Math.min(1, pushFreq(S) * PUSH_SCALE[Math.min(k, 8)]);

// プリフロップの履歴を読む。range[席] = { top, bottom }（強さの順位で上位 top まで、ただし上位 bottom は薄い）
// opt.limpRead（測定用。baseline の adj.limpRead。既定なし）: SB 以外のリンプ（基準戦略は SB 以外ではリンプしないので、表の外の手）を、
// 強い手を薄くしない範囲として読む（SB のリンプは基準戦略の打ち方どおり「強い手は上げるので薄い」のまま）。2026-12-06、8 回目
export function readPreflop(st, useTable = true, resp6 = false, opt = {}) {
  const hu = st.players.filter(p => !p.out).length === 2;
  const order = seatsAfter(st, st.bbSeat);
  const k = {}, range = {};
  order.forEach((s, i) => { k[s] = order.length - 1 - i; range[s] = { top: 1, bottom: 0, label: 'none' }; });
  let raises = 0, limpers = 0, lastRaiser = -1, lastTop = 1;
  for (const h of st.history) {
    if (h.street !== 0 || h.type === 'post') continue;
    const s = h.seat, stackBB = (h.stackBefore + h.to - h.add) / st.bb;
    if (h.type === 'raise') {
      raises++;
      let top;
      if (raises === 1) top = h.allIn && stackBB <= 14 ? pushPct(stackBB, k[s]) : openPct(k[s], hu) * (limpers ? 0.8 : 1);
      else if (raises === 2) top = h.allIn && stackBB <= 18 ? 0.15 : 0.09;
      else top = 0.035;
      range[s] = { top: Math.min(top, range[s].top), bottom: 0, label: ['open', '3bet', '4bet'][Math.min(raises, 3) - 1] };
      lastRaiser = s; lastTop = range[s].top;
    } else if (h.type === 'call') {
      if (raises === 0) { limpers++; range[s] = opt.limpRead && s !== st.sbSeat ? { top: 0.65, bottom: 0, label: 'limp' } : { top: 0.65, bottom: 0.12, label: 'limp' }; continue; }
      const shove = h.allIn || h.toCall >= 0.4 * h.stackBefore;
      let top;
      if (shove) top = Math.max(0.04, lastTop * 0.55);
      else if (raises === 1) top = s === st.bbSeat ? Math.min(0.8, lastTop * 2.2 + 0.1) : lastTop + 0.04;
      else top = 0.12;
      range[s] = { top: Math.min(top, range[s].top), bottom: shove ? 0 : 0.03, label: 'call' };
    }
  }
  const pre = hu && useTable ? huPath(st) : null;
  const mw = !hu && useTable ? mwPath(st, opt.pair6 ? (opt.pair6Min || 3) : false) : null;
  // 3 人以上でも表の筋に乗っていれば、レンジは表から作る。4 人以上・24bb より深い既定では組の表（下の opt.pair6）で、入った人と答えた人の両方。
  // 組の表を使わないとき（3 人卓・pair6 0）は最初に入った人の分だけ（受け方は経験則で打つので、受けた側のレンジも経験則のまま）。
  // resp6 = 受け方も表で打つ設定（測定用）のときは、受けた人の分も表から作る
  const share = w => { let z = 0, tot = 0; for (let c = 0; c < 169; c++) { z += w[c] * COUNT[c]; tot += COUNT[c]; } return z / tot; };
  // opt.pair6 = 入った後の 2 人の組の表（tables.pair6。2026-12-06、9 回目）で打つ設定。そのときは入った人と答えた人のレンジも表から作る（打ち方と読みを揃える）
  if (mw && (resp6 || (mw.pair && opt.pair6Read !== 0))) for (const s in mw.w) range[s] = { ...range[s], top: share(mw.w[s]), bottom: 0, w: mw.w[s] };
  else if (mw && mw.openW && raises === 1) range[mw.p] = { ...range[mw.p], top: share(mw.openW), bottom: 0, w: mw.openW };
  return { order, k, range, raises, limpers, lastRaiser, hu, pre, mw };
}

const COUNT = (() => { const n = new Float32Array(169); for (const c of COMBO_CLASS) n[c]++; return n; })();

// 1 対 1 のプリフロップの履歴を、解いた表（tables.preflopNode）の筋に当てはめる。
// 返すのは { S, path, node（いま手番のノード。プリフロップが終わっていれば null）, w: { 席: 分類ごとの重み } }。
// 賭け額が表の額と大きく違う（0.55〜1.8 倍の外）ときや、表に無いアクションのときは null（経験則に戻る）。
// ただし浅い表（25bb 以下）で最後の手が表の額と違うレイズなら、off（部分ゲームの材料）を付けて返す（node は表の額に当てはめられたときだけ）。
// 3〜6 人卓のプリフロップの履歴を、表（preflop6）の筋に当てはめる。当てはまらなければ null。
// 表の筋: 何人か降りる → 位置 p がレイズで入る → 後ろが順に降りる → 位置 q がコールか 3 ベット → あとは p と q だけ（ほかは全員降りる）。
// 返すもの: { tab, p, q（まだなら -1）, pos（席 → 位置）, path, over（賭けが閉じた）, w（席 → 分類ごとの重み）}
// usePair = 入った後の木を、組ごとに解いた表（tables.pair6。2026-12-06、9 回目）から取る。false なら前の表（preflop6 の 2 人の部分）。
// 返す nodeOf(p 席, q 席, path) は、まだ答えていない q のためにも baseline が使う（組の実効スタックで深さを選ぶ）
export function mwPath(st, usePair = false) {
  const order = seatsAfter(st, st.bbSeat), n = order.length;
  if (n < 3) return null;
  // usePair に数を渡すと「その人数以上のときだけ組の表」（baseline.js の PAIR6_MIN。3 人卓は鏡合わせで悪くなったので前の表のまま）
  if (typeof usePair === 'number') usePair = usePair > 0 && n >= usePair;
  const pos = {}; order.forEach((s, i) => { pos[s] = i; });
  const bb = st.bb, sBB = s => st.startStacks[s] / bb;
  let p = -1, q = -1, tab = null, path = '', over = false, openW = null;
  const w = {}, subbed = [];
  const nodeOf = (pp, qq, pth) => {
    if (!usePair) return tab ? tab.node(pos[pp], pos[qq], pth) : null;
    const t = pair6(n, Math.min(sBB(pp), sBB(qq)));
    return t ? t.node(pos[pp], pos[qq], pth) : null;
  };
  for (const h of st.history) {
    if (h.street !== 0 || h.type === 'post') continue;
    const s = h.seat;
    if (p < 0) {                                   // まだ誰も入っていない
      if (h.type === 'fold') continue;
      if (h.type !== 'raise') return null;         // リンプは表に無い
      const S = Math.min(sBB(s), Math.max(...order.filter(x => x !== s).map(sBB)));
      if (h.allIn || h.to / bb >= 0.4 * S || h.to / bb > 4.5) return null;
      tab = preflop6(n, S);
      if (!tab || !tab.open(pos[s])) return null;
      p = s; w[s] = Float32Array.from(tab.open(pos[s])); openW = tab.open(pos[s]);
      continue;
    }
    if (h.type === 'fold' && s !== p && s !== q) continue;
    if (over) return null;
    if (q < 0) { if (s === p) return null; q = s; w[s] = new Float32Array(169).fill(1); }
    if (s !== p && s !== q) return null;           // 3 人目が入ってきた
    const node = nodeOf(p, q, path);
    if (!node || (node.player === 0) !== (s === p)) return null;
    const S = Math.min(sBB(p), sBB(q));
    let ai = -1;
    if (h.type === 'fold') ai = 0;
    else if (h.type === 'call' || h.type === 'check') ai = node.acts.findIndex(a => a[0] === 'c');
    else {
      const toBB = h.to / bb, ri = node.acts.findIndex(a => a[0] === 'r'), aI = node.acts.findIndex(a => a[0] === 'a');
      if (h.allIn || toBB >= 0.8 * S) ai = aI;
      else if (ri >= 0 && toBB >= 0.5 * node.acts[ri][1] && toBB <= 2 * node.acts[ri][1]) ai = ri;
    }
    if (ai < 0) return null;
    // 表がほぼ選ばない上げ（25bb の表の小さい 3 ベットなど）は、表を作るときに同じ節のよく選ぶ上げ（acts の 3 つ目の番号）で読み替えて先を解き直してある。
    // レンジもその上げを選ぶ手として読む（2026-12-06、10 回目。src/solver/pair6.js の reach）。subbed に読み替えた席を残す（baseline の理由文が使う）
    const sub = node.acts[ai][2];
    if (sub != null) subbed.push(s);
    for (let c = 0; c < 169; c++) w[s][c] *= node.prob(c)[sub ?? ai];
    const t = node.acts[ai][0];
    if (t === 'f' || t === 'c') over = true; else path += t;
  }
  if (p < 0) {                                     // これから最初に入る人のための表（スタックは打つ人のものを baseline 側で渡す）
    return { tab: null, p, q, pos, n, path, over, w, pair: usePair, nodeOf, subbed };
  }
  return { tab, p, q, pos, n, path, over, w, openW, pair: usePair, nodeOf, subbed };
}

// 3〜6 人卓で 1 人がリンプで入った後、席 seat（リンプした人より後ろ）がその答えの表（tables.limp6。2026-12-06、9 回目）の筋にいれば、そのノードを返す。
// 筋: 何人か降りる → L がリンプ → seat までの人は降りる → seat が答える（→ 上げたら L が上げ返す → seat が答える …）。ほかの人が入ったら外れる
export function limpNode(st, seat) {
  const order = seatsAfter(st, st.bbSeat), n = order.length;
  if (n < 3) return null;
  const pos = {}; order.forEach((s, i) => { pos[s] = i; });
  const sBB = s => st.startStacks[s] / st.bb;
  let L = -1, path = '', tab = null, S = 0;
  for (const h of st.history) {
    if (h.street !== 0 || h.type === 'post') continue;
    if (L < 0) {
      if (h.type === 'fold') continue;
      if (h.type !== 'call' || h.seat === seat) return null;
      L = h.seat; S = Math.min(sBB(L), sBB(seat)); tab = limp6(n, S);
      if (!tab || pos[seat] < pos[L]) return null;
      continue;
    }
    if (h.seat !== L && h.seat !== seat) { if (h.type === 'fold') continue; return null; }
    const node = tab.node(pos[L], pos[seat], path);
    if (h.seat === seat) { if (!node) return null; }
    if (h.type === 'fold' || h.type === 'call' || h.type === 'check') return null;   // 賭けが閉じた・降りた（もう答えることは無い）
    // 上げ: seat の番は表のノードの額に、L の番は seat の前のノードの次の額に当てはめる
    const toBB = h.to / st.bb;
    if (h.allIn || toBB >= 0.8 * S) path += 'a';
    else path += 'r';
  }
  if (!tab || L < 0) return null;
  const node = tab.node(pos[L], pos[seat], path);
  return node && node.player === 1 ? { node, L, n, pos, path, depth: tab.depth } : null;
}

export function huPath(st) {
  const live = st.players.filter(p => !p.out);
  if (live.length !== 2) return null;
  const S = Math.min(...live.map(p => st.startStacks[p.seat])) / st.bb;
  if (!(S > 10)) return null;
  const sb = st.sbSeat, w = {};
  for (const p of live) w[p.seat] = new Float32Array(169).fill(1);
  let path = '', over = false, off = null;
  const acts = st.history.filter(h => h.street === 0 && h.type !== 'post');
  for (let k = 0; k < acts.length; k++) {
    const h = acts[k];
    if (over) return null;
    const node = preflopNode(S, path);
    if (!node || (node.player === 0) !== (h.seat === sb)) return null;
    let ai = -1;
    if (h.type === 'fold') ai = node.acts.findIndex(a => a[0] === 'f');
    else if (h.type === 'call' || h.type === 'check') ai = node.acts.findIndex(a => a[0] === 'c');
    else {
      // レイズの額は表の中で一番近いもの（2026-12-06、7 回目から浅い表の SB の最初は 2 / 2.5 / 3 / 4bb の 4 通り = r・x・y・z）
      const toBB = h.to / st.bb, aI = node.acts.findIndex(a => a[0] === 'a');
      let ri = -1; node.acts.forEach((a, i) => { if ('rxyz'.includes(a[0]) && (ri < 0 || Math.abs(Math.log(toBB / a[1])) < Math.abs(Math.log(toBB / node.acts[ri][1])))) ri = i; });
      const shove = h.allIn || toBB >= 0.8 * S;
      if (shove) ai = aI;
      else if (ri >= 0 && toBB >= 0.55 * node.acts[ri][1] && toBB <= 1.8 * node.acts[ri][1]) ai = ri;
      // 浅い表（25bb 以下）で、最後の手が表の額と違うレイズ（オールインでない。表の額の 0.87〜1.15 倍の外）なら、受ける側は
      // 部分ゲームを解いて答える（offtree.js。baseline が使う。adj.offTree = 0 で使わない = 前の作り）。相手のレンジは「表でレイズを選ぶ手」（2026-12-06、5 回目）
      const exact = ri >= 0 && toBB >= 0.87 * node.acts[ri][1] && toBB <= 1.15 * node.acts[ri][1];
      if (!shove && !exact && k === acts.length - 1 && node.depth <= 25 && (ri >= 0 || aI >= 0)) {
        const resp = live.find(p => p.seat !== h.seat).seat, wq = new Float32Array(169), wp = Float32Array.from(w[resp]);
        for (let c = 0; c < 169; c++) { const pr = node.prob(c); let x = 0; node.acts.forEach((a, i) => { if ('rxyza'.includes(a[0])) x += pr[i]; }); wq[c] = w[h.seat][c] * x; }
        const norm = v => { let m = 0; for (const x of v) if (x > m) m = x; if (m > 0) for (let c = 0; c < 169; c++) v[c] /= m; return m > 0; };
        const bets = [st.players[sb].bet / st.bb, st.players[st.bbSeat].bet / st.bb];
        if (norm(wq) && norm(wp)) off = { key: `${node.depth}|${path}|${bets.map(x => x.toFixed(2)).join(',')}|${S.toFixed(2)}`, p: resp === sb ? 0 : 1, bets, S, wP: wp, wQ: wq, depth: node.depth, toBB, path, qNode: node };   // path・qNode = 相手が表の額を選んだ筋の値（6 回目）
      }
    }
    if (ai < 0) { if (off) return { S, path, node: null, w, off }; return null; }
    for (let c = 0; c < 169; c++) w[h.seat][c] *= node.prob(c)[ai];
    const t = node.acts[ai][0];
    if (t === 'f' || (t === 'c' && path !== '')) over = true;       // 降りた、または賭けが閉じた（SB のリンプだけは BB に続く）
    else path += t;
  }
  for (const s in w) { let m = 0; for (const x of w[s]) if (x > m) m = x; if (m > 0) for (let c = 0; c < 169; c++) w[s][c] /= m; }
  return { S, path, node: over ? null : preflopNode(S, path), w, off };
}

export function classWeights({ top, bottom = 0, w: given }, widen = 1) {
  if (given) return given;                       // 表から作ったレンジはそのまま使う
  const w = new Float32Array(169), t = Math.min(1, top * widen);
  for (let c = 0; c < 169; c++) {
    let v = softTop(PCT[c], t, 0.05);
    if (bottom > 0) v *= 0.3 + 0.7 * (1 - softTop(PCT[c], bottom, 0.03));
    w[c] = v;
  }
  return w;
}

// いまの重みの中での「できている役の強さの順位」s（0 最弱 … 1 最強）を出し、fn(s) を重みに掛ける
function reweight(w, board, fn) {
  const idx = [], sc = new Int32Array(1326), cards = [0, 0, ...board];
  for (let i = 0; i < 1326; i++) {
    if (w[i] <= 0) continue;
    cards[0] = COMBOS[i][0]; cards[1] = COMBOS[i][1];
    sc[i] = evaluate(cards); idx.push(i);
  }
  idx.sort((a, b) => sc[a] - sc[b]);
  let total = 0, cum = 0;
  for (const i of idx) total += w[i];
  if (!total) return;
  for (const i of idx) { const s = (cum + w[i] / 2) / total; cum += w[i]; w[i] *= fn(s); }
}

// レンジの読みの係数。tools/calib-eq.js で「見積もった勝率」と「本当の勝率」が合うように決める（道具から書き換えて試せる）
// chk: 最初は [0.45, 3]。チェックした相手を強く読みすぎていた（見積もりが本当より 0.04〜0.10 低い）。[0.95, 1.5] でほぼ合い、
// 直す前の相手に各 10 万ハンドで アグレッシブ +5.9 ± 2.8、バランス +2.9 ± 2.3、コール好き −0.7 ± 2.7、タイト −1.0 ± 1.9（2026-12-04）
// betFloor: 賭けた相手のレンジに残す「弱い手」の割合（フロップ・ターン・リバー）。最初は [0.2, 0.14, 0.1]。基準戦略のブラフを増やした後は
// 見積もりが本当より 0.04〜0.07 低くなったので、合う値 [0.37, 0.32, 0.18] に直した（受ける基準の上乗せ P1.margin と組で測って採用）
export const TUNE = { chk: [0.95, 1.5], betFloor: [0.37, 0.32, 0.18], betPow: 1 };   // チェックした相手は強い手が減る: 重み = 1 − a × s^b
// 1 対 1 に配られたハンドだけ上書きする値（baseline.js の decide が使う。2026-12-06、3 回目）。
// 1 対 1 の打ち方を変えた（SLOW_STRONG・SLOW_VALUE・RESP_BAND）後に calib-eq.js gto 20000 で測ると、上の値では
// 相手のチェックの後の見積もりが本当より フロップ +0.04・ターン +0.10・リバー +0.18 高く（チェックを弱く読みすぎ）、
// 賭けられたときはフロップ・ターンで 0.05〜0.07 低かった（賭けを強く読みすぎ）。この値で全部の行が ±0.035 以内になった（種 2 本）。
// 3 人以上の卓は TUNE_MW（下）。docs/仕様書.md 7 章「RESP_BAND 採用後の片付け…」
// 2026-12-06（6 回目）: SLOW_VALUE を街ごと（ターンで先に打つのを減らした）にした後、リバーで賭けられたときの見積もりが
// 本当より +0.048〜+0.057 高くなった（リバーの賭けを弱く読みすぎ）。リバーの betFloor を 0.3 → 0.18 にして +0.002 / +0.008 / −0.007（種 3 本）。
// 格子は 0.3 / 0.22 / 0.2 / 0.18 / 0.16 / 0.13 / 0.1。docs/仕様書.md 7 章「6 回目」
export const TUNE_HU = { chk: [0.5, 3], betFloor: [0.7, 0.65, 0.18] };
// 3 人以上に配られたハンドだけ上書きする値（2026-12-06、4 回目）。上の TUNE のままでは calib-eq.js gto 20000 <種> 3 / 6 で、
// 相手が 1 人に減った局面のターン・リバーで、チェックの後の見積もりが本当より +0.06〜+0.14 高く（チェックを弱く読みすぎ）、
// 賭けられたときも +0.04〜+0.08 高かった（多人数はブラフを減らしてある（BLUFF4・BLUFF6）ので、賭けは 1 対 1 より強い）。
// この値で、相手 1 人の行は 3 人卓 ±0.048・6 人卓 ±0.043 以内（種 2 本）。相手 2 人で賭けられたフロップ（+0.05〜+0.07）はこの係数では動かない。
// 測定用に adj.tuneMw で候補を重ねられる（adj.tune は 1 対 1 にも効くので、多人数だけ替えたい測定は tuneMw を使う）。docs/仕様書.md 7 章「浅い 1 対 1…（4 回目）」
export const TUNE_MW = { chk: [0.8, 2], betFloor: [0.37, 0.2, 0.1] };

// レンジ w の中で、手 hole が「できている役の強さ」で下から何割の位置にいるか（0 最弱 … 1 最強）
export function rangeRank(w, board, hole) {
  const cards = [hole[0], hole[1], ...board], mine = evaluate(cards);
  let below = 0, total = 0;
  for (let i = 0; i < 1326; i++) {
    if (w[i] <= 0) continue;
    cards[0] = COMBOS[i][0]; cards[1] = COMBOS[i][1];
    const sc = evaluate(cards);
    total += w[i]; below += sc < mine ? w[i] : sc === mine ? w[i] / 2 : 0;
  }
  return total ? below / total : 0.5;
}

// 席 seat の相手が持っていそうな 2 枚の重み（1326 通り）。hero は自分の札（相手は持てない）
export function comboWeights(st, seat, hero, widen = 1, pf = readPreflop(st), tune = TUNE) {
  const cw = classWeights(pf.range[seat] || { top: 1 }, widen);
  const dead = new Uint8Array(52);
  if (hero) dead[hero[0]] = dead[hero[1]] = 1;   // hero なし = 誰の札も知らない立場から見たレンジ
  for (const c of st.board) dead[c] = 1;
  const w = new Float32Array(1326);
  for (let i = 0; i < 1326; i++) if (!dead[COMBOS[i][0]] && !dead[COMBOS[i][1]]) w[i] = cw[COMBO_CLASS[i]];
  applyActions(w, st, seat, 0, tune);
  return w;
}

// 履歴の from 番目より後の、seat のフロップ以降のアクションを、経験則でレンジに反映する
export function applyActions(w, st, seat, from = 0, tune = TUNE) {
  for (let k = from; k < st.history.length; k++) {
    const h = st.history[k];
    if (h.seat !== seat || h.street === 0) continue;
    const board = st.board.slice(0, 2 + h.street);
    if (h.type === 'raise') {
      // 賭けるのは強い手に寄る。大きいほど、レイズならなお寄る。ブラフとドローの分だけ下を残す
      const f = h.add / Math.max(1, h.potBefore);
      // betPow は数か街ごとの配列 [フロップ, ターン, リバー]（配列は 2026-12-06 の 7 回目に足した。測定用）
      const p = (1.5 + 2 * Math.min(f, 1.5) + (h.toCall > 0 ? 1.5 : 0)) * (Array.isArray(tune.betPow) ? tune.betPow[h.street - 1] : tune.betPow);
      const floor = tune.betFloor[h.street - 1] * (h.toCall > 0 ? 0.5 : 1);     // レイズはベットよりブラフが少ない
      // betCap（測定用の読み。既定なし）: 自分から賭けた（toCall 0）レンジの上位 capTop より上を betCap だけ減らす = 「先に賭ける範囲に最強の手は少ない」と読む
      const cap = tune.betCap && h.toCall === 0 ? tune.betCap : 0, top = tune.capTop ?? 0.8;
      reweight(w, board, s => (floor + (1 - floor) * s ** p) * (cap && s > top ? 1 - cap : 1));
    } else if (h.type === 'call') reweight(w, board, s => Math.min(1, 0.08 + 1.7 * s));
    else if (h.type === 'check') reweight(w, board, s => 1 - tune.chk[0] * s ** tune.chk[1]);
  }
  return w;
}

// 解いた頻度（間引いた手 idx ごとの p）を、レンジの全部の手に広げて掛ける。間引かれた手は、強さの順で一番近い代表の頻度を使う。
// 頻度 0 でレンジが消えないように、レンジ全体の平均を mix だけ混ぜる
export function applyPolicy(w, board, idx, weight, p, mix = 0.15) {
  const all = [], sc = new Int32Array(1326), cards = [0, 0, ...board], prob = new Float32Array(1326).fill(-1);
  let avg = 0, tot = 0;
  idx.forEach((ci, k) => { prob[ci] = p(k); avg += weight[k] * p(k); tot += weight[k]; });
  avg = tot > 0 ? avg / tot : 0;
  for (let i = 0; i < 1326; i++) {
    if (w[i] <= 0 && prob[i] < 0) continue;
    cards[0] = COMBOS[i][0]; cards[1] = COMBOS[i][1]; sc[i] = evaluate(cards); all.push(i);
  }
  all.sort((a, b) => sc[a] - sc[b] || a - b);
  const pos = []; all.forEach((ci, k) => { if (prob[ci] >= 0) pos.push(k); });
  if (!pos.length) return;
  let j = 0;
  all.forEach((ci, k) => {
    while (j + 1 < pos.length && Math.abs(pos[j + 1] - k) <= Math.abs(pos[j] - k)) j++;
    w[ci] *= (1 - mix) * prob[all[pos[j]]] + mix * avg;
  });
}
