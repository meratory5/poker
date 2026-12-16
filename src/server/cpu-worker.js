// オンラインの CPU の判断を本体のスレッドの外で行うワーカー（src/server/cpu.js が起こす）。
// Bot の実体（乱数・搾取の統計・ゆらぎ・同じハンドの解の memo）はここに置き、卓・席ごとに持ち続ける。
// 本体から届くのは「その席から見える情報」（viewFor の結果）だけ。Bot（src/ai/）は自分の手札しか読まないので、打ち方は本体で動かしたときと同じ。
// 受ける知らせ（どれも { op, ... }）:
//   new   { key, seat, style, seed? }  Bot を作る（seed があれば種つきの乱数。無ければ暗号用の乱数 = 本番）
//   begin { key, st } / end { key, st } beginHand / endHand
//   act   { id, key, st }  1 手を決めて { id, a } を返す（失敗したら { id, error }）
//   drop  { prefix }       その卓の Bot を捨てる
//   test  { what: 'exit' | 'busy', ms }  テスト用（落ちる・固まる）
import { parentPort } from 'node:worker_threads';
import { webcrypto } from 'node:crypto';
import { Bot } from '../ai/bot.js';
import { makeRng } from '../core/cards.js';

const secureRng = () => webcrypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const bots = new Map();
const broken = new Map();   // begin / end で例外が出た Bot（状態が本体の思っているものとずれたので、次の act は失敗として返す）

parentPort.on('message', m => {
  switch (m.op) {
    case 'new':
      bots.set(m.key, new Bot(m.seat, m.style, m.seed != null ? makeRng(m.seed) : secureRng, { solve: true }));
      broken.delete(m.key);
      break;
    case 'begin': case 'end': {
      const b = bots.get(m.key);
      if (!b) break;
      try { if (m.op === 'begin') b.beginHand(m.st); else b.endHand(m.st); } catch (e) { broken.set(m.key, `${m.op}: ${e.message}`); }
      break;
    }
    case 'act': {
      const b = bots.get(m.key);
      if (!b) { parentPort.postMessage({ id: m.id, error: 'Bot がありません' }); break; }
      if (broken.has(m.key)) { parentPort.postMessage({ id: m.id, error: broken.get(m.key) }); break; }
      try {
        const t = performance.now(), a = b.act(m.st);
        parentPort.postMessage({ id: m.id, a, ms: performance.now() - t });
      } catch (e) { parentPort.postMessage({ id: m.id, error: e.message }); }
      break;
    }
    case 'drop':
      for (const k of bots.keys()) if (k.startsWith(m.prefix)) { bots.delete(k); broken.delete(k); }
      break;
    case 'test':
      if (m.what === 'exit') process.exit(1);
      if (m.what === 'busy') { const t = Date.now(); while (Date.now() - t < m.ms) { /* 固まったふり */ } }
      break;
  }
});
