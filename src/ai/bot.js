// CPU プレイヤー。性格（基準戦略からの固定のずらし）と、適応型だけが持つ搾取の仕組みをまとめる
import { decide, sampleAction } from './baseline.js';
import { Exploiter, OpponentModel, distance, REF_BY_N } from './exploit.js';
import { TUNE_MW } from './ranges.js';
import { makeRng, gaussian } from '../core/cards.js';

// 測定用の「ゆらぎ」（adj.wander か opts.wander = 倍率。既定 0 = なし）。ずらしていないときも、3 つの頻度をゆっくり揺らす。
// 1 回ごとに振り直しても外からは平均の率にしか見えないので、前のハンドの値を引き継ぐ（WANDER_RHO。0.99 でおよそ 100 ハンド続く）。
const WANDER = { open: 0.12, bluff: 0.3, value: 0.02 }, WANDER_RHO = 0.99;

export const STYLES = {
  gto: { label: 'バランス', desc: '基準戦略どおり。癖が少ない', adj: {} },
  tight: { label: 'タイト', desc: '参加が少なく、ブラフも少ない', adj: { open: -0.3, call: 0.05, bluff: -0.5 } },
  loose: { label: 'ルース', desc: '広く参加し、軽くコールする', adj: { open: 0.5, call: -0.07 } },
  aggro: { label: 'アグレッシブ', desc: 'よく賭け、ブラフが多い', adj: { open: 0.25, bluff: 1.0, value: -0.05 } },
  station: { label: 'コール好き', desc: 'なかなか降りない。ブラフはしない', adj: { call: -0.12, bluff: -0.7 } },
  // 偽のチルト: 荒く打って見せる時期と、それに合わせてきた相手を固い手だけで刈る時期を繰り返す
  faker: { label: '偽チルト', desc: '荒れたふりをして、合わせてきた相手を刈る', adj: {}, cycle: [[{ open: 0.6, bluff: 1.6, value: -0.08, call: -0.05 }, 40], [{ open: -0.35, bluff: -0.9, call: 0.06 }, 40]] },
  // 読んで逆を取る相手（測定用。画面やオンラインの卓には出さない）。固く打って「降りすぎる相手」に見せ、
  // 相手の賭ける率（チェックで回ってきたときに賭けた割合の移動平均）が基準より上がったら = こちらに合わせてブラフを増やしてきたら、
  // 降りない打ち方に切り替えて受ける。相手の率が戻ったら、また固く打って見せる。偽チルトと違い、切り替えは相手の行動で決まる。
  // on / off = 切り替える閾値（基準の賭ける率との差）、a = 移動平均の重み（賭ける機会 1 回あたり）
  reader: { label: '読み返し', desc: '合わせてきた相手を読んで逆を取る（測定用）', adj: {}, reader: { bait: { open: -0.3, call: 0.05, bluff: -0.5 }, trap: { call: -0.12, bluff: -0.7 }, on: 0.07, off: 0.03, a: 0.02 } },
  // 読み返しの「崩しが小さい」版: 見せる側は少しだけ固く、受ける側は少しだけ軽く。基準戦略に近いまま逆を取れるかを見る
  reader2: { label: '読み返し（小）', desc: '基準に近いまま、合わせてきた相手の逆を取る（測定用）', adj: {}, reader: { bait: { call: 0.04, bluff: -0.3 }, trap: { call: -0.07, bluff: -0.3 }, on: 0.05, off: 0.02, a: 0.02 } },
  // 突いてくる相手（測定用。画面やオンラインの卓には出さない。2026-12-05）。「自分から賭ける範囲に最強の手が少なく、チェックに罠が多い」相手を突く:
  // 自分から賭けてきたら、最強の手が少ないと読んで（tune.betCap）受けを広げ、ブラフのレイズと薄い価値のレイズを増やす。
  // チェックしてきたら、強い手が残っていると読んで（tune.chk を弱める）薄いバリューを打たず、ブラフも減らしてチェックで回す。
  prober: { label: '突き', desc: '賭ける範囲が弱い前提で上げ返し、チェックには罠を警戒する（測定用）', adj: {}, probe: { tune: { betCap: 0.8, capTop: 0.8, chk: [0.4, 2] }, xBluff: 0.12, xValue: 0.1, xCall: -0.04, chkValue: 0.06, chkBluff: -0.5 } },
  // 同じ突き方を、相手の「チェックした後に上げ返す / コールして勝つ」率を見て入れたり切ったりする版。普段は基準戦略どおり
  // （on / off = 切り替える閾値を「基準戦略どうしで測った率（exploit.js の REF_BY_N[2].xr）」からの差で書いたもの、a = 移動平均の重み。
  //  機会 = こちらがチェックの後に賭けた回り 1 回）。12-05 は絶対値 0.275 / 0.245 だった（当時の基準の率 0.265 から +0.01 / −0.02）。
  //  基準戦略を変えると率の基準も動く（12-06 に SLOW_VALUE を入れて 0.29 前後になり、ほぼいつも突く相手になっていた）ので、差で持つ（2026-12-06）
  prober2: { label: '突き（見て切り替え）', desc: '相手のチェックが罠だと読めたら突く（測定用）', adj: {}, probe: null, prober: { on: 0.01, off: -0.02, a: 0.01 } },
  // 3 ベットの突き（測定用。画面やオンラインの卓には出さない。2026-12-06、9 回目）。基準戦略に baseline.js の probe3 のずらしを足したもの:
  // x3bet = 1 人がレイズで入っただけの局面で、どの手でも 3 ベットする / f3bet = 入った後の 3 ベットに必ず降りる / c3bet = 必ず受ける
  x3bet: { label: '3 ベットばかり', desc: 'オープンにどの手でも 3 ベットする（測定用）', adj: { x3: 1 } },
  f3bet: { label: '3 ベットに降りる', desc: '入った後の 3 ベットに必ず降りる（測定用）', adj: { f3: 1 } },
  c3bet: { label: '3 ベットを受ける', desc: '入った後の 3 ベットを必ず受ける（測定用）', adj: { c3: 1 } },
  adaptive: { label: '適応型', desc: '相手の癖を数えて、少しずつ打ち方を変える', adj: {}, adaptive: true },
  // チルトする相手（測定用。画面やオンラインの卓には出さない。2026-12-07、チルトの 1 回目）。普段は基準戦略どおりで、
  // きっかけ（そのハンドで開始スタックの loss 以上を失った）の後 n ハンドだけ on のずらしで打つ（p = きっかけのうちチルトする割合）。
  // fake = きっかけ無しに、落ち着いているハンドごとにこの確率で n ハンド on を見せ、その後 trapN ハンドは trap で打つ（チルトと読んで合わせてきた相手を刈る）。
  // Bot.tilting（このハンドが on か）・Bot.tiltPhase（'tilt' / 'show' / 'trap' / null）が正解の印（tools/tilt.js が検出の当たり外れを数える）
  tiltLag: { label: 'チルト（荒れる）', desc: '大きく負けた後しばらく広く入り、賭けとブラフが増える（測定用）', adj: {}, tilt: { loss: 0.3, n: 15, p: 1, on: { open: 0.6, bluff: 1.4, value: -0.06, call: -0.06 } } },
  tiltCall: { label: 'チルト（降りない）', desc: '大きく負けた後しばらく広く入り、降りなくなる（測定用）', adj: {}, tilt: { loss: 0.3, n: 15, p: 1, on: { open: 0.4, call: -0.12, bluff: -0.3 } } },
  tiltRare: { label: 'チルト（ときどき）', desc: '大きく負けた後、3 回に 1 回ほどだけ荒れる（測定用）', adj: {}, tilt: { loss: 0.3, n: 15, p: 0.35, on: { open: 0.6, bluff: 1.4, value: -0.06, call: -0.06 } } },
  tiltFake: { label: 'チルトの偽装', desc: 'きっかけ無しに荒れて見せ、合わせてきた相手を固く受けて刈る（測定用）', adj: {}, tilt: { fake: 0.03, n: 8, trapN: 20, on: { open: 0.6, bluff: 1.4, value: -0.06, call: -0.06 }, trap: { call: 0.06, bluff: -0.9, value: -0.05 } } },
};

// 「チェックが罠か」の観測（STYLES.prober2 と tools/calibrate.js の基準値 xr が使う）。席 me から見て、相手がチェックし、
// すぐ me が賭けた回りごとに、相手のその回りの次の手が上げ返し、またはコールしてハンドに勝ったら 1、それ以外（降りた・コールして負けた）は 0
export function trapEvents(st, me) {
  const hs = st.history, out = [];
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    if (h.street === 0 || h.seat === me || h.type !== 'check') continue;
    const b = hs[i + 1];
    if (!b || b.street !== h.street || b.seat !== me || b.type !== 'raise') continue;
    const r = hs.slice(i + 2).find(x => x.street === h.street && x.seat === h.seat);
    if (!r) continue;
    out.push(r.type === 'raise' || (r.type === 'call' && st.result && st.result.net[h.seat] > 0) ? 1 : 0);
  }
  return out;
}

export class Bot {
  // opts.solve: 性格のずらしが無い CPU（バランス・適応型）は、リバーの 1 対 1 をその場で解いて打つ
  constructor(seat, style = 'gto', rng = Math.random, opts = {}) {
    this.seat = seat; this.style = style; this.rng = rng;
    this.solve = !!opts.solve && (style === 'gto' || style === 'adaptive');
    this.solveTurn = this.solve && !!opts.solveTurn;   // ターンも解く（秒単位かかる。画面では別スレッドに任せるので使わない）
    this.ex = STYLES[style].adaptive ? new Exploiter({ rng, ...(opts.exploiter || {}) }) : null;
    this.hands = 0;
    this.deviated = false;
    this.wanderK = opts.wander || 0;
    // 打つ手を引く乱数とは別の列にする（同じ札・同じ乱数で「ゆらぎあり / なし」を比べられるように）
    this.wRng = rng === Math.random ? Math.random : makeRng(9001 + seat);
    this.w = null;
  }

  // いまの性格のずらし（偽チルトは時期で変わる）
  base() {
    const s = STYLES[this.style];
    if (s.reader) return this.rd && this.rd.trap ? s.reader.trap : s.reader.bait;
    if (s.prober) return this.pr && this.pr.on ? s.probeOn || STYLES.prober.probe : s.adj;   // probeOn = 突くときのずらしの差し替え（tools/probe.js が相手に足すずらしを両方に入れるため）
    if (s.probe) return s.probe;
    if (s.tilt) return this.tz && this.tz.left > 0 ? s.tilt.on : this.tz && this.tz.trap > 0 ? s.tilt.trap : s.adj;
    if (!s.cycle) return s.adj;
    let t = this.hands % s.cycle.reduce((a, [, n]) => a + n, 0);
    for (const [adj, n] of s.cycle) { if (t < n) return adj; t -= n; }
    return s.adj;
  }

  beginHand(st) {
    this.deviated = false; this.hands++; this.memo = {};
    const tz = STYLES[this.style].tilt;
    if (tz) {
      // チルトする測定用の CPU。きっかけ・偽装の始まりを引く乱数は、打つ手の乱数とは別の列
      const z = this.tz || (this.tz = { left: 0, trap: 0, rng: this.rng === Math.random ? Math.random : makeRng(7001 + this.seat), tilts: 0, shows: 0 });
      if (tz.fake && z.left === 0 && z.trap === 0 && z.rng() < tz.fake) { z.left = tz.n; z.shows++; z.fakeOn = true; }
      this.tiltPhase = z.left > 0 ? (z.fakeOn ? 'show' : 'tilt') : z.trap > 0 ? 'trap' : null;
      this.tilting = z.left > 0;
    }
    const wk = this.wanderK || this.base().wander || 0;
    if (wk) {
      // 最初は定常分布から引き、以後は AR(1) で少しずつ動かす
      if (!this.w) this.w = { open: gaussian(this.wRng), bluff: gaussian(this.wRng), value: gaussian(this.wRng) };
      else for (const k in this.w) this.w[k] = WANDER_RHO * this.w[k] + Math.sqrt(1 - WANDER_RHO ** 2) * gaussian(this.wRng);
      this.wAdj = { open: wk * WANDER.open * this.w.open, bluff: wk * WANDER.bluff * this.w.bluff, value: wk * WANDER.value * this.w.value };
    } else this.wAdj = null;   // memo: 同じハンドの中で、解いた結果を次の判断に引き継ぐ入れ物
    if (this.ex) this.ex.beginHand(st.players.filter(p => !p.out && p.seat !== this.seat).map(p => p.seat));
  }

  // この局面で decide に渡す設定（搾取のずらし込み）。別スレッドで解くときは、これをそのまま送る
  options(st) {
    let base = this.base();
    if (this.wAdj) base = { ...base, open: (base.open || 0) + this.wAdj.open, bluff: (base.bluff || 0) + this.wAdj.bluff, value: (base.value || 0) + this.wAdj.value };
    this.curBase = base;   // 「基準と違う打ち方をしたか」は、ゆらぎ込みの基準と比べる
    // 測定用（2026-12-06、6 回目。既定なし）: adj.readBet = K で、3 人以上に配られたハンドの「賭けの読み」（TUNE_MW.betFloor）を、
    // 相手ごとに観測した賭けの頻度（exploit.js の OpponentModel の bet。基準値 REF_BY_N からの差、縮小推定 k0 30）でずらす。
    // 相手が基準より多く賭けるなら、賭けを弱く読む（betFloor を上げる）。ずらし幅は adj.readCap（既定 0.15）まで。全員が基準どおりなら今の読みと同じ
    if (base.readBet && st.players.filter(p => !p.out).length >= 3) {
      const vs = st.players.filter(p => !p.out && !p.folded && p.seat !== this.seat);
      let d = 0; for (const p of vs) { const m = this.rb && this.rb.get(p.seat); if (m) d += m.rate('bet', 30) - m.ref('bet'); }
      d /= Math.max(1, vs.length);
      const cap = base.readCap ?? 0.15, sh = Math.max(-cap, Math.min(cap, base.readBet * d));
      const bf = (base.tuneMw && base.tuneMw.betFloor) || TUNE_MW.betFloor;
      base = { ...base, tuneMw: { ...(base.tuneMw || {}), betFloor: bf.map(x => Math.max(0.02, Math.min(0.95, x + sh))) } };
    }
    this.active = false;
    if (!this.ex) return { adj: base, solve: this.solve };
    const e = this.ex.adjFor(st, this.seat);
    this.active = Object.keys(e.widen).length > 0;
    return { adj: { ...base, ...e, open: e.open + (base.open || 0), call: e.call + (base.call || 0), bluff: e.bluff + (base.bluff || 0), value: e.value + (base.value || 0) }, solve: this.solve };
  }

  // decide の結果から 1 手を引く。基準と違う打ち方になっていたら覚えておく
  pick(st, res) {
    if (this.active && !this.deviated && distance(res.actions, decide(st, this.seat, { adj: this.curBase || this.base(), rng: this.rng }).actions) > 0.25) this.deviated = true;
    const a = sampleAction(res.actions, this.rng);
    return { type: a.type, to: a.to, label: a.label };
  }

  // 別スレッドで解く値打ちがある局面か（1 対 1 のフロップかターン）
  wantsDeep(st) { return this.solve && (st.street === 1 || st.street === 2) && st.players.filter(p => !p.folded).length === 2; }

  act(st) {
    return this.pick(st, decide(st, this.seat, { ...this.options(st), rng: this.rng, solveTurn: this.solveTurn, budget: this.budget || 1200, memo: this.memo }));
  }

  endHand(st) {
    if (this.ex) this.ex.endHand(st, this.seat, this.deviated);
    const tz = STYLES[this.style].tilt;
    if (tz && this.tz) {
      const z = this.tz;
      if (z.left > 0) { z.left--; if (z.left === 0 && z.fakeOn) { z.trap = tz.trapN; z.fakeOn = false; } }
      else if (z.trap > 0) z.trap--;
      // きっかけ（偽装の型には無い）: このハンドで開始スタックの loss 以上を失った
      const ss = st.startStacks[this.seat];
      if (tz.loss && ss > 0 && -st.result.net[this.seat] / ss >= tz.loss && z.rng() < tz.p) { if (z.left === 0) z.tilts++; z.left = tz.n; }
    }
    if (this.base().readBet) {     // 上の readBet 用の観測（測定用）
      this.rb = this.rb || new Map();
      for (const p of st.players) if (p.seat !== this.seat && st.startStacks[p.seat] > 0) { if (!this.rb.has(p.seat)) this.rb.set(p.seat, new OpponentModel()); this.rb.get(p.seat).observe(st, p.seat); }
    }
    const r = STYLES[this.style].reader;
    if (r) {
      // 相手（1 対 1 を想定。複数いれば全員まとめて）の「チェックで回ってきて賭けた率」を移動平均で追う
      const rd = this.rd || (this.rd = { bet: REF_BY_N[2].bet, trap: false, traps: 0, trapHands: 0 });
      for (const h of st.history) if (h.seat !== this.seat && h.street > 0 && h.toCall === 0 && h.type !== 'post') rd.bet += r.a * ((h.type === 'raise' ? 1 : 0) - rd.bet);
      const d = rd.bet - REF_BY_N[2].bet;
      if (!rd.trap && d > r.on) { rd.trap = true; rd.traps++; } else if (rd.trap && d < r.off) rd.trap = false;
      if (rd.trap) rd.trapHands++;
    }
    const pz = STYLES[this.style].prober;
    if (pz) {
      // 相手がチェックし、こちらが賭けた回りで、相手が上げ返した / コールしてハンドに勝った = 1、降りた・コールして負けた = 0。その移動平均
      const ref = pz.ref ?? REF_BY_N[2].xr;
      const pr = this.pr || (this.pr = { rate: pz.start ?? ref, on: false, ons: 0, onHands: 0, n: 0 });
      for (const y of trapEvents(st, this.seat)) { pr.rate += pz.a * (y - pr.rate); pr.n++; }
      if (!pr.on && pr.rate > ref + pz.on) { pr.on = true; pr.ons++; } else if (pr.on && pr.rate < ref + pz.off) pr.on = false;
      if (pr.on) pr.onHands++;
      pr.hands = (pr.hands || 0) + 1; pr.sum = (pr.sum || 0) + pr.rate;
    }
  }
}
