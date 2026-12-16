// 勝率の見積もりが当たっているかを測る。1 対 1 で打たせ、フロップ以降の自分の判断ごとに
// 「基準戦略が見積もった勝率（相手の推定レンジに対して）」と「相手の実際の手に対する本当の勝率」を比べる。
// 使い方: node tools/calib-eq.js <相手の性格> [ハンド数 既定 20000] [種] [人数 既定 2]
// 人数を 3 以上にすると、自分（席 0、gto）以外の全員がその性格の卓で測る（2026-12-06、4 回目）。本当の勝率は、まだ降りていない相手全員の実際の手に対する値
// （同点は人数で割る）。順位の重み（ICM）は切る（probe6.js と同じ）。行には残っている相手の人数（相手 n 人）が付く。
// 環境変数 POTSPLIT=1 で、行をポットの種類（1R / 3B / 4B+ など）と役割（攻 / 受）でも分ける（2026-12-06、10 回目。3 ベットのポットだけの読みのずれを見る）
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction, legalActions } from '../src/core/game.js';
import { evaluate } from '../src/core/evaluator.js';
import { Bot, STYLES } from '../src/ai/bot.js';
import { decide } from '../src/ai/baseline.js';
import { potOf } from '../src/core/game.js';
import { comboWeights, rangeRank, TUNE, TUNE_HU, TUNE_MW } from '../src/ai/ranges.js';
// 環境変数 DEPTH = 毎ハンド戻すスタックの深さ（bb、既定 100）。浅い 1 対 1 を測るとき（2026-12-06、4 回目）。例 DEPTH=20
const STACK = Math.round(Number(process.env.DEPTH || 100) * 20);
// 1 対 1 の読みは TUNE_HU が上書きするので、両方に入れる（2026-12-06）
if (process.env.TUNE) { Object.assign(TUNE, JSON.parse(process.env.TUNE)); Object.assign(TUNE_HU, JSON.parse(process.env.TUNE)); Object.assign(TUNE_MW, JSON.parse(process.env.TUNE)); }   // 例: TUNE='{"chk":[0.8,2]}'

// 環境変数 ALLADJ='{"slowValue":[0.45,0.68,0.43]}' で、自分（バランス）と相手の全員に同じずらしを足す（打ち方を変えた候補の読みを、コードを書き換えずに見る。2026-12-06、5 回目）
const ALLADJ = JSON.parse(process.env.ALLADJ || '{}');
const vStyle = process.argv[2] || 'aggro', N = Number(process.argv[3] || 20000), seed = Number(process.argv[4] || 1), NP = Number(process.argv[5] || 2);
for (const k of new Set(['gto', vStyle])) STYLES[k] = { ...STYLES[k], adj: { ...(STYLES[k].adj || {}), ...ALLADJ } };
const deal = makeRng(seed), hero = new Bot(0, 'gto', makeRng(seed + 1)), aux = makeRng(seed + 3);
const bots = [hero, ...Array.from({ length: NP - 1 }, (_, i) => new Bot(i + 1, vStyle, makeRng(seed + 2 + 10 * i)))];

// b = 相手の手の配列（1 対 1 なら 1 つ）。同点は人数で割る
function trueEq(a, bs, board) {
  const dead = new Set([...a, ...bs.flat(), ...board]), rest = []; for (let c = 0; c < 52; c++) if (!dead.has(c)) rest.push(c);
  let w = 0, n = 0;
  const score = extra => {
    const x = evaluate([...a, ...board, ...extra]); let best = -Infinity, ties = 0;
    for (const b of bs) { const y = evaluate([...b, ...board, ...extra]); if (y > best) { best = y; ties = 1; } else if (y === best) ties++; }
    w += x > best ? 1 : x === best ? 1 / (ties + 1) : 0; n++;
  };
  if (board.length === 5) score([]);
  else if (board.length === 4) for (const c of rest) score([c]);
  else for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) score([rest[i], rest[j]]);
  return w / n;
}
const R = new Map();
const B = new Map(), ST = ['', 'フロップ', 'ターン', 'リバー'], bins = [0.2, 0.35, 0.5, 0.65, 0.8, 1.01];
const add = (k, est, tru, fold) => { const c = B.get(k) || { n: 0, e: 0, t: 0, f: 0 }; c.n++; c.e += est; c.t += tru; c.f += fold ? 1 : 0; B.set(k, c); };
for (let g = 0; g < N; g++) {
  const h = createHand({ stacks: Array(NP).fill(STACK), button: g % NP, sb: 10, bb: 20, rng: deal });
  if (NP > 2) h.payouts = [1];
  for (const b of bots) b.beginHand(h);
  while (!h.done) {
    if (h.toAct === 0 && h.street > 0) {
      const la = legalActions(h), r = decide(h, 0, { rng: aux, adj: STYLES.gto.adj });
      const a = hero.act(h);
      if (r.info.eq != null) {
        const opps = h.players.filter(p => p.seat !== 0 && !p.folded);
        const tru = trueEq(h.players[0].hole, opps.map(p => p.hole), h.board), est = r.info.eq, facing = la.toCall > 0;
        const bi = bins.findIndex(x => est < x);
        // 環境変数 POTSPLIT=1: 行の頭にポットの種類（プリフロップのレイズの回数: リンプ / 1R / 3B / 4B+）と役割（自分が最後のレイズ = 攻 / 受）を付けて分ける（2026-12-06、10 回目）
        const prs = h.history.filter(x => x.street === 0 && x.type === 'raise');
        const ptag = process.env.POTSPLIT ? `${['リンプ', '1R', '3B'][prs.length] || '4B+'}${prs.length && prs[prs.length - 1].seat === 0 ? '攻' : '受'} ` : '';
        const pre = ptag + (NP > 2 ? `相手${opps.length}人 ` : '');
        add(`${pre}${ST[h.street]} ${facing ? '賭けられた' : '自分から　'} 全部`, est, tru, a.type === 'fold');
        if (facing && h.street === 3 && NP === 2) {      // リバーで賭けられた場面: 受けた場合の本当の期待値（bb）を、自分のレンジ内の順位ごとに足す
          const pot = potOf(h), ev = (tru * pot - (1 - tru) * la.toCall) / 20;   // pot は相手のベット込み。勝てば pot を得て、負ければコール額を失う
          const q = rangeRank(comboWeights(h, 0, null, 1, undefined, { ...TUNE, ...TUNE_HU }), h.board, h.players[0].hole), need = la.toCall / pot;
          const k = `Q レンジ内の順位 ${(Math.floor(q * 5) / 5).toFixed(1)}〜 ${a.type === 'fold' ? '降りた' : '受けた'}`;
          const c = R.get(k) || { n: 0, ev: 0, t: 0, fs: 0 }; c.n++; c.ev += ev; c.t += tru; c.fs += need; R.set(k, c);
        }
        if (facing) add(`${pre}${ST[h.street]} 賭けられた 見積もり ${bi ? bins[bi - 1].toFixed(2) : '0.00'}〜`, est, tru, a.type === 'fold');
        // 相手がこの回りでチェックした直後（TUNE.chk が効く場面）だけを分けて出す（2026-12-06）
        const last = h.history[h.history.length - 1];
        if (!facing && last && last.seat !== 0 && last.street === h.street && last.type === 'check') add(`${pre}${ST[h.street]} 相手のチェックの後`, est, tru, false);
      }
      applyAction(h, a);
    } else applyAction(h, bots[h.toAct].act(h));
  }
}
console.log(`相手 ${vStyle}  ${N} ハンド  ${STACK / 20}bb  ${NP} 人`);
console.log('局面'.padEnd(30, '　') + '   回数   見積もり   本当   差(見積−本当)   降りた率');
for (const [k, c] of [...B].sort((a, b) => a[0].localeCompare(b[0], 'ja')))
  console.log(k.padEnd(30, '　') + `${String(c.n).padStart(7)}   ${(c.e / c.n).toFixed(3)}   ${(c.t / c.n).toFixed(3)}   ${((c.e - c.t) / c.n >= 0 ? '+' : '') + ((c.e - c.t) / c.n).toFixed(3)}        ${(c.f / c.n * 100).toFixed(0)}%`);
console.log('');
console.log('リバーで賭けられた場面。「受けた場合の期待値」は相手の実際の手に対する値（降りれば 0）');
console.log('分類'.padEnd(30, '　') + '   回数   本当の勝率   ベット÷(ポット+ベット)   受けた場合 bb/回   bb/100 換算');
for (const [k, c] of [...R].sort((a, b) => a[0].localeCompare(b[0], 'ja')))
  console.log(k.padEnd(30, '　') + `${String(c.n).padStart(7)}   ${(c.t / c.n).toFixed(3)}        ${(c.fs / c.n).toFixed(3)}              ${(c.ev / c.n).toFixed(2).padStart(7)}        ${(c.ev / N * 100).toFixed(2).padStart(6)}`);
