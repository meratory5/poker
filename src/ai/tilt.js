// チルトの読み（2026-12-07、チルトの 1 回目）。設計は docs/GTOは計算できるか.md の「チルトの読みの設計」。
// チルト = 直前の出来事（大負け・連敗）の後しばらく、ふだんの自分からずれる（広く入る・降りなくなる・賭けが増える）こと。
// ここでは「いまチルトしている見込み q」を、きっかけ（事前の見込み）× 短い窓の行動（尤度比）のベイズの事後確率で出す。
// 打ち方への反映（上限付きの上乗せ）は exploit.js の Exploiter が行う。src/core は触らず、履歴と結果だけから数える。

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// 既定の係数。どれも経験則で、tools/tilt.js で当たり外れを測って決める
export const TILT = {
  piT: 0.35,       // きっかけの後 win ハンドの間の事前の見込み
  pi0: 0.03,       // きっかけ無しの事前の見込み（偽装・きっかけの見えないチルトも少しは拾う）
  win: 15,         // 窓の長さ（ハンド）
  loss: 0.3,       // 大負け = 開始スタックのこの割合以上を失った
  streakBB: 5,     // 連敗に数える負け（bb）
  streak: 3,       // 連敗のきっかけになる回数
  minHands: 20,    // 「ふだん」を知るのに要る長期の観測
  vMul: 0.5, vCap: 0.4,   // チルトの参加率 = p + min(vMul·p, vCap·(1−p))
  fMul: 0.7,       // チルトの降りる率 = p × fMul
  aShift: 0.15,    // 賭けが増える型の賭け率 = p + aShift·(1−p)
  llrMax: 4,       // 尤度比（対数）の合計の打ち切り
};

// 1 ハンドの中の、席 seat の行動を数える（OpponentModel.observe と同じ数え方）
export function handFeatures(st, seat) {
  const f = { vpip: 0, facedPre: 0, foldPre: 0, facedBet: 0, foldBet: 0, betOpp: 0, bet: 0 };
  let raises = 0;
  for (const h of st.history) {
    if (h.type === 'post') continue;
    if (h.seat !== seat) { if (h.street === 0 && h.type === 'raise') raises++; continue; }
    if (h.street === 0) {
      if (h.type === 'call' || h.type === 'raise') f.vpip = 1;
      if (raises > 0 && h.toCall > 0) { f.facedPre++; if (h.type === 'fold') f.foldPre++; }
      if (h.type === 'raise') raises++;
    } else if (h.toCall > 0) { f.facedBet++; if (h.type === 'fold') f.foldBet++; }
    else { f.betOpp++; if (h.type === 'raise') f.bet++; }
  }
  const ss = st.startStacks[seat];
  f.netBB = st.result.net[seat] / st.bb;
  f.lossFrac = ss > 0 ? -st.result.net[seat] / ss : 0;
  return f;
}

// 2 値の出来事 k 回中 y 回の対数尤度比 log P(.|p1) / P(.|p0)
const llr = (y, k, p0, p1) => {
  if (!k) return 0;
  p0 = clamp(p0, 0.02, 0.98); p1 = clamp(p1, 0.02, 0.98);
  return y * Math.log(p1 / p0) + (k - y) * Math.log((1 - p1) / (1 - p0));
};

export class TiltModel {
  constructor(opts = {}) {
    this.o = { ...TILT, ...opts };
    this.hist = [];          // 直近 win ハンドの handFeatures
    this.since = Infinity;   // きっかけの後に見たハンドの数（きっかけのハンド自身は数えない）
    this.streakN = 0;
    this.trust = 1;          // 損切りで上がる。事前の見込み π_T をこれで割る
    this.trig = null;        // 最後のきっかけ { kind: 'loss' | 'streak', netBB }
  }

  // ハンドの終わりに 1 回（そのハンドに席があったとき）
  observe(st, seat) {
    const o = this.o, f = handFeatures(st, seat);
    this.hist.push(f); if (this.hist.length > o.win) this.hist.shift();
    this.since++;
    this.streakN = f.netBB <= -o.streakBB ? this.streakN + 1 : f.netBB > 0 ? 0 : this.streakN;
    if (f.lossFrac >= o.loss) { this.since = 0; this.trig = { kind: 'loss', netBB: f.netBB }; this.streakN = 0; }
    else if (this.streakN >= o.streak) { this.since = 0; this.trig = { kind: 'streak', netBB: f.netBB }; this.streakN = 0; }
    return f;
  }

  // 証拠にするハンド（きっかけの後のハンド。きっかけが古いか無ければ直近 win ハンド）
  window() {
    const o = this.o;
    if (this.since < o.win) return this.since ? this.hist.slice(-this.since) : [];
    return this.hist;
  }

  // いまチルトしている見込み q と、窓の中身。long = 本人の長期の OpponentModel
  posterior(long) {
    const o = this.o;
    if (!long || long.n < o.minHands) return { q: 0, prior: 0, llr: 0, w: null };
    const trig = this.since < o.win;
    const prior = trig ? o.piT / this.trust : o.pi0;
    const ws = this.window(), w = { n: ws.length, vpip: 0, facedPre: 0, foldPre: 0, facedBet: 0, foldBet: 0, betOpp: 0, bet: 0 };
    for (const f of ws) for (const k in w) if (k !== 'n') w[k] += f[k];
    // ふだんの率（本人の長期、基準値に縮めたもの）
    const p = { vpip: long.rate('vpip'), foldPre: long.rate('foldPre'), foldBet: long.rate('foldBet'), bet: long.rate('bet') };
    const v1 = p.vpip + Math.min(o.vMul * p.vpip, o.vCap * (1 - p.vpip));
    const common = llr(w.vpip, w.n, p.vpip, v1) + llr(w.foldPre, w.facedPre, p.foldPre, p.foldPre * o.fMul) + llr(w.foldBet, w.facedBet, p.foldBet, p.foldBet * o.fMul);
    // 賭けが増える型と増えない型の混合（等分）
    const aggr = llr(w.bet, w.betOpp, p.bet, p.bet + o.aShift * (1 - p.bet));
    const mix = Math.log(0.5 * Math.exp(aggr) + 0.5);
    const L = clamp(common + mix, -o.llrMax, o.llrMax);
    const lp = Math.log(prior / (1 - prior)) + L;
    return { q: 1 / (1 + Math.exp(-lp)), prior, llr: L, w, p, trig };
  }

  // 窓の中の率を本人の長期の率に k 回ぶん縮めたときのずれ（反応の中身に使う）
  shifts(post, k = 6) {
    const { w, p } = post;
    if (!w) return { foldPre: 0, foldBet: 0, bet: 0, vpip: 0 };
    const sh = (y, n, p0) => (y + k * p0) / (n + k) - p0;
    return { vpip: sh(w.vpip, w.n, p.vpip), foldPre: sh(w.foldPre, w.facedPre, p.foldPre), foldBet: sh(w.foldBet, w.facedBet, p.foldBet), bet: sh(w.bet, w.betOpp, p.bet) };
  }
}

// 人の自分のチルトの振り返り用のデータ（画面は別の担当。2026-12-07 の時点では画面から呼んでいない）。
// hands = 人の席のハンドの記録を古い順に並べたもの。1 件 = {
//   netBB: そのハンドの損得（bb）, lossFrac: 開始スタックに対する負けの割合（負けなら正）,
//   vpip: 自分から参加したか（0/1）, vpipBase: 基準戦略（ヒント）が最初の判断で参加する確率（降りる以外の頻度の合計）,
//   folds: 降りた回数（レイズ・ベットを受けた判断のうち）, foldsBase: 同じ判断で基準戦略が降りる頻度の合計,
//   faced: レイズ・ベットを受けた判断の数, match: ヒントとの一致の度合いの合計（任意）, decisions: 判断の数（任意） }
// 返すもの: きっかけ（大負け・連敗）の後の窓（最大 win ハンド）で、実際の参加・降りる回数と基準戦略の期待値、
// その差が運の揺れ（2 項分布の標準偏差）の何倍か、と画面に出す文の案。きっかけが無ければ null。
export function selfTiltReport(hands, opts = {}) {
  const o = { ...TILT, ...opts };
  // きっかけは最後のもの。ただし後ろに 1 ハンドも無いきっかけ（ゲームの最後のハンド。飛んだハンドは必ず大負けになる）は飛ばし、その前のきっかけを見る
  // （2026-12-16、終了画面につないだときに直した。前は最後のハンドで飛ぶと、その前に大負けがあっても null だった）
  let start = -1, streakN = 0, kind = null, trigNet = 0;
  hands.forEach((h, i) => {
    streakN = h.netBB <= -o.streakBB ? streakN + 1 : h.netBB > 0 ? 0 : streakN;
    const k = (h.lossFrac || 0) >= o.loss ? 'loss' : streakN >= o.streak ? 'streak' : null;
    if (!k) return;
    streakN = 0;
    if (i + 1 < hands.length) { start = i + 1; kind = k; trigNet = h.netBB; }
  });
  if (start < 0) return null;
  const ws = hands.slice(start, start + o.win);
  const sum = k => ws.reduce((s, h) => s + (h[k] || 0), 0);
  const vpipVar = ws.reduce((s, h) => s + (h.vpipBase || 0) * (1 - (h.vpipBase || 0)), 0);
  const vp = sum('vpip'), vpE = sum('vpipBase');
  const fd = sum('folds'), fdE = sum('foldsBase'), faced = sum('faced');
  const foldVar = faced ? fdE * Math.max(0, 1 - fdE / faced) : 0;
  const z = (x, e, v) => (v > 0 ? (x - e) / Math.sqrt(v) : 0);
  const r = {
    kind, trigNetBB: trigNet, start, hands: ws.length,   // start = 窓の最初のハンドの位置（hands の添字。きっかけのハンドは start − 1）
    vpip: vp, vpipBase: vpE, vpipZ: z(vp, vpE, vpipVar),
    faced, folds: fd, foldsBase: fdE, foldZ: z(fd, fdE, foldVar),
    match: ws.some(h => h.decisions) ? sum('match') / Math.max(1, sum('decisions')) : null,
  };
  // 運の揺れの 2 倍を超えたときだけ「見込み」として文にする（数ハンドの偏りで決めつけない）
  const lines = [];
  const what = kind === 'loss' ? `大きく負けた（${Math.round(-trigNet)}bb）後` : '続けて負けた後';
  if (r.vpipZ >= 2) lines.push(`${what}の ${r.hands} ハンドで ${vp} 回参加しています（基準戦略ならおよそ ${vpE.toFixed(1)} 回）。ふだんより広く入っている見込みがあります`);
  if (r.foldZ <= -2) lines.push(`${what}、賭けを受けた ${faced} 回のうち降りたのは ${fd} 回です（基準戦略ならおよそ ${fdE.toFixed(1)} 回）。降りなくなっている見込みがあります`);
  if (r.vpipZ <= -2) lines.push(`${what}の ${r.hands} ハンドで参加は ${vp} 回です（基準戦略ならおよそ ${vpE.toFixed(1)} 回）。縮こまっている見込みがあります`);
  r.lines = lines;
  return r;
}

// selfTiltReport に渡す 1 ハンドぶんの記録を、画面の判断の記録から作る（2026-12-16。画面 web/app.js の終了画面から呼ぶ）。
// fin = ハンドの終わりの局面（startStacks・result.net・bb があればよい）、decs = 人の判断を古い順に [{ st 判断の直前の局面, a 選んだ手, base 基準戦略の答え（decide の戻り値）}]。
// base が無い判断（計算できなかった）は数えない（片方だけ数えると、実際と基準の比べがずれるため）。
// - vpip / vpipBase: そのハンドのプリフロップの最初の判断で、コールかレイズを選んだか / 基準戦略がコールかレイズを選ぶ確率
// - faced / folds / foldsBase: レイズ・ベットを受けた判断（プリフロップはブラインドより上がっているとき、フロップ以降は払う額があるとき）の数 / 降りた数 / 基準戦略が降りる確率の合計
// - match / decisions: ヒントとの一致の度合い（選んだ手の頻度 ÷ 第一候補の頻度。画面の「ヒントとの一致」と同じ）の合計 / 判断の数
export function selfHandRecord(fin, seat, decs) {
  const ss = fin.startStacks[seat], net = fin.result.net[seat];
  const r = { netBB: net / fin.bb, lossFrac: ss > 0 ? Math.max(0, -net / ss) : 0, vpip: 0, vpipBase: 0, folds: 0, foldsBase: 0, faced: 0, match: 0, decisions: 0 };
  let firstPre = true;
  for (const d of decs) {
    const st = d.st, isFirstPre = st.street === 0 && firstPre;
    if (st.street === 0) firstPre = false;
    if (!d.base || !d.base.actions || !d.base.actions.length) continue;
    const by = {};
    for (const x of d.base.actions) by[x.type] = (by[x.type] || 0) + x.prob;
    const type = d.a.type;
    if (isFirstPre) { r.vpip = type === 'call' || type === 'raise' ? 1 : 0; r.vpipBase = (by.call || 0) + (by.raise || 0); }
    const me = st.players[seat], toCall = Math.max(0, st.currentBet - me.bet);
    if (toCall > 0 && (st.street > 0 || st.currentBet > st.bb)) { r.faced++; if (type === 'fold') r.folds++; r.foldsBase += by.fold || 0; }
    const best = Math.max(...Object.values(by));
    r.match += best > 0 ? (by[type] || 0) / best : 0; r.decisions++;
  }
  return r;
}
