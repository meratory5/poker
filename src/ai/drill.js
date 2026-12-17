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

// 値の中身（なぜその答えか）。SB: 相手が降りる確率 fold、受けられたときの勝率 eq、オールインがフォールド（−0.5）と同じ値になる勝率 need。
// BB: 相手のオールインの範囲に対する勝率 eq、コールが得になる勝率 need = (S − 1) / 2S（コールの値 (2eq − 1)·S がフォールドの −1 を上回る境目）
export function explain(role, S, cls) {
  const k = si(S);
  if (role === 'sb') {
    const call = PF.call[k];
    let wc = 0, w = 0, e = 0;
    for (let j = 0; j < N; j++) { const x = W[cls * N + j]; w += x; wc += x * call[j]; e += x * call[j] * EQ[cls * N + j]; }
    const fold = 1 - wc / w, eq = wc > 0 ? e / wc : 0.5;
    const need = fold < 1 ? ((-0.5 - fold) / (1 - fold) / S + 1) / 2 : 0;
    return { fold, eq, need: Math.max(0, Math.min(1, need)) };
  }
  const push = PF.push[k];
  let wp = 0, e = 0;
  for (let i = 0; i < N; i++) { const x = W[i * N + cls] * push[i]; wp += x; e += x * (1 - EQ[i * N + cls]); }
  return { eq: wp > 0 ? e / wp : 0.5, need: (S - 1) / (2 * S) };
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
  // 復習: opts.review（missPool の結果）があれば、その一部を出す。設定（役割・深さ）に合うものだけ
  const rev = (opts.review || []).filter(x => x.role === role && stacks.includes(x.S));
  if (rev.length && rng() < (opts.reviewRate ?? 0.3)) { const x = rev[Math.floor(rng() * rev.length) % rev.length]; return { role, S: x.S, cls: x.cls, review: true }; }
  return { role, S, cls: pick(pool, rng) };
}

// 間違えたまま（その後に同じ問題で正解していない）の問題。新しい順に最大 limit 件
export function missPool(p, limit = 30) {
  const last = new Map();
  for (const r of p.log) { const k = r.role + ':' + r.S + ':' + r.cls; last.delete(k); last.set(k, r); }
  return [...last.values()].filter(r => r.verdict === 'miss').slice(-limit).reverse().map(r => ({ role: r.role, S: r.S, cls: r.cls }));
}

// ---------- リバーの釣り合い（おもちゃのゲーム。2026-12-16）----------
// 賭ける側はナッツかブラフ（ブラフは必ず負ける）、受ける側はブラフにだけ勝つ手、という形の均衡は計算で厳密に出る（「GTOは計算できるか」のリバーの節と同じ形）。
// ポット P に B を賭けるとき: 賭けの中のブラフの割合 = B / (P + 2B)（受ける側のコールが損得なしになる）、受ける側がコールする割合 = P / (P + B)（ブラフが損得なしになる）。
export const TOY_SIZES = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.5, 2];
export const toyBluff = f => f / (1 + 2 * f);   // f = B / P
export const toyCall = f => 1 / (1 + f);
export const sizeLabel = f => (Math.abs(f - 1 / 3) < 1e-9 ? '1/3' : Math.abs(f - 2 / 3) < 1e-9 ? '2/3' : String(f)) + ' ポット';

export function makeToy(rng = Math.random) {
  const f = TOY_SIZES[Math.floor(rng() * TOY_SIZES.length) % TOY_SIZES.length];
  const kind = rng() < 0.5 ? 'bluff' : 'call';
  const fn = kind === 'bluff' ? toyBluff : toyCall, answer = fn(f);
  // 選択肢: ほかの賭けの大きさでの答えと、もう一方の式の答えから、答えと 3 ポイント以上離れた 3 つ
  const cands = [...TOY_SIZES.map(fn), ...TOY_SIZES.map(kind === 'bluff' ? toyCall : toyBluff)].map(v => Math.round(v * 100));
  const picked = [Math.round(answer * 100)];
  const order = cands.map(v => [v, rng()]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
  for (const v of order) if (picked.length < 4 && picked.every(u => Math.abs(u - v) >= 3)) picked.push(v);
  const choices = picked.map(v => [v, rng()]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
  return { kind, f, answer, choices, correct: Math.round(answer * 100) };
}
export const gradeToy = (q, pctChosen) => pctChosen === q.correct;

// 組み合わせの数で重みを付けて 1 つ選ぶ（AKo は 12 通り、AA は 6 通り、AKs は 4 通り）
export function pick(pool, rng) {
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
export const emptyDrill = () => ({ v: 1, log: [], toy: { n: 0, ok: 0 }, multi: { n: 0, ok: 0, loss: 0 }, river: { n: 0, ok: 0, loss: 0 }, pre: { n: 0, ok: 0, loss: 0 }, turn: { n: 0, ok: 0, loss: 0 } });   // log: [{ at, role, S, cls, act, loss, verdict }]、toy: リバーの釣り合いの問題の数と正解

export function loadDrill(store) {
  try {
    const p = JSON.parse(store.getItem(DRILL_KEY));
    if (!p || p.v !== 1 || !Array.isArray(p.log)) return emptyDrill();
    const log = p.log.filter(r => r && (r.role === 'sb' || r.role === 'bb') && DRILL_STACKS.includes(r.S) && Number.isInteger(r.cls) && r.cls >= 0 && r.cls < N
      && typeof r.act === 'string' && Number.isFinite(r.loss) && r.loss >= 0 && typeof r.verdict === 'string').slice(-MAX_LOG);
    const t = p.toy || {}, n = Number.isInteger(t.n) && t.n >= 0 ? t.n : 0, ok = Number.isInteger(t.ok) && t.ok >= 0 && t.ok <= n ? t.ok : 0;
    // multi: 3〜6 人のプッシュ/フォールドの問題（drill6.js）の数・正解・損の合計（2026-12-16）
    const m = p.multi || {}, mn = Number.isInteger(m.n) && m.n >= 0 ? m.n : 0;
    const cnt0 = x => { const q = x || {}, k = Number.isInteger(q.n) && q.n >= 0 ? q.n : 0; return { n: k, ok: Number.isInteger(q.ok) && q.ok >= 0 && q.ok <= k ? q.ok : 0, loss: Number.isFinite(q.loss) && q.loss >= 0 ? q.loss : 0 }; };
    // by: 場面ごとの内訳（2026-12-17）。知っている場面の名前だけ残す
    const cnt = x => {
      const r = cnt0(x);
      if (x && x.by && typeof x.by === 'object') {
        const by = {};
        for (const [k, v] of Object.entries(x.by)) if (SITUATIONS[k] && v && typeof v === 'object') by[k] = cnt0(v);
        if (Object.keys(by).length) r.by = by;
      }
      return r;
    };
    const multi = { n: mn, ok: Number.isInteger(m.ok) && m.ok >= 0 && m.ok <= mn ? m.ok : 0, loss: Number.isFinite(m.loss) && m.loss >= 0 ? m.loss : 0 };
    // river: リバーの問題（drill-river.js）の数・正解・損の合計（2026-12-16）
    // pre: 1 対 1 のプリフロップ 12〜25bb の問題（drill-pre.js）
    // turn: ターンの問題（drill-turn.js）
    return { v: 1, log, toy: { n, ok }, multi, river: cnt(p.river), pre: cnt(p.pre), turn: cnt(p.turn) };
  } catch { return emptyDrill(); }
}
// その場で解く問題（リバー・ターン・プリフロップ 12〜25bb）の場面の名前（2026-12-17）。成績の by の鍵
export const SITUATIONS = {
  'bb-first': 'BB が先に打つ', 'sb-checked': 'チェックされた後の SB', 'sb-facebet': 'ベットを受ける SB', 'bb-facebet': 'ベットを受ける BB',
  'pre-first': 'SB の最初', 'pre-vsopen': 'SB の入り方を受ける BB', 'pre-later': 'レイズ・オールインを受ける（その先）',
};
// 問題から場面の鍵を作る。kind = 'river' | 'turn' | 'pre'
export function situationKey(kind, spot) {
  if (kind === 'pre') return spot.path === '' ? 'pre-first' : spot.path.length === 1 ? 'pre-vsopen' : 'pre-later';
  if (kind === 'turn') return { first: 'bb-first', check: 'sb-checked', bet: 'sb-facebet' }[spot.path] || null;
  const p = spot.path || [];
  return p.length === 0 ? 'bb-first' : p.length === 1 ? (p[0] === 0 ? 'sb-checked' : 'sb-facebet') : 'bb-facebet';
}
// 成績に足す（場面の内訳つき）
export function addSolved(p, kind, g, key) {
  const r = p[kind] || { n: 0, ok: 0, loss: 0 }, ok = g.correct ? 1 : 0;
  const out = { ...r, n: r.n + 1, ok: r.ok + ok, loss: r.loss + g.loss };
  if (key && SITUATIONS[key]) {
    const b = (r.by && r.by[key]) || { n: 0, ok: 0, loss: 0 };
    out.by = { ...(r.by || {}), [key]: { n: b.n + 1, ok: b.ok + ok, loss: b.loss + g.loss } };
  }
  return { ...p, [kind]: out };
}
// 損がいちばん大きい場面（3 問以上答えた場面のうち、1 問あたりの損が最大。損 0 なら出さない）
export function weakestSituation(r) {
  if (!r || !r.by) return null;
  let best = null;
  for (const [k, v] of Object.entries(r.by)) if (v.n >= 3 && v.loss > 0 && (!best || v.loss / v.n > best.loss / best.n)) best = { key: k, label: SITUATIONS[k], ...v };
  return best;
}
export function saveDrill(store, p) { try { store.setItem(DRILL_KEY, JSON.stringify(p)); return true; } catch { return false; } }

export function addResult(p, spot, g, at = Date.now()) {
  const log = [...p.log, { at, role: spot.role, S: spot.S, cls: spot.cls, act: g.act, loss: Math.round(g.loss * 1000) / 1000, verdict: g.verdict }];
  return { ...p, v: 1, log: log.slice(-MAX_LOG), toy: p.toy || { n: 0, ok: 0 } };
}
export const addToy = (p, ok) => ({ ...p, toy: { n: (p.toy?.n || 0) + 1, ok: (p.toy?.ok || 0) + (ok ? 1 : 0) } });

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
