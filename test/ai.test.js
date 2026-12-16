import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, makeRng } from '../src/core/cards.js';
import { createHand, applyAction, legalActions } from '../src/core/game.js';
import { classIndex } from '../src/core/handclass.js';
import { EQ, W, PCT, pushFreq, nashPush } from '../src/ai/tables.js';
import { solvePushFold } from '../src/solver/pushfold.js';
import { decide } from '../src/ai/baseline.js';
import { equityVsRanges } from '../src/ai/equity.js';
import { Bot } from '../src/ai/bot.js';
import { Exploiter } from '../src/ai/exploit.js';
import { solveRiver } from '../src/solver/river.js';
import { solveTurn } from '../src/solver/turn.js';
import { icm, icmCallNeed } from '../src/ai/icm.js';
import { solveFlop } from '../src/solver/flop.js';
import { evaluate } from '../src/core/evaluator.js';
import { comboIndex, COMBOS } from '../src/core/handclass.js';

const cls = s => classIndex(...parseCards(s));
const deckOf = s => { const first = parseCards(s); const rest = Array.from({ length: 52 }, (_, i) => i).filter(c => !first.includes(c)); return [...rest, ...first.reverse()]; };
const probOf = (r, type) => r.actions.filter(a => a.type === type).reduce((s, a) => s + a.prob, 0);

test('勝率表: AA は KK に約 82%、AKs 対 QQ は約 46%', () => {
  assert.ok(Math.abs(EQ[cls('As Ad') * 169 + cls('Ks Kd')] - 0.82) < 0.03);
  assert.ok(Math.abs(EQ[cls('As Ks') * 169 + cls('Qh Qd')] - 0.46) < 0.03);
  assert.ok(PCT[cls('As Ad')] < 0.01 && PCT[cls('7s 2d')] > 0.9);
});

test('プッシュ/フォールドの均衡: 10bb で SB は約 58% を押し、均衡からの遠さはほぼ 0', () => {
  const r = solvePushFold(EQ, W, 10, 1500);
  assert.ok(r.pushFreq > 0.52 && r.pushFreq < 0.64, `プッシュ ${r.pushFreq}`);
  assert.ok(r.callFreq > 0.32 && r.callFreq < 0.43, `コール ${r.callFreq}`);
  assert.ok(r.exploitability < 0.005, `遠さ ${r.exploitability}`);
  assert.ok(Math.abs(pushFreq(10) - r.pushFreq) < 0.02);
  assert.ok(nashPush(10)[cls('As Ad')] > 0.99 && nashPush(10)[cls('7s 2d')] < 0.01);
});

test('基準戦略: AA は最初にレイズし、72o は早い位置で降りる', () => {
  // 6 人、ボタン = 席 5。SB 0・BB 1、最初に動くのは席 2。配る順は 0,1,2,…
  const mk = hole => createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: deckOf(`2c 3c 4d 5d ${hole}`) });
  let r = decide(mk('As Ad'), 2);
  assert.ok(probOf(r, 'raise') > 0.95);
  r = decide(mk('7s 2d'), 2);
  assert.ok(probOf(r, 'fold') > 0.95);
  assert.ok(Math.abs(r.actions.reduce((s, a) => s + a.prob, 0) - 1) < 1e-9);
});

test('ヒントの理由: いちばん強い手でも「上位 0%」とは書かない（AA は「上位 1% 以内」、KK は「上位 1%」）', () => {
  const mk = hole => createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, deck: deckOf(`2c 3c 4d 5d ${hole}`) });
  const line = r => r.info.notes.find(n => n.includes('全ハンド中の上位'));
  assert.match(line(decide(mk('As Ad'), 2)), /上位 1% 以内$/);
  assert.match(line(decide(mk('Ks Kd'), 2)), /上位 1%$/);
  for (const h of ['As Ad', 'Ks Kd', 'Qs Qd', 'As Ks']) assert.ok(!line(decide(mk(h), 2)).includes('上位 0%'));
});

test('1 対 1 の 8bb ではヒントの出どころが「均衡」になる', () => {
  const h = createHand({ stacks: [160, 160], button: 0, sb: 10, bb: 20, deck: deckOf('2c 3c As Kd') });
  assert.equal(h.toAct, 0);
  const r = decide(h, 0);
  assert.equal(r.info.source, 'nash');
  assert.ok(probOf(r, 'raise') > 0.99);
});

test('勝率: ナッツは 100%、フロップのセットは 1 人相手に高い', () => {
  const all = new Float32Array(1326).fill(1), rng = makeRng(3);
  assert.equal(equityVsRanges(parseCards('As Ks'), parseCards('Qs Js Ts 2d 3c'), [all], 200, rng), 1);
  assert.ok(equityVsRanges(parseCards('9s 9d'), parseCards('9c 4h 2d'), [all], 800, rng) > 0.9);
});

test('CPU どうしで 300 ハンド打っても合法手しか出ない', () => {
  const rng = makeRng(11), styles = ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive'];
  const bots = styles.map((s, i) => new Bot(i, s, rng));
  for (let g = 0; g < 300; g++) {
    const stacks = styles.map(() => 100 + Math.floor(rng() * 4000));
    const h = createHand({ stacks, button: g % 6, sb: 20, bb: 40, rng });
    bots.forEach(b => b.beginHand(h));
    while (!h.done) {
      const la = legalActions(h), a = bots[h.toAct].act(h);
      if (a.type === 'raise') assert.ok(la.canRaise && a.to <= la.maxTo && (a.to >= la.minTo || a.to === la.maxTo));
      applyAction(h, a);
    }
    bots.forEach(b => b.endHand(h));
    assert.equal(h.players.reduce((s, p) => s + p.stack, 0), stacks.reduce((a, b) => a + b));
  }
});

test('搾取の歯止め: 観測が少ないうちは動かず、損切りで基準に戻る', () => {
  const rng = makeRng(5), ex = new Exploiter({ rng });
  // 席 1 がレイズに毎回降りる（降りすぎる）相手を 4 ハンドだけ見せる。搾取は「降りる率」のずれだけを見る
  const hand = () => {
    const h = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng });
    applyAction(h, { type: 'raise', to: 60 }); applyAction(h, { type: 'fold' });
    return h;
  };
  for (let i = 0; i < 4; i++) { ex.beginHand([1]); ex.endHand(hand(), 0, false); }
  ex.beginHand([1]);
  assert.ok(ex.entry(1).lambda < 0.2, `4 ハンドで λ = ${ex.entry(1).lambda}`);
  for (let i = 0; i < 60; i++) { ex.beginHand([1]); ex.endHand(hand(), 0, false); }
  assert.ok(ex.entry(1).lambda > 0.3, `64 ハンドで λ = ${ex.entry(1).lambda}`);
  assert.ok(ex.entry(1).lambda <= ex.lambdaMax);
  // ずらして打ったハンドで負けが続く → 損切り
  const e = ex.entry(1);
  e.pnl = -200; e.pnlSq = 100;      // 運のぶれ（2 × √100 = 20bb）と損切り幅 30bb を大きく超える負け
  const h = hand(); h.result.net[0] = -40; h.players[1].folded = false;
  ex.endHand(h, 0, true);
  assert.equal(e.lambda, 0); assert.equal(e.cooldown, 20); assert.ok(e.trust > 1.4);
  ex.beginHand([1]);
  assert.equal(e.lambda, 0);
});

test('リバーのソルバー: ナッツかブラフか、の形で既知の釣り合いになる', () => {
  // ボード Ks 8d 5c 3h 2s、ポット 100、残り 100 ずつ。相手がチェックした後の手番。
  // 自分 = KK（勝ち）か QJ（負け）、相手 = AK（ブラフキャッチャー）。賭け額はポット 1 種類だけにする
  const board = parseCards('Ks 8d 5c 3h 2s'), r0 = new Float32Array(1326), r1 = new Float32Array(1326);
  const rank = c => 'AKQJ'.indexOf('23456789TJQKA'[c >> 2]);
  COMBOS.forEach(([a, b], i) => {
    const k = [rank(a), rank(b)].sort().join('');
    if (k === '11' || k === '23') r0[i] = 1;
    if (k === '01') r1[i] = 1;
  });
  const r = solveRiver({ board, ranges: [r0, r1], pot: 100, stacks: [100, 100], checked: true, iters: 2000, betFracs: [1] });
  assert.deepEqual(r.actions.map(a => a.kind), ['check', 'bet']);
  assert.ok(r.exploitability < 0.3, `遠さ ${r.exploitability}`);
  const kk = r.strategyFor(comboIndex(...parseCards('Kd Kh'))), qj = r.strategyFor(comboIndex(...parseCards('Qd Jh')));
  assert.ok(kk[1] > 0.95, `KK のベット ${kk[1]}`);
  // ポットベットなら、ベットの中のブラフは 1/3。KK は 3 通り（相手の AK を減らす分は誤差に入れる）なので QJ 16 通りのうち 1 割前後
  assert.ok(qj[1] > 0.02 && qj[1] < 0.25, `QJ のブラフ ${qj[1]}`);
  assert.ok(r.rangeFreq[1] > 0.15 && r.rangeFreq[1] < 0.4);
});

test('リバーのソルバー: 全ハンドどうしでも収束し、基準戦略から呼べる', () => {
  const all = new Float32Array(1326).fill(1), t0 = Date.now();
  const r = solveRiver({ board: parseCards('Ah Td 7c 4s 2d'), ranges: [all, all], pot: 200, stacks: [600, 600], iters: 300 });
  assert.ok(r.exploitability < 2, `遠さ ${r.exploitability}（ポット 200）`);
  console.log(`  全ハンド対全ハンド 300 回: ${Date.now() - t0} ms、遠さ ${r.exploitability.toFixed(2)} チップ`);
  // 1 対 1 でリバーまでチェックで進め、解いたヒントが出ることを見る
  const h = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng: makeRng(9) });
  applyAction(h, { type: 'call' }); applyAction(h, { type: 'check' });
  while (h.street < 3) applyAction(h, { type: 'check' });
  const d = decide(h, h.toAct, { solve: true });
  assert.equal(d.info.source, 'solved');
  assert.ok(Math.abs(d.actions.reduce((s, a) => s + a.prob, 0) - 1) < 1e-9);
  // リバーのヒントには各アクションの値の行が出る（2026-12-16）。値は bb、最大のものに印
  const line = d.info.notes.find(n => n.startsWith('各アクションの値'));
  assert.ok(line && /（最大）/.test(line) && /bb/.test(line), line);
  assert.ok(Array.isArray(d.info.values) && d.info.values.length >= 2 && d.info.values.every(x => Number.isFinite(x.value)));
});

test('ターンのソルバー: 賭けが無ければ値は勝率どおり、賭けがあれば均衡に近づく', () => {
  const board = parseCards('2c 7d 9h Jc');
  // AA 対 KK、残りチップ 0: KK が勝つリバーは K 2 枚だけなので、AA の取り分はポットの 42/44
  let r0 = new Float32Array(1326), r1 = new Float32Array(1326);
  r0[comboIndex(...parseCards('As Ah'))] = 1; r1[comboIndex(...parseCards('Ks Kd'))] = 1;
  let r = solveTurn({ board, ranges: [r0, r1], pot: 100, stacks: [0, 0], iters: 2 });
  assert.ok(Math.abs(r.brValue[0] - 100 * 42 / 44) < 1e-6 && Math.abs(r.brValue[1] - 100 * 2 / 44) < 1e-6);
  // 重みをばらつかせた 100 通りどうし。反復を増やすと遠さが縮み、60 回でポットの 2% 未満
  const rng = makeRng(4);
  r0 = Float32Array.from({ length: 1326 }, () => rng()); r1 = Float32Array.from({ length: 1326 }, () => rng());
  const run = iters => solveTurn({ board, ranges: [r0, r1], pot: 200, stacks: [900, 900], iters, maxHands: 100 });
  const a = run(10), b = run(60);
  assert.ok(b.exploitability < a.exploitability && b.exploitability < 4, `10 回 ${a.exploitability} → 60 回 ${b.exploitability}`);
  assert.deepEqual(b.actions.map(x => x.kind), ['check', 'bet']);
  assert.ok(Math.abs(b.rangeFreq.reduce((x, y) => x + y) - 1) < 1e-6);
});

test('基準戦略から 1 対 1 のターンを解ける', () => {
  const h = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng: makeRng(9) });
  applyAction(h, { type: 'raise', to: 50 }); applyAction(h, { type: 'call' });
  while (h.street < 2) applyAction(h, { type: 'check' });
  const d = decide(h, h.toAct, { solve: true, solveTurn: true, budget: 600 });
  assert.equal(d.info.source, 'solved'); assert.equal(d.info.street, 2);
  assert.ok(Math.abs(d.actions.reduce((s, a) => s + a.prob, 0) - 1) < 1e-9);
  const la = legalActions(h);
  for (const a of d.actions) if (a.type === 'raise') assert.ok(a.to <= la.maxTo && (a.to >= la.minTo || a.to === la.maxTo));
  // ターンのヒントにも各アクションの値の行が出る（2026-12-16）
  const line = d.info.notes.find(n => n.startsWith('各アクションの値（相手がこの解どおりに打つとき、この判断の時点から）'));
  assert.ok(line && /（最大）/.test(line), line);
  assert.ok(d.info.values.length >= 2);
  assert.ok(d.info.values.every(x => Number.isFinite(x.value)));
});

test('ターンのソルバー: 手を間引いても偏らない（平らなレンジで全部降りる、にならない）', () => {
  // 重みがほぼ平らで、強い手ほどわずかに軽いレンジ。重みの大きい順に取ると弱い手だけが残る形
  const board = parseCards('Kd Ah 2d 3c'), all = new Float32Array(1326).fill(1);
  const mine = Float32Array.from({ length: 1326 }, (_, i) => 1 - 0.0002 * (COMBOS[i][0] >> 2) - 0.0002 * (COMBOS[i][1] >> 2));
  const r = solveTurn({ board, ranges: [mine, all], pot: 70, toCall: 30, stacks: [1980, 1950], oop: 1, iters: 60, maxHands: 120 });
  assert.equal(r.actions[0].kind, 'fold');
  assert.ok(r.hands[0] <= 121 && r.hands[1] <= 120);
  assert.ok(r.rangeFreq[0] < 0.7, `降りる割合 ${r.rangeFreq[0]}`);   // ポットの 4 割強のベットに 7 割も降りない
});

test('フロップのソルバー: 賭けが無ければ値は総当たりの勝率と一致し、基準戦略から呼べる', () => {
  const board = parseCards('2c 7d 9h'), A = parseCards('As Ah'), K = parseCards('Ks Kd');
  const r0 = new Float32Array(1326), r1 = new Float32Array(1326);
  r0[comboIndex(...A)] = 1; r1[comboIndex(...K)] = 1;
  const r = solveFlop({ board, ranges: [r0, r1], pot: 100, stacks: [0, 0], iters: 2 });
  let w = 0, n = 0;
  const used = new Set([...board, ...A, ...K]);
  for (let x = 0; x < 52; x++) for (let y = x + 1; y < 52; y++) {
    if (used.has(x) || used.has(y)) continue;
    const a = evaluate([...A, ...board, x, y]), k = evaluate([...K, ...board, x, y]);
    n++; w += a > k ? 1 : a === k ? 0.5 : 0;
  }
  assert.ok(Math.abs(r.brValue[0] - 100 * w / n) < 1e-3, `${r.brValue[0]} と ${100 * w / n}`);
  const g = makeRng(4), x0 = Float32Array.from({ length: 1326 }, () => g()), x1 = Float32Array.from({ length: 1326 }, () => g());
  const s = solveFlop({ board, ranges: [x0, x1], pot: 200, stacks: [900, 900], iters: 40, maxHands: 60 });
  assert.ok(s.exploitability < 4, `遠さ ${s.exploitability}（ポット 200）`);
  const h = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng: makeRng(9) });
  applyAction(h, { type: 'raise', to: 50 }); applyAction(h, { type: 'call' });
  const d = decide(h, h.toAct, { solve: true, solveTurn: true, budget: 500 });
  assert.equal(d.info.source, 'solved'); assert.equal(d.info.street, 1);
});

test('ICM: 取り分の合計は 1、チップが多い人ほど 1 枚あたりの価値が下がる', () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(icm([100, 100, 100], [0.65, 0.35]).every(x => close(x, 1 / 3)));
  assert.ok(close(icm([300, 100], [1])[0], 0.75));                       // 1 人だけに払うならチップの割合どおり
  const e = icm([5000, 3000, 2000], [0.5, 0.3, 0.2]);
  assert.ok(close(e.reduce((a, b) => a + b), 1));
  assert.ok(e[0] < 0.5 && e[2] > 0.2);                                   // 多い人は割合より少なく、少ない人は多い
  // 4 人卓（2 位まで賞金）で同じスタックどうしのオールインを受ける: チップなら 50% 弱で足りるが、ICM ではそれより要る
  const need = icmCallNeed([2000, 2000, 2000, 0], [0.7, 0.3], 0, 1, 2030, 2000);
  assert.ok(need > 0.52 && need < 0.75, `必要勝率 ${need}`);
});

test('1 対 1 のプリフロップのソルバー: 縮めたゲームの均衡に届き、表が筋どおりに引ける', async () => {
  const { solvePreflopHU } = await import('../src/solver/preflop.js');
  const { EQ, W, PCT, preflopNode } = await import('../src/ai/tables.js');
  const { classIndex } = await import('../src/core/handclass.js');
  const { huPath } = await import('../src/ai/ranges.js');
  const r = solvePreflopHU(Float64Array.from(EQ), W, 40, 400, { pct: PCT });
  assert.ok(r.exploitability < 0.01, `均衡からの遠さ ${r.exploitability} bb/ハンド`);
  const AA = classIndex(48, 49), root = r.nodes[0];              // A♣A♦
  const k = root.actions.length, fold = root.actions.findIndex(a => a.t === 'f');
  assert.ok(root.avg[AA * k + fold] < 0.01);                       // AA は降りない
  // 表: 100bb の最初の手番は SB、レイズされた後は BB。頻度は足して 1
  const n0 = preflopNode(100, ''), n1 = preflopNode(100, 'r');
  assert.equal(n0.player, 0); assert.equal(n1.player, 1);
  assert.ok(Math.abs(n1.prob(AA).reduce((a, b) => a + b) - 1) < 0.02);
  assert.ok(n1.freq[n1.acts.findIndex(a => a[0] === 'f')] > 0.1);  // BB はミニレイズに全部は受けない
  // 履歴を表の筋に当てはめる: SB が 2bb に上げた → BB の手番、SB のレンジは「上げた手」に絞られる
  const h = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng: makeRng(1) });
  applyAction(h, { type: 'raise', to: 40 });
  const p = huPath(h);
  assert.equal(p.path, 'r'); assert.equal(p.node.player, 1);
  const wsb = Array.from(p.w[h.sbSeat]);
  assert.ok(wsb.some(x => x > 0.9) && wsb.some(x => x < 0.1));       // 上げる手と上げない手が分かれている
  // 表に無い額（20bb へのレイズ）は当てはめない
  const h2 = createHand({ stacks: [2000, 2000], button: 0, sb: 10, bb: 20, rng: makeRng(1) });
  applyAction(h2, { type: 'raise', to: 400 });
  assert.equal(huPath(h2), null);
});

// 1 対 1 のフロップで、自分から打つ局面（BB = 席 0。SB が 2.5bb に上げて BB がコール）
const huFlop = (hole, board) => {
  const used = parseCards(`${hole} 5c 6d ${board}`);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter(c => !used.includes(c));
  const h = createHand({ stacks: [2000, 2000], button: 1, sb: 10, bb: 20, deck: [...rest, ...parseCards(board).reverse(), ...parseCards('5c 6d').reverse(), ...parseCards(hole).reverse()] });
  applyAction(h, { type: 'raise', to: 50 }); applyAction(h, { type: 'call' });
  return h;
};

test('ヒントの理由: 強い手のチェックが多いときは「スロープレイ」と書き、「弱い手に払わせる」とは書かない', () => {
  const h = huFlop('As Ah', 'Ad 7c 2s');
  assert.equal(h.street, 1); assert.equal(h.toAct, 0);
  const slow = decide(h, 0, { iters: 300, rng: makeRng(3), adj: { slowStrong: 0.3 } });
  assert.ok(slow.info.notes.some(n => n.includes('スロープレイ')));
  assert.ok(!slow.info.notes.some(n => n.includes('弱い手に払わせる')));
  assert.ok(probOf(slow, 'raise') > 0.1, '強い手も一部は先に賭ける');
  const plain = decide(h, 0, { iters: 300, rng: makeRng(3), adj: { slowStrong: 0 } });
  assert.ok(plain.info.notes.some(n => n.includes('弱い手に払わせる')));
  assert.ok(probOf(plain, 'raise') > probOf(slow, 'raise'));
});

test('ヒントの理由: 強い手の先打ちを増やしたとき（既定 SLOW_STRONG −0.1）は、増やしたと書き、棒も元より賭けが多い', () => {
  const h = huFlop('As Ah', 'Ad 7c 2s');
  const now = decide(h, 0, { iters: 300, rng: makeRng(3) });
  assert.ok(now.info.notes.some(n => n.includes('増やしてある')));
  assert.ok(!now.info.notes.some(n => n.includes('スロープレイ')));
  // 勝率 0.9 超のフロップは元の頻度が低い（50%）ので、ほかの強い手（65%）より低い理由を添える（画面の確認で、88% の手より 91% の手が賭けないのが説明されていなかった。2026-12-06）
  if (now.info.eq > 0.9) assert.ok(now.info.notes.some(n => n.includes('50% → 60%') && n.includes('勝率 90% を超える手')));
  const plain = decide(h, 0, { iters: 300, rng: makeRng(3), adj: { slowStrong: 0 } });
  assert.ok(probOf(now, 'raise') > probOf(plain, 'raise') + 0.05);
});

test('ヒントの理由: 1 対 1 のふつうのバリューを減らしたとき（SLOW_VALUE）は、減らしたと書き、「弱い手に払わせる」とは書かない', () => {
  const h = huFlop('8d 8c', 'Ks 7h 2d');      // 見積もり勝率 0.6〜0.78（ふつうのバリュー）
  const now = decide(h, 0, { iters: 300, rng: makeRng(3) });
  assert.ok(now.info.eq >= 0.6 && now.info.eq < 0.78, `勝率 ${now.info.eq}`);
  assert.ok(now.info.notes.some(n => n.includes('85% → 40%')));   // フロップは 0.85 − 0.45（2026-12-06 の 5 回目から街ごと）
  assert.ok(!now.info.notes.some(n => n.includes('弱い手に払わせる')));
  assert.ok(Math.abs(probOf(now, 'raise') - 0.40) < 0.01, '先に賭けるのは 40%');
  const old = decide(h, 0, { iters: 300, rng: makeRng(3), adj: { slowValue: 0 } });
  assert.ok(old.info.notes.some(n => n.includes('弱い手に払わせる')));
  assert.ok(Math.abs(probOf(old, 'raise') - 0.85) < 0.01);
});

test('受けの上げを勝率の帯と引きで決める（RESP_BAND）: 強い手・フラッシュドローは上げ、理由は棒と食い違わない', () => {
  const facing = (hole, board) => { const h = huFlop(hole, board); applyAction(h, { type: 'check' }); applyAction(h, { type: 'raise', to: 50 }); return h; };
  // 強い手（勝率 0.78 以上）: フロップは 97% 上げる（元の形は 60%）
  const aa = facing('As Ah', 'Ad 7c 2s');
  const now = decide(aa, 0, { iters: 300, rng: makeRng(3) }), old = decide(aa, 0, { iters: 300, rng: makeRng(3), adj: { respBand: 0 } });
  assert.ok(Math.abs(probOf(now, 'raise') - 0.97) < 0.01, `上げ ${probOf(now, 'raise')}`);
  assert.ok(Math.abs(probOf(old, 'raise') - 0.6) < 0.01);
  assert.ok(now.info.notes.some(n => n.includes('強い手') && n.includes('97%')));
  // フラッシュドロー（勝率 0.4〜0.78）: 55% 上げ、理由は「フラッシュドロー」「セミブラフ」
  const fd = facing('9h 8h', 'Th 7c 2h');
  const r = decide(fd, 0, { iters: 300, rng: makeRng(3) });
  assert.ok(Math.abs(probOf(r, 'raise') - 0.55) < 0.01, `上げ ${probOf(r, 'raise')}`);
  assert.ok(r.info.notes.some(n => n.includes('フラッシュドロー') && n.includes('55%')));
  // 引きの無い中くらいの手は上げない（理由にも上げる話を書かない）
  const qj = facing('Qs Jd', 'Kh 7c 2h');
  const q = decide(qj, 0, { iters: 300, rng: makeRng(3) });
  assert.equal(probOf(q, 'raise'), 0);
  assert.ok(!q.info.notes.some(n => n.includes('上げる（')));
});

test('突いてくる相手（測定用）: 先に賭けたレンジの最強の手を減らして読み、2 種とも合法手で打てる', async () => {
  const { comboWeights } = await import('../src/ai/ranges.js');
  const h = huFlop('Kh Qd', 'Ad 7c 2s');
  applyAction(h, { type: 'raise', to: 80 });             // BB が先に賭けた
  const AA = comboIndex(...parseCards('Ac Ah'));
  const plain = comboWeights(h, 0, null), capped = comboWeights(h, 0, null, 1, undefined, { chk: [0.95, 1.5], betFloor: [0.37, 0.32, 0.18], betPow: 1, betCap: 0.8 });
  assert.ok(capped[AA] < plain[AA] * 0.5, `AA の重み ${plain[AA]} → ${capped[AA]}`);
  for (const style of ['prober', 'prober2']) {
    const rng = makeRng(21), bots = [new Bot(0, 'gto', rng), new Bot(1, style, rng)];
    for (let g = 0; g < 150; g++) {
      const g0 = createHand({ stacks: [2000, 2000], button: g % 2, sb: 10, bb: 20, rng });
      bots.forEach(b => b.beginHand(g0));
      while (!g0.done) applyAction(g0, bots[g0.toAct].act(g0));
      bots.forEach(b => b.endHand(g0));
      assert.equal(g0.players[0].stack + g0.players[1].stack, 4000);
    }
    if (style === 'prober2') assert.ok(bots[1].pr.n > 0, '見て切り替える版は相手のチェックの後の機会を数えている');
  }
});

// 2026-12-06（5 回目）: 浅い 1 対 1 で表に無い額のレイズを受けたら、部分ゲームの答え（offtree.js）で受ける。表の筋のオールインには表で受ける
test('浅い 1 対 1: 表に無い額のレイズは部分ゲームで受け、降りすぎない', () => {
  const sbFacing = (hole, adj) => {
    const h = createHand({ stacks: [300, 300], button: 0, sb: 10, bb: 20, rng: makeRng(3) });   // 15bb
    applyAction(h, { type: 'raise', to: 40 });          // SB が表どおり 2bb
    applyAction(h, { type: 'raise', to: 100 });         // BB が表に無い 5bb
    h.players[h.sbSeat].hole = parseCards(hole);
    return decide(h, h.sbSeat, { rng: makeRng(1), adj });
  };
  const aa = sbFacing('As Ad');
  assert.equal(aa.info.offTree, true);
  const fold = r => r.actions.filter(a => a.type === 'fold').reduce((s, a) => s + a.prob, 0);
  assert.ok(fold(aa) < 0.01);
  assert.match(aa.info.notes.join('\n'), /表に無い額（5\.0bb）/);
  // 前の作り（adj.offTree = 0）は経験則に戻り、弱めの手はほとんど降りる
  const old = sbFacing('9c 6d', { offTree: 0 }), now = sbFacing('9c 6d');
  assert.ok(!old.info.offTree && fold(old) > fold(now));
});

// 2026-12-06（6 回目）: 相手が表の額も選べる部分ゲーム（adj.offGadget = 1、測定用。既定は使わない）
test('浅い 1 対 1: 表に無い額のオープンへの答え（offGadget 1 は相手が表の額も選べる形で解く）', () => {
  const bbFacing = adj => {
    const h = createHand({ stacks: [500, 500], button: 0, sb: 10, bb: 20, rng: makeRng(3) });   // 25bb
    applyAction(h, { type: 'raise', to: 50 });          // SB が表に無い 2.5bb
    h.players[h.bbSeat].hole = parseCards('Kc 9d');
    return decide(h, h.bbSeat, { rng: makeRng(1), adj });
  };
  const def = bbFacing(), g = bbFacing({ offGadget: 1 });
  assert.equal(def.info.offTree, true);
  assert.equal(g.info.offTree, true);
  assert.match(g.info.notes.join(' '), /表の額よりこの額のほうが得な手/);
  assert.doesNotMatch(def.info.notes.join(' '), /表の額よりこの額のほうが得な手/);
});

test('浅い 1 対 1: 表の筋の SB のオールイン（10bb より深い）には表の受けで答える', () => {
  const h = createHand({ stacks: [300, 300], button: 0, sb: 10, bb: 20, rng: makeRng(3) });
  applyAction(h, { type: 'raise', to: 300 });
  h.players[h.bbSeat].hole = parseCards('Kc 9d');
  assert.equal(decide(h, h.bbSeat, { rng: makeRng(1) }).info.source, 'presolved');
  assert.equal(decide(h, h.bbSeat, { rng: makeRng(1), adj: { tabCall: 0 } }).info.source, 'nash');
});

test('浅い多人数・賞金の圧あり（ICM）: 各自のスタックで解いたプッシュ/フォールドで打ち、理由の % と棒が一致する（8 回目）', () => {
  // 6 席の卓に 3 人が残り（賞金は 2 人）、スタック BTN 6bb・SB 9bb・BB 5bb
  const mk = () => createHand({ stacks: [120, 180, 100, 0, 0, 0], button: 0, sb: 10, bb: 20, rng: makeRng(3) });
  let st = mk();
  st.players[0].hole = parseCards('As Ad');
  const r = decide(st, 0, { rng: makeRng(1) });
  assert.equal(r.info.icmPf, true);
  assert.ok(probOf(r, 'raise') > 0.99, 'AA は押す');
  assert.ok(r.actions.every(a => a.type !== 'raise' || a.to === 120), 'オールインだけ');
  const pct = Math.round(probOf(r, 'raise') * 100);
  assert.ok(r.info.notes.some(t => t.includes(`${pct}% でオールイン`)), r.info.notes.join(' / '));
  st.players[0].hole = parseCards('7s 2d');
  assert.ok(probOf(decide(st, 0, { rng: makeRng(1) }), 'raise') < 0.05, '72o は降りる');
  // BTN が押して SB が降りた後の BB: 受ける範囲は前の作り（adj.icmPf 0）より狭い
  st = mk(); applyAction(st, { type: 'raise', to: 120 }); applyAction(st, { type: 'fold' });
  let nNew = 0, nOld = 0;
  for (const h of ['Ks Qd', 'Ad 9c', 'Jh Th', '8s 8d', 'Ac 4d', 'Qs 9s']) {
    st.players[2].hole = parseCards(h);
    nNew += probOf(decide(st, 2, { rng: makeRng(1) }), 'call'); nOld += probOf(decide(st, 2, { rng: makeRng(1), adj: { icmPf: 0 } }), 'call');
  }
  assert.ok(nNew < nOld, `受ける量 ${nNew.toFixed(2)} 対 前 ${nOld.toFixed(2)}`);
  // 賞金が 1 人だけ（順位の重みなし）の卓では使わない
  st = mk(); st.payouts = [1]; st.players[0].hole = parseCards('As Ad');
  assert.ok(!decide(st, 0, { rng: makeRng(1) }).info.icmPf);
});

test('多人数の弱い手のブラフ: 額に分けた 1 つずつが 1% 未満でも、まとめて意図した頻度を賭ける（10 回目）。adj.splitDrop 1 で前の作り（全部落ちる）', () => {
  // 6 人卓 100bb。SB（席 0）・UTG・HJ・CO の 4 人でターンへ。SB が先に打つ番で、72o の何も無い手（相手 3 人）
  const h = createHand({ stacks: Array(6).fill(2000), button: 5, sb: 10, bb: 20, rng: makeRng(7) });
  h.payouts = [1];
  applyAction(h, { type: 'raise', to: 50 });                                    // UTG（席 2）
  applyAction(h, { type: 'call' }); applyAction(h, { type: 'call' });           // HJ・CO
  applyAction(h, { type: 'fold' }); applyAction(h, { type: 'call' }); applyAction(h, { type: 'fold' });   // BTN 降り・SB 受け・BB 降り
  for (let i = 0; i < 4; i++) applyAction(h, { type: 'check' });               // フロップは全員チェック
  assert.equal(h.street, 2); assert.equal(h.toAct, 0);
  h.players[0].hole = parseCards('7d 2c'); h.board = parseCards('Ks Qs Jh 9h');
  const bet = r => r.actions.filter(a => a.type === 'raise').reduce((s, a) => s + a.prob, 0);
  const r = decide(h, 0, { rng: makeRng(1), iters: 400 });
  // ターンのブラフ b = 0.25（P1.bluff）× 0.5（6 人に配られた BLUFF6）÷ 3^1.5 ≈ 2.4%。前は 3 つの額に分けて 0.96 / 0.96 / 0.48% で全部落ちていた
  assert.ok(Math.abs(bet(r) - 0.25 * 0.5 / 3 ** 1.5) < 0.002, `賭ける割合 ${bet(r)}`);
  assert.ok(r.actions.filter(a => a.type === 'raise').every(a => a.prob >= 0.01));
  // 理由文の % と棒の % が一致する
  const note = r.info.notes.find(t => t.startsWith('弱い手'));
  assert.ok(note.includes(`この手で賭ける割合 ${Math.round(bet(r) * 100)}%`), note);
  assert.equal(bet(decide(h, 0, { rng: makeRng(1), iters: 400, adj: { splitDrop: 1 } })), 0);
});

test('残りがちょうど 1bb で最初に入る番: 上げられないので「受ける（= オールイン）／降りる」で答え、レイズの範囲の文は出さない', () => {
  const mk = hole => createHand({ stacks: [2000, 2000, 20, 3920, 2000, 2000], button: 5, sb: 10, bb: 20, deck: deckOf(`2c 3c 6d 5d ${hole}`) });
  const h = mk('Js 4h');
  assert.equal(h.toAct, 2);
  assert.equal(legalActions(h).canRaise, false);
  const r = decide(h, 2);
  assert.ok(!r.info.notes.some(n => n.includes('最初にレイズする範囲')));
  assert.ok(r.info.notes.some(n => n.includes('そのままオールイン')));
  assert.equal(probOf(r, 'raise'), 0);
  assert.ok(Math.abs(probOf(r, 'call') + probOf(r, 'fold') - 1) < 1e-9);
  // 強い手は必ず受ける。弱い手より受ける率が下がらない
  assert.ok(probOf(decide(mk('As Ad'), 2), 'call') > 0.99);
  assert.ok(probOf(decide(mk('As Ad'), 2), 'call') >= probOf(r, 'call'));
});
