// 3〜6 人のプッシュ/フォールドの練習（2026-12-16）。答え合わせは src/data/pushfold6.js の表（仮想プレイ 8000 回）でする。
// 1 対 1 の練習（drill.js）と違い、本物の均衡ではなく「縮めたゲームの均衡の近似」なので、画面には必ず「近似」と出す。
// 縮めたゲーム: 全員同じスタック S、SB 0.5・BB 1、アンティなし、チップの損得だけ。最初に入る人はオールインか降りる、
// 後ろは順に受けるか降りる。誰かが受けたらその後ろは全員降りる（2 人目のコールは無い）。相手どうしの札の重なりは見ない。
// その中で、表の打ち方から 1 人だけ打ち方を替えて得られる量は、入る側 0.0003bb・受ける側 0.0012bb 以下（表の gain）。
import PF6 from '../data/pushfold6.js';
import { pushFold6, eqVsRange, rangeProb } from './tables.js';
import { MIX_EPS, CLOSE_BB, pick } from './drill.js';

const N = 169;
export const MULTI_N = [3, 4, 5, 6];
export const MULTI_STACKS = PF6.stacks.slice();   // 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12bb
// 位置 p（0 = 最初に打つ人、n-1 = BB）の呼び名
export const posName = (n, p) => ['BB', 'SB', 'BTN', 'CO', 'HJ', 'UTG'][n - 1 - p];
const own = (n, p) => (p === n - 2 ? 0.5 : p === n - 1 ? 1 : 0);
const table = (n, S) => {
  if (!MULTI_N.includes(n) || !MULTI_STACKS.includes(S)) throw new Error(`${n} 人 ${S}bb の表はありません`);
  return pushFold6(n, S);
};
// 表を作ったときに測った「1 人だけ打ち方を替えて得られる量」の最大（bb）。{ push, call }
export const tableGain = (n, S) => PF6.gain[n][MULTI_STACKS.indexOf(S)];

// 局面: q が null なら「p まで全員降りて、p が最初に入る番」。q があれば「p がオールインし、p と q の間は全員降りて、q が受けるか決める番」
// 返す値は、ハンドの始めからのチップの増減（bb）。降りる = 自分が置いたブラインドを失う
export function spotValues6(n, S, p, q, cls) {
  const t = table(n, S);
  if (q == null) {
    let none = 1, ev = 0;
    const callers = [];
    for (let r = p + 1; r < n; r++) {
      const w = t.call[p][r], pc = rangeProb(cls, w), e = eqVsRange(cls, w);
      if (pc > 1e-9) ev += none * pc * (e * (S + 1.5 - own(n, p) - own(n, r)) - (1 - e) * S);
      callers.push({ pos: r, p: none * pc, eq: e });
      none *= 1 - pc;
    }
    ev += none * (1.5 - own(n, p));
    return { acts: ['push', 'fold'], ev: [ev, 0 - own(n, p)], freq: t.push[p][cls], fold: none, callers };
  }
  if (!(q > p && q < n)) throw new Error('q は p より後ろ');
  const e = eqVsRange(cls, t.push[p]), dead = 1.5 - own(n, p) - own(n, q);
  return { acts: ['call', 'fold'], ev: [e * (S + dead) - (1 - e) * S, 0 - own(n, q)], freq: t.call[p][q][cls], eq: e, need: (S - own(n, q)) / (2 * S + dead) };
}

// 採点は 1 対 1 の練習と同じ決まり（混ぜる手はどちらでも正解、損が 0.05bb 未満は「ほぼ互角」）
export function grade6(spot, act) {
  const v = spotValues6(spot.n, spot.S, spot.p, spot.q, spot.cls);
  const a = v.acts.indexOf(act);
  if (a < 0) throw new Error('act ' + act);
  const best = Math.max(...v.ev), loss = Math.max(0, best - v.ev[a]);
  const mixed = v.freq > MIX_EPS && v.freq < 1 - MIX_EPS;
  const eqAct = v.freq >= 0.5 ? v.acts[0] : v.acts[1];
  const verdict = mixed ? 'mixed' : act === eqAct ? 'ok' : loss < CLOSE_BB ? 'close' : 'miss';
  return { ...v, act, loss: verdict === 'ok' || verdict === 'mixed' ? 0 : loss, verdict, correct: verdict !== 'miss', eqAct };
}

// 出題。opts.n（人数の配列）、opts.stacks、opts.kind（'open' = 最初に入る / 'call' = 受ける / 無し = 半々）、opts.edge（境目の手を出す割合、既定 0.6）
export function makeSpot6(rng = Math.random, opts = {}) {
  const ns = (opts.n && opts.n.length ? opts.n : MULTI_N).filter(x => MULTI_N.includes(x));
  const n = ns[Math.floor(rng() * ns.length) % ns.length];
  const ss = (opts.stacks && opts.stacks.length ? opts.stacks : MULTI_STACKS).filter(x => MULTI_STACKS.includes(x));
  const S = ss[Math.floor(rng() * ss.length) % ss.length];
  const kind = opts.kind === 'open' || opts.kind === 'call' ? opts.kind : rng() < 0.5 ? 'open' : 'call';
  const p = Math.floor(rng() * (n - 1)) % (n - 1);
  const q = kind === 'call' ? p + 1 + (Math.floor(rng() * (n - 1 - p)) % (n - 1 - p)) : null;
  let pool = null;
  if (rng() < (opts.edge ?? 0.6)) {
    pool = [];
    for (let c = 0; c < N; c++) { const v = spotValues6(n, S, p, q, c); if (Math.abs(v.ev[0] - v.ev[1]) < 1) pool.push(c); }
    if (!pool.length) pool = null;
  }
  return { n, S, p, q, cls: pick(pool, rng) };
}

// 局面の文（画面と記録で使う）
export function spotText6(s) {
  const me = posName(s.n, s.p);
  if (s.q == null) return `${s.n} 人卓・全員 ${s.S}bb。${s.p ? 'あなたの前は全員降りました。' : ''}あなたは ${me}。オールインか、降りるか`;
  const between = s.q - s.p - 1;
  return `${s.n} 人卓・全員 ${s.S}bb。${me} がオールイン${between ? '、間の人は降りました' : ''}。あなたは ${posName(s.n, s.q)}。受けるか、降りるか`;
}

// 成績（drill.js の記録の multi に入れる）: { n, ok, loss }
export const addMulti = (p, g) => ({ ...p, multi: { n: (p.multi?.n || 0) + 1, ok: (p.multi?.ok || 0) + (g.correct ? 1 : 0), loss: Math.round(((p.multi?.loss || 0) + g.loss) * 1000) / 1000 } });
