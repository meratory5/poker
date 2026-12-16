// チルトの読み（2026-12-07、チルトの 1 回目。src/ai/tilt.js・exploit.js の tilt・bot.js の測定用のチルトする CPU）
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction, legalActions } from '../src/core/game.js';
import { Bot } from '../src/ai/bot.js';
import { OpponentModel } from '../src/ai/exploit.js';
import { TiltModel, selfTiltReport } from '../src/ai/tilt.js';

// 1 対 1 で席 1 の動きを決めた 1 ハンド。how = 'fold'（SB で降りる）/ 'call'（受けて最後まで受ける）/ 'lose'（大きく負ける）
function hand(how, rng) {
  const h = createHand({ stacks: [2000, 2000], button: 1, sb: 10, bb: 20, rng });   // ボタン = 席 1 = SB（先に打つ）
  if (how === 'fold') { applyAction(h, { type: 'fold' }); return h; }
  applyAction(h, { type: 'call' });                       // 席 1 が参加
  applyAction(h, { type: 'check' });
  while (!h.done) {
    const la = legalActions(h);
    if (h.toAct === 0) applyAction(h, la.canRaise ? { type: 'raise', to: la.minTo } : { type: la.toCall ? 'call' : 'check' });
    else applyAction(h, { type: la.toCall ? 'call' : 'check' });   // 席 1 は降りない
  }
  if (how === 'lose') { h.result.net[1] = -800; h.result.net[0] = 800; }   // 大負け（開始の 40%）に書き換える（数え方だけを見るテスト）
  return h;
}

test('チルトの読み: ふつうの間は見込みが低く、大負けの後に広く入り降りなくなると上がる', () => {
  const rng = makeRng(3), m = new OpponentModel(), t = new TiltModel();
  // ふつう: 半分は降り、半分は参加する（長期の率を作る）
  for (let i = 0; i < 40; i++) { const h = hand(i % 2 ? 'fold' : 'call', rng); m.observe(h, 1); t.observe(h, 1); }
  // 「ふつう」と同じ打ち方の間は、きっかけが無いので事前の見込み π_0 近く
  assert.ok(t.posterior(m).q < 0.1, `ふつうの q = ${t.posterior(m).q}`);
  const h = hand('lose', rng); m.observe(h, 1); t.observe(h, 1);
  assert.equal(t.trig.kind, 'loss');
  const q0 = t.posterior(m).q;
  assert.ok(Math.abs(q0 - 0.35) < 1e-9, `きっかけの直後（証拠なし）は π_T: ${q0}`);
  for (let i = 0; i < 8; i++) { const x = hand('call', rng); m.observe(x, 1); t.observe(x, 1); }
  const q1 = t.posterior(m).q;
  assert.ok(q1 > q0 + 0.2, `大負けの後に毎回参加すると見込みが上がる: ${q0} → ${q1}`);
  // 窓（15 ハンド）を過ぎ、ふつうに戻ると下がる
  for (let i = 0; i < 20; i++) { const x = hand(i % 2 ? 'fold' : 'call', rng); m.observe(x, 1); t.observe(x, 1); }
  assert.ok(t.posterior(m).q < 0.1);
});

test('チルトの読み: 長期の観測が 20 ハンド未満の相手は見込み 0', () => {
  const rng = makeRng(4), m = new OpponentModel(), t = new TiltModel();
  for (let i = 0; i < 5; i++) { const h = hand('lose', rng); m.observe(h, 1); t.observe(h, 1); }
  assert.equal(t.posterior(m).q, 0);
});

test('チルトの読みのスイッチ: 上乗せが 0（max 0）なら、切ったときと打つ手が一字一句同じ', () => {
  const play = ex => {
    const deal = makeRng(21), a = new Bot(0, 'adaptive', makeRng(22), ex ? { exploiter: ex } : {}), b = new Bot(1, 'tiltLag', makeRng(23)), out = [];
    for (let g = 0; g < 150; g++) {
      const h = createHand({ stacks: [2000, 2000], button: g % 2, sb: 10, bb: 20, rng: deal });
      a.beginHand(h); b.beginHand(h);
      while (!h.done) { const x = (h.toAct === 0 ? a : b).act(h); out.push(`${h.toAct}${x.type}${x.to || ''}`); applyAction(h, x); }
      a.endHand(h); b.endHand(h);
    }
    return out.join(',');
  };
  assert.equal(play({ tilt: { max: 0 } }), play(null));
});

test('チルトする測定用の CPU: 大負けの後 n ハンドだけチルト中になる', () => {
  const b = new Bot(1, 'tiltLag', makeRng(5)), rng = makeRng(6);
  const h0 = hand('fold', rng); b.beginHand(h0); b.endHand(h0);
  assert.equal(b.tilting, false);
  const h1 = hand('lose', rng); b.beginHand(h1); b.endHand(h1);
  let on = 0;
  for (let i = 0; i < 20; i++) { const h = hand('fold', rng); b.beginHand(h); if (b.tilting) on++; assert.equal(b.tiltPhase, b.tilting ? 'tilt' : null); b.endHand(h); }
  assert.equal(on, 15);
});

test('自分のチルトの振り返り: 大負けの後に基準戦略より大きく広く入ると文が出る（運の揺れの内なら出ない）', () => {
  const calm = { netBB: 0.5, lossFrac: 0, vpip: 0, vpipBase: 0.25, folds: 0, foldsBase: 0, faced: 0 };
  const big = { netBB: -45, lossFrac: 0.45, vpip: 1, vpipBase: 0.3, folds: 0, foldsBase: 0.5, faced: 1 };
  const wild = { netBB: -1, lossFrac: 0.01, vpip: 1, vpipBase: 0.25, folds: 0, foldsBase: 0.6, faced: 1 };
  const r = selfTiltReport([...Array(10).fill(calm), big, ...Array(10).fill(wild)]);
  assert.equal(r.kind, 'loss');
  assert.equal(r.hands, 10); assert.equal(r.vpip, 10);
  assert.ok(r.vpipZ > 2 && r.lines.some(s => s.includes('ふだんより広く入っている見込み')), JSON.stringify(r));
  const mild = selfTiltReport([...Array(10).fill(calm), big, wild, calm, calm, calm]);
  assert.equal(mild.lines.length, 0, JSON.stringify(mild));
  assert.equal(selfTiltReport(Array(10).fill(calm)), null);
});

test('自分のチルトの振り返り: 画面の判断の記録から 1 ハンドの記録を作る（selfHandRecord）', async () => {
  const { selfHandRecord } = await import('../src/ai/tilt.js');
  const rng = makeRng(11);
  // 席 1（SB）が最初の判断でコール、席 0（BB）がレイズ、席 1 が降りる
  const h = createHand({ stacks: [2000, 2000], button: 1, sb: 10, bb: 20, rng });
  const decs = [];
  const base = acts => ({ actions: acts.map(([type, prob]) => ({ type, prob })) });
  decs.push({ st: structuredClone(h), a: { type: 'call' }, base: base([['raise', 0.6], ['call', 0.1], ['fold', 0.3]]) });
  applyAction(h, { type: 'call' });
  applyAction(h, { type: 'raise', to: 80 });
  decs.push({ st: structuredClone(h), a: { type: 'fold' }, base: base([['call', 0.5], ['fold', 0.4], ['raise', 0.1]]) });
  applyAction(h, { type: 'fold' });
  const r = selfHandRecord(h, 1, decs);
  assert.equal(r.vpip, 1); assert.ok(Math.abs(r.vpipBase - 0.7) < 1e-9);     // 最初の判断: コールを選び、基準はコール + レイズ = 70%
  assert.equal(r.faced, 1); assert.equal(r.folds, 1); assert.ok(Math.abs(r.foldsBase - 0.4) < 1e-9);   // ブラインドより上がった後だけ「受けた」に数える
  assert.equal(r.decisions, 2); assert.ok(Math.abs(r.match - (0.1 / 0.6 + 0.4 / 0.5)) < 1e-9);
  assert.ok(Math.abs(r.netBB - -1) < 1e-9 && Math.abs(r.lossFrac - 20 / 2000) < 1e-9, JSON.stringify(r));
  // 基準の答えが無い判断は数えない（最初の判断が無ければ参加も数えない）
  const r2 = selfHandRecord(h, 1, [{ ...decs[0], base: null }, decs[1]]);
  assert.equal(r2.vpip, 0); assert.equal(r2.vpipBase, 0); assert.equal(r2.decisions, 1);
  // selfTiltReport はきっかけのハンドの位置（start − 1）を返す
  const calm = { netBB: 0.5, lossFrac: 0, vpip: 0, vpipBase: 0.25, folds: 0, foldsBase: 0, faced: 0 };
  const big = { netBB: -45, lossFrac: 0.45, vpip: 1, vpipBase: 0.3, folds: 0, foldsBase: 0.5, faced: 1 };
  assert.equal(selfTiltReport([calm, calm, big, calm]).start, 3);
  // 最後のハンドのきっかけ（飛んだハンド）は飛ばし、その前のきっかけで窓を作る
  const bust = { netBB: -20, lossFrac: 1, vpip: 1, vpipBase: 0.3, folds: 0, foldsBase: 0, faced: 0 };
  const rb = selfTiltReport([calm, big, calm, calm, bust]);
  assert.equal(rb.start, 2); assert.equal(rb.hands, 3); assert.equal(rb.kind, 'loss');
  assert.equal(selfTiltReport([calm, calm, bust]), null);
});
