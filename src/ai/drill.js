// スポット練習（2026-12-16）: 本物の均衡が分かっている局面だけを出題する。
// いま出すのは 1 対 1 のプッシュ/フォールド（1〜20bb、SB 0.5bb・BB 1bb、アンティなし）。表は src/data/pushfold.js（CFR+、均衡からの遠さ 0.00001 bb/ハンド未満）。
// 「正解」は均衡の頻度で決め、各アクションの値（bb）は相手が均衡どおりに打つとしたときの期待値。間違えたときの損 = 一番良いアクションの値 − 選んだアクションの値。
import PF from '../data/pushfold.js';
import { EQ, W } from './tables.js';
import { CLASS_NCOMBOS, className } from '../core/handclass.js';

const N = 169;
export const DRILL_STACKS = PF.stacks.slice();
export const MIX_EPS = 0.02;          // 頻度がこの幅の内側（2%〜98%）なら「混ぜる手」として、どちらを選んでも正解
export const CLOSE_BB = 0.05;         // 損がこれ未満なら「ほぼ互角」（正解に数える）

const si = S => { const i = PF.stacks.indexOf(S); if (i < 0) throw new Error('stack ' + S + ' はありません'); return i; };

// role: 'sb'（オールインか降りる）/ 'bb'（SB のオールインを受けるか降りる）。値は手の初めから見た損得（bb）
export function spotValues(role, S, cls) {
  const k = si(S);
  if (role === 'sb') {
    const call = PF.call[k];
    let ev = 0, w = 0;
    for (let j = 0; j < N; j++) { const x = W[cls * N + j]; ev += x * (call[j] * (2 * EQ[cls * N + j] - 1) * S + (1 - call[j])); w += x; }
    return { acts: ['push', 'fold'], ev: [ev / w, -0.5], freq: PF.push[k][cls] };
  }
  const push = PF.push[k];
  let ev = 0, w = 0;
  for (let i = 0; i < N; i++) { const x = W[i * N + cls] * push[i]; ev += x * (1 - 2 * EQ[i * N + cls]) * S; w += x; }
  return { acts: ['call', 'fold'], ev: [w > 0 ? ev / w : -1, -1], freq: PF.call[k][cls] };
}

// 局面の全体の頻度（その深さで押す・受ける手の割合）
export const roleFreq = (role, S) => (role === 'sb' ? PF.pushFreq : PF.callFreq)[si(S)];
// 169 通りの頻度（表の色に使う）
export const roleRange = (role, S) => (role === 'sb' ? PF.push : PF.call)[si(S)];

// 選んだアクションの採点。act は acts のどちらか
export function grade(spot, act) {
  const v = spotValues(spot.role, spot.S, spot.cls);
  const a = v.acts.indexOf(act);
  if (a < 0) throw new Error('act ' + act);
  const best = Math.max(...v.ev), loss = Math.max(0, best - v.ev[a]);
  const mixed = v.freq > MIX_EPS && v.freq < 1 - MIX_EPS;
  const eqAct = v.freq >= 0.5 ? v.acts[0] : v.acts[1];
  const verdict = mixed ? 'mixed' : act === eqAct ? 'ok' : loss < CLOSE_BB ? 'close' : 'miss';
  return { ...v, act, loss: verdict === 'ok' || verdict === 'mixed' ? 0 : loss, verdict, correct: verdict !== 'miss', eqAct };
}

// 出題。rng は 0..1 を返す関数。opts.role: 'sb' / 'bb' / 'both'、opts.stacks: 使う深さの配列、opts.edge: 境目の手を出す割合（0..1）
export function makeSpot(rng = Math.random, opts = {}) {
  const role = opts.role === 'sb' || opts.role === 'bb' ? opts.role : rng() < 0.5 ? 'sb' : 'bb';
  const stacks = (opts.stacks && opts.stacks.length ? opts.stacks : DRILL_STACKS).filter(s => DRILL_STACKS.includes(s));
  const S = stacks[Math.floor(rng() * stacks.length) % stacks.length];
  const edge = opts.edge == null ? 0.6 : opts.edge;
  let pool = null;
  if (rng() < edge) {
    // 境目: 2 つのアクションの値の差が 1bb 未満の手
    pool = [];
    for (let c = 0; c < N; c++) { const v = spotValues(role, S, c); if (Math.abs(v.ev[0] - v.ev[1]) < 1) pool.push(c); }
    if (!pool.length) pool = null;
  }
  return { role, S, cls: pick(pool, rng) };
}

// 組み合わせの数で重みを付けて 1 つ選ぶ（AKo は 12 通り、AA は 6 通り、AKs は 4 通り）
function pick(pool, rng) {
  const list = pool || Array.from({ length: N }, (_, c) => c);
  let total = 0;
  for (const c of list) total += CLASS_NCOMBOS[c];
  let r = rng() * total;
  for (const c of list) { r -= CLASS_NCOMBOS[c]; if (r < 0) return c; }
  return list[list.length - 1];
}

export const spotHand = cls => className(cls);

// ---------- 成績（localStorage。web/drill.js が使う）----------
export const DRILL_KEY = 'yomisuji.drill.v1';
const MAX_LOG = 300;
export const emptyDrill = () => ({ v: 1, log: [] });   // log: [{ at, role, S, cls, act, loss, verdict }]

export function loadDrill(store) {
  try {
    const p = JSON.parse(store.getItem(DRILL_KEY));
    if (!p || p.v !== 1 || !Array.isArray(p.log)) return emptyDrill();
    const log = p.log.filter(r => r && (r.role === 'sb' || r.role === 'bb') && DRILL_STACKS.includes(r.S) && Number.isInteger(r.cls) && r.cls >= 0 && r.cls < N
      && typeof r.act === 'string' && Number.isFinite(r.loss) && r.loss >= 0 && typeof r.verdict === 'string').slice(-MAX_LOG);
    return { v: 1, log };
  } catch { return emptyDrill(); }
}
export function saveDrill(store, p) { try { store.setItem(DRILL_KEY, JSON.stringify(p)); return true; } catch { return false; } }

export function addResult(p, spot, g, at = Date.now()) {
  const log = [...p.log, { at, role: spot.role, S: spot.S, cls: spot.cls, act: g.act, loss: Math.round(g.loss * 1000) / 1000, verdict: g.verdict }];
  return { v: 1, log: log.slice(-MAX_LOG) };
}

// 集計: 全体・直近 20 問・役割×深さの帯ごと（どこで損をしているか）
export const BANDS = [[1, 5], [6, 10], [11, 15], [16, 20]];
export function drillSummary(p) {
  const agg = rows => ({ n: rows.length, ok: rows.filter(r => r.verdict !== 'miss').length, loss: rows.reduce((a, r) => a + r.loss, 0) });
  const cells = [];
  for (const role of ['sb', 'bb']) for (const [lo, hi] of BANDS) {
    const a = agg(p.log.filter(r => r.role === role && r.S >= lo && r.S <= hi));
    cells.push({ role, lo, hi, ...a });
  }
  const weak = cells.filter(c => c.n >= 5).sort((a, b) => b.loss / b.n - a.loss / a.n)[0] || null;
  return { all: agg(p.log), recent: agg(p.log.slice(-20)), cells, weak: weak && weak.loss > 0 ? weak : null };
}
