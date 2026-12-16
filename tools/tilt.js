// チルトの読みを測る道具（2026-12-07、チルトの 1 回目）。席 0 の打ち手（ヒーロー）を何通りか替えて、同じ配りで相手の卓と打たせる。
// 毎ハンド全員のスタックを DEPTH（bb、既定 100）に戻すリングの形。3 人以上なら順位の重み（ICM）は切る。
// 出すもの: ヒーローごとの bb/100 と、1 つ目のヒーローとの差（同じ札の対応のある比較）、相手の様子（チルト中かどうか）ごとの差、
//          チルトの読みを持つヒーローなら検出の当たり外れ（相手のハンドごとに、正解の様子 × 見込み q・上乗せ τ > 0 の割合、AUC）。
// 使い方: node tools/tilt.js <ハンド数> <種> <相手の性格をカンマ区切り（人数 = これ + 1）> '<ヒーローの JSON の配列>'
//   ヒーロー 1 つ = { "style": "adaptive"（既定）| "gto" | …, "ex": { Exploiter の設定。例 {"tilt":1} / {"tilt":{"max":0.5}} },
//                     "oracle": { 相手がチルト中（正解）のハンドだけ足すずらし。例 {"bluff":-0.8} }, "label": "表示名" }
//   相手に "adaptiveT" と書くと、チルトの読みを入れた適応型（環境変数 FIELDTILT='{"max":0.8}' で設定。既定 1）。
// 例: node tools/tilt.js 40000 1 tiltLag '[{},{"ex":{"tilt":1}},{"oracle":{"bluff":-0.8,"value":-0.06}}]'
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';

const STACK = Math.round(Number(process.env.DEPTH || 100) * 20);
const N = Number(process.argv[2] || 20000), seed = Number(process.argv[3] || 1);
const field = (process.argv[4] || 'tiltLag').split(',');
const heroes = JSON.parse(process.argv[5] || '[{},{"ex":{"tilt":1}}]');
const n = field.length + 1;
const FT = JSON.parse(process.env.FIELDTILT || '1');

function makeVillain(s, i) {
  if (s === 'adaptiveT') return new Bot(i, 'adaptive', makeRng(seed + 2 + i), { exploiter: { tilt: FT } });
  return new Bot(i, s, makeRng(seed + 2 + i));
}

function run(spec) {
  const deal = makeRng(seed), hero = new Bot(0, spec.style || 'adaptive', makeRng(seed + 1), spec.ex ? { exploiter: spec.ex } : {});
  const vs = field.map((s, i) => makeVillain(s, i + 1)), bots = [hero, ...vs];
  let tiltNow = false;
  if (spec.oracle) { const b0 = hero.base.bind(hero); hero.base = () => (tiltNow ? { ...b0(), ...spec.oracle } : b0()); }
  const nets = new Float64Array(N), phase = new Array(N);
  const det = [];   // [正解の様子, q, τ] を相手のハンドごとに
  let lam = 0;
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: Array(n).fill(STACK), button: g % n, sb: 10, bb: 20, rng: deal });
    if (n > 2) h.payouts = [1];
    // 乱数はハンドごと・席ごとに引き直す（ヒーローを替えても、打ち方が分かれるのはそのハンドの中と相手の状態だけにする。
    // 続けて引くと 1 か所違うだけで以後の乱数が全部ずれ、対応のある比較の誤差が大きかった。2026-12-07）。RESEED=0 で前の作り
    if (process.env.RESEED !== '0') for (const b of bots) {
      const mix = k => (Math.imul(g + 1, 0x9E3779B1) ^ Math.imul(b.seat + k, 0x85EBCA77) ^ Math.imul(seed, 0xC2B2AE3D)) >>> 0;
      const r = makeRng(mix(1)); b.rng = r; if (b.ex) b.ex.rng = r;
      if (b.tz) b.tz.rng = makeRng(mix(17));
    }
    for (const b of bots) b.beginHand(h);
    // 様子: いずれかの相手がチルト中なら 'tilt'（偽装の見せる時期は 'show'、刈る時期は 'trap'）
    const ph = vs.map(v => v.tiltPhase || null);
    phase[g] = ph.includes('tilt') ? 'tilt' : ph.includes('show') ? 'show' : ph.includes('trap') ? 'trap' : 'none';
    tiltNow = vs.some(v => v.tilting);
    if (hero.ex) {
      for (const v of vs) { const e = hero.ex.entry(v.seat); lam += e.lambda / vs.length; if (hero.ex.tilt && e.model.n >= 20) det.push([v.tiltPhase || 'none', e.q, e.tau, v.style]); }
    }
    while (!h.done) applyAction(h, bots[h.toAct].act(h));
    for (const b of bots) b.endHand(h);
    nets[g] = h.result.net[0] / 20;
  }
  const tz = vs.filter(v => v.tz).map(v => ({ seat: v.seat, style: v.style, tilts: v.tz.tilts, shows: v.tz.shows }));
  const tstops = hero.ex && hero.ex.tilt ? vs.reduce((s, v) => s + hero.ex.entry(v.seat).tstops, 0) : 0;
  const stops = hero.ex ? vs.reduce((s, v) => s + hero.ex.entry(v.seat).stops, 0) : 0;
  return { nets, phase, det, lam: lam / N, tz, tstops, stops };
}

const stat = xs => { let s = 0, q = 0; for (const x of xs) { s += x; q += x * x; } const m = s / Math.max(1, xs.length); return [m * 100, Math.sqrt(Math.max(0, q / Math.max(1, xs.length) - m * m) / Math.max(1, xs.length)) * 100]; };
const f1 = ([m, e]) => `${m >= 0 ? '+' : ''}${m.toFixed(1)} ± ${e.toFixed(1)}`;
const PH = ['none', 'tilt', 'show', 'trap'];

// q の AUC（チルト中 対 そうでない。同順は 1/2）
function auc(pos, neg) {
  if (!pos.length || !neg.length) return NaN;
  const all = [...pos.map(x => [x, 1]), ...neg.map(x => [x, 0])].sort((a, b) => a[0] - b[0]);
  let r = 0, i = 0, sumPos = 0;
  while (i < all.length) { let j = i; while (j < all.length && all[j][0] === all[i][0]) j++; const avg = (i + j + 1) / 2; for (let k = i; k < j; k++) if (all[k][1]) sumPos += avg; i = j; }
  r = (sumPos - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
  return r;
}

console.log(`${n} 人  相手 ${field.join(',')}  ${N} ハンド  ${STACK / 20}bb  種 ${seed}`);
let base = null;
for (const spec of heroes) {
  const r = run(spec), [m, e] = stat(r.nets);
  const name = spec.label || JSON.stringify(spec);
  let line = `${name.padEnd(40)} ${f1([m, e])} bb/100`;
  if (r.lam) line += `  λ ${r.lam.toFixed(2)} 損切り ${r.stops}`;
  if (r.tstops) line += `  チルトの損切り ${r.tstops}`;
  console.log(line);
  if (!base) {
    base = r;
    const cnt = Object.fromEntries(PH.map(p => [p, r.phase.filter(x => x === p).length]));
    console.log(`  相手の様子（1 つ目のヒーローの回）: ` + PH.filter(p => cnt[p]).map(p => `${p} ${(cnt[p] / N * 100).toFixed(1)}%`).join('  ') + (r.tz.length ? '   ' + r.tz.map(t => `席${t.seat} ${t.style} チルト ${t.tilts} 回${t.shows ? `・見せ ${t.shows} 回` : ''}`).join('  ') : ''));
  } else {
    const d = r.nets.map((x, i) => x - base.nets[i]);
    // 差を、1 つ目のヒーローの回の相手の様子で分ける（同じ配りでも途中から様子は分かれるので目安）
    const by = PH.map(p => d.filter((_, i) => base.phase[i] === p));
    console.log(`  差 ${f1(stat(d))}   様子ごと: ` + PH.map((p, i) => by[i].length ? `${p} ${f1(stat(by[i]))}（${by[i].length}）` : '').filter(Boolean).join('  '));
  }
  if (r.det.length) {
    const g = {}; for (const [p, q, t] of r.det) { (g[p] = g[p] || { n: 0, q: 0, on: 0, qs: [] }); g[p].n++; g[p].q += q; if (t > 0) g[p].on++; g[p].qs.push(q); }
    console.log('  検出: ' + PH.filter(p => g[p]).map(p => `${p} 平均 q ${(g[p].q / g[p].n).toFixed(3)}・τ>0 ${(g[p].on / g[p].n * 100).toFixed(1)}%（${g[p].n}）`).join('  '));
    const pos = (g.tilt || { qs: [] }).qs, neg = (g.none || { qs: [] }).qs;
    if (pos.length && neg.length) console.log(`  AUC（チルト中 対 ふつう）${auc(pos, neg).toFixed(3)}` + (g.show ? `   AUC（見せ 対 ふつう）${auc(g.show.qs, neg).toFixed(3)}` : ''));
  }
}
