// 「打ち方のモード（基準どおり / ずらしている）」が、外から見える行動だけで何ハンドで見分けられるかを測る。
// 札は見ない。見るのは「どの場面で（回り・賭けられているか）、何をしたか（降りる / チェック / コール / 賭けた額のポット比）」だけ。
// 2 つのモードの行動の分布の離れ方（1 ハンドあたりの KL 情報量）を出し、そこから必要なハンド数の目安を出す。
//   必要ハンド数 ≒ 5.4 / KL（見逃しと誤検出がそれぞれ約 5% になる数。尤度比で数える最良の観察者を仮定した下限の目安）
// 額を見ない観察者（行動の種類だけ数える）との差が「賭け額から漏れている分」。
// 使い方: node tools/tell.js [ハンド数 既定 40000] [種 既定 1]
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';

// 環境変数 ADJ='{"sizeBal":1}' で、バランスと適応型の両方に測定用のスイッチを足して測る
if (process.env.ADJ) for (const k of ['gto', 'adaptive']) STYLES[k] = { ...STYLES[k], adj: { ...STYLES[k].adj, ...JSON.parse(process.env.ADJ) } };
const N = Number(process.argv[2] || 40000), seed = Number(process.argv[3] || 1);

const sizeOf = h => { if (h.allIn) return 'allin'; const f = h.add / Math.max(1, h.potBefore); return f < 0.45 ? 'S' : f < 0.85 ? 'M' : f < 1.5 ? 'L' : 'XL'; };
// 1 つの行動を（場面, したこと, 額の区分）にする
function rec(h) {
  const spot = `${h.street}${h.toCall > 0 ? 'f' : 'o'}`;
  return [spot, h.type, h.type === 'raise' ? sizeOf(h) : ''];
}

// seat の行動を数える。split(g) がモードの名前を返す（ハンド番号で分ける場合）
function play(mk0, mk1, seat, split = () => 'all') {
  const deal = makeRng(seed), bots = [mk0(), mk1()], out = {};
  let lam = 0;
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: [2000, 2000], button: g % 2, sb: 10, bb: 20, rng: deal });
    bots.forEach(b => b.beginHand(h));
    if (bots[seat].ex) lam += bots[seat].ex.entry(1 - seat).lambda;
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    bots.forEach(b => b.endHand(h));
    const m = split(g), o = out[m] || (out[m] = { hands: 0, c: {} });
    o.hands++;
    for (const x of h.history) if (x.seat === seat && x.type !== 'post') {
      const [spot, type, size] = rec(x);
      const s = o.c[spot] || (o.c[spot] = {});
      const k = type + (size ? ':' + size : '');
      s[k] = (s[k] || 0) + 1;
    }
  }
  for (const o of Object.values(out)) o.lambda = lam / N;
  return out;
}

// 1 ハンドあたりの KL（p から見て q との離れ方。両向きの平均を返す）。merge = 額の区分をつぶす
function klPerHand(P, Q, merge) {
  const key = k => merge ? k.split(':')[0] : k;
  const one = (A, B) => {
    let kl = 0;
    for (const spot of Object.keys(A.c)) {
      const a = {}, b = {};
      for (const [k, v] of Object.entries(A.c[spot])) a[key(k)] = (a[key(k)] || 0) + v;
      for (const [k, v] of Object.entries(B.c[spot] || {})) b[key(k)] = (b[key(k)] || 0) + v;
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
      const na = keys.reduce((s, k) => s + (a[k] || 0), 0), nb = keys.reduce((s, k) => s + (b[k] || 0), 0);
      let d = 0;
      for (const k of keys) { const p = ((a[k] || 0) + 0.5) / (na + 0.5 * keys.length), q = ((b[k] || 0) + 0.5) / (nb + 0.5 * keys.length); d += p * Math.log(p / q); }
      kl += na / A.hands * d;
    }
    return kl;
  };
  return (one(P, Q) + one(Q, P)) / 2;
}

const pc = x => (x * 100).toFixed(1) + '%';
function rates(o) {
  const g = (spot, pred) => { const s = o.c[spot] || {}; let a = 0, n = 0; for (const [k, v] of Object.entries(s)) { n += v; if (pred(k)) a += v; } return n ? a / n : 0; };
  const mix = spots => { const t = {}; let n = 0; for (const sp of spots) for (const [k, v] of Object.entries(o.c[sp] || {})) if (k.startsWith('raise')) { t[k.slice(6)] = (t[k.slice(6)] || 0) + v; n += v; } return ['S', 'M', 'L', 'XL', 'allin'].map(k => `${k} ${pc((t[k] || 0) / Math.max(1, n))}`).join(' / '); };
  return `    プリフロップで降りる（賭けられて） ${pc(g('0f', k => k === 'fold'))}、レイズ ${pc(g('0f', k => k.startsWith('raise')))}\n` +
    `    チェックで回ってきて賭ける: フロップ ${pc(g('1o', k => k.startsWith('raise')))} ターン ${pc(g('2o', k => k.startsWith('raise')))} リバー ${pc(g('3o', k => k.startsWith('raise')))}\n` +
    `    賭けられて降りる: フロップ ${pc(g('1f', k => k === 'fold'))} ターン ${pc(g('2f', k => k === 'fold'))} リバー ${pc(g('3f', k => k === 'fold'))}\n` +
    `    賭けたときの額の内訳（フロップ以降、自分から）: ${mix(['1o', '2o', '3o'])}`;
}

function report(title, A, B, nameA, nameB) {
  const full = klPerHand(A, B, false), type = klPerHand(A, B, true);
  console.log(`\n■ ${title}`);
  console.log(`  ${nameA}${A.lambda ? `（λ 平均 ${A.lambda.toFixed(2)}）` : ''}\n${rates(A)}`);
  console.log(`  ${nameB}${B.lambda ? `（λ 平均 ${B.lambda.toFixed(2)}）` : ''}\n${rates(B)}`);
  console.log(`  1 ハンドあたりの KL: 額まで見る ${full.toFixed(5)} / 行動の種類だけ ${type.toFixed(5)}（額から漏れる分 ${(full - type).toFixed(5)}）`);
  console.log(`  見分けるのに要るハンド数の目安（誤り 5%）: 額まで見る ${Math.round(5.4 / full)} / 種類だけ ${Math.round(5.4 / type)}`);
}

console.log(`${N} ハンドずつ、1 対 1、毎ハンド 100bb。札は見ず、行動だけを数える`);
// 測り方そのものの底（同じ打ち方どうしを、乱数だけ変えて比べる。0 にならない分は数えた回数の少なさによる見かけ）
{
  const a = play(() => new Bot(0, 'gto', makeRng(seed + 1)), () => new Bot(1, 'gto', makeRng(seed + 2)), 0).all;
  const b = play(() => new Bot(0, 'gto', makeRng(seed + 11)), () => new Bot(1, 'gto', makeRng(seed + 2)), 0).all;
  report('底の確認: バランス 対 バランス（同じ打ち方、乱数だけ違う）', a, b, 'バランス', 'バランス（別の乱数）');
}
for (const v of ['station', 'tight', 'aggro']) {
  const a = play(() => new Bot(0, 'gto', makeRng(seed + 1)), () => new Bot(1, v, makeRng(seed + 2)), 0).all;
  const b = play(() => new Bot(0, 'adaptive', makeRng(seed + 1)), () => new Bot(1, v, makeRng(seed + 2)), 0).all;
  report(`適応型が ${STYLES[v].label} を相手にずらしているとき（基準どおりのときと比べる）`, a, b, 'バランス（ずらさない）', '適応型');
}
{
  // 偽チルト: 荒い時期（40 ハンド）と固い時期（40 ハンド）
  const o = play(() => new Bot(0, 'gto', makeRng(seed + 1)), () => new Bot(1, 'faker', makeRng(seed + 2)), 1, g => ((g + 1) % 80) < 40 ? 'wild' : 'solid');
  report('偽チルトの 2 つの時期（性格のずらしが大きい例）', o.wild, o.solid, '荒い時期', '固い時期');
}
{
  const a = play(() => new Bot(0, 'gto', makeRng(seed + 1)), () => new Bot(1, 'gto', makeRng(seed + 2)), 1).all;
  const b = play(() => new Bot(0, 'gto', makeRng(seed + 1)), () => new Bot(1, 'aggro', makeRng(seed + 2)), 1).all;
  report('性格の違い: バランス と アグレッシブ', a, b, 'バランス', 'アグレッシブ');
}
