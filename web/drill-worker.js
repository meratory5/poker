// スポット練習のリバーの問題を、画面を止めずに作るワーカー（2026-12-16）。中身は src/ai/drill-river.js。
import { makeRiverSpot } from '../src/ai/drill-river.js';

self.onmessage = e => {
  const { id, opts } = e.data || {};
  try { self.postMessage({ id, spot: makeRiverSpot(Math.random, opts || {}) }); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
