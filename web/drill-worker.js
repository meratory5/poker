// スポット練習の「その場で解く」問題（ターン・リバー・1 対 1 のプリフロップ）を、画面を止めずに作るワーカー（2026-12-16）。
// 中身は src/ai/drill-river.js と src/ai/drill-pre.js。プリフロップは深さごとに解いた結果をこのワーカーの中で覚えておく。
import { makeRiverSpot } from '../src/ai/drill-river.js';
import { makePreSpot } from '../src/ai/drill-pre.js';
import { makeTurnSpot } from '../src/ai/drill-turn.js';

self.onmessage = e => {
  const { id, kind, opts } = e.data || {};
  try { self.postMessage({ id, spot: kind === 'pre' ? makePreSpot(Math.random, opts || {}) : kind === 'turn' ? makeTurnSpot(Math.random, opts || {}) : makeRiverSpot(Math.random, opts || {}) }); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
