// スポット練習: 1 対 1 のプリフロップ 12〜25bb（近似。2026-12-16）。
// 答え合わせは、ゲームの表（src/data/preflop-hu.js）と同じ縮めたゲームをその場で解き直した均衡（src/solver/preflop.js、CFR+ 2000 回）。
// 縮めたゲーム: 賭け額は 1 種類ずつ（オープン 2bb、3 ベット 7bb、リンプへのレイズ 4bb、その先はオールイン）、
// フロップ以降は打たず「勝率のうち取れる割合」（手の性質と位置で補正した経験則）でポットを分ける。なので本物の均衡ではなく、画面に「近似」と出す。
// 表は頻度を 0..255 に丸めて持っているので、ほとんど来ない局面の相手の範囲が崩れる。値をきちんと出すため、表は使わずに解き直す（1 つの深さで 3〜5 秒）。
// 正解の決め方はリバーの練習と同じ（いちばん多く選ぶアクション・10% 以上選ぶアクションは正解、損 0.05bb 未満は「ほぼ互角」）。
import { solvePreflopHU } from '../solver/preflop.js';
import { EQ, W, PCT } from './tables.js';
import { CLASS_NCOMBOS, className } from '../core/handclass.js';

const N = 169;
export const PRE_STACKS = [12, 15, 20, 25];
export const PRE_ITERS = 2000;
export const CLOSE_PRE = 0.05;
export const MIX_PRE = 0.1;
export const MIN_SHARE = 0.05;      // 両者とも範囲の 5% 以上が来る局面だけ出す
export const MIN_REACH = 0.25;      // その手がここに来る確率がこれ以上の手だけ出す
// 局面（表の筋）。r レイズ / a オールイン / c コール・リンプ・チェック
export const PRE_PATHS = ['', 'c', 'r', 'cr', 'rr', 'a', 'ca', 'ra', 'cra', 'rra'];
export const PRE_GROUPS = { first: [''], vsOpen: ['c', 'r', 'a'], later: ['cr', 'rr', 'ca', 'ra', 'cra', 'rra'] };

const cache = new Map();
export function solvedAt(S, iters = PRE_ITERS) {
  const key = S + ':' + iters;
  if (!cache.has(key)) cache.set(key, solvePreflopHU(EQ, W, S, iters, { pct: PCT }));
  return cache.get(key);
}

const WHO = ['SB', 'BB'];
// 筋の説明（あなたの番までに起きたこと）
export function pathText(path, S) {
  const parts = [];
  let limped = false, raises = 0;
  for (let d = 0; d < path.length; d++) {
    const who = WHO[d % 2], ch = path[d];
    if (ch === 'c') { parts.push(d === 0 ? 'SB がリンプ（1bb）' : `${who} がチェック`); if (d === 0) limped = true; }
    else if (ch === 'a') parts.push(`${who} がオールイン（${S}bb）`);
    else if (ch === 'r') { const to = limped ? [4, 12][raises] : [2, 7, 16][raises]; raises++; parts.push(`${who} が ${to}bb にレイズ`); }
  }
  return parts.join(' → ');
}
// アクションの呼び名（action = { t, to }）
export function preActLabel(path, a, S) {
  if (a.t === 'f') return '降りる';
  if (a.t === 'a') return `オールイン ${S}bb`;
  if (a.t === 'r') return `レイズ ${Math.round(a.to * 10) / 10}bb`;
  if (path === '') return 'リンプ（1bb にそろえる）';
  if (path === 'c') return 'チェック';
  return 'コール';
}

// 出題。rng は 0..1。opts.stacks / opts.paths / opts.edge
export function makePreSpot(rng = Math.random, opts = {}) {
  let stacks = (opts.stacks || []).filter(s => PRE_STACKS.includes(s));
  if (!stacks.length) stacks = PRE_STACKS;
  const S = stacks[Math.floor(rng() * stacks.length) % stacks.length];
  const r = solvedAt(S, opts.iters || PRE_ITERS);
  const want = (opts.paths && opts.paths.length ? opts.paths : PRE_PATHS);
  const order = want.map(p => [rng(), p]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  const edge = opts.edge == null ? 0.6 : opts.edge;
  for (const path of order) {
    const nv = r.nodeValues(path);
    if (!nv || nv.share < MIN_SHARE || nv.oppShare < MIN_SHARE) continue;
    const ok = [];
    for (let c = 0; c < N; c++) if (nv.reach[c] >= MIN_REACH) ok.push(c);
    if (!ok.length) continue;
    let pool = ok;
    if (rng() < edge) {
      const close = ok.filter(c => { const v = nv.actions.map((_, a) => nv.value(c, a)).sort((x, y) => y - x); return v[0] - v[1] < 0.3; });
      if (close.length) pool = close;
    }
    let tot = 0;
    for (const c of pool) tot += CLASS_NCOMBOS[c] * nv.reach[c];
    let x = rng() * tot, cls = pool[pool.length - 1];
    for (const c of pool) { x -= CLASS_NCOMBOS[c] * nv.reach[c]; if (x <= 0) { cls = c; break; } }
    return {
      S, path, actor: WHO[nv.player], cls, hand: className(cls), iters: opts.iters || PRE_ITERS, exploitability: r.exploitability,
      actions: nv.actions.map(a => ({ t: a.t, to: a.to || null })),
      labels: nv.actions.map(a => preActLabel(path, a, S)),
      values: nv.actions.map((_, a) => nv.value(cls, a)),
      freq: nv.freq(cls),
      rangeFreq: rangeFreqOf(nv),
      share: nv.share,
    };
  }
  return null;
}
// ここに来る手全体で各アクションを選ぶ割合（組み合わせの数 × 来る確率で重み）
function rangeFreqOf(nv) {
  const k = nv.actions.length, out = new Array(k).fill(0);
  let z = 0;
  for (let c = 0; c < N; c++) { const w = CLASS_NCOMBOS[c] * nv.reach[c]; z += w; const f = nv.freq(c); for (let a = 0; a < k; a++) out[a] += w * f[a]; }
  return out.map(v => (z > 0 ? v / z : 0));
}

export function gradePre(spot, a) {
  if (!(a >= 0 && a < spot.actions.length)) throw new Error('act ' + a);
  const best = Math.max(...spot.values), loss = Math.max(0, best - spot.values[a]);
  let eqA = 0;
  spot.freq.forEach((f, k) => { if (f > spot.freq[eqA]) eqA = k; });
  const verdict = a === eqA ? 'ok' : spot.freq[a] >= MIX_PRE ? 'mixed' : loss < CLOSE_PRE ? 'close' : 'miss';
  return { act: a, eqAct: eqA, loss: verdict === 'ok' || verdict === 'mixed' ? 0 : loss, verdict, correct: verdict !== 'miss', best };
}

export const addPre = (p, g) => {
  const r = p.pre || { n: 0, ok: 0, loss: 0 };
  return { ...p, pre: { n: r.n + 1, ok: r.ok + (g.correct ? 1 : 0), loss: r.loss + g.loss } };
};
