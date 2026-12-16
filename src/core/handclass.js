// スターティングハンドの 169 分類（AA, AKs, AKo …）と、1326 通りの具体的な 2 枚の対応。
// 分類の番号 = a*13 + b。a > b はスーテッド（上 a 下 b）、a < b はオフスート（上 b 下 a）、a = b はペア
import { RANKS } from './cards.js';

export function classIndex(c1, c2) {
  const r1 = c1 >> 2, r2 = c2 >> 2;
  const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
  if (hi === lo) return hi * 13 + hi;
  return (c1 & 3) === (c2 & 3) ? hi * 13 + lo : lo * 13 + hi;
}

export function className(idx) {
  const a = Math.floor(idx / 13), b = idx % 13;
  if (a === b) return RANKS[a] + RANKS[a];
  return a > b ? RANKS[a] + RANKS[b] + 's' : RANKS[b] + RANKS[a] + 'o';
}

export const isSuited = idx => Math.floor(idx / 13) > idx % 13;
export const isPair = idx => Math.floor(idx / 13) === idx % 13;
export const classRanks = idx => { const a = Math.floor(idx / 13), b = idx % 13; return [Math.max(a, b), Math.min(a, b)]; };

export const COMBOS = [];                                   // [c1, c2]（c1 > c2）
export const COMBO_CLASS = new Uint8Array(1326);
export const CLASS_COMBOS = Array.from({ length: 169 }, () => []);
const LOOKUP = new Int16Array(52 * 52);
for (let a = 51; a >= 1; a--) for (let b = a - 1; b >= 0; b--) {
  const i = COMBOS.length, cls = classIndex(a, b);
  COMBOS.push([a, b]); COMBO_CLASS[i] = cls; CLASS_COMBOS[cls].push(i);
  LOOKUP[a * 52 + b] = LOOKUP[b * 52 + a] = i;
}
export const comboIndex = (c1, c2) => LOOKUP[c1 * 52 + c2];
export const CLASS_NCOMBOS = CLASS_COMBOS.map(l => l.length);

// 分類 i と分類 j を、カードが重ならないように同時に持てる組み合わせの数（169×169）
let pairW = null;
export function pairWeights() {
  if (pairW) return pairW;
  pairW = new Float64Array(169 * 169);
  for (let x = 0; x < 1326; x++) {
    const [a, b] = COMBOS[x], cx = COMBO_CLASS[x] * 169;
    for (let y = 0; y < 1326; y++) {
      const [c, d] = COMBOS[y];
      if (a !== c && a !== d && b !== c && b !== d) pairW[cx + COMBO_CLASS[y]]++;
    }
  }
  return pairW;
}
