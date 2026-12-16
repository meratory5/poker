// 事前計算した表を読み、プリフロップで使う量（勝率・強さの順位・プッシュ/フォールド均衡）にして出す
import EQ_B64 from '../data/equity169.js';
import PF from '../data/pushfold.js';
import PRE from '../data/preflop-hu.js';
import PF6 from '../data/pushfold6.js';
import PRE6 from '../data/preflop6.js';
import PAIR6 from '../data/pair6.js';
import LIMP6 from '../data/limp6.js';
import { pairWeights, isSuited, isPair, classRanks } from '../core/handclass.js';

const N = 169;
const bytes = Uint8Array.from(atob(EQ_B64), ch => ch.charCodeAt(0));
const raw = new Uint16Array(bytes.buffer);
export const EQ = Float32Array.from(raw, v => v / 65535);   // EQ[i*169+j] = 分類 i が j に勝つ割合
export const W = pairWeights();
const rowW = new Float64Array(N);
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) rowW[i] += W[i * N + j];

// 範囲 w（分類ごとの重み 0..1）に対する勝率。自分の札と重なる組み合わせは W が除いている
export function eqVsRange(cls, w) {
  let num = 0, den = 0;
  for (let j = 0; j < N; j++) { const x = w[j] * W[cls * N + j]; num += x * EQ[cls * N + j]; den += x; }
  return den > 0 ? num / den : 0.5;
}
// 自分が cls を持っているとき、相手の手が範囲 w に入っている確率
export function rangeProb(cls, w) {
  let num = 0;
  for (let j = 0; j < N; j++) num += w[j] * W[cls * N + j];
  return num / rowW[cls];
}

// 強さの順位。ランダムな手への勝率に、スーテッドと連結の分を少し足して並べる（0 = 最強、1 = 最弱）
const ALL = new Float32Array(N).fill(1);
export const EQ_RANDOM = Float32Array.from({ length: N }, (_, c) => eqVsRange(c, ALL));
const score = c => {
  let s = EQ_RANDOM[c];
  if (!isPair(c)) {
    const [hi, lo] = classRanks(c), gap = hi - lo - 1;
    if (isSuited(c)) s += 0.025;
    s += gap === 0 ? 0.02 : gap === 1 ? 0.012 : gap === 2 ? 0.005 : 0;
  }
  return s;
};
export const ORDER = Array.from({ length: N }, (_, c) => c).sort((a, b) => score(b) - score(a));
export const PCT = new Float32Array(N);
{
  let cum = 0;
  for (const c of ORDER) { const n = rowW[c] / 1225; PCT[c] = (cum + n / 2) / 1326; cum += n; }
}

// 上位 thr に入っている度合い（境目を width の幅でぼかす）
export function softTop(p, thr, width) {
  if (thr >= 0.999) return 1;
  if (thr <= 0) return 0;
  return Math.min(1, Math.max(0, 0.5 + (thr - p) / width));
}

const idx = S => Math.min(PF.stacks.length, Math.max(1, Math.round(S))) - 1;
export const nashPush = S => PF.push[idx(S)];
export const nashCall = S => PF.call[idx(S)];
export const pushFreq = S => PF.pushFreq[idx(S)];
export const callFreq = S => PF.callFreq[idx(S)];

// ---------- 1 対 1 のプリフロップの表（縮めたゲームの均衡。tools/gen-preflop.js）----------
const preCache = new Map();
// 深さ S（bb）に一番近い表の中から、path のノードを返す。{ player, acts: [[種類, 額]], freq, prob(cls) → 各アクションの頻度 }
export function preflopNode(S, path) {
  let di = 0;
  PRE.depths.forEach((d, i) => { if (Math.abs(Math.log(d / S)) < Math.abs(Math.log(PRE.depths[di] / S))) di = i; });
  const key = di + ':' + path;
  if (preCache.has(key)) return preCache.get(key);
  const n = PRE.trees[di].find(x => x.path === path);
  let node = null;
  if (n) {
    const bytes = Uint8Array.from(atob(n.s), ch => ch.charCodeAt(0)), k = n.acts.length;
    node = { depth: PRE.depths[di], player: n.player, acts: n.acts, freq: n.freq, prob: cls => Array.from({ length: k }, (_, a) => bytes[cls * k + a] / 255) };
  }
  preCache.set(key, node);
  return node;
}

// ---------- 3〜6 人のプッシュ/フォールドの表（均衡の近似。tools/gen-pushfold6.js）----------
// n = このハンドに配られた人数、S = スタック（bb）。位置は打つ順（0 = 最初、n-1 = BB）。表が無い人数・深さ（12bb 超）は null
const pf6Cache = new Map();
const dec6 = b => Float32Array.from(Uint8Array.from(atob(b), ch => ch.charCodeAt(0)), v => v / 255);
export function pushFold6(n, S) {
  if (!PF6.n[n] || S > 13) return null;
  let si = 0;
  PF6.stacks.forEach((d, i) => { if (Math.abs(d - S) < Math.abs(PF6.stacks[si] - S)) si = i; });
  const key = n + ':' + si;
  if (!pf6Cache.has(key)) {
    const t = PF6.n[n][si];
    pf6Cache.set(key, { depth: PF6.stacks[si], push: t.push.map(dec6), call: t.call.map(row => row.map(b => (b ? dec6(b) : null))) });
  }
  return pf6Cache.get(key);
}

// ---------- 3〜6 人卓のプリフロップの表（縮めたゲームの均衡の近似。tools/gen-preflop6.js）----------
// n = このハンドに配られた人数、S = スタック（bb）。24bb 以下や表の無い人数は null。位置は打つ順（0 = 最初、n-1 = BB）
// open(p) = 位置 p が最初にレイズで入る頻度（分類ごと）。node(p, q, path) = 入った人 p と後ろの人 q の 2 人の木のノード（player 0 = p、1 = q）
const pre6Cache = new Map();
export function preflop6(n, S) {
  if (!PRE6.n[n] || !(S > 24)) return null;      // 24bb 以下は、実戦の計測で元の経験則のほうが少し良かったので使わない（docs/仕様書.md 7 章）
  let di = 0;
  PRE6.depths.forEach((d, i) => { if (Math.abs(Math.log(d / S)) < Math.abs(Math.log(PRE6.depths[di] / S))) di = i; });
  const key = n + ':' + di;
  if (pre6Cache.has(key)) return pre6Cache.get(key);
  const t = PRE6.n[n][di], opens = t.open.map(dec6), nodes = new Map();
  const tab = {
    depth: PRE6.depths[di], openFreq: t.openFreq, open: p => opens[p] || null,
    node(p, q, path) {
      const k = p + ':' + q + ':' + path;
      if (nodes.has(k)) return nodes.get(k);
      const raw = t.pairs[p] && t.pairs[p][q] && t.pairs[p][q].find(x => x.path === path);
      let nd = null;
      if (raw) { const b = Uint8Array.from(atob(raw.s), ch => ch.charCodeAt(0)), m = raw.acts.length; nd = { player: raw.player, acts: raw.acts, prob: c => Array.from({ length: m }, (_, a) => b[c * m + a] / 255) }; }
      nodes.set(k, nd);
      return nd;
    },
  };
  pre6Cache.set(key, tab);
  return tab;
}

// ---------- 3〜6 人卓の「1 人がレイズで入った後」の 2 人の組の表（2026-12-06、9 回目。tools/gen-pair6.js）----------
// n = 配られた人数、S = 入った人 p と後ろの人 q の実効スタック（bb）。24bb 以下（最初に入る範囲の表が無い深さ）や表の無い人数は null。
// node(p, q, path) = 位置 p が入り、位置 q が答える 2 人の木のノード（player 0 = p、1 = q）。prob(cls) は各アクションの頻度
const pair6Cache = new Map();
// 組の表の読み出し（pair6・limp6 で共通）。entry(p, q) = その組の節の一覧
function pairTable(depth, entry) {
  const nodes = new Map();
  return {
    depth,
    node(p, q, path) {
      const k = p + ':' + q + ':' + path;
      if (nodes.has(k)) return nodes.get(k);
      const list = entry(p, q), raw = list && list.find(x => x.path === path);
      let nd = null;
      if (raw) {
        const b = Uint8Array.from(atob(raw.s), ch => ch.charCodeAt(0)), m = raw.acts.length, pr = new Float32Array(169 * m);
        for (let c = 0; c < 169; c++) { let s = 0; for (let a = 0; a < m - 1; a++) { const v = b[c * (m - 1) + a] / 255; pr[c * m + a] = v; s += v; } pr[c * m + m - 1] = Math.max(0, 1 - s); }
        nd = { player: raw.player, acts: raw.acts, freq: raw.freq, depth, prob: c => Array.from(pr.subarray(c * m, c * m + m)) };
      }
      nodes.set(k, nd);
      return nd;
    },
  };
}
const nearest = (depths, S) => { let di = 0; depths.forEach((d, i) => { if (Math.abs(Math.log(d / S)) < Math.abs(Math.log(depths[di] / S))) di = i; }); return di; };
export function pair6(n, S) {
  if (!PAIR6.n[n] || !(S > 24)) return null;
  const di = nearest(PAIR6.depths, S), key = n + ':' + di;
  if (!pair6Cache.has(key)) { const t = PAIR6.n[n][di]; pair6Cache.set(key, pairTable(PAIR6.depths[di], (p, q) => t.pairs[p] && t.pairs[p][q])); }
  return pair6Cache.get(key);
}

// ---------- 3〜6 人卓の「1 人がリンプで入った後」の、後ろの人の答えの表（2026-12-06、9 回目。tools/gen-limp6.js）----------
// n = 配られた人数、S = リンプした人と答える人の実効スタック（bb）。12bb 以下・表の無い人数は null。node(p, q, path) の player は 1（答える人）だけ
const limp6Cache = new Map();
export function limp6(n, S) {
  if (!LIMP6.n[n] || !(S > 12)) return null;
  const di = nearest(LIMP6.depths, S), key = n + ':' + di;
  if (!limp6Cache.has(key)) { const t = LIMP6.n[n][di]; limp6Cache.set(key, pairTable(LIMP6.depths[di], (p, q) => t.pairs[p] && t.pairs[p][q] != null && t.uniq[t.pairs[p][q]].nodes)); }
  return limp6Cache.get(key);
}
