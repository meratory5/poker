// 5〜7 枚の役判定。返す数は大きいほど強く、同じなら引き分け。
// 上位ビット = 役の種類（0 ハイカード … 8 ストレートフラッシュ）、下位 = キッカー（4 ビットずつ）
const cnt = new Uint8Array(13), sm = new Uint16Array(4), sc = new Uint8Array(4);

function straightHigh(mask) {
  for (let h = 12; h >= 4; h--) if (((mask >> (h - 4)) & 31) === 31) return h;
  return (mask & 0x100F) === 0x100F ? 3 : -1; // A-2-3-4-5
}

function top5(mask) {
  let out = 0, n = 0;
  for (let r = 12; r >= 0 && n < 5; r--) if (mask & (1 << r)) { out = (out << 4) | r; n++; }
  return out << (4 * (5 - n));
}

// excl に入っていないランクを上から n 個、4 ビットずつ詰める
function kickers(mask, n) {
  let out = 0, k = 0;
  for (let r = 12; r >= 0 && k < n; r--) if (mask & (1 << r)) { out = (out << 4) | r; k++; }
  return out << (4 * (n - k));
}

export function evaluate(cards) {
  cnt.fill(0); sm.fill(0); sc.fill(0);
  let mask = 0;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i], r = c >> 2, s = c & 3;
    cnt[r]++; sm[s] |= 1 << r; sc[s]++; mask |= 1 << r;
  }
  for (let s = 0; s < 4; s++) {
    if (sc[s] >= 5) {
      const sh = straightHigh(sm[s]);
      if (sh >= 0) return (8 << 20) | (sh << 16);
      return (5 << 20) | top5(sm[s]);
    }
  }
  let quad = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
  for (let r = 12; r >= 0; r--) {
    const n = cnt[r];
    if (n === 4) quad = r;
    else if (n === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
    else if (n === 2) { if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; }
  }
  if (quad >= 0) return (7 << 20) | (quad << 16) | (kickers(mask & ~(1 << quad), 1) << 12);
  if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return (6 << 20) | (t1 << 16) | (Math.max(t2, p1) << 12);
  const sh = straightHigh(mask);
  if (sh >= 0) return (4 << 20) | (sh << 16);
  if (t1 >= 0) return (3 << 20) | (t1 << 16) | (kickers(mask & ~(1 << t1), 2) << 8);
  if (p1 >= 0 && p2 >= 0) return (2 << 20) | (p1 << 16) | (p2 << 12) | (kickers(mask & ~(1 << p1) & ~(1 << p2), 1) << 8);
  if (p1 >= 0) return (1 << 20) | (p1 << 16) | (kickers(mask & ~(1 << p1), 3) << 4);
  return top5(mask);
}

export const category = score => score >> 20;
const NAMES = ['ハイカード', 'ワンペア', 'ツーペア', 'スリーカード', 'ストレート', 'フラッシュ', 'フルハウス', 'フォーカード', 'ストレートフラッシュ'];
export const handName = score => NAMES[score >> 20];
