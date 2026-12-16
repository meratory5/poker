// ゲームをまたいで残す記録（2026-12-16）。CPU 戦の 1 ゲームごとの結果（順位・ハンド数・ヒントとの一致）と、通算の「あなたの傾向」の数え。
// ブラウザの localStorage の 1 つのキーに JSON で置く（サーバーには送らない）。DOM は触らない（画面は web/app.js。node のテスト test/progress.test.js で確かめる）。
// store = localStorage と同じ口（getItem / setItem / removeItem）を持つもの。

export const PROGRESS_KEY = 'yomisuji.progress.v1';
export const MAX_GAMES = 200;        // 古い順に捨てる（JSON で 1 件 150 字ほど）
export const MIN_TREND_N = 5;        // 推移の点にする 1 ゲームの判断の数（ヒントをオンで打った手）の下限。これより少ないゲームは点にしない
const COUNTS = ['vpip', 'pfr', 'facedPre', 'foldPre', 'facedBet', 'foldBet', 'betOpp', 'bet'];
const REFS = ['vpip', 'pfr', 'foldPre', 'foldBet', 'bet'];
const zero = ks => Object.fromEntries(ks.map(k => [k, 0]));
const num = x => (Number.isFinite(x) ? x : 0);

export function emptyProgress() { return { v: 1, games: [], model: { n: 0, c: zero(COUNTS), refSum: zero(REFS) } }; }

// 読めない・形が違う（手で書き換えた・古い版）ときは空から始める。壊れた値で画面を止めない
export function loadProgress(store) {
  let j;
  try { j = JSON.parse(store.getItem(PROGRESS_KEY) || 'null'); } catch { j = null; }
  const p = emptyProgress();
  if (!j || j.v !== 1) return p;
  if (Array.isArray(j.games)) p.games = j.games.filter(g => g && typeof g.id === 'string').slice(-MAX_GAMES).map(cleanGame);
  if (j.model && typeof j.model === 'object') {
    p.model.n = num(j.model.n);
    for (const k of COUNTS) p.model.c[k] = num(j.model.c && j.model.c[k]);
    for (const k of REFS) p.model.refSum[k] = num(j.model.refSum && j.model.refSum[k]);
  }
  return p;
}

const cleanGame = g => ({
  id: String(g.id), at: num(g.at), n: num(g.n), hands: num(g.hands), matchN: num(g.matchN), matchSum: num(g.matchSum),
  misses: num(g.misses), place: Number.isFinite(g.place) ? g.place : null, done: !!g.done,
});

// 書けない（容量・プライベートブラウズ）ときは false。遊ぶのは止めない
export function saveProgress(store, p) {
  try { store.setItem(PROGRESS_KEY, JSON.stringify(p)); return true; } catch { return false; }
}

export function clearProgress(store) { try { store.removeItem(PROGRESS_KEY); } catch { /* 消せなくても遊べる */ } return emptyProgress(); }

// 1 ゲームの記録を入れる・書き換える（同じ id があれば置き換え）。ゲームの途中でも毎ハンド呼ぶので、途中でやめたゲームも残る
export function upsertGame(p, g) {
  const rec = cleanGame(g), i = p.games.findIndex(x => x.id === rec.id);
  if (i >= 0) p.games[i] = rec; else p.games.push(rec);
  if (p.games.length > MAX_GAMES) p.games.splice(0, p.games.length - MAX_GAMES);
  return p;
}

// 通算の傾向は src/ai/exploit.js の OpponentModel の数えをそのまま残す（直近の移動平均・大負けの印は残さない。チルトの読み用で、通算には要らない）
export const modelSnapshot = m => ({ n: m.n, c: { ...m.c }, refSum: { ...m.refSum } });
export function restoreModel(m, j) {
  m.n = j.n; Object.assign(m.c, j.c); Object.assign(m.refSum, j.refSum);
  return m;
}

// 一致の度合い（判断の数で重みづけ。ゲームごとの平均の平均ではない）
const matchOf = gs => { const n = gs.reduce((s, g) => s + g.matchN, 0); return n ? { rate: gs.reduce((s, g) => s + g.matchSum, 0) / n, n } : null; };

// 記録の画面と「あなたの傾向」の欄に出すまとめ
export function summary(p) {
  const played = p.games.filter(g => g.hands > 0), done = played.filter(g => g.done);
  const hinted = played.filter(g => g.matchN >= MIN_TREND_N);
  return {
    games: played.length, hands: played.reduce((s, g) => s + g.hands, 0),
    finished: done.length, wins: done.filter(g => g.place === 1).length,
    match: matchOf(played),
    // 直近 10 ゲームとその前の 10 ゲーム（どちらもヒントで MIN_TREND_N 手以上打ったゲームだけ）。前の 10 が 3 ゲームに満たなければ比べない
    recent: matchOf(hinted.slice(-10)), before: hinted.length >= 13 ? matchOf(hinted.slice(-20, -10)) : null,
  };
}

// 推移の点（古い順）: ヒントで MIN_TREND_N 手以上打ったゲームの一致の度合い
export const trendPoints = (p, k = 20) => p.games.filter(g => g.hands > 0 && g.matchN >= MIN_TREND_N).slice(-k).map(g => ({ id: g.id, rate: g.matchSum / g.matchN, n: g.matchN }));

// 推移の小さな折れ線（SVG の文字列）。縦は 0〜100% 固定（ゲームごとに目盛りが動くと、上がった・下がったが読み違えやすい）
export function sparkSvg(points, w = 360, h = 90) {
  if (points.length < 2) return '';
  const padL = 30, padR = 6, padT = 6, padB = 6, iw = w - padL - padR, ih = h - padT - padB;
  const x = i => padL + (iw * i) / (points.length - 1), y = r => padT + ih * (1 - r);
  const line = points.map((pt, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(pt.rate).toFixed(1)}`).join('');
  const grid = [0, 0.5, 1].map(r => `<line x1="${padL}" x2="${w - padR}" y1="${y(r)}" y2="${y(r)}" class="sg"/><text x="${padL - 4}" y="${y(r) + 4}" text-anchor="end" class="st">${r * 100}%</text>`).join('');
  const dots = points.map((pt, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(pt.rate).toFixed(1)}" r="2.6"><title>${Math.round(pt.rate * 100)}%（${pt.n} 手）</title></circle>`).join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="ゲームごとのヒントとの一致の推移">${grid}<path d="${line}"/>${dots}</svg>`;
}
