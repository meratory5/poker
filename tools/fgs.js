// ごく浅いスタックで「今押す」と「降りる」を、その後のハンドを実際に打たせて比べる（2026-12-07、来るブラインドを降りる価値に入れる回）。
// 6 人トーナメント（全員が基準戦略。ALLADJ で全員の既定を替えられる）を打たせ、次の条件の判断に来たら、
//   プリフロップ・前の人が全員降りた（リンプもレイズも無い）・BB 以外・生きている人 3 人以上・判断する人の開始スタックが MAXBB（既定 6）bb 以下
// その局面を写して「オールイン」「降りる」を打ち、その後を同じ乱数（両方の腕で共通）で H ハンド（既定 12。0 ならトーナメントの最後まで）打たせて、
// 判断した席の賞金の取り分（H ハンド後のチップの ICM。最後まで打てば実際の取り分）を比べる。腕ごとに R 回（既定 40）。
// 出すもの（‰ = 賞金全体を 1000 とした値）: 局面の分け方（生きている人数・ブラインドまでのハンド数・スタックの帯・いまの押す率の帯）ごとに、
//   件数、いまの押す率の平均、D = 押す − 降りる の平均 ± 誤差（判断ごとの値のばらつきから。2026-12-07 の最初の版は打ち直しの揺れだけで小さく出ていた）、「いつも押す」にしたときの得 = 平均((1−p)·D)、「いつも降りる」の得 = 平均(−p·D)。
// いまの打ち方が正しければ、押す率が 0 に近い帯の D は負、1 に近い帯の D は正、混ぜている帯の D は 0 に近いはず。
// 使い方: node tools/fgs.js <トーナメント数> <種> [R 既定 40] [H 既定 12]
// 環境変数: MAXBB（既定 6）、ALLADJ='{"fgs":1}'（全員の既定を替える）、OUT=<JSON>（判断ごとの生の値を書く）
import { writeFileSync, readFileSync } from 'fs';
import { makeRng } from '../src/core/cards.js';
import { applyAction, legalActions, seatsAfter } from '../src/core/game.js';
import { createTournament, startHand, endHand, isOver, placings, prizeShares } from '../src/core/tournament.js';
import { decide, sampleAction } from '../src/ai/baseline.js';
import { icm, PAYOUTS } from '../src/ai/icm.js';

// まとめ: node tools/fgs.js sum a.json b.json …（OUT で書いた判断ごとの値を合わせて同じ表を出す）
const SUM = process.argv[2] === 'sum';
const N = SUM ? 0 : Number(process.argv[2] || 20), SEED = Number(process.argv[3] || 1), R = Number(process.argv[4] || 40), H = Number(process.argv[5] ?? 12);
const MAXBB = Number(process.env.MAXBB || 6), ADJ = JSON.parse(process.env.ALLADJ || '{}'), pay = PAYOUTS[6];
const rng = makeRng(SEED);
// CANDS='[{"fgs":1},{"fgs":2}]': 同じ判断で候補の押す率も出し、「この判断だけ候補に替えた得」= 平均((p候補 − p) · D) を出す（続きの打ち方は ALLADJ のまま）
const CANDS = JSON.parse(process.env.CANDS || '[]');

// AHEAD=1: 毎ハンド st.blindsAhead（この後 6 ハンドの BB の大きさ）を入れる（sim.js と同じ）
const AHEAD = !!process.env.AHEAD;
const aheadOf = t => Array.from({ length: 6 }, (_, k) => { const L = x => t.levels[Math.min(t.levels.length - 1, Math.floor(x / t.handsPerLevel))][1]; return L(t.handNo + 1 + k) / L(t.handNo); });
const deal = t => { const h = startHand(t); if (AHEAD) h.blindsAhead = aheadOf(t); return h; };
const play = (h, r) => { while (!h.done) { const d = decide(h, h.toAct, { adj: ADJ, rng: r }); if (!d.actions.length) { console.error(JSON.stringify({ toAct: h.toAct, hist: h.history, players: h.players.map(p => [p.stack, p.bet, p.out, p.folded, p.allIn]), notes: d.info })); process.exit(1); } applyAction(h, sampleAction(d.actions, r)); } };
const cloneT = (t, r) => ({ ...t, stacks: t.stacks.slice(), eliminated: t.eliminated.slice(), busts: (t.busts || []).map(x => ({ ...x })), rng: r });

// 写した局面から 1 本打つ。値 = 席 seat の賞金の取り分
function rollout(t0, h0, seat, act, seed) {
  const r = makeRng(seed), t = cloneT(t0, r), h = structuredClone(h0);
  applyAction(h, act); play(h, r); endHand(t, h);
  for (let k = 0; (H === 0 || k < H) && !isOver(t); k++) { const x = deal(t); play(x, r); endHand(t, x); }
  if (isOver(t) || H === 0) return prizeShares(placings(t), pay, t.n)[seat];
  // 途中で切ったとき（残り 2 人以上 = 賞金 2 人分はまだ決まっていない）: 飛んでいれば 0、残っていればチップの ICM
  return t.stacks[seat] > 0 ? icm(t.stacks, pay)[seat] : 0;
}

const rows = SUM ? process.argv.slice(3).flatMap(f => JSON.parse(readFileSync(f, 'utf8'))) : [];
let hands = 0;
const t0 = Date.now();
for (let g = 0; g < N; g++) {
  const t = createTournament({ nPlayers: 6, rng });
  while (!isOver(t)) {
    const h = deal(t);
    while (!h.done) {
      const seat = h.toAct, la = legalActions(h), me = h.players[seat];
      const alive = h.players.filter(q => !q.out).length;
      const vol = h.history.filter(x => x.street === 0 && x.type !== 'post');
      if (h.street === 0 && alive >= 3 && seat !== h.bbSeat && vol.every(x => x.type === 'fold') && h.startStacks[seat] / h.bb <= MAXBB && (la.canRaise || la.toCall > 0)) {
        const res = decide(h, seat, { adj: ADJ, rng });
        const pushP = r => r.actions.filter(a => a.type === 'raise' || a.type === 'call').reduce((s, a) => s + a.prob, 0);
        const p = pushP(res), pc = CANDS.map(x => pushP(decide(h, seat, { adj: { ...ADJ, ...x }, rng })));
        const push = la.canRaise ? { type: 'raise', to: la.maxTo } : { type: 'call' };
        const order = seatsAfter(h, h.bbSeat), pos = order.indexOf(seat);
        let sum = 0, sq = 0;
        const base = (SEED * 1000003 + rows.length * 7919) >>> 0;
        for (let k = 0; k < R; k++) {
          const s = (base + k * 104729) >>> 0;
          const d = rollout(t, h, seat, push, s) - rollout(t, h, seat, { type: 'fold' }, s);
          sum += d; sq += d * d;
        }
        const D = sum / R, se = Math.sqrt(Math.max(0, sq / R - D * D) / R);
        rows.push({ pc, n: alive, pos, toBB: pos + 1, bb: h.startStacks[seat] / h.bb, p, D, se, src: res.info.icmPf ? 'icmPf' : res.info.source, lvlLeft: t.handsPerLevel - (t.handNo % t.handsPerLevel), cls: res.info.cls });
      }
      applyAction(h, sampleAction(decide(h, seat, { adj: ADJ, rng }).actions, rng));
    }
    endHand(t, h); hands++;
  }
}
console.log(`${N} トーナメント / ${hands} ハンド / 判断 ${rows.length} 件 / R ${R} / H ${H || '最後まで'} / MAXBB ${MAXBB}${process.env.ALLADJ ? ` / ALLADJ ${process.env.ALLADJ}` : ''} / ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(rows));

const pm = x => (x * 1000).toFixed(2);
// 誤差 = 判断ごとの値の標準偏差 / √件数（どの局面に来るかの揺れと、打ち直しの揺れの両方が入る）。同じトーナメントの中の判断どうしの相関は入れていない
const seOf = xs => { const m = xs.length; if (m < 2) return NaN; const mu = xs.reduce((a, b) => a + b, 0) / m; return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (m - 1) / m); };
function table(title, keyOf) {
  const g = new Map();
  for (const r of rows) { const k = keyOf(r); if (k == null) continue; if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  console.log(`\n【${title}】 件数 / 押す率 / D = 押す − 降りる（‰）± 誤差 / いつも押す得 / いつも降りる得`);
  for (const k of [...g.keys()].sort()) {
    const a = g.get(k), m = a.length;
    const D = a.reduce((s, r) => s + r.D, 0) / m, se = seOf(a.map(r => r.D));
    const gp = a.reduce((s, r) => s + (1 - r.p) * r.D, 0) / m, gf = a.reduce((s, r) => s - r.p * r.D, 0) / m;
    const gpse = seOf(a.map(r => (1 - r.p) * r.D)), gfse = seOf(a.map(r => -r.p * r.D));
    console.log(`${String(k).padEnd(28)} ${String(m).padStart(5)}  ${(a.reduce((s, r) => s + r.p, 0) / m * 100).toFixed(0).padStart(3)}%  ${pm(D).padStart(7)} ± ${pm(se)}  ${pm(gp).padStart(6)} ± ${pm(gpse)}  ${pm(gf).padStart(6)} ± ${pm(gfse)}`);
  }
}
const sb = r => (r.bb <= 2 ? '≤2bb' : r.bb <= 3 ? '2-3bb' : r.bb <= 4 ? '3-4bb' : r.bb <= 6 ? '4-6bb' : '6bb+');
const pb = r => (r.p < 0.1 ? '降り(p<10%)' : r.p > 0.9 ? '押し(p>90%)' : '混ぜ');
const tb = r => (r.toBB === 1 ? 'BBまで1' : r.toBB === 2 ? 'BBまで2' : 'BBまで3+');
table('ブラインドまで × 押す率の帯', r => `${tb(r)} ${pb(r)}`);
table('スタック × ブラインドまで × 押す率の帯', r => `${sb(r)} ${tb(r)} ${pb(r)}`);
table('人数 × 押す率の帯', r => `${r.n}人 ${pb(r)}`);
table('出どころ × 押す率の帯', r => `${r.src} ${pb(r)}`);
table('全体', () => '全体');
// 候補ごとの得（この判断だけ替えた得。‰）
const nC = rows.length && rows[0].pc ? rows[0].pc.length : 0;
for (let j = 0; j < nC; j++) {
  const name = process.env.CANDS ? JSON.stringify(CANDS[j]) : `候補 ${j}`;
  console.log(`
【候補 ${name} にこの判断だけ替えた得（‰、判断 1 回あたり）】 件数 / 押す率 今 → 候補 / 得 ± 誤差`);
  const g = new Map();
  for (const r of rows) for (const k of ['全体', `${r.n}人`, tb(r), sb(r)]) { if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  for (const [k, a] of g) {
    const m = a.length, gain = a.reduce((s, r) => s + (r.pc[j] - r.p) * r.D, 0) / m, se = seOf(a.map(r => (r.pc[j] - r.p) * r.D));
    console.log(`${k.padEnd(12)} ${String(m).padStart(5)}  ${(a.reduce((s, r) => s + r.p, 0) / m * 100).toFixed(0).padStart(3)}% → ${(a.reduce((s, r) => s + r.pc[j], 0) / m * 100).toFixed(0).padStart(3)}%  ${pm(gain).padStart(7)} ± ${pm(se)}`);
  }
}
