// 基準戦略の「どの判断が損か」を直接測る。自分（席 0）の判断の場面ごとに、取れる手を全部試す:
// その手を打った後は全員いつもどおりに最後まで打たせ（山札は同じ）、自分の損益を記録する。
// 局面の種類ごとに平均すると、「いまの打ち方の平均」と「その種類でいつも同じ手を打った場合の平均」が比べられる。
// 平均どうしの比較なので、結果を見てから選ぶ後知恵にはならない（ただし種類の分け方より細かい使い分けは見えない）。
// 使い方: node tools/regret.js <相手の性格> [ハンド数 既定 20000] [種] ['<自分のずらし JSON>']
// 環境変数 NP = 卓の人数（既定 2。3〜6 で多人数の鏡合わせ。2026-12-06、8 回目）。自分以外は全員 <相手の性格>。順位の重み（ICM）は切る（probe6.js と同じリングの形）。
//   多人数の表は、街・賭けられたか・勝率の帯（プリフロップは手の順位）に、位置（プリフロップは席の名前、フロップ以降は「後」= 最後に打つ / 「前」）と
//   残っている相手の人数を足した分け方で出し、続けて「街 × 相手の人数」「街 × 賭けられたか」などにまとめた表も出す（どれも取れる分は同じ数え方）。
//   NP=2 は前と同じ乱数の使い方・同じ表（8 回目の前と同じ数字が出ることを確かめた）。
// 環境変数 STACKS = 深さの代わりに、ファイル（JSON。{ 人数: [[ボタンから数えたスタック bb, …], …] }）からハンドごとにスタックの並びを引く（多人数のみ）。
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction, legalActions, potOf, seatsAfter } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';
import { decide } from '../src/ai/baseline.js';
import { PCT } from '../src/ai/tables.js';
import { classIndex } from '../src/core/handclass.js';
import { readFileSync } from 'fs';
// 環境変数 DEPTH = 毎ハンド戻すスタックの深さ（bb、既定 100）。浅い 1 対 1 を測るとき（2026-12-06、4 回目）。例 DEPTH=20
const STACK = Math.round(Number(process.env.DEPTH || 100) * 20);
const NP = Number(process.env.NP || 2);
const VEC = process.env.STACKS ? JSON.parse(readFileSync(process.env.STACKS, 'utf8'))[NP] : null;

const vStyle = process.argv[2] || 'aggro', N = Number(process.argv[3] || 20000), seed = Number(process.argv[4] || 1);
STYLES._h = { label: 'h', adj: { widen: {}, ...JSON.parse(process.argv[5] || '{}') } };
const deal = makeRng(seed), hero = new Bot(0, '_h', makeRng(seed + 1));
// 相手の席 1 は 1 対 1 と同じ乱数（NP=2 で前と同じ数字になるように）。席 2 以降は別の列
const vill = [null, ...Array.from({ length: NP - 1 }, (_, i) => new Bot(i + 1, vStyle, makeRng(i === 0 ? seed + 2 : seed + 100 + i)))];
const rh = new Bot(0, '_h', makeRng(seed + 5)), aux = makeRng(seed + 7);
const roll = [rh, ...Array.from({ length: NP - 1 }, (_, i) => new Bot(i + 1, vStyle, makeRng(i === 0 ? seed + 6 : seed + 200 + i)))];
const pick = VEC ? makeRng(seed + 9) : null;
const ST = ['プリ', 'フロップ', 'ターン', 'リバー'], T = new Map(), T2 = new Map();
const r10 = x => Math.round(x / 10) * 10;
const POS6 = { 6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'], 5: ['BTN', 'SB', 'BB', 'UTG', 'CO'], 4: ['BTN', 'SB', 'BB', 'CO'], 3: ['BTN', 'SB', 'BB'] };

function rollout(h, a) {
  const c = structuredClone(h);
  try { applyAction(c, a); } catch { return null; }
  while (!c.done) applyAction(c, roll[c.toAct].act(c));
  return c.result.net[0] / 20;
}
for (let g = 0; g < N; g++) {
  let stacks = Array(NP).fill(STACK), button = g % NP;
  if (VEC) {   // ボタンから数えた並びを、席 0 がランダムな位置に来るように置く
    const v = VEC[Math.floor(pick() * VEC.length)];
    stacks = Array(NP); for (let i = 0; i < NP; i++) stacks[(button + i) % NP] = Math.max(1, Math.round(v[i] * 20));
  }
  const h = createHand({ stacks, button, sb: 10, bb: 20, rng: deal });
  if (NP > 2) h.payouts = [1];
  hero.beginHand(h); for (let s = 1; s < NP; s++) vill[s].beginHand(h);
  while (!h.done) {
    if (h.toAct !== 0) { applyAction(h, vill[h.toAct].act(h)); continue; }
    const la = legalActions(h), pot = potOf(h), me = h.players[0], facing = la.toCall > 0;
    const r = decide(h, 0, { adj: STYLES._h.adj, rng: aux });
    // 試す手
    const cand = facing ? [['降りる', { type: 'fold' }], ['受ける', { type: 'call' }]] : [['チェック', { type: 'check' }]];
    if (la.canRaise) {
      const clampTo = to => Math.max(la.minTo, Math.min(la.maxTo, to));
      if (facing) cand.push(['上げる', { type: 'raise', to: clampTo(h.currentBet + r10(0.75 * (pot + la.toCall))) }]);
      else { cand.push(['小さく賭ける', { type: 'raise', to: clampTo(me.bet + r10(0.33 * pot)) }]); cand.push(['大きく賭ける', { type: 'raise', to: clampTo(me.bet + r10(0.75 * pot)) }]); }
    }
    const val = {}; for (const [name, a] of cand) val[name] = rollout(h, a);
    // いまの打ち方の平均（頻度で重みづけ）
    let pol = 0, pw = 0; const freq = {};
    for (const x of r.actions) {
      const name = x.type === 'fold' ? '降りる' : x.type === 'call' ? '受ける' : x.type === 'check' ? 'チェック' : facing ? '上げる' : (x.to - me.bet <= 0.5 * pot ? '小さく賭ける' : '大きく賭ける');
      if (val[name] == null) continue;
      pol += x.prob * val[name]; pw += x.prob; freq[name] = (freq[name] || 0) + x.prob;
    }
    if (pw > 0) {
      pol /= pw;
      let bin;
      if (h.street === 0) {
        const p = PCT[classIndex(me.hole[0], me.hole[1])], band = p < 0.15 ? '0-15' : p < 0.35 ? '15-35' : p < 0.6 ? '35-60' : p < 0.85 ? '60-85' : '85-100';
        if (NP === 2) bin = `手の順位 上位${band}% ${h.sbSeat === 0 ? 'SB' : 'BB'}`;
        else bin = `手の順位 上位${band}% ${POS6[NP][(0 - h.button + NP) % NP]}`;
      } else {
        const e = r.info.eq ?? 0.5;
        bin = `見積もり勝率 ${e < 0.2 ? '0.00-0.20' : e < 0.35 ? '0.20-0.35' : e < 0.5 ? '0.35-0.50' : e < 0.65 ? '0.50-0.65' : e < 0.8 ? '0.65-0.80' : '0.80-1.00'}`;
      }
      let k = `${ST[h.street]} ${facing ? '賭けられた' : '自分から　'} ${bin}`;
      const nO = h.players.filter(p => p.seat !== 0 && !p.folded).length;
      const tags = {};
      if (NP > 2) {
        tags.bin = bin; tags.st = ST[h.street]; tags.fc = facing ? '賭けられた' : '自分から'; tags.nO = `相手${nO}人`;
        if (h.street > 0) {
          const ord = seatsAfter(h, h.button).filter(s => !h.players[s].folded);
          tags.pos = ord[ord.length - 1] === 0 ? '後' : '前';
          k += ` ${tags.nO} ${tags.pos}`;
        } else { tags.pos = POS6[NP][(0 - h.button + NP) % NP]; k += ` ${tags.nO}`; }
      }
      const put = (M, key, tg) => {
        const c = M.get(key) || { n: 0, pol: 0, val: {}, cnt: {}, freq: {}, tags: tg };
        c.n++; c.pol += pol;
        for (const name in val) if (val[name] != null) { c.val[name] = (c.val[name] || 0) + val[name]; c.cnt[name] = (c.cnt[name] || 0) + 1; }
        for (const name in freq) c.freq[name] = (c.freq[name] || 0) + freq[name] / pw;
        M.set(key, c);
      };
      put(T, k, tags);
      // 多人数のフロップ以降は、ポットの種類（プリフロップのレイズの回数: リンプ / 1R / 3B / 4B+）・役割（自分がプリフロップの最後のレイズ = 攻 / 受）・
      // いまの SPR（実効の残り ÷ いまのポット）の帯でも分けて別に数える（2026-12-06、10 回目。上の表と合計は変えない）
      if (NP > 2 && h.street > 0) {
        const pr = h.history.filter(x => x.street === 0 && x.type === 'raise');
        const pt = ['リンプ', '1R', '3B'][pr.length] || '4B+', role = pr.length && pr[pr.length - 1].seat === 0 ? '攻' : '受';
        const oppMax = Math.max(0, ...h.players.filter(p => p.seat !== 0 && !p.folded).map(p => p.stack));
        const spr = Math.min(me.stack, oppMax) / pot, sb = spr < 1 ? 'SPR<1' : spr < 2.5 ? 'SPR1-2.5' : spr < 5 ? 'SPR2.5-5' : spr < 10 ? 'SPR5-10' : 'SPR10+';
        put(T2, `${k} ${pt} ${role} ${sb}`, { ...tags, pt, role, spr: sb });
      }
    }
    applyAction(h, hero.act(h));
  }
}
const depthNote = VEC ? `スタックは ${process.env.STACKS} から引く` : `${STACK / 20}bb`;
console.log(`自分（基準${process.argv[5] ? ' + ' + process.argv[5] : ''}）対 相手 ${vStyle}${NP > 2 ? ` × ${NP - 1}（${NP} 人卓、順位の重みなし）` : ''}  ${N} ハンド・${depthNote}。値は bb（その場面 1 回あたりの最終損益の平均）。「取れる分」= 一番よい手 − いまの打ち方、を 100 ハンドあたりに直したもの`);
function table(M, minN) {
  let totalGain = 0; const rows = [];
  for (const [k, c] of M) {
    const names = Object.keys(c.val), means = names.map(n => c.val[n] / c.cnt[n]), best = Math.max(...means), bi = means.indexOf(best);
    const gain = (best - c.pol / c.n) * c.n / N * 100; totalGain += Math.max(0, gain);
    rows.push([k, c.n, c.pol / c.n, names.map((n, i) => `${n} ${means[i].toFixed(2)}（${Math.round((c.freq[n] || 0) / c.n * 100)}%）`).join('  '), names[bi], gain]);
  }
  rows.sort((a, b) => b[5] - a[5]);
  for (const [k, n, pol, detail, bestName, gain] of rows) if (n >= minN) console.log(`${gain.toFixed(2).padStart(6)}  ${k.padEnd(34, '　')} n=${String(n).padStart(5)}  いま ${pol.toFixed(2).padStart(6)}  最良 ${bestName}  | ${detail}`);
  return totalGain;
}
const totalGain = table(T, 30);
console.log(`取れる分の合計（重なりあり。1 つ直すと他も変わるので、足し算どおりには取れない）: ${totalGain.toFixed(1)} bb/100`);
if (NP > 2) {
  // まとめた表: 細かい行を足し合わせ直す（行が粗いほど、行の中の使い分けは見えなくなるので、取れる分は小さめに出る）
  const merge = keyOf => {
    const M = new Map();
    for (const [, c] of T) {
      const k = keyOf(c.tags); const m = M.get(k) || { n: 0, pol: 0, val: {}, cnt: {}, freq: {} };
      m.n += c.n; m.pol += c.pol;
      for (const x in c.val) { m.val[x] = (m.val[x] || 0) + c.val[x]; m.cnt[x] = (m.cnt[x] || 0) + c.cnt[x]; }
      for (const x in c.freq) m.freq[x] = (m.freq[x] || 0) + c.freq[x];
      M.set(k, m);
    }
    return M;
  };
  // 「まとめ」は、まとめた行の中で一番よい手に揃えた場合の値。行の中の取れる分の合計（下の「細かい行の和」）とは別
  const sumBy = keyOf => { const S = new Map(); for (const [k, c] of T) { const names = Object.keys(c.val), means = names.map(n => c.val[n] / c.cnt[n]); const g = Math.max(0, (Math.max(...means) - c.pol / c.n) * c.n / N * 100); const kk = keyOf(c.tags); S.set(kk, (S.get(kk) || 0) + g); } return S; };
  // 1 対 1 と同じ分け方（街・賭けられたか・勝率の帯。プリフロップは手の順位と席）にまとめ直した合計。行が細かいほど運の正の部分が積もるので、1 対 1 と比べるときはこちら
  { const M = merge(t => `${t.st} ${t.fc} ${t.bin}`); let g = 0; for (const [, c] of M) { const names = Object.keys(c.val), means = names.map(n => c.val[n] / c.cnt[n]); g += Math.max(0, (Math.max(...means) - c.pol / c.n) * c.n / N * 100); }
    console.log(`1 対 1 と同じ分け方（相手の人数・前後を分けない）にまとめた取れる分の合計: ${g.toFixed(1)} bb/100`); }
  for (const [title, keyOf] of [['街 × 相手の人数', t => `${t.st} ${t.nO}`], ['街 × 賭けられたか', t => `${t.st} ${t.fc}`], ['街 × 位置', t => `${t.st} ${t.pos}`]]) {
    const S = sumBy(keyOf);
    console.log(`\n【${title}】細かい行の取れる分の和（bb/100）: ` + [...S].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' / '));
  }
  // ポットの種類で分けた表（フロップ以降だけ。2026-12-06、10 回目）。行は「上の細かい行 × ポットの種類 × 役割 × SPR の帯」で、さらに細かいので運の正の部分が上の表より積もる。
  // 向きを見るのは「まとめ」（ポットの種類・役割・街・賭けられたか・勝率の帯ごとにまとめ直した行の取れる分）で
  const gainOf = (c, NN = N) => { const names = Object.keys(c.val), means = names.map(n => c.val[n] / c.cnt[n]); return Math.max(0, (Math.max(...means) - c.pol / c.n) * c.n / NN * 100); };
  const sum2 = keyOf => { const S = new Map(); for (const [, c] of T2) { const kk = keyOf(c.tags); const s = S.get(kk) || { g: 0, n: 0 }; s.g += gainOf(c); s.n += c.n; S.set(kk, s); } return S; };
  const merge2 = keyOf => {
    const M = new Map();
    for (const [, c] of T2) {
      const k = keyOf(c.tags); const m = M.get(k) || { n: 0, pol: 0, val: {}, cnt: {}, freq: {} };
      m.n += c.n; m.pol += c.pol;
      for (const x in c.val) { m.val[x] = (m.val[x] || 0) + c.val[x]; m.cnt[x] = (m.cnt[x] || 0) + c.cnt[x]; }
      for (const x in c.freq) m.freq[x] = (m.freq[x] || 0) + c.freq[x];
      M.set(k, m);
    }
    return M;
  };
  for (const [title, keyOf] of [['ポットの種類', t => t.pt], ['ポットの種類 × 役割', t => `${t.pt} ${t.role}`], ['ポットの種類 × SPR', t => `${t.pt} ${t.spr}`],
    ['ポットの種類 × 位置', t => `${t.pt} ${t.pos}`], ['ポットの種類 × 相手の人数', t => `${t.pt} ${t.nO}`], ['ポットの種類 × 街', t => `${t.pt} ${t.st}`]]) {
    // 「まとめ」= その分け方の中で、さらに街・賭けられたか・勝率の帯にまとめ直した行の取れる分の和（行が粗いので運の積もりが小さい）
    const M = merge2(t => `${keyOf(t)}|${t.st} ${t.fc} ${t.bin}`), G = new Map();
    for (const [k, c] of M) { const kk = k.split('|')[0]; G.set(kk, (G.get(kk) || 0) + gainOf(c)); }
    const S = sum2(keyOf);
    console.log(`\n【${title}（フロップ以降）】細かい行の和 / まとめ（bb/100）・判断の数: ` + [...S].sort((a, b) => b[1].g - a[1].g).map(([k, v]) => `${k} ${v.g.toFixed(1)} / ${(G.get(k) || 0).toFixed(1)}（n=${v.n}）`).join(' / '));
  }
  // 3B・4B+ のポットの行（ポットの種類・役割・街・賭けられたか・勝率の帯でまとめた行）。取れる分の大きい順
  console.log('\n【3B・4B+ のポットの行（ポットの種類・役割・街・賭けられたか・勝率の帯でまとめた行。n ≥ 20）】');
  { const M = merge2(t => `${t.pt} ${t.role} ${t.st} ${t.fc === '賭けられた' ? '賭けられた' : '自分から　'} ${t.bin}`);
    const rows = [...M].filter(([k]) => k.startsWith('3B') || k.startsWith('4B')).map(([k, c]) => [k, c, gainOf(c)]).sort((a, b) => b[2] - a[2]);
    for (const [k, c, g] of rows) if (c.n >= 20) { const names = Object.keys(c.val), means = names.map(n => c.val[n] / c.cnt[n]), bi = means.indexOf(Math.max(...means));
      console.log(`${g.toFixed(2).padStart(6)}  ${k.padEnd(34, '　')} n=${String(c.n).padStart(5)}  いま ${(c.pol / c.n).toFixed(2).padStart(6)}  最良 ${names[bi]}  | ${names.map((n, i) => `${n} ${means[i].toFixed(2)}（${Math.round((c.freq[n] || 0) / c.n * 100)}%）`).join('  ')}`); } }
}
