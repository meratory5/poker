// 経験則（baseline の decide）とソルバーの答えの食い違いを測る（2026-12-05）。
// 1 対 1 で基準戦略どうしを打たせ、フロップ・ターン・リバーの判断点を種つきで集め、同じ局面を
// 画面のヒントと同じ呼び方（web/app.js の computeHint: decide(H, seat, { iters: 1500, solve: true, solveTurn: true, budget })）で解いて、
// 経験則の頻度（decide(H, seat, { iters: 1500 })）と並べる。ソルバーに入るレンジは decide の中で作るので、ヒントと同じ作り方になる。
//
// 使い方:
//   node tools/gap.js collect <ハンド数> <種> <出力.json> [予算ms 既定 3000] [取る割合 フロップ,ターン,リバー 既定 0.25,0.5,1] [深さ bb 既定 100]
//     集めて解き、局面と両方の答えを出力（JSON）に書き、表を出す。出力は大きい（1 点 3KB ほど）ので P: ではなく PC の中に置く。
//   node tools/gap.js score '<経験則に足すずらし JSON>' a.json [b.json …]（渡したファイルはまとめて 1 つの集まりとして数える）
//     集めた局面で経験則だけを（ずらし込みで）出し直し、保存したソルバーの答えと比べる。速い（解き直さない）。
//     ずらしは decide の opts.adj にそのまま入る（例 '{"slowStrong":0}'、'{"p":{"bluff":[0.3,0.25,0.2]}}'）。'{}' で既定。
//   環境変数 ALL=1 で全部の分類を出す（既定は食い違いの大きい順に 20 行）。
//   collect の環境変数 NP=6 POTS=3B,4B+ で、6 人卓で打たせて相手 1 人に減った 3 ベット・4 ベットのポットの点だけを集める（2026-12-06、10 回目）。
//   score の環境変数 ROLE=攻 / 受 で、自分がプリフロップの最後のレイズをした側 / 受けた側の点だけを数える。
//
// 分類: 街 × 先に打つ／打たれた × 経験則の見積もり勝率の帯（0-0.2 / 0.2-0.4 / 0.4-0.6 / 0.6-0.78 / 0.78-1。0.78 は 1 対 1 で「強い手」の目安）。
// 食い違いの大きさは総変動距離（TV = 頻度の差の絶対値の和の半分。0 = 同じ、1 = 重ならない）を、粗い分け方
// （先に打つ: チェック / ベット、打たれた: フォールド / コール / レイズ）で測る。賭け額の大小は表には出すが TV には入れない
// （ソルバーの木は 1 つの回りに額が 1〜2 通りしか無いので、額の差は木の作りの差になる。フロップ 1/2、ターン 2/3、リバー 1/3 と 3/4）。
// 「点の TV」= 局面ごとの TV の平均（手ごとの食い違い）。「帯の TV」= 分類の中で頻度を平均してからの TV（帯ごとの係数で直せる分）。
import fs from 'node:fs';
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction, legalActions, potOf } from '../src/core/game.js';
import { Bot } from '../src/ai/bot.js';
import { decide } from '../src/ai/baseline.js';
import { TUNE, TUNE_HU, TUNE_MW } from '../src/ai/ranges.js';
// 環境変数 TUNE='{"chk":[0.5,3]}' で読みの係数を全員（打つ CPU・経験則・ソルバーに入るレンジ）で替える（2026-12-06）。collect と score で同じ値を渡す
if (process.env.TUNE) { Object.assign(TUNE, JSON.parse(process.env.TUNE)); Object.assign(TUNE_HU, JSON.parse(process.env.TUNE)); Object.assign(TUNE_MW, JSON.parse(process.env.TUNE)); }   // 1 対 1 は TUNE_HU が上書きするので両方

const ST = ['', 'フロップ', 'ターン', 'リバー'];
const BANDS = [0.2, 0.4, 0.6, 0.78], BNAME = ['0-0.2', '0.2-0.4', '0.4-0.6', '0.6-0.78', '0.78-1'];
const band = eq => { let i = 0; while (i < BANDS.length && eq >= BANDS[i]) i++; return i; };

// decide の答えを分類ごとの頻度に直す
function cats(res, st, seat) {
  const la = legalActions(st), me = st.players[seat], pot = potOf(st), o = {};
  for (const a of res.actions) {
    let k = a.type;
    if (la.toCall === 0) { if (k === 'raise') k = (a.to - me.bet) <= 0.55 * pot && a.to < me.bet + me.stack ? 'betS' : 'betB'; else k = 'check'; }
    o[k] = (o[k] || 0) + a.prob;
  }
  return o;
}
const coarse = (x, facing) => (facing ? { fold: x.fold || 0, call: x.call || 0, raise: x.raise || 0 } : { check: x.check || 0, bet: (x.betS || 0) + (x.betB || 0) });
const tv = (a, b) => { let s = 0; for (const k in a) s += Math.abs(a[k] - (b[k] || 0)); return s / 2; };

function report(points, title) {
  const ok = points.filter(p => p.s);
  console.log(`\n== ${title}: ${ok.length} 点（解けなかった ${points.length - ok.length}）`);
  const byStreet = [0, 0, 0, 0], nS = [0, 0, 0, 0];
  let tot = 0;
  const bins = new Map();
  for (const p of ok) {
    const f = p.facing, hc = coarse(p.h, f), sc = coarse(p.s, f), d = tv(hc, sc);
    byStreet[p.street] += d; nS[p.street]++; tot += d;
    const key = `${p.street}|${f ? 1 : 0}|${band(p.eq)}`;
    const b = bins.get(key) || { street: p.street, facing: f, band: band(p.eq), n: 0, tv: 0, h: {}, s: {} };
    b.n++; b.tv += d;
    for (const k in p.h) b.h[k] = (b.h[k] || 0) + p.h[k];
    for (const k in p.s) b.s[k] = (b.s[k] || 0) + p.s[k];
    bins.set(key, b);
  }
  console.log(`点の TV の平均: ${[1, 2, 3].map(s => `${ST[s]} ${nS[s] ? (byStreet[s] / nS[s]).toFixed(3) : '-'}（${nS[s]}）`).join(' / ')} / 全体 ${(tot / ok.length).toFixed(3)}`);
  const rows = [...bins.values()].map(b => {
    const mh = {}, ms = {};
    for (const k of new Set([...Object.keys(b.h), ...Object.keys(b.s)])) { mh[k] = (b.h[k] || 0) / b.n; ms[k] = (b.s[k] || 0) / b.n; }
    const binTv = tv(coarse(mh, b.facing), coarse(ms, b.facing));
    return { ...b, mh, ms, ptTv: b.tv / b.n, binTv, share: b.tv / ok.length };
  });
  const fmt = (m, f) => (f ? ['fold', 'call', 'raise'] : ['check', 'betS', 'betB']).map(k => `${{ fold: '降', call: '受', raise: '上', check: 'チ', betS: '小', betB: '大' }[k]}${String(Math.round((m[k] || 0) * 100)).padStart(3)}`).join(' ');
  rows.sort((a, b) => b.share - a.share);
  console.log('寄与 = その分類の点の TV の和 ÷ 全体の点の数（全体の平均 TV への寄与）。頻度は %（降 = フォールド、受 = コール、上 = レイズ、チ = チェック、小 = ポットの 55% 以下の賭け、大 = それより大きい賭け）');
  console.log('  寄与   点TV  帯TV     n  街       立場      勝率帯    | 経験則              | 解');
  for (const r of process.env.ALL ? rows : rows.slice(0, 20))
    console.log(`${r.share.toFixed(3).padStart(6)} ${r.ptTv.toFixed(3).padStart(6)} ${r.binTv.toFixed(3).padStart(5)} ${String(r.n).padStart(5)}  ${ST[r.street].padEnd(5, '　')} ${r.facing ? '打たれた' : '先に打つ'}  ${BNAME[r.band].padEnd(8)} | ${fmt(r.mh, r.facing)} | ${fmt(r.ms, r.facing)}`);
  return { n: ok.length, tv: tot / ok.length, byStreet: [1, 2, 3].map(s => (nS[s] ? byStreet[s] / nS[s] : null)) };
}

report.silent = points => { const log = console.log; console.log = () => {}; try { return report(points, ''); } finally { console.log = log; } };

const mode = process.argv[2];
if (mode === 'collect') {
  const N = Number(process.argv[3] || 200), seed = Number(process.argv[4] || 1), out = process.argv[5];
  const budget = Number(process.argv[6] || 3000), rates = (process.argv[7] || '0.25,0.5,1').split(',').map(Number), depth = Number(process.argv[8] || 100);
  // 環境変数 NP（3〜6）: 多人数の卓で打たせ、相手が 1 人に減ったフロップ以降だけを集める（2026-12-06、10 回目）。順位の重みは切る。
  // 環境変数 POTS='3B,4B+': そのポットの種類（プリフロップのレイズの回数: リンプ / 1R / 3B / 4B+）の点だけを集める。点には pt（ポットの種類）・role（攻 = 自分が最後のレイズ / 受）を書く
  const NP = Number(process.env.NP || 2), POTS = process.env.POTS ? process.env.POTS.split(',') : null;
  const deal = makeRng(seed), pick = makeRng(seed + 3), bots = Array.from({ length: NP }, (_, i) => new Bot(i, 'gto', makeRng(seed + 1 + i)));
  const points = [], t0 = Date.now();
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: Array(NP).fill(depth * 20), button: g % NP, sb: 10, bb: 20, rng: deal });
    if (NP > 2) h.payouts = [1];
    for (const b of bots) b.beginHand(h);
    while (!h.done) {
      const seat = h.toAct;
      const prs = h.history.filter(x => x.street === 0 && x.type === 'raise'), pt = ['リンプ', '1R', '3B'][prs.length] || '4B+';
      const want = NP === 2 || (h.players.filter(p => !p.folded).length === 2 && (!POTS || POTS.includes(pt)));
      if (h.street >= 1 && want && pick() < rates[h.street - 1]) {
        const st = structuredClone(h); delete st.deck;
        const k = seed * 1e6 + points.length, la = legalActions(st), t1 = Date.now();
        const heur = decide(st, seat, { iters: 1500, rng: makeRng(k) });
        const sol = decide(st, seat, { iters: 1500, solve: true, solveTurn: true, budget, rng: makeRng(k) });
        points.push({ k, st, seat, street: st.street, facing: la.toCall > 0, eq: heur.info.eq, h: cats(heur, st, seat), s: sol.info.source === 'solved' ? cats(sol, st, seat) : null, ms: Date.now() - t1, pt, role: prs.length && prs[prs.length - 1].seat === seat ? '攻' : '受' });
      }
      applyAction(h, bots[seat].act(h));
    }
    for (const b of bots) b.endHand(h);
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ meta: { N, seed, budget, rates, depth, NP, POTS, at: new Date().toISOString() }, points }));
  console.log(`${N} ハンド、種 ${seed}、予算 ${budget}ms、割合 ${rates.join(',')}、${depth}bb${NP > 2 ? `、${NP} 人卓で相手 1 人に減った点${POTS ? `（${POTS.join('・')} のポット）` : ''}` : ''}。${points.length} 点、${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  report(points, '既定の経験則 対 解');
} else if (mode === 'score') {
  // 渡したファイルを 1 つの集まりとしてまとめて数える（種の組ごとに別々に呼ぶ）
  const adj = JSON.parse(process.argv[3] || '{}'), files = process.argv.slice(4), points = [];
  // 環境変数 ROLE=攻 / 受 で、その役割の点だけ数える（多人数で集めた点。2026-12-06、10 回目）
  for (const f of files) { const { meta, points: ps } = JSON.parse(fs.readFileSync(f, 'utf8')); const use = ps.filter(p => !process.env.ROLE || p.role === process.env.ROLE); points.push(...use); console.log(`${f}（種 ${meta.seed}、予算 ${meta.budget}ms、${use.length} 点${meta.NP > 2 ? `、${meta.NP} 人卓` : ''}）`); }
  const quiet = process.env.QUIET;   // QUIET=1 で既定の表を省く（ずらしの比較だけ見たいとき）
  const base = quiet ? report.silent(points) : report(points, '保存した既定の経験則 対 解');
  if (Object.keys(adj).length) {
    const re = points.map(p => {
      const r = decide(p.st, p.seat, { iters: 1500, rng: makeRng(p.k), adj });
      return { ...p, h: cats(r, p.st, p.seat) };   // 勝率の帯は保存した値（既定の読み）のまま。比べる分類をそろえるため
    });
    const r = report(re, `ずらし ${JSON.stringify(adj)} の経験則 対 解`);
    console.log(`
点の TV の平均: 既定 ${base.tv.toFixed(4)} → ずらし ${r.tv.toFixed(4)}（差 ${(r.tv - base.tv >= 0 ? '+' : '')}${(r.tv - base.tv).toFixed(4)}）。街ごと ${[0, 1, 2].map(i => `${ST[i + 1]} ${base.byStreet[i]?.toFixed(3)} → ${r.byStreet[i]?.toFixed(3)}`).join(' / ')}`);
  }
} else {
  console.log('使い方は tools/gap.js の頭のコメント（collect / score）');
}
