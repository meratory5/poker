// ノーリミット・テキサスホールデムの 1 ハンドの進行。画面にも乱数にも依らない（deck を渡せば完全に再現できる）。
// サーバーを立てるときは、この同じコードをサーバー側で動かして正とする。
import { shuffledDeck } from './cards.js';
import { evaluate } from './evaluator.js';

// seat の次から 1 周、参加している席を順に返す
export function seatsAfter(st, seat) {
  const out = [];
  for (let i = 1; i <= st.n; i++) { const p = st.players[(seat + i) % st.n]; if (!p.out) out.push(p.seat); }
  return out;
}

export const potOf = st => st.players.reduce((s, p) => s + p.total, 0);

function pay(p, amount, toBet = true) {
  const a = Math.min(amount, p.stack);
  p.stack -= a; p.total += a;
  if (toBet) p.bet += a;
  if (p.stack === 0) p.allIn = true;
  return a;
}

export function createHand({ stacks, button, sb, bb, ante = 0, rng = Math.random, deck }) {
  const n = stacks.length;
  const players = stacks.map((s, i) => ({
    seat: i, stack: s, bet: 0, total: 0, out: s <= 0, folded: s <= 0, allIn: false, acted: false, hole: null,
  }));
  const st = {
    n, players, board: [], deck: deck ? deck.slice() : shuffledDeck(rng), street: 0,
    button, sb, bb, ante, currentBet: bb, lastRaise: bb, toAct: -1,
    history: [], done: false, result: null, startStacks: stacks.slice(), sbSeat: -1, bbSeat: -1,
  };
  const live = seatsAfter(st, button);
  if (live.length < 2) throw new Error('参加者が 2 人未満');
  const hu = live.length === 2;
  st.sbSeat = hu ? live[1] : live[0];   // 1 対 1 ではボタンが SB
  st.bbSeat = hu ? live[0] : live[1];
  if (ante > 0) for (const s of live) pay(players[s], ante, false);
  for (const [seat, amt] of [[st.sbSeat, sb], [st.bbSeat, bb]]) {
    const p = players[seat], before = p.stack;
    const a = pay(p, amt);
    st.history.push({ seat, street: 0, type: 'post', to: p.bet, add: a, toCall: 0, potBefore: 0, stackBefore: before, betBefore: 0, allIn: p.allIn });
  }
  for (const s of live) players[s].hole = [st.deck.pop(), st.deck.pop()];
  advance(st, st.bbSeat);
  return st;
}

export function legalActions(st) {
  const p = st.players[st.toAct];
  const toCall = Math.max(0, Math.min(st.currentBet - p.bet, p.stack));
  const maxTo = p.bet + p.stack;
  const others = st.players.filter(q => q !== p && !q.folded && !q.allIn).length;
  const canRaise = maxTo > st.currentBet && others > 0;
  return {
    seat: p.seat, toCall, canCheck: toCall === 0, canFold: toCall > 0, canRaise,
    minTo: canRaise ? Math.min(st.currentBet + st.lastRaise, maxTo) : 0, maxTo: canRaise ? maxTo : 0,
  };
}

// a = { type: 'fold' | 'check' | 'call' | 'raise', to }（to はこの回りで自分が出す合計額。ベットも raise で表す）
export function applyAction(st, a) {
  if (st.done) throw new Error('ハンドは終わっている');
  const p = st.players[st.toAct], la = legalActions(st);
  const rec = {
    seat: p.seat, street: st.street, type: a.type, to: 0, add: 0, toCall: la.toCall,
    potBefore: potOf(st), stackBefore: p.stack, betBefore: st.currentBet, allIn: false,
  };
  if (a.type === 'fold') {
    p.folded = true;
  } else if (a.type === 'check') {
    if (!la.canCheck) throw new Error('チェックできない');
  } else if (a.type === 'call') {
    if (la.toCall <= 0) throw new Error('コールする額がない');
    pay(p, la.toCall);
  } else if (a.type === 'raise') {
    const to = Math.floor(a.to);
    if (!la.canRaise || to > la.maxTo || (to < la.minTo && to !== la.maxTo)) throw new Error(`レイズ額が範囲外: ${a.to}`);
    const size = to - st.currentBet;
    if (size >= st.lastRaise) st.lastRaise = size;   // 足りないオールインは最小レイズ額を変えない
    pay(p, to - p.bet);
    st.currentBet = to;
    for (const q of st.players) if (q !== p) q.acted = false;
  } else throw new Error(`知らないアクション: ${a.type}`);
  p.acted = true;
  rec.to = p.bet; rec.add = rec.stackBefore - p.stack; rec.allIn = p.allIn;
  st.history.push(rec);
  advance(st, p.seat);
  return st;
}

function advance(st, from) {
  const ps = st.players;
  const inHand = ps.filter(p => !p.folded);
  if (inHand.length === 1) return settle(st, false);
  for (;;) {
    const canAct = inHand.filter(p => !p.allIn);
    const pending = canAct.filter(p => !p.acted || p.bet < st.currentBet);
    const roundDone = pending.length === 0 || (canAct.length <= 1 && canAct.every(p => p.bet >= st.currentBet));
    if (!roundDone) {
      for (let i = 1; i <= st.n; i++) {
        const p = ps[(from + i) % st.n];
        if (pending.includes(p)) { st.toAct = p.seat; return; }
      }
    }
    if (st.street === 3) return settle(st, true);
    st.street++;
    for (const p of ps) { p.bet = 0; p.acted = false; }
    st.currentBet = 0; st.lastRaise = st.bb;
    for (let i = st.street === 1 ? 3 : 1; i > 0; i--) st.board.push(st.deck.pop());
    from = st.button;
  }
}

// ポットを出した額の段ごとに分け、段ごとに勝者へ配る（サイドポット。誰も応じなかった分は出した人に戻る）
function settle(st, showdown) {
  const ps = st.players, n = st.n;
  const payout = new Array(n).fill(0);
  const inHand = ps.filter(p => !p.folded);
  const scores = {};
  if (showdown) for (const p of inHand) scores[p.seat] = evaluate([...p.hole, ...st.board]);
  const levels = [...new Set(ps.map(p => p.total).filter(t => t > 0))].sort((a, b) => a - b);
  const dist = p => (p.seat - st.button - 1 + n) % n;
  const pots = [];
  let prev = 0;
  for (const lv of levels) {
    let amt = 0;
    for (const p of ps) amt += Math.min(p.total, lv) - Math.min(p.total, prev);
    let elig = inHand.filter(p => p.total >= lv);
    if (!elig.length) elig = [inHand.reduce((a, b) => (b.total > a.total ? b : a))];
    let winners = elig;
    if (showdown && elig.length > 1) {
      const best = Math.max(...elig.map(p => scores[p.seat]));
      winners = elig.filter(p => scores[p.seat] === best);
    }
    winners = winners.slice().sort((a, b) => dist(a) - dist(b));
    const share = Math.floor(amt / winners.length);
    let rem = amt - share * winners.length;
    for (const w of winners) { payout[w.seat] += share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; }
    pots.push({ amount: amt, winners: winners.map(w => w.seat), contested: elig.length > 1 });
    prev = lv;
  }
  for (const p of ps) p.stack += payout[p.seat];
  st.result = { showdown, payout, net: ps.map(p => payout[p.seat] - p.total), scores, pots };
  st.done = true; st.toAct = -1;
}

// ある席から見える情報だけにした写し（オンライン対戦でクライアントへ送る形）
export function viewFor(st, seat) {
  const reveal = st.done && st.result.showdown;
  return {
    ...st, deck: undefined,
    players: st.players.map(p => ({ ...p, hole: p.seat === seat || (reveal && !p.folded) ? p.hole : null })),
  };
}
