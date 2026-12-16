// カードは 0..51 の整数。rank = c >> 2（0 = 2 … 12 = A）、suit = c & 3（c d h s）
export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';
export const rankOf = c => c >> 2;
export const suitOf = c => c & 3;
export const cardStr = c => RANKS[c >> 2] + SUITS[c & 3];
export const parseCard = s => RANKS.indexOf(s[0].toUpperCase()) * 4 + SUITS.indexOf(s[1].toLowerCase());
export const parseCards = s => s.trim().split(/\s+/).map(parseCard);

// 種から作る乱数（mulberry32）。サーバーとクライアントで同じ手順を再現できる
export function makeRng(seed = (Math.random() * 2 ** 32) >>> 0) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffledDeck(rng = Math.random) {
  const d = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// 標準正規分布（Box-Muller）
export function gaussian(rng = Math.random) {
  const u = Math.max(rng(), 1e-12), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
