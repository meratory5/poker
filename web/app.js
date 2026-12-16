// 画面。ルールは src/core、CPU とヒントは src/ai にあり、ここは見せることと入力を受けることだけをする
import { RANKS } from '../src/core/cards.js';
import { handName } from '../src/core/evaluator.js';
import { applyAction, legalActions, potOf, seatsAfter } from '../src/core/game.js';
import { createTournament, startHand, endHand, isOver, blindsOf, levelOf, placings, prizeShares } from '../src/core/tournament.js';
import { decide, labelOf, ICMPF_MAXBB } from '../src/ai/baseline.js';
import { primeIcmPf, hasIcmPf } from '../src/ai/icmpf.js';
import { Bot, STYLES } from '../src/ai/bot.js';
import { OpponentModel } from '../src/ai/exploit.js';
import { PAYOUTS } from '../src/ai/icm.js';
import { selfHandRecord, selfTiltReport } from '../src/ai/tilt.js';
import { loadDrill, drillSummary } from '../src/ai/drill.js';
import { loadProgress, saveProgress, clearProgress, upsertGame, modelSnapshot, restoreModel, summary, trendPoints, sparkSvg } from './progress.js';

const $ = id => document.getElementById(id);
let HUMAN = 0;      // 自分の席（オンラインではサーバーが決める）
let online = null;  // オンライン対戦中の接続の情報
// serverless = サーバーが無いと分かった（静的なページ）。serverSeen = このページを開いてから 1 度でも一覧が取れた
let serverless = false, serverSeen = false;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const NAMES = ['ハル', 'ミオ', 'レン', 'ソラ', 'カイ'];
const SUIT = ['♣', '♦', '♥', '♠'], SUITCLS = ['c', 'd', 'h', 's'];
const SRC = { nash: '均衡（計算済み）', solved: '均衡（その場で計算）', presolved: '均衡（縮めたゲームで計算済み）', offtree: '均衡（小さなゲームをその場で計算）', icmpf: '均衡の近似（ICM 込みでその場で計算）', pair6: '均衡の近似（レイズした人と自分の 2 人に絞って計算済み）', pushfold: '均衡表からの近似', heuristic: '近似（経験則）' };
// 出どころの札の種類。1 対 1・12〜25bb で表に無い額のレイズを受けた局面（src/ai/offtree.js）は、表と同じ presolved で返るが、
// 中身はその場で解いた小さなゲームなので札と説明を分ける（2026-12-06。前は「縮めたゲームで計算済み」「賭け額を 1 種類ずつに絞り」と出ていた）
// 3 人以上・賞金の圧あり・全員 10bb 以下のプッシュ/フォールド（src/ai/icmpf.js）も、返るのは pushfold だが中身はその場で ICM のゲームを解いた答えなので分ける
// （2026-12-06、8 回目の画面の確認。前は「均衡表からの近似」「1 対 1 の均衡表を 3 人以上の卓に当てはめた近似です」と出ていた）
// 4〜6 人卓・24bb より深い「1 人がレイズで入った後」（src/data/pair6.js の組の表）も、返るのは presolved（table6）だが、中身は入った人の範囲を固定した
// 2 人のゲームの解なので分ける（2026-12-06、9 回目の画面の確認。前は「最初に入る範囲を…解いた表です」と出ていた）
const srcKey = info => (info.offTree ? 'offtree' : info.icmPf ? 'icmpf' : info.pair6 ? 'pair6' : info.source);
// 欄の下の説明文の種類。3〜6 人卓の最初に入る範囲の表（table6）は札は presolved のまま、説明だけ別
const noteKey = info => (info.table6 && !info.pair6 ? 'presolved6' : srcKey(info));
const SRC_NOTE = {
  nash: 'プッシュかフォールドだけに絞った 1 対 1 のゲームを解いた結果です。',
  solved: 'この局面（1 対 1 のフロップ・ターン・リバー）を、ベット額を数種類に絞ってその場で解いた結果です。双方のレンジは履歴からの推定（経験則）です。',
  presolved: '1 対 1 のプリフロップを、賭け額を 1 種類ずつに絞り、フロップ以降は「勝率のうち取れる割合」で近似して解いた結果です。近似の範囲では均衡ですが、本物のゲームの均衡そのものではありません。',
  offtree: '表に無い額のレイズを受けた局面を、こちらは「降りる・受ける・オールイン」、相手は「降りる・受ける」だけの小さなゲームにして、その場で解いた結果です。相手がどの手でその額に上げてきたかは表から読み（読み方は上の理由の行）、受けた後は「勝率のうち取れる割合」で近似しています。近似の範囲では均衡ですが、本物のゲームの均衡そのものではありません。',
  presolved6: '3〜6 人卓のプリフロップで最初に入る範囲を、賭け額を絞り、3 人目は入らない・フロップ以降は勝率で近似、と縮めたゲームを解いた表です（実戦の計測に合わせて調整したもの）。本物のゲームの均衡そのものではありません。',
  pair6: '4〜6 人卓で 1 人がレイズで入った後の局面を、入った人の範囲を「最初に入る範囲」の表で固定し、ほかの人は降りたものとして、入った人と後ろの 1 人だけの 2 人のゲーム（降りる・コール・3 ベット・4 ベット。額は表で決めたものだけ）にして解いた表です。フロップ以降は「勝率のうち取れる割合」で近似しています。近似の範囲では均衡ですが、本物のゲームの均衡そのものではありません。',
  icmpf: '全員がプッシュかフォールドの深さの 3 人以上の卓で、各自のスタックのまま、賞金の取り分（ICM）で測った「最初に入る人はオールインか降りる・後ろは受けるか降りる（誰かが受けたら残りは降りる）」のゲームを、最良応答の繰り返しでその場で解いた結果です（40 回で打ち切った近似。スタックを 0.5bb に丸めた並びごとに覚えます）。本物のゲームの均衡そのものではありません。',
  pushfold: '1 対 1 の均衡表を 3 人以上の卓に当てはめた近似です。',
  heuristic: 'レンジの推定・勝率・ポットオッズから組んだ近似で、ソルバーの解ではありません。',
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmt = n => n.toLocaleString('ja-JP');
const pc = x => `${Math.round(x * 100)}%`;
// 「10% 未満で選ぶ手」を出すところは切り捨てで出す（四捨五入だと 9.9% が「10%」になり、10% 未満の一覧と食い違った）
const pcLow = x => `${Math.floor(x * 100 + 1e-9)}%`;

let T, H, bots, names, shown, said, settled, hint, pending, nextResolve, la, raiseTo, gameId = 0;
let score, myModel, saidStreet;
// 自分の番のヒントの状態（相手が 1 人のフロップ以降だけ）: { prov 仮の答え（フロップ・ターンは経験則、リバーは無し）, final 解, waiting 解いている途中か,
// changed 替わったときに何が替わったかの文, entry 判定（解き終わる前に打ったら、解で付け直す）, rec 振り返りの記録 }。自分が打つと turnHint は空にするが、計算は裏で続ける
let turnHint = null;
const unsettled = new Set();     // 打った後もまだ解いている局面（判定・振り返り・復習の一覧を、解き終わったら付け直す）
let reviewRedraw = null;         // 振り返りを開いている間だけ、描き直す口
// カードが動くのは「新しく出た札」だけ（配られた手札・めくられたボード・ショーダウンで開いた手）。描き直しのたびには動かさない
let setRaise = null;   // レイズ額を動かす口（自分の番で、額を選べるときだけ）
// curNo = 画面に出しているハンドの番号（0 から）。T.handNo はハンドの終わりに進む（CPU 戦）・オンラインでは 1 から数える handId が入るので、表示には使わない
let curNo = 0;
let handKey = 0, drawn = { key: -1, board: 0, reveal: false }, lastSeat = -1;
// 進行の速さ: [CPU が打つ前の間, CPU が打った後に見せる間]（ミリ秒）。自分が降りた後は 0.6 倍
const SPEEDS = { slow: [800, 1300], normal: [500, 900], fast: [220, 320] };
const pace = () => { const t = SPEEDS[$('speed').value] || SPEEDS.normal, k = H && (H.players[HUMAN].folded || H.players[HUMAN].out) ? 0.6 : 1; return [t[0] * k, t[1] * k]; };
let misses = [];                 // このゲームで、ヒントではほぼ選ばない手（10% 未満）を打った局面
let records = [], snap = null;   // このハンドで自分が判断した局面の記録（振り返り用）

// ゲームをまたいで残す記録（web/progress.js。2026-12-16）。CPU 戦だけ数える（オンラインはヒントが無く、一致を数えないため）。
// localStorage が使えない窓（プライベートブラウズの一部など）でも遊べるよう、読み書きの失敗は progress.js の側で飲み込む
const STORE = { getItem: k => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v), removeItem: k => localStorage.removeItem(k) };
let progress = loadProgress(STORE);
let lifeModel = restoreModel(new OpponentModel(), progress.model);   // 通算の「あなたの傾向」
let gameRec = null;              // このゲームの記録（毎ハンドの終わりと終了画面で書く。途中でやめたゲームも残る）
let tiltLog = [];                // このゲームの人のハンドの記録（終了画面の「負けた後の打ち方」。src/ai/tilt.js の selfTiltReport に渡す）

// ソルバー（1 対 1 のフロップ・ターン・リバー）は本体ではなく Worker で走らせる。本体で解くと、その間（リバーで最大 1.1 秒）画面が固まった。
// Worker は 2 本: CPU の手（cpuSolver。1 手ずつ順に来る）と、人のヒント（hintSolver。自分の番・付け直し・振り返り）。
// 1 本に相乗りさせていた頃は、ヒントを解いている 3 秒のあいだ CPU の手がその後ろに並んで待たされた。
// 仕事は本体の側で並べ、Worker には 1 件ずつ渡す（優先度の高い順、同じなら新しい順）。局面は出した時点で写しておく（並んでいる間に H が進むため）
// 1 件が HANG_MS たっても返らなければ固まったとみなす（解く時間は長くて 3 秒台。2026-12-06 に、何も返さない Worker で CPU の番が止まったままになるのを見て足した）
const HANG_MS = 10000, MAX_HANGS = 2;
function makeSolver() {
  let w = null, cur = null, dead = false, seq = 0, hangs = 0, timer = null;
  const q = [];
  const finish = (job, res) => { if (job) job.done(res); };
  const failAll = () => { dead = true; clearTimeout(timer); const all = [cur, ...q.splice(0)]; cur = null; if (w) w.terminate(); w = null; for (const j of all) finish(j, null); };
  const boot = () => {
    w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = e => { clearTimeout(timer); const j = cur; cur = null; if (j && j.id === e.data.id) finish(j, e.data.error ? null : e.data.res); pump(); };
    // Worker ごと落ちた（読み込めない・中で例外）: 待っている仕事は全部 null で返し、以後は呼び手が本体で計算する
    w.onerror = failAll;
  };
  // 固まった（返事が無い）: その 1 件は null で返し、Worker を作り直して続ける。MAX_HANGS 回で、落ちたときと同じく以後は本体で計算する
  const hung = () => {
    if (++hangs >= MAX_HANGS) { failAll(); return; }
    const j = cur; cur = null; w.terminate(); w = null; finish(j, null); pump();
  };
  const pump = () => {
    if (cur || !q.length || dead) return;
    if (!w) boot();
    q.sort((a, b) => b.prio - a.prio || b.id - a.id);
    cur = q.shift();
    w.postMessage({ id: cur.id, st: cur.st, seat: cur.seat, opts: cur.opts });
    clearTimeout(timer); timer = setTimeout(hung, HANG_MS);
  };
  return {
    // 返すのは { p: Promise<結果 | null> }。null = 解けなかった（Worker が落ちた・取り下げた）
    submit(st, seat, opts, prio = 0) {
      let done; const p = new Promise(r => (done = r));
      const job = { id: ++seq, st: structuredClone(st), seat, opts, prio, done, p };
      if (dead) { done(null); return job; }
      q.push(job); pump();
      return job;
    },
    // 新しいゲーム・オンラインへ移るとき: 走っている仕事ごと Worker を捨てる（次に要るときに作り直す）。前のゲームの計算が積み上がらないように
    reset() {
      if (!cur && !q.length) return;
      const all = [cur, ...q.splice(0)]; cur = null; clearTimeout(timer);
      if (w) w.terminate(); w = null;
      for (const j of all) finish(j, null);
    },
    get size() { return q.length + (cur ? 1 : 0); },
  };
}
const cpuSolver = makeSolver(), hintSolver = makeSolver();
const solvesHere = st => st.street >= 1 && st.players.filter(p => !p.folded).length === 2;   // decide がソルバーを使う場面（相手が 1 人のフロップ以降）
// 浅い多人数のプッシュ/フォールド（src/ai/icmpf.js。3 人以上・賞金が 2 人以上に出る卓・2 番目に大きいスタックが 10bb 以下）は、ハンドの始めに
// cpuSolver の Worker で解いて本体の覚え（primeIcmPf）に入れ、最初の判断の前に待つ。本体で解くと、そのハンドで最初に打つ人の 1 手が 1 回止まる
// （画面で測って 6 人で最大 143ms、node で裏が CPU 100% のとき 117〜264ms。2026-12-06、8 回目の画面の確認。docs/仕様書.md 3 章）。
// 待つのは WARM_WAIT_MS まで。Worker が落ちた・遅いときは、本体の decide がこれまでどおり自分で解く（答えは同じ）
const WARM_WAIT_MS = 800;
function warmIcmPf(st) {
  const pay = PAYOUTS[st.n] || [1];
  if (pay.length < 2 || st.players.filter(p => !p.out).length < 3) return null;
  const S = seatsAfter(st, st.bbSeat).map(s => st.startStacks[s] / st.bb);   // baseline.js の icmPf と同じ並び（打つ順）
  if (S.slice().sort((a, b) => b - a)[1] > ICMPF_MAXBB || hasIcmPf(S, pay)) return null;
  const p = cpuSolver.submit(st, 0, { icmPf: { S, pay } }, 1).p.then(r => primeIcmPf(S, pay, r));
  return Promise.race([p, sleep(WARM_WAIT_MS)]);
}
let nPlayers = 6;

const cardHtml = (c, cls = '') => `<div class="card ${SUITCLS[c & 3]} ${cls}"><b>${RANKS[c >> 2] === 'T' ? '10' : RANKS[c >> 2]}</b><i>${SUIT[c & 3]}</i></div>`;
const backHtml = cls => `<div class="card back ${cls}"></div>`;
const seatXY = i => { const a = Math.PI / 2 + (2 * Math.PI * ((i - HUMAN + T.n) % T.n)) / T.n; return [50 + 43 * Math.cos(a), 50 + 41 * Math.sin(a)]; };

function log(text, cls = '') {
  const d = document.createElement('div');
  d.className = cls; d.textContent = text;
  $('log').append(d); $('log').scrollTop = 1e9;
  return d;
}

function positions() {
  const order = seatsAfter(H, H.bbSeat), pos = {};
  const label = ['BB', 'SB', 'BTN', 'CO', 'HJ', 'UTG', 'UTG'];
  order.forEach((s, i) => { pos[s] = order.length === 2 && s === H.sbSeat ? 'BTN' : label[order.length - 1 - i]; });
  return pos;
}

function render() {
  // 上の行はいま見せているハンドのもの（直す前は、ハンドの終わりの画面で次のハンドの番号・人数が出ていた。オンラインでは番号が 1 つずれていた）
  const [sb, bb] = [H.sb, H.bb], left = T.handsPerLevel - (curNo % T.handsPerLevel);
  $('status').innerHTML = `レベル <b>${levelOf({ ...T, handNo: curNo }) + 1}</b>　ブラインド <b>${sb}/${bb}</b>　ハンド <b>${curNo + 1}</b>　残り <b>${H.startStacks.filter(x => x > 0).length}</b> 人　<span>あと ${left} ハンドでブラインド上昇</span>　<span>賞金 ${(PAYOUTS[T.n] || [1]).map((x, i) => `${i + 1} 位 ${Math.round(x * 100)}%`).join(' / ')}</span>`;
  const reveal = H.done && H.result.showdown, pos = positions();
  if (drawn.key !== handKey) drawn = { key: handKey, board: 0, reveal: false, fresh: true };
  const nw = drawn.fresh ? ' new' : '', nwOpen = reveal && !drawn.reveal ? ' new' : '';
  // 直前のアクションの札は、同じ札を描き直すたびに飛び出す動きをやり直さない（1 回のアクションで render が 2 回走り、札が 2 回出たように見えていた）
  const popKey = `${lastSeat}|${shown}|${said[lastSeat] || ''}`;
  let html = '';
  for (const p of H.players) {
    const [x, y] = seatXY(p.seat), me = p.seat === HUMAN;
    const stack = H.done && !settled ? p.stack - H.result.payout[p.seat] : p.stack;
    const cls = ['seat', me && 'me', p.out && 'out', !p.out && p.folded && 'folded', H.toAct === p.seat && 'acting', settled && H.result.net[p.seat] > 0 && 'winner'].filter(Boolean).join(' ');
    let cards = '';
    // オンラインでは他人の手札は届かない（hole が無い）ので、裏向きで描く
    if (!p.out && !(p.folded && !me) && H.startStacks[p.seat] > 0) cards = p.hole && (me || reveal) ? p.hole.map(c => cardHtml(c, me ? nw : 'sm' + nwOpen)).join('') : backHtml('sm' + nw) + backHtml('sm' + nw);
    const style = online ? online.tags[p.seat] : p.seat === HUMAN ? '' : STYLES[bots[p.seat].style].label;
    // 左右の席は卓の幅が狭いと外にはみ出すので、席の半分の幅だけ内側に寄せる（--sw は style.css の席の幅）
    html += `<div class="${cls}" style="left:clamp(calc(var(--sw) / 2), ${x}%, calc(100% - var(--sw) / 2));top:${y}%"><div class="cards">${cards}</div>
      <div class="plate">${pos[p.seat] ? `<span class="pos ${pos[p.seat] === 'BTN' ? 'btn' : ''}">${pos[p.seat]}</span>` : ''}
      <span class="name">${esc(names[p.seat])}</span><span class="tag">${style}</span>
      <span class="stack">${p.out ? '脱落' : `${fmt(stack)}<small>${(stack / bb).toFixed(0)}bb</small>`}</span></div>
      <div class="said${p.seat === lastSeat && !H.done ? ' last' + (popKey === drawn.pop ? ' still' : '') : ''}">${p.allIn && !p.folded ? 'オールイン' : said[p.seat] || ''}</div></div>`;
    if (p.bet > 0 && !H.done) html += `<div class="chip" style="left:${50 + (x - 50) * 0.56}%;top:${50 + (y - 50) * 0.5}%">${fmt(p.bet)}</div>`;
  }
  $('seats').innerHTML = html;
  $('board').innerHTML = H.board.slice(0, shown).map((c, i) => cardHtml(c, i >= drawn.board ? 'new' : '')).join('');
  drawn.pop = H.done ? null : popKey;
  drawn.board = shown; drawn.fresh = false; if (reveal) drawn.reveal = true;
  $('pot').innerHTML = settled ? '' : `ポット <b>${fmt(potOf(H))}</b>`;
  renderActions(); renderHint();
}

let holdTimer = 0;
const stopHold = () => { clearTimeout(holdTimer); holdTimer = 0; };
addEventListener('pointerup', stopHold); addEventListener('blur', stopHold);

function renderActions() {
  const el = $('actions');
  if (nextResolve) {
    // CPU 戦で自分が飛んだ後は、卓が終わるまで観戦できる（「次のハンド」で続き、「退席する」で順位の画面へ）。直す前は飛んだ時点で終了画面になった
    const canLeave = !online && T.stacks[HUMAN] <= 0 && !isOver(T);
    el.innerHTML = `${canLeave ? '<span class="wait">あなたは脱落しました。このまま観戦できます。</span>' : ''}<div class="row"><button class="act next" id="b-next">次のハンド<kbd>Space</kbd></button>${canLeave ? '<button class="act" id="b-leave">退席する</button>' : ''}${records.length ? '<button class="act" id="b-review">このハンドを振り返る<kbd>V</kbd></button>' : ''}</div>`;
    $('b-next').onclick = () => nextResolve();
    if ($('b-leave')) $('b-leave').onclick = () => { leftTable = true; nextResolve(); };
    if ($('b-review')) $('b-review').onclick = review;
    return;
  }
  if (!pending) {
    setRaise = null;
    // オンラインで飛んだ後も、卓が終わるまで画面は届き続ける（観戦）。直す前は「次のハンドを待っています…」と出て、まだ打てるように見えた
    const outNow = online && H.startStacks[HUMAN] <= 0, busted = online && H.done && H.players[HUMAN].stack <= 0;
    el.innerHTML = `<span class="wait">${outNow || busted ? 'あなたは脱落しました。卓が終わるまで観戦できます（「新しいゲーム」で抜けます）。' : ''}${H.done ? (online && !busted ? '次のハンドを待っています…' : '') : `${outNow ? '　' : ''}${!online && H.startStacks[HUMAN] <= 0 ? '観戦中　' : ''}${esc(names[H.toAct] ?? '')} の番…`}</span>`;
    return;
  }
  const me = H.players[HUMAN], pot = potOf(H);
  const raiseLabel = () => (raiseTo >= la.maxTo ? `オールイン ${fmt(la.maxTo)}` : `${H.currentBet === 0 ? 'ベット' : 'レイズ'} ${fmt(raiseTo)}`);
  let h = '<div class="row">';
  if (la.canFold) h += `<button class="act fold" id="b-fold">フォールド<kbd>F</kbd></button>`;
  h += la.canCheck ? `<button class="act call" id="b-call">チェック<kbd>C</kbd></button>` : `<button class="act call" id="b-call">コール ${fmt(la.toCall)}<kbd>C</kbd></button>`;
  if (la.canRaise) h += `<button class="act raise" id="b-raise"><span id="raise-label">${raiseLabel()}</span><kbd>R</kbd></button>`;
  h += '</div>';
  if (online) h += '<span class="wait" id="clock"></span>';
  if (la.canRaise && la.maxTo > la.minTo) {
    // 額の決め方: 割合のボタン（数字キー 1〜6）、−/＋（10 点ずつ、押しっぱなしで連続。矢印キーとホイールも 10 点、Shift で 1bb ずつ）、数字を直接打つ、棒、マウスのホイール
    h += `<div class="row sizes">${[['min', '最小'], ['0.33', '1/3'], ['0.5', '1/2'], ['0.66', '2/3'], ['1', 'ポット'], ['max', 'オールイン']].map(([f, t], i) => `<button data-f="${f}">${t}<kbd>${i + 1}</kbd></button>`).join('')}</div>
      <div class="row sizes fine"><button id="amt-dn" title="10 減らす（押しっぱなしで続けて減る。キーは ← ↓ で 10、Shift で 1bb）">−</button>
      <input type="number" id="amt" min="${la.minTo}" max="${la.maxTo}" step="10" value="${raiseTo}" title="額を直接入力。Enter で実行">
      <button id="amt-up" title="10 増やす（押しっぱなしで続けて増える。キーは → ↑ で 10、Shift で 1bb）">＋</button>
      <input type="range" id="size" min="${la.minTo}" max="${la.maxTo}" step="10" value="${raiseTo}">
      <span class="wait" id="amt-note"></span></div>`;
  }
  el.innerHTML = h;
  setRaise = null;
  const setTo = (v, keepBox) => {
    raiseTo = Math.max(la.minTo, Math.min(la.maxTo, Math.round(v / 10) * 10 >= la.maxTo - 5 ? la.maxTo : Math.round(v / 10) * 10));
    $('raise-label').textContent = raiseLabel();
    if ($('size')) $('size').value = raiseTo;
    if ($('amt') && !keepBox) $('amt').value = raiseTo;
    // 打っている最中は欄の数字を書き換えない（入力の邪魔になる）。欄の数字と実際に打つ額が違うときは、ここに打つ額と理由を出す
    const typed = keepBox && $('amt') ? Number($('amt').value) : raiseTo;
    const why = typed === raiseTo ? '' : !Number.isFinite(typed) || typed < la.minTo ? `最小 ${fmt(la.minTo)}` : raiseTo >= la.maxTo ? 'オールイン' : '10 刻み';
    if ($('amt-note')) $('amt-note').textContent = `${why ? `打つ額は ${fmt(raiseTo)}（${why}）・` : ''}${(raiseTo / H.bb).toFixed(1)}bb・ポットの ${Math.round((raiseTo - Math.max(H.currentBet, me.bet)) / Math.max(1, pot + la.toCall) * 100)}%`;
  };
  if ($('amt')) {
    setRaise = { to: setTo, step: (n, big) => setTo(raiseTo + n * (big ? H.bb : 10)), preset: i => { const b = el.querySelectorAll('.sizes button[data-f]')[i]; if (b) b.click(); } };
    setTo(raiseTo);
    // −/＋ は 10 点ずつ。押しっぱなしで 0.4 秒後から続けて動く（指を離す・外すと止まる）。キーで押したとき（Enter・Space）は click で 1 回
    for (const [id, d] of [['amt-dn', -10], ['amt-up', 10]]) {
      $(id).onclick = e => { if (e.detail === 0) setRaise.to(raiseTo + d); };
      $(id).onpointerdown = e => {
        if (e.button > 0) return;
        stopHold(); setRaise.to(raiseTo + d);
        holdTimer = setTimeout(function tick() { if (!setRaise) return stopHold(); setRaise.to(raiseTo + d); holdTimer = setTimeout(tick, 60); }, 400);
      };
      $(id).onpointerup = $(id).onpointerleave = $(id).onpointercancel = stopHold;
      $(id).oncontextmenu = e => e.preventDefault();   // スマホの長押しでメニューを出さない
    }
    $('amt').oninput = e => { if (e.target.value !== '') setTo(Number(e.target.value), true); };
    $('amt').onblur = () => setTo(raiseTo);
    el.querySelector('.fine').addEventListener('wheel', e => { e.preventDefault(); setRaise.step(e.deltaY < 0 ? 1 : -1, e.shiftKey); }, { passive: false });
  }
  if ($('b-fold')) $('b-fold').onclick = () => pending({ type: 'fold' });
  $('b-call').onclick = () => pending({ type: la.canCheck ? 'check' : 'call' });
  if ($('b-raise')) $('b-raise').onclick = () => pending({ type: 'raise', to: raiseTo });
  if ($('size')) $('size').oninput = e => setTo(Number(e.target.value));
  el.querySelectorAll('.sizes button[data-f]').forEach(b => (b.onclick = () => {
    const f = b.dataset.f;
    setTo(f === 'min' ? la.minTo : f === 'max' ? la.maxTo : H.currentBet === 0 ? me.bet + f * pot : H.currentBet + f * (pot + la.toCall));
  }));
}

// プリフロップのレンジ表: いまの局面で、169 通りの手それぞれをどう打つか（色の幅が頻度）
let gridKey = '', gridHtml = '';
function rangeGrid() {
  if (!H || H.street !== 0 || H.toAct !== HUMAN) return '';
  const key = `${handKey}:${H.history.length}`;   // handKey はゲームをまたいでも重ならない（T.handNo だと新しいゲームの 1 手目に前のゲームの表が出た）
  if (key === gridKey) return gridHtml;
  const st = structuredClone(H), me = st.players[HUMAN], mine = H.players[HUMAN].hole;
  const myHi = Math.max(mine[0] >> 2, mine[1] >> 2), myLo = Math.min(mine[0] >> 2, mine[1] >> 2), mySuited = (mine[0] & 3) === (mine[1] & 3);
  let cells = '';
  for (let i = 12; i >= 0; i--) for (let j = 12; j >= 0; j--) {
    const hi = Math.max(i, j), lo = Math.min(i, j), suited = i > j;      // 行のランクが上なら同じスート（表の右上）
    me.hole = i === j ? [hi * 4, hi * 4 + 1] : suited ? [hi * 4, lo * 4] : [hi * 4, lo * 4 + 1];
    const by = { raise: 0, call: 0 };
    for (const a of decide(st, HUMAN, { iters: 1 }).actions) if (a.type in by) by[a.type] += a.prob;
    const r = by.raise * 100, c = by.call * 100;
    const you = hi === myHi && lo === myLo && (i === j || suited === mySuited);
    cells += `<i class="${you ? 'you' : ''}" style="background:linear-gradient(90deg,#c98f2e 0 ${r}%,#3f9468 ${r}% ${r + c}%,#1b212c ${r + c}% 100%)">${RANKS[hi]}${RANKS[lo]}${i === j ? '' : suited ? 's' : 'o'}</i>`;
  }
  gridKey = key;
  return (gridHtml = `<div class="grid">${cells}</div><p class="legend"><b style="background:#c98f2e"></b>レイズ <b style="background:#3f9468"></b>コール <b style="background:#1b212c"></b>フォールド / チェック　白枠＝あなたの手</p>`);
}

function renderHint() {
  const el = $('hint-panel');
  const head = src => `<h2>ヒント${src ? `<span class="src ${src}">${SRC[src]}</span>` : ''}</h2>`;
  if (online) { el.innerHTML = `${head()}<p class="empty">オンライン対戦ではヒントは出ません。CPU 戦で練習できます。</p>`; }
  else if (!$('hint').checked) { el.innerHTML = `${head()}<p class="empty">オフです。右上のスイッチか H キーで、自分の番に基準戦略の頻度を表示します。</p>`; }
  else if (!hint && turnHint && turnHint.waiting) {   // リバー: 仮の答えは出さず、解き終わるのを待つ（1 秒ほど）
    el.innerHTML = `${head()}<p class="empty"><b class="busy">この局面を解いています…</b>（1 秒ほど）。終わると頻度と理由が出ます。</p>`;
  }
  else if (!hint) { el.innerHTML = `${head()}<p class="empty">あなたの番になると、アクションごとの頻度と理由を表示します。</p>`; }
  else {
    // 仮の答え（解き終わる前の経験則）は、見出しに「仮・計算中」の札を付け、棒と理由を薄く出す。解に替わったら、何が替わったかを欄の下に 1 行出す
    const t = turnHint, prov = !!(t && t.waiting), swapped = t && !t.waiting && t.changed;
    el.innerHTML = `${head(srcKey(hint.info)).replace('</h2>', prov ? '<span class="prov">仮・計算中</span></h2>' : '</h2>')}<div class="${prov ? 'provbox' : swapped && !t.seen ? 'swapin' : ''}"><ul class="freq">${hint.actions.map(a => `<li><span class="lbl">${a.label}</span><span class="bar"><i style="width:${a.prob * 100}%"></i></span><span class="pct">${pc(a.prob)}</span></li>`).join('')}</ul>
      <ul class="notes">${hint.info.notes.map(n => `<li>${n}</li>`).join('')}</ul></div>${rangeGrid()}<p class="foot">${prov
        ? '<b class="busy">仮の答え（経験則）です。</b>この局面を解いています（数秒）。終わると解に替わり、この手の判定も解で付け直します。'
        : `${swapped ? `<b class="swapped">解に替わりました</b>：${t.changed}<br>` : ''}${SRC_NOTE[noteKey(hint.info)]}`}</p>`;
    if (swapped) t.seen = true;   // 替わった瞬間だけ光らせる（描き直しのたびには光らせない）
  }
  const r = n => myModel.rate(n), ad = bots.find(b => b && b.ex && T.stacks[b.seat] > 0);
  // 通算の列は、前のゲームの記録があるとき（CPU 戦だけ）。通算は web/progress.js に残した数え。基準の列はこのゲームの人数の基準
  const life = !online && lifeModel.n > myModel.n, sum = summary(progress);
  const row = (name, k) => `<tr><td>${name}</td><td>${pc(r(k))}</td>${life ? `<td>${pc(lifeModel.rate(k))}</td>` : ''}<td>基準 ${pc(myModel.ref(k))}</td></tr>`;
  $('reads').innerHTML = `<h2>あなたの傾向（${myModel.n} ハンド）</h2><table>
    ${life ? `<tr class="cols"><td></td><td>今回</td><td>通算</td><td></td></tr>` : ''}
    ${row('参加率 (VPIP)', 'vpip')}${row('プリフロップのレイズ率', 'pfr')}
    ${row('ベットに降りる率', 'foldBet')}${row('ベットする率', 'bet')}</table>
    <p>${score.n ? `ヒントとの一致 ${pc(score.sum / score.n)}（${score.n} 手）` : online ? 'オンライン対戦ではヒントとの一致は数えません（ヒントが出ないため）' : 'ヒントをオンにして打つと、一致の度合いを数えます'}${!online && sum.match && sum.games > 1 ? `<br>通算の一致 ${pc(sum.match.rate)}（${sum.games} ゲーム・${sum.match.n} 手）` : ''}${ad ? `<br>${names[ad.seat]}（適応型）があなたに合わせて打ち方をずらしている度合い ${pc(ad.ex.entry(HUMAN).lambda / ad.ex.lambdaMax)}` : ''}</p>`;
}

function humanTurn() {
  snap = structuredClone(H);
  la = legalActions(H);
  raiseTo = la.minTo;
  computeHint();
  return new Promise(res => { pending = a => { pending = null; res(a); }; render(); });
}

// プリフロップと 3 人以上の局面はその場で（速い）。相手が 1 人のフロップ以降は Worker で解き、フロップ・ターンは解き終わるまで経験則を「仮」として出す。
// 解き終わる前に打っても計算は止めず、届いたら判定・振り返り・復習の一覧をその解で付け直す（settleHint）
function computeHint() {
  turnHint = null;
  if (!$('hint').checked) { hint = null; return; }
  if (!solvesHere(H)) { hint = decide(H, HUMAN, { iters: 1500, solve: true }); return; }
  const prov = H.street === 3 ? null : decide(H, HUMAN, { iters: 1500 });   // フロップ・ターンの仮の答え（経験則）。リバーは解くのが 1 秒ほどなので仮は出さない
  const t = turnHint = { prov, final: null, waiting: true, changed: '', game: gameId, st: structuredClone(H), entry: null, rec: null };
  hint = prov;
  hintSolver.submit(t.st, HUMAN, { iters: 1500, solve: true, solveTurn: true, budget: 3000 }, 2).p.then(res => settleHint(t, res));
}

// 仮の答えと解で、何が替わったかを 1 行にする（第一候補が同じなら頻度の違い）
function changeText(a, b) {
  const x = a.actions[0], y = b.actions[0];
  return x.label === y.label ? `第一候補は同じ ${y.label}（経験則 ${pc(x.prob)} → 解 ${pc(y.prob)}）` : `第一候補が 経験則の ${x.label} ${pc(x.prob)} → 解の ${y.label} ${pc(y.prob)}`;
}

// 解が届いた（または解けなかった）。前のゲームの分は捨てる
function settleHint(t, res) {
  unsettled.delete(t);
  if (t.game !== gameId) return;
  t.waiting = false;
  // 解けなかった（Worker が落ちた）: フロップ・ターンは仮の答えのまま。リバーは本体で計算する（固まるが、答えが無いよりよい）
  t.final = res || t.prov || decide(t.st, HUMAN, { iters: 1500, solve: true });
  t.failed = !res;
  if (res && t.prov) t.changed = changeText(t.prov, res);
  if (t === turnHint) { hint = t.final; renderHint(); }
  if (t.rec) { t.rec.hint = t.final; t.rec.waiting = false; t.rec.failed = t.failed; if (reviewRedraw) reviewRedraw(); }
  if (t.entry) { verdict(t.entry, t.final, t.failed ? 'stale' : 'refix'); saveGame(); }   // 付け直した一致の度合いを記録にも書く
  if (!unsettled.size && $('endmiss')) $('endmiss').innerHTML = endMisses();   // 終了画面が出ていれば、復習の一覧を付け直す
  if (!unsettled.size && $('endtilt')) $('endtilt').innerHTML = endTilt();
}

const ACT_WORD = (a, st) => ({ fold: 'フォールド', check: 'チェック', call: 'コール', raise: st.currentBet === 0 ? 'ベット' : 'レイズ' }[a.type]);
const verdictKind = (p, best) => (p >= best - 1e-9 ? 0 : p >= 0.1 ? 1 : 2);   // 0 第一候補 / 1 選ぶ手 / 2 ほぼ選ばない手

// 選んだ手がヒントの頻度でどれだけ出るかを伝える。t = 解いている途中ならその状態（判定は仮で、解き終わったら付け直す）
function judge(a, t) {
  if (!$('hint').checked) return;   // 計算した後でヒントをオフにして打った手は数えない（画面に出ていないので）
  const waiting = !!(t && t.waiting);
  if (!hint && !waiting) return;
  const e = { a, snap, hand: T.handNo + 1, counted: false, ratio: 0, miss: null, el: null, kind: -1 };
  if (waiting) { t.entry = e; verdict(e, hint, 'prov'); } else verdict(e, hint, 'final');
}

// 判定を付ける・付け直す。how = final（解いた答え・速い答えで）/ prov（仮の答えで。後で付け直す）/ refix（解で付け直す）/ stale（解けず仮のまま）
function verdict(e, h, how) {
  if (e.counted) { score.n--; score.sum -= e.ratio; e.counted = false; }
  if (e.miss) { misses.splice(misses.indexOf(e.miss), 1); e.miss = null; }
  const s = e.snap, word = ACT_WORD(e.a, s), was = e.kind;
  let text;
  if (!h) text = `${word}：判定はこの局面を解き終わってから付けます（1 秒ほど）`;
  else {
    const byType = {};
    for (const x of h.actions) byType[x.type] = (byType[x.type] || 0) + x.prob;
    const p = byType[e.a.type] || 0, best = Math.max(...Object.values(byType));
    e.ratio = p / best; e.counted = true; score.n++; score.sum += e.ratio; e.kind = verdictKind(p, best);
    if (p < 0.1) misses.push(e.miss = { hand: e.hand, street: s.street, hole: s.players[HUMAN].hole, board: s.board.slice(), pot: potOf(s), did: labelOf(e.a, legalActions(s), s, s.players[HUMAN]), need: Math.max(0, s.currentBet - s.players[HUMAN].bet), hint: h, p, best: h.actions[0].label, bestP: h.actions[0].prob, src: srcKey(h.info) });
    text = [`ヒントの第一候補と同じ（${word} ${pc(p)}）`, `ヒントでも ${pc(p)} で選ぶ手（${word}）。第一候補は ${h.actions[0].label}`, `ヒントではほぼ選ばない手（${word} ${pcLow(p)}）。第一候補は ${h.actions[0].label}`][e.kind];
  }
  if (how === 'prov' && h) text = `仮（経験則の答え）で：${text}。解き終わったら付け直します`;
  const plain = text;
  if (how === 'refix' && was >= 0) text = `解で付け直し：${text}`;   // was < 0 = 仮の判定が無かった（リバー）。付け直しではなく、初めての判定
  if (how === 'stale') text = `${text}（解けなかったので経験則の答えのまま）`;
  if (!e.el) { e.el = log(text, 'fb'); return; }
  e.el.textContent = text;
  // 判定が変わった（または仮の判定が無かった）のに、元の行がもう上に流れているときは、下にも 1 行足して知らせる
  if (how === 'refix' && was !== e.kind && $('log').lastElementChild !== e.el) log(`↑ ハンド ${e.hand}・${STREET[s.street]}の判定${was >= 0 ? 'を解で付け直しました' : ''}：${plain}`, 'fb');
}

async function reveal() {
  while (shown < H.board.length) { shown += shown === 0 ? 3 : 1; render(); await sleep(H.done ? 650 : Math.max(380, pace()[1] * 0.8)); }
}

async function playHand(id) {
  H = startHand(T); curNo = T.handNo; shown = 0; handKey++; lastSeat = -1; said = {}; settled = false; hint = null; saidStreet = 0; records = [];
  for (const b of bots) if (b && !H.players[b.seat].out) b.beginHand(H);
  let warm = warmIcmPf(H);   // 浅い多人数のプッシュ/フォールドを Worker で先に解く（最初の判断の前に待つ）
  log(`ハンド ${T.handNo + 1}　${H.sb}/${H.bb}`, 'hd');
  render();
  while (!H.done) {
    const s = H.toAct;
    let a;
    if (s === HUMAN) {
      if (warm) { await warm; warm = null; if (id !== gameId) return; }
      a = await humanTurn(); if (id !== gameId) return;
      // 解き終わる前に打った: 計算は裏で続け、届いたら判定と振り返りの記録を解で付け直す（settleHint）
      const t = turnHint, rec = { st: snap, a, hint, label: labelOf(a, legalActions(H), H, H.players[HUMAN]), waiting: !!(t && t.waiting), sawProv: !!(t && t.waiting && t.prov) };
      records.push(rec); judge(a, t);
      if (rec.waiting) { t.rec = rec; unsettled.add(t); }
      turnHint = null; hint = null;
    }
    else { render(); await sleep(pace()[0]); if (id !== gameId) return;
      if (warm) { await warm; warm = null; if (id !== gameId) return; }
      // 相手が 1 人のフロップ以降を解いて打つ CPU（バランス・適応型）は Worker で考える。フロップ・ターンは Bot.wantsDeep、リバーも本体では解かない
      // （直す前はリバーを本体で解いていて、0.5〜1 秒画面が固まった）。Worker が落ちたときだけ本体で打つ
      if (bots[s].wantsDeep(H) || (bots[s].solve && H.street === 3 && solvesHere(H))) {
        const res = await cpuSolver.submit(H, s, H.street === 3 ? bots[s].options(H) : { ...bots[s].options(H), solveTurn: true, budget: 1200 }).p;
        if (id !== gameId) return;
        a = res ? bots[s].pick(H, res) : bots[s].act(H);
      } else a = bots[s].act(H);
    }
    const label = labelOf(a, legalActions(H), H, H.players[s]);
    applyAction(H, a);
    said[s] = label;
    log(`${names[s]}：${label}`, s === HUMAN ? 'me' : '');
    lastSeat = s;
    render();
    if (s !== HUMAN && !H.done) { await sleep(pace()[1]); if (id !== gameId) return; }   // CPU が何をしたかを読める間だけ止める
    // 回りを閉じたアクション（コール・チェック）の札も、読める間は出しておき、次の札をめくる前に消す（直す前は打った瞬間に消えていた）
    if (H.street !== saidStreet) { said = {}; saidStreet = H.street; lastSeat = -1; }
    await reveal();
    if (id !== gameId) return;
  }
  settled = true;
  const text = resultText();
  $('result').textContent = text; log(text, 'win');
  for (const b of bots) if (b && H.startStacks[b.seat] > 0) b.endHand(H);
  if (H.startStacks[HUMAN] > 0) {
    myModel.observe(H, HUMAN); lifeModel.observe(H, HUMAN); if (gameRec) gameRec.hands++;
    // 負けた後の打ち方（終了画面）用に、このハンドの判断と基準戦略の答えを残す。ヒントをオフで打った手（とリバーの解いている途中の手）は、
    // ここで速い答え（その場の計算・ソルバーなし。1 手 数ミリ秒）を出しておく。ヒントの答えが後から付いた手（解き終わった・振り返りで埋めた）はそちらを使う
    tiltLog.push({ hand: T.handNo + 1, fin: { startStacks: H.startStacks.slice(), result: { net: H.result.net.slice() }, bb: H.bb },
      decs: records.map(r => ({ rec: r, fast: r.hint ? null : decide(r.st, HUMAN, { iters: 600 }) })) });
    saveGame();
  }
  for (const s of endHand(T, H)) log(`${names[s]} が脱落`);
  await new Promise(res => { nextResolve = () => { nextResolve = null; res(); }; render(); });
  $('result').textContent = '';
}

let leftTable = false;
async function run() {
  const id = ++gameId;
  leaveOnline();
  T = createTournament({ nPlayers });
  const styles = ['gto', 'tight', 'loose', 'aggro', 'station'].sort(() => Math.random() - 0.5).slice(0, nPlayers - 2).concat('adaptive').sort(() => Math.random() - 0.5);
  bots = [null, ...styles.map((s, i) => new Bot(i + 1, s, Math.random, { solve: true }))];
  names = ['あなた', ...NAMES.slice(0, nPlayers - 1)];
  score = { n: 0, sum: 0 }; misses = []; myModel = new OpponentModel(); pending = null; nextResolve = null; leftTable = false;
  gameRec = { id: String(Date.now()), at: Date.now(), n: nPlayers, hands: 0, matchN: 0, matchSum: 0, misses: 0, place: null, done: false }; tiltLog = [];
  stopSolving();   // 前のゲームで解いている途中のヒントが、新しいゲームの欄に出ないように・前のゲームの計算が残らないように
  $('log').innerHTML = ''; $('result').textContent = '';
  // 自分が飛んでも卓は続く（観戦）。「退席する」を押すか、卓が終わると順位の画面
  while (!isOver(T) && !leftTable) { await playHand(id); if (id !== gameId) return; }
  const places = placings(T), res = placeList(places, T.n, s => (s === HUMAN ? '' : STYLES[bots[s].style].label));
  const me = places.find(x => x.seat === HUMAN);
  if (gameRec) { Object.assign(gameRec, { place: me ? me.place : null, done: true }); saveGame(); }
  // 終了画面は関数で渡す（「遊び方」「これまでの記録」から戻ったとき、その時点の一覧で描き直すため）
  const hands = T.handNo;
  dialog(() => `<h3>${res.head}</h3><p>${hands} ハンド。<span id="endscore">${endScore()}</span></p>${res.list}<div id="endmiss">${endMisses()}</div><div id="endtilt">${endTilt()}</div>`);
}

// このゲームの記録を書く（CPU 戦だけ。自分が 1 ハンドも打っていないゲームは残さない）
function saveGame() {
  if (!gameRec || !gameRec.hands) return;
  Object.assign(gameRec, { matchN: score.n, matchSum: score.sum, misses: misses.length });
  upsertGame(progress, gameRec);
  progress.model = modelSnapshot(lifeModel);
  saveProgress(STORE, progress);
}

// 終了画面の「負けた後の打ち方」（自分のチルト）。大きく負けた・続けて負けたハンドの後の窓（最大 15 ハンド）で、参加・降りる回数を
// 基準戦略の期待と比べる（src/ai/tilt.js の selfTiltReport）。差が運の揺れの 2 倍に届かなければ「変わらなかった」と書く。きっかけが無ければ出さない
function endTilt() {
  if (online || !tiltLog.length) return '';
  let fast = false;
  const hands = tiltLog.map(t => selfHandRecord(t.fin, HUMAN, t.decs.map(d => { const base = d.rec.hint || d.fast; if (!d.rec.hint && d.fast) fast = true; return { st: d.rec.st, a: d.rec.a, base }; })));
  const r = selfTiltReport(hands);
  if (!r) return '';
  const trig = tiltLog[r.start - 1], what = r.kind === 'loss' ? `ハンド ${trig.hand} で大きく負けた（${Math.round(-r.trigNetBB)}bb）後` : `ハンド ${trig.hand} まで続けて負けた後`;
  const all = hands.reduce((a, h) => ({ m: a.m + h.match, d: a.d + h.decisions }), { m: 0, d: 0 });
  const items = [`参加 ${r.vpip} 回（基準戦略ならおよそ ${r.vpipBase.toFixed(1)} 回）`];
  if (r.faced) items.push(`賭けを受けた ${r.faced} 回のうち降りた ${r.folds} 回（基準戦略ならおよそ ${r.foldsBase.toFixed(1)} 回）`);
  if (r.match != null && all.d) items.push(`基準戦略との一致の度合い ${pc(r.match)}（このゲーム全体は ${pc(all.m / all.d)}）`);
  // ずれが見えたとき（運の揺れの 2 倍を超えた）は selfTiltReport の文（数字入り）を出し、同じ数字の行は重ねない。見えなければ数字の行と「変わらない」
  const body = r.lines.length
    ? `${r.lines.map(s => `<p class="tiltsay">${esc(s)}。</p>`).join('')}${r.match != null && all.d ? `<ul class="tiltl"><li>${items[items.length - 1]}</li></ul>` : ''}`
    : `<ul class="tiltl">${items.map(s => `<li>${s}</li>`).join('')}</ul><p class="dimtxt">参加・降りる回数の差は運の揺れの範囲（揺れの 2 倍に届かない）で、ふだんと変わらない打ち方でした。</p>`;
  return `<h4>負けた後の打ち方</h4><p class="dimtxt">${what}の ${r.hands} ハンドを、基準戦略と比べました。</p>${body}
    ${fast ? '<p class="dimtxt">ヒントをオフで打った手は、速い答え（相手が 1 人のフロップ以降はソルバーを使わない経験則）と比べています。</p>' : ''}`;
}

// 解いている途中の計算を全部やめる（新しいゲーム・オンラインへ移る・「新しいゲーム」を押した）。Worker ごと捨てるので、前のゲームの計算は積み上がらない
function stopSolving() {
  turnHint = null; hint = null; unsettled.clear(); reviewRedraw = null;
  cpuSolver.reset(); hintSolver.reset();
}

// 終了画面の一致の度合いと復習の一覧。最後のほうの局面をまだ解いていれば、そう書いて、解き終わったら付け直す（settleHint）
const endScore = () => (score.n ? `ヒントとの一致は ${pc(score.sum / score.n)}（${score.n} 手）。` : '');
function endMisses() {
  if ($('endscore')) $('endscore').textContent = endScore();
  return `${unsettled.size ? `<p class="dimtxt" id="endwait"><b class="busy">最後の ${unsettled.size} 局面を解いています…</b> 終わるとこの一覧と一致の度合いを解で付け直します（数秒）。</p>` : ''}${missList()}`;
}

// 終了画面の見出しと順位の表（CPU 戦とオンラインで共通）。places は tournament.js の placings の形 [{ seat, place }]。
// 同じ順位の人（同じハンドで同じ額から飛んだ）は番号が同じ（<li value>）で「同順位」と出し、賞金はその順位ぶんを等分した取り分を出す
function placeList(places, n, tagOf) {
  const share = prizeShares(places, PAYOUTS[n] || [1], n), me = places.find(x => x.seat === HUMAN);
  const ties = p => places.filter(x => x.place === p).length > 1;
  const pct = x => `${+(x * 100).toFixed(1)}%`;
  const head = !me ? '終了' : me.place === 1 && !ties(1) ? '優勝' : `${me.place} 位${ties(me.place) ? '（同順位）' : ''}`;
  const list = `<ol class="places">${places.map(({ seat, place }) => { const tag = tagOf(seat);
    return `<li value="${place}" class="${seat === HUMAN ? 'me' : ''}">${esc(names[seat])}${tag ? `（${esc(tag)}）` : ''}${ties(place) ? '<span class="dimtxt">　同順位</span>' : ''}${share[seat] > 0 ? `<span class="dimtxt">　賞金 ${pct(share[seat])}</span>` : ''}</li>`; }).join('')}</ol>`;
  return { head, list };
}

// ハンドの結果の文。勝って増えた人を並べ、争ったポットが 2 つ以上（サイドポット）なら、ポットごとの取り手も足す
// （直す前は増えた人だけで、サイドポットを取ったが差し引き減った人は出なかった）
function resultText() {
  // 勝った人（差し引きが正）に加えて、ポットを分けた人（同じ強さで取り手が 2 人以上のポットの取り手）も並べる。
  // 直す前は差し引きが正の人だけだったので、同じ額を出した 2 人がポットを分けた（差し引き 0）ときは文が空だった（2026-12-05、オンラインの 1 対 1 で見つけた）
  const res = H.result, tied = new Set((res.pots || []).filter(p => p.contested && p.winners.length >= 2).flatMap(p => p.winners));
  const wins = H.players.filter(p => res.net[p.seat] > 0 || tied.has(p.seat));
  const sign = n => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '±0');
  let text = (wins.length && !wins.some(p => res.net[p.seat] > 0) ? '引き分け（ポットを分けました）　' : '')
    + wins.map(p => `${names[p.seat]} ${sign(res.net[p.seat])}${res.showdown ? `（${handName(res.scores[p.seat])}）` : ''}`).join('　');
  // ゲームの pots は出した額の段ごと（降りた人の額でも段が切れる）なので、取り手が同じ隣の段はまとめて 1 つのポットとして出す
  const pots = [];
  for (const p of res.pots || []) {
    if (!p.contested) continue;
    const last = pots[pots.length - 1];
    if (last && last.winners.join() === p.winners.join()) last.amount += p.amount; else pots.push({ amount: p.amount, winners: p.winners });
  }
  // ポットが 1 つで、勝った人（差し引きが正）がいる分け方（3 人で 2 人が分ける等）は、分けたことを添える（2026-12-06。前は「ハル +10　ミオ +10」だけで、分けたのか読み取りにくかった）
  if (pots.length < 2 && tied.size && wins.some(p => res.net[p.seat] > 0)) text += `　（ポットを ${tied.size} 人で分けました）`;
  if (pots.length >= 2) text += `　［${pots.map((p, i) => `${i ? `サイド${pots.length > 2 ? i : ''}` : 'メイン'} ${fmt(p.amount)} ${p.winners.map(s => names[s]).join('・')}`).join('／')}］`;
  return text;
}

// ゲームの終わりに出す復習の一覧: ヒントではほぼ選ばない手を打った局面（多くても 8 件、ヒントの確信が強かった順）
function missList() {
  if (!misses.length) return score.n ? '<p class="dimtxt">ヒントではほぼ選ばない手（10% 未満）を打った局面はありませんでした。</p>' : '';
  const top = misses.slice().sort((a, b) => b.bestP - a.bestP).slice(0, 8).sort((a, b) => a.hand - b.hand);
  return `<h4>見直すとよい局面（${misses.length} 件${misses.length > 8 ? '。うち 8 件' : ''}）</h4><p class="dimtxt">行を押すと、その局面のヒント（頻度と理由）が開きます。</p><div class="misses">${top.map(m => `<details class="miss"><summary><span class="mh">ハンド ${m.hand}・${STREET[m.street]}</span>
    <span>${m.hole.map(c => cardHtml(c, 'sm')).join('')}</span><span class="mb">${m.board.map(c => cardHtml(c, 'sm')).join('')}</span>
    <span class="mt">あなた：${m.did}（ヒントでは ${pcLow(m.p)}）→ 第一候補 ${m.best} ${pc(m.bestP)}<i class="src ${m.src}">${SRC[m.src]}</i></span></summary>
    <div class="missbody"><div class="dimtxt">ポット ${fmt(m.pot)}${m.need ? `　コールに ${fmt(m.need)}` : ''}</div>${freqHtml(m.hint)}</div></details>`).join('')}</div>`;
}

// ヒントの頻度の棒と理由（振り返りと、終了時の復習の一覧で使う）
function freqHtml(h) {
  return `<ul class="freq">${h.actions.slice(0, 4).map(a => `<li><span class="lbl">${a.label}</span><span class="bar"><i style="width:${a.prob * 100}%"></i></span><span class="pct">${pc(a.prob)}</span></li>`).join('')}</ul>
    <ul class="notes">${h.info.notes.map(n => `<li>${n}</li>`).join('')}</ul>`;   // 理由は全部出す（2026-12-06 までは先頭 3 行だけで、順位の重みの行がある局面では棒の頻度を説明する最後の行（「表では…動かした後の実際の頻度は…」）が切れていた）
}

// body は文字列か、文字列を返す関数（終了画面。「遊び方」「これまでの記録」から戻ったとき、その時点の中身で描き直す）
let dialogBody = null;
function dialog(body = '<h3>読み筋</h3><p>1 卓の短いトーナメントを CPU と打ちます。ヒントをオンにすると、自分の番に基準戦略（GTO の近似）の頻度と理由が右に出ます。</p>') {
  dialogBody = body;
  $('overlay').className = 'on';
  $('overlay').innerHTML = `<div class="dialog">${typeof body === 'function' ? body() : body}<div class="row links"><button class="ghost" id="open-guide">遊び方</button><button class="ghost" id="open-progress">これまでの記録</button><a class="ghost" href="drill.html" title="1 問ずつの練習: プッシュ/フォールド（1 対 1 は本物の均衡、3〜6 人は近似）、ターンとリバー（その場で解く）、1 対 1 のプリフロップ 12〜25bb（縮めたゲームをその場で解く・近似）">スポット練習</a></div><div class="pick"><button data-n="6">6 人卓</button><button data-n="4">4 人卓</button><button data-n="2">1 対 1</button></div><button class="act next" id="go">CPU と打つ</button>
    <p class="empty" id="no-server"${serverless ? '' : ' hidden'}>オンライン対戦は、サーバー（node server.js・ポーカーを開く.bat）で開いたときだけ使えます。このページでは CPU 戦とスポット練習を遊べます。</p>
    <div id="online-part"${serverless ? ' hidden' : ''}>
    <div class="or">オンライン対戦（ヒントなし。人が足りない席には CPU が入ります）</div>
    <div class="row"><input id="nick" maxlength="12" placeholder="名前" value="${esc(localStorage.getItem('nick') || '')}"><button class="act" id="go-online">おまかせで入る</button></div>
    <p class="empty" id="online-msg"></p><div class="tables" id="tables"><p class="empty">待っている卓を読み込んでいます…</p></div>
    <input id="tname" class="tname" maxlength="16" placeholder="卓の名前（任意・16 字まで。一覧に出ます）" autocomplete="off"><button class="act" id="go-new"></button><label class="switch privsw" title="合言葉を知っている人だけが入れる卓にする"><input type="checkbox" id="private"><span></span>知り合いだけ（一覧に出さない。合言葉で入る）</label>
    <div class="row passrow"><input id="pass" maxlength="12" placeholder="合言葉（6 文字）" autocomplete="off" spellcheck="false"><button class="ghost" id="go-pass">合言葉で入る</button></div></div></div>`;
  const mark = () => {
    $('overlay').querySelectorAll('.pick button').forEach(b => b.classList.toggle('on', Number(b.dataset.n) === nPlayers));
    $('go-new').textContent = `新しい卓を作る（${nPlayers === 2 ? '1 対 1' : `${nPlayers} 人卓`}）`;
  };
  $('overlay').querySelectorAll('.pick button').forEach(b => (b.onclick = () => { nPlayers = Number(b.dataset.n); mark(); }));
  mark();
  $('go').onclick = () => { $('overlay').className = ''; run(); };
  $('go-online').onclick = () => goOnline({});
  $('go-new').onclick = () => goOnline({ create: true, private: $('private').checked, title: $('tname').value });
  $('go-pass').onclick = () => { const p = $('pass').value.trim(); if (p) goOnline({ pass: p }); else $('online-msg').textContent = '合言葉を入れてください。'; };
  $('pass').onkeydown = e => { if (e.key === 'Enter') $('go-pass').onclick(); };
  $('tables').onclick = e => { const b = e.target.closest('button[data-room]'); if (b) goOnline({ room: Number(b.dataset.room) }); };
  const back = () => dialog(dialogBody);
  $('open-guide').onclick = () => guide(back);
  $('open-progress').onclick = () => showProgress(back);
  refreshTables();
}

// ---------- 遊び方（初めて開いたときに 1 回、あとは入口・終了画面・ヘッダーの「遊び方」から）2026-12-16 ----------
// back = 閉じたときに戻る先（入口・終了画面なら描き直す、ゲーム中なら上に重ねた画面を閉じるだけ）
const GUIDE_SEEN = 'guideSeen';
function guide(back) {
  $('overlay').className = 'on';
  $('overlay').innerHTML = `<div class="dialog wide guide"><h3>遊び方</h3>
    <ol class="steps">
      <li><b>卓を選んで「CPU と打つ」</b>：6 人卓・4 人卓・1 対 1 から選びます。ブラインドが上がっていく短いトーナメントで、1 人が全部のチップを取ると終わりです。賞金の取り分は画面の上に出ます（6 人卓は 1 位 65% / 2 位 35%）。</li>
      <li><b>自分の番に、右の「ヒント」を見る</b>：基準戦略（GTO の近似）が、それぞれの手を選ぶ頻度の棒と理由が出ます。見出しの札で「均衡（計算した答え）」か「近似（経験則）」かが分かります。プリフロップでは 13×13 のレンジ表も出ます。</li>
      <li><b>打つ</b>：フォールド（F）・チェック／コール（C）・ベット／レイズ（R）。額は割合のボタン（数字キー 1〜6）、−／＋（← →）、欄への直接入力で決めます。</li>
      <li><b>判定を見る</b>：打った手がヒントで何 % の手だったかが「進行」の欄に出ます。ハンドの後は「このハンドを振り返る」（V）で 1 手ずつ見直せます。</li>
      <li><b>終わったら</b>：見直すとよい局面の一覧と、大きく負けた後に打ち方が変わっていなかったか（自分のチルト）が出ます。「これまでの記録」で、ゲームごとのヒントとの一致の推移と通算の傾向を見られます（記録はこのブラウザの中だけに残ります）。</li>
    </ol>
    <p class="dimtxt">「スポット練習」では、1 対 1 のプッシュ/フォールド（計算でほぼ厳密な均衡が出せる局面）を 1 問ずつ出し、外したときの損を bb で見せます。3〜6 人のプッシュ/フォールド（縮めたゲームの近似と明記）、ボードを配るたびにその場で解くターンとリバー（1 対 1）、1 対 1 のプリフロップ 12〜25bb（縮めたゲームをその場で解く近似）、リバーの釣り合いの問題も選べます。</p>
    <p class="dimtxt">ヒントは基準の 1 つです。基準戦略は同じ局面でも手を頻度どおりに混ぜるので、毎回第一候補を選ぶ必要はありません。オンライン対戦ではヒントは出ません。</p>
    <p class="dimtxt">キー：F / C / R、H ヒントの切り替え、V 振り返り、Space 次のハンド、Esc この画面を閉じる。</p>
    <button class="act next" id="guide-close">わかった</button></div>`;
  $('guide-close').onclick = () => { try { localStorage.setItem(GUIDE_SEEN, '1'); } catch { /* 残せなくても遊べる */ } back(); };
  $('guide-close').focus();
}
const closeOverlay = () => { $('overlay').className = ''; };

// ---------- これまでの記録（web/progress.js の中身を見せる）2026-12-16 ----------
function progressHtml() {
  const s = summary(progress), pts = trendPoints(progress), m = lifeModel;
  if (!s.games) return '<p class="empty">まだ記録がありません。CPU 戦を打つと、ゲームごとの順位とヒントとの一致がここに残ります。</p>' + drillLine();
  const head = `<p>CPU 戦 ${s.games} ゲーム・${fmt(s.hands)} ハンド（最後まで打ったのは ${s.finished} ゲーム、うち優勝 ${s.wins} 回）。${s.match ? `ヒントとの一致は通算 <b>${pc(s.match.rate)}</b>（${fmt(s.match.n)} 手）。` : ''}</p>`;
  const cmp = s.recent && s.before ? `直近 10 ゲームは ${pc(s.recent.rate)}（${fmt(s.recent.n)} 手）、その前の 10 ゲームは ${pc(s.before.rate)}（${fmt(s.before.n)} 手）。` : '';
  const trend = pts.length >= 2
    ? `<h4>ヒントとの一致の推移（ゲームごと、右ほど新しい。最大 20 ゲーム）</h4>${sparkSvg(pts)}<p class="dimtxt">${cmp}1 ゲームの一致は配られた手で揺れるので、数ゲームの並びで見てください。点はヒントをオンで 5 手以上打ったゲームだけです。</p>`
    : '<p class="dimtxt">ヒントをオンで 5 手以上打ったゲームが 2 つたまると、一致の推移の線が出ます。</p>';
  const row = (name, k) => `<tr><td>${name}</td><td>${pc(m.rate(k))}</td><td>基準 ${pc(m.ref(k))}</td></tr>`;
  const tend = m.n ? `<h4>通算の傾向（${fmt(m.n)} ハンド）</h4><table class="ptab">${row('参加率 (VPIP)', 'vpip')}${row('プリフロップのレイズ率', 'pfr')}${row('ベットに降りる率', 'foldBet')}${row('ベットする率', 'bet')}</table>
    <p class="dimtxt">基準は、見たハンドの人数に合わせた基準戦略どうしの値の平均です。少ないハンドでは基準に寄せて出します（右の「あなたの傾向」と同じ数え方）。</p>` : '';
  const when = at => new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const games = progress.games.filter(g => g.hands > 0).slice(-10).reverse();
  const list = `<h4>最近のゲーム</h4><table class="ptab games"><tr class="cols"><td>日時</td><td>卓</td><td>結果</td><td>ハンド</td><td>一致</td></tr>${games.map(g => `<tr><td>${when(g.at)}</td><td>${g.n === 2 ? '1 対 1' : `${g.n} 人卓`}</td><td>${g.done && g.place ? `${g.place} 位` : '途中まで'}</td><td>${g.hands}</td><td>${g.matchN ? `${pc(g.matchSum / g.matchN)}<small>（${g.matchN}）</small>` : '—'}</td></tr>`).join('')}</table>`;
  return head + trend + tend + list + drillLine();
}
// スポット練習（web/drill.html）の成績の 1 行。答えていなければ出さない
function drillLine() {
  const d = loadDrill(STORE), s = drillSummary(d), tn = d.toy.n, mn = d.multi.n;
  if (!s.all.n && !tn && !mn && !(d.river && d.river.n) && !(d.pre && d.pre.n) && !(d.turn && d.turn.n)) return '';
  const parts = [];
  if (s.all.n) parts.push(`プッシュ/フォールド ${s.all.n} 問・正解 ${pc(s.all.ok / s.all.n)}・1 問あたりの損 ${(s.all.loss / s.all.n).toFixed(2)}bb`);
  if (mn) parts.push(`3〜6 人（近似）${mn} 問・正解 ${pc(d.multi.ok / mn)}・1 問あたりの損 ${(d.multi.loss / mn).toFixed(2)}bb`);
  if (d.pre && d.pre.n) parts.push(`プリフロップ 12〜25bb（近似）${d.pre.n} 問・正解 ${pc(d.pre.ok / d.pre.n)}・1 問あたりの損 ${(d.pre.loss / d.pre.n).toFixed(2)}bb`);
  if (d.turn && d.turn.n) parts.push(`ターン（その場で解く）${d.turn.n} 問・正解 ${pc(d.turn.ok / d.turn.n)}・1 問あたりの損 ${(d.turn.loss / d.turn.n).toFixed(2)}bb`);
  if (d.river && d.river.n) parts.push(`リバー（その場で解く）${d.river.n} 問・正解 ${pc(d.river.ok / d.river.n)}・1 問あたりの損 ${(d.river.loss / d.river.n).toFixed(2)}bb`);
  if (tn) parts.push(`リバーの釣り合い ${tn} 問・正解 ${pc(d.toy.ok / tn)}`);
  return `<h4>スポット練習</h4><p>${parts.join('、')}。<a href="drill.html">練習を開く</a></p>`;
}
function showProgress(back) {
  const draw = () => {
    $('overlay').className = 'on';
    $('overlay').innerHTML = `<div class="dialog wide progress"><h3>これまでの記録</h3><div class="plist">${progressHtml()}</div>
      <div class="row"><button class="act next" id="prog-close">戻る</button>${progress.games.length ? '<button class="ghost danger" id="prog-clear">記録を消す</button>' : ''}</div>
      <p class="dimtxt">記録はこのブラウザ（localStorage）の中だけにあり、サーバーには送りません。ブラウザのデータを消すと消えます。</p></div>`;
    $('prog-close').onclick = back;
    $('prog-close').focus();
    if ($('prog-clear')) $('prog-clear').onclick = () => {
      if (!confirm('これまでの記録（ゲームごとの結果と通算の傾向）を消します。元に戻せません。消しますか？')) return;
      progress = clearProgress(STORE); lifeModel = new OpponentModel();
      gameRec = null;   // いま打っているゲームは、消した後は記録しない（このゲームの一致の数えは消す前のハンドを含むため）
      draw();
    };
  };
  draw();
}

// オンラインの入口の「待っている卓」の一覧。最初の画面（終了画面も同じ作り）が出ている間だけ、数秒ごとに取り直す
// 画面を閉じて CPU 戦を打っている間も #tables は隠れて残るので、overlay が出ているかで見る（直す前は CPU 戦の最中も 3 秒ごとに取り直していた）
async function refreshTables() {
  const el = $('tables');
  if (!el || online || serverless || $('overlay').className !== 'on') return;
  let list;
  try {
    const r = await fetch('/api/tables');
    list = r.ok && (r.headers.get('content-type') || '').includes('json') ? (await r.json()).tables : null;
  } catch { list = null; }
  if ($('tables') !== el) return;
  if (!list) {
    // 1 度も繋がっていなければ、静的なページ（GitHub Pages・ファイルを直接開いた）と見て、オンラインの入口を隠し、取り直しもやめる（2026-12-16）。
    // 一度繋がった後に切れたときは、サーバーが起動し直されている途中かもしれないので、入口は残して取り直し続ける
    if (!serverSeen) { serverless = true; $('online-part').hidden = true; $('no-server').hidden = false; return; }
    el.innerHTML = '<p class="empty">サーバーに繋がりません。オンライン対戦は node server.js（ポーカーを開く.bat）で開いたときだけ使えます。CPU 戦とスポット練習はこのままで遊べます。</p>'; return;
  }
  serverSeen = true;
  if (!list.length) { el.innerHTML = '<p class="empty">待っている卓はありません。</p>'; return; }
  // 卓の名前・人の名前は人が打った文字なので、HTML として読ませず textContent で入れる
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  el.replaceChildren(...list.map(t => {
    const row = mk('div', 'row tbl'), info = mk('span', 'tinfo'), b = mk('button', 'ghost', 'この卓に入る');
    if (t.title) info.append(mk('b', 'ttitle', t.title));
    info.append(`${t.size === 2 ? '1 対 1' : `${t.size} 人卓`}　${t.count} / ${t.size} 人`, mk('span', 'dimtxt', `（${t.names.join('、')}）あと ${t.startsIn} 秒`));
    b.dataset.room = t.id;
    row.append(info, b);
    return row;
  }));
}
setInterval(refreshTables, 3000);

// ---------- 振り返り: このハンドで自分が判断した局面を、ヒントの頻度と並べて見る ----------
const STREET = ['プリフロップ', 'フロップ', 'ターン', 'リバー'];
function review() {
  const id = gameId, handNo = T.handNo;
  const item = (r, i) => {
    const st = r.st, me = st.players[HUMAN], need = Math.max(0, st.currentBet - me.bet);
    let body = '<p class="empty">計算しています…</p>', mark = '';
    if (r.waiting) {   // 打ったときはまだ解いていた局面: 解き終わるまで仮の答え（リバーは無し）を薄く出す
      mark = '<b class="prov">仮・計算中</b>';
      if (r.hint) body = `<div class="provbox">${freqHtml(r.hint)}</div>`;
    } else if (r.hint) {
      const by = {};
      for (const x of r.hint.actions) by[x.type] = (by[x.type] || 0) + x.prob;
      const p = by[r.a.type] || 0, best = Math.max(...Object.values(by));
      mark = p >= best - 1e-9 ? '<b class="good">◎ 第一候補</b>' : p >= 0.1 ? `<b class="okay">○ ${pc(p)} で選ぶ手</b>` : `<b class="bad">× ほぼ選ばない手（${pcLow(p)}）</b>`;
      body = freqHtml(r.hint);
    }
    // 打ったときに出ていたのが仮の答えだった局面は、その旨を添える（判定は解で付け直してある）
    // 解けなかった（Worker が落ちた・固まった）局面は、◎○× も経験則のまま（2026-12-06 の確認で、解けなかったのに「解き終わった答えで付けています」と出ていたのを直した）
    const note = !r.waiting && r.sawProv ? `<div class="dimtxt">${r.failed ? '打ったときは仮の答え（経験則）が出ていました。この局面は解けなかったので、◎○× も経験則の答えで付けています。' : '打ったときは仮の答え（経験則）が出ていました。◎○× は解き終わった答えで付けています。'}</div>` : '';
    return `<div class="rev" id="rev${i}"><div class="revhead"><span>${STREET[st.street]}</span>${st.board.map(c => cardHtml(c, 'sm')).join('')}<span class="dimtxt">ポット ${fmt(potOf(st))}${need ? `　コールに ${fmt(need)}` : ''}</span></div>
      <div class="revyou">あなた：${r.label}　${mark}${r.hint ? `<span class="src ${srcKey(r.hint.info)}">${SRC[srcKey(r.hint.info)]}</span>` : ''}</div>${note}${body}</div>`;
  };
  const draw = () => {
    $('overlay').className = 'on';
    const top = $('overlay').querySelector('.revlist')?.scrollTop || 0;   // 付け直しで描き直しても、読んでいた位置を保つ
    $('overlay').innerHTML = `<div class="dialog wide"><h3>振り返り</h3><div class="revhand">あなたの手 ${H.players[HUMAN].hole.map(c => cardHtml(c, 'sm')).join('')}</div>
      <div class="revlist">${records.map(item).join('')}</div><button class="act next" id="rev-close">閉じる</button></div>`;
    $('overlay').querySelector('.revlist').scrollTop = top;
    $('rev-close').onclick = () => { reviewRedraw = null; $('overlay').className = ''; };
  };
  // 付け直し（settleHint）から呼ぶ口。振り返りがまだ開いているときだけ描き直す
  const redraw = reviewRedraw = () => { if (id === gameId && T.handNo === handNo && $('rev-close') && $('overlay').className === 'on') draw(); };
  draw();
  // ヒントを出さずに打った局面は、ここで計算して埋める（フロップとターンは解くので数秒ずつ）。打ったときに解いていた局面は、その計算の答えを待つ（settleHint）
  (async () => {
    for (const r of records) {
      if (r.hint || r.waiting) continue;
      const res = solvesHere(r.st) ? await hintSolver.submit(r.st, HUMAN, { iters: 1500, solve: true, solveTurn: true, budget: 2000 }).p : null;
      if (id !== gameId || T.handNo !== handNo) return;
      r.hint = res || decide(r.st, HUMAN, { iters: 1500, solve: true });
      redraw();
    }
  })();
}

// ---------- オンライン対戦 ----------
// トークンは localStorage に置く（再読み込み・窓の開き直しで同じ卓・同じ席に戻る）。卓が終わった・自分で抜けた・無効と言われたら消す
const SAVE = 'onlineToken';
const forgetOnline = () => localStorage.removeItem(SAVE);

// quit = 自分で抜ける（サーバーに知らせて、保存も消す）
function leaveOnline(quit = false) {
  if (online && online.es) online.es.close();
  if (quit && online) { post('/api/leave', { token: online.token }).catch(() => {}); forgetOnline(); }
  online = null; HUMAN = 0;
  syncOnlineUi();
}

const histLabel = h => (h.type === 'fold' ? 'フォールド' : h.type === 'check' ? 'チェック' : h.type === 'call' ? `コール ${h.add}`
  : h.allIn ? `オールイン ${h.to}` : h.betBefore === 0 ? `ベット ${h.to}` : `レイズ ${h.to}`);
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// how = {} おまかせ（同じ人数で待っている卓に入る。無ければ作る）、{ create: true } 新しい卓（private: true で知り合いだけ）、{ room: id } その卓に入る、{ pass } 合言葉の卓に入る
async function goOnline(how) {
  const name = $('nick').value;
  localStorage.setItem('nick', name);
  const id = ++gameId;
  leaveOnline();
  const say = t => { if ($('online-msg')) $('online-msg').textContent = t; };
  let r, j;
  try { r = await post('/api/join', { name, size: nPlayers, ...how }); j = await r.json(); }
  catch { say('サーバーに繋がりませんでした。'); return; }
  if (id !== gameId) return;
  if (!r.ok) {                                  // 満席・開始済み・無くなった卓・合言葉違い（最初の画面のまま）
    // 「一覧から選び直して」は、選んだ卓が無い・始まった・満席のとき（404 / 409）だけ足す。
    // 卓の数・要求数の上限（503 / 429）の文は、それ自体に次にすることが書いてあるので重ねない（2026-12-07）
    const pick = how.pass == null && (r.status === 404 || r.status === 409);
    say(`${j.error || '入れませんでした。'}${pick ? ' 一覧から選び直してください。' : ''}`);
    refreshTables(); return;
  }
  connectOnline(j.token, j.seat, id);
}

function connectOnline(token, seat, id) {
  online = { token, handId: -1, logged: 0, tags: [], rev: 0, deadline: 0, seen: false, retry: 0 };
  HUMAN = seat; bots = []; names = []; H = null;
  score = { n: 0, sum: 0 }; myModel = new OpponentModel(); pending = null; nextResolve = null; stopSolving(); gameRec = null; tiltLog = [];   // オンラインは記録しない
  $('log').innerHTML = ''; $('result').textContent = '';
  localStorage.setItem(SAVE, token);
  syncOnlineUi();
  openEvents(id);
}

function openEvents(id) {
  const es = online.es = new EventSource(`/api/events?token=${encodeURIComponent(online.token)}`);
  es.onmessage = e => { if (id === gameId && online && online.es === es) { online.retry = 0; onServer(JSON.parse(e.data), id); } };
  // 回線の切れ目は EventSource が自分で繋ぎ直す。閉じた（サーバーが 200 以外を返した）ときだけ、戻れるかを聞き直す
  es.onerror = async () => {
    if (es.readyState !== EventSource.CLOSED || id !== gameId || !online || online.es !== es) return;
    const r = await post('/api/resume', { token: online.token }).catch(() => null);
    if (id !== gameId || !online || online.es !== es) return;
    if (r && r.ok && ++online.retry <= 3) { openEvents(id); return; }
    if (r && !r.ok) forgetOnline();
    gameId++; leaveOnline();
    dialog(`<h3>卓から切れました</h3><p>${r ? '卓が終わったか、サーバーが起動し直されました。' : 'サーバーに繋がりません。'}</p>`);
  };
}

// 起動時: 保存したトークンがあれば、その卓・その席に戻る。戻れなければ保存を消して最初の画面
async function resumeOnline() {
  const token = localStorage.getItem(SAVE);
  if (!token) return false;
  const r = await post('/api/resume', { token }).catch(() => null);
  if (!r) return false;                         // サーバーに繋がらない: 保存は残す（起動し直せば戻れるかもしれない）
  if (!r.ok) { forgetOnline(); return false; }
  const j = await r.json();
  connectOnline(token, j.seat, ++gameId);
  return true;
}

function onServer(m, id) {
  if (m.type === 'lobby') {
    $('overlay').className = 'on';
    const who = `${m.count} / ${m.size} 人（${m.names.map(esc).join('、')}）。`;
    const info = m.pass ? `${who}「今すぐ始める」を押すまで待ちます（押すと空いた席に CPU が入ります。満席になれば始まります）。`
      : `${who}あと ${m.startsIn} 秒で、空いた席に CPU が入って始まります。`;
    // 毎秒届くので、待機画面が出ていれば人数の文だけ書き換える（合言葉を選んで写せるように、作り直さない）
    if ($('lobby-info') && ($('passcode')?.textContent ?? null) === (m.pass ?? null)) { $('lobby-info').innerHTML = info; return; }
    $('overlay').innerHTML = `<div class="dialog"><h3>対戦相手を待っています</h3><p class="ttitle" id="lobby-title" hidden></p>${m.pass
      ? `<div class="passbox"><span class="dimtxt">合言葉</span><b id="passcode">${esc(m.pass)}</b></div><p class="dimtxt">知り合いだけの卓です（一覧には出ません）。この合言葉を伝えて、「合言葉で入る」から入ってもらってください。</p>` : ''}
      <p id="lobby-info">${info}</p>
      <button class="act next" id="start-now">今すぐ始める</button><div class="or"></div><button class="act" id="cancel">やめる</button></div>`;
    if (m.title) { $('lobby-title').textContent = `卓の名前：${m.title}`; $('lobby-title').hidden = false; }   // 人が打った文字なので textContent
    $('start-now').onclick = () => post('/api/start', { token: online.token });
    $('cancel').onclick = () => { gameId++; leaveOnline(true); dialog(); };
    return;
  }
  if (m.type === 'replaced') { gameId++; leaveOnline(); dialog('<h3>別の窓で開きました</h3><p>この卓は別の窓（タブ）で続いています。</p>'); return; }
  if (m.type === 'chat') { showChat(m); return; }
  if (m.status === 'done') forgetOnline();
  syncChatbar(m.status === 'playing');
  $('overlay').className = '';
  names = m.names; online.tags = m.tags; online.deadline = m.deadline; T = m.t; H = m.hand; curNo = m.handId - 1;
  if (m.handId !== online.handId) {
    online.handId = m.handId; online.logged = 0; online.seen = false;
    shown = 0; handKey++; lastSeat = -1; said = {}; saidStreet = 0; $('result').textContent = '';
    log(`ハンド ${m.handId}　${H.sb}/${H.bb}`, 'hd');
  }
  for (; online.logged < H.history.length; online.logged++) {
    const h = H.history[online.logged];
    if (h.type === 'post') continue;
    if (h.street !== saidStreet) { said = {}; saidStreet = h.street; }
    said[h.seat] = histLabel(h);
    log(`${names[h.seat]}：${histLabel(h)}`, h.seat === HUMAN ? 'me' : '');
  }
  if (!H.done && H.street !== saidStreet) { said = {}; saidStreet = H.street; }
  settled = false; pending = null;
  if (!H.done && H.toAct === HUMAN) {
    la = legalActions(H); raiseTo = la.minTo;
    // 断られたとき（持ち時間が切れた直後・要求が多すぎる 429 など）は理由を進行の欄に出す（前は黙って捨てていた）
    pending = a => {
      pending = null; render();
      post('/api/action', { token: online.token, ...a })
        .then(async r => { if (!r.ok) { const j = await r.json().catch(() => ({})); log(`送れませんでした：${j.error || r.status}`, 'fb'); } })
        .catch(() => log('サーバーに繋がりませんでした。', 'fb'));
    };
  }
  showOnline(m, id);
}

async function showOnline(m, id) {
  const tok = ++online.rev;
  render();
  while (shown < H.board.length) {
    shown += shown === 0 ? 3 : 1; render();
    await sleep(H.done ? 650 : 380);
    if (id !== gameId || !online || tok !== online.rev) return;
  }
  if (!H.done) return;
  settled = true;
  const text = resultText();
  $('result').textContent = text;
  if (!online.seen) { online.seen = true; log(text, 'win'); myModel.observe(H, HUMAN); }
  render();
  if (m.status === 'done') {
    // places（同順位つき）が無い古いサーバーなら standings の並びから 1 位ずつ振る。endTags は終了画面用の札（CPU・途中で退出）
    const places = m.places || m.standings.map((seat, i) => ({ seat, place: i + 1 })), tags = m.endTags || online.tags, n = T.n;
    await sleep(2500);
    if (id !== gameId) return;
    const res = placeList(places, n, s => tags[s]);
    leaveOnline();
    dialog(`<h3>${res.head}</h3><p>オンライン対戦が終わりました。</p>${res.list}`);
  }
}

// ---------- 決まり文句のチャット（オンラインだけ）。自由入力は無い（仕様書 9 章「決まり文句のチャット」） ----------
// サーバー（src/server/online.js の CHAT）と同じ並び。送るのは番号だけで、届いた文（サーバーの表の文）は textContent で出す
const CHAT = ['よろしく', 'ナイスハンド', 'ありがとう', 'おつかれさま', '考え中…'];
const CHAT_MS = 3000, BUBBLE_MS = 4000;
const bubbles = {};
$('chatbar').innerHTML = CHAT.map((t, i) => `<button class="ghost" data-c="${i}">${esc(t)}</button>`).join('');
$('chatbar').onclick = e => {
  const b = e.target.closest('button[data-c]');
  if (!b || !online) return;
  const bs = $('chatbar').querySelectorAll('button');
  bs.forEach(x => (x.disabled = true));               // 続けて押せないように（サーバーも CHAT_MS に 1 回まで）
  setTimeout(() => bs.forEach(x => (x.disabled = false)), CHAT_MS);
  post('/api/chat', { token: online.token, id: Number(b.dataset.c) })
    .then(async r => { if (!r.ok) { const j = await r.json().catch(() => ({})); log(`送れませんでした：${j.error || r.status}`, 'fb'); } }).catch(() => {});
  b.blur();
};
function syncChatbar(on) { $('chatbar').hidden = !(on && online); }
// 置き場所: 画面の高さに合わせて卓を縮める幅（981px 以上）では右の「進行」の欄の頭に置く（卓の下に置くと卓が縮み、1024×768 で自分の席が操作のボタンに重なった）。
// 980px 以下はページごと縦に送る作りなので、操作の下に置く（style.css の @media (max-width: 980px) と同じ境目）
const wideMq = matchMedia('(min-width: 981px)');
const placeChatbar = () => { const bar = $('chatbar'); if (wideMq.matches) $('log-panel').querySelector('h2').after(bar); else $('actions').after(bar); bar.classList.toggle('side', wideMq.matches); };
wideMq.addEventListener('change', placeChatbar); placeChatbar();
function clearBubbles() { for (const k of Object.keys(bubbles)) { clearTimeout(bubbles[k].timer); bubbles[k].el.remove(); delete bubbles[k]; } }
// 席の近くに数秒だけ吹き出しを出す。卓の描き直し（render）では消えないよう、席とは別の要素にする。押せる物の上に被っても邪魔しない（pointer-events: none）
function showChat(m) {
  if (!T || !names) return;
  const text = typeof m.text === 'string' ? m.text : CHAT[m.id] ?? '';
  log(`${names[m.seat] ?? ''}：「${text}」`, 'chat');
  if (bubbles[m.seat]) { clearTimeout(bubbles[m.seat].timer); bubbles[m.seat].el.remove(); }
  const [x, y] = seatXY(m.seat), el = document.createElement('div');
  el.className = `bubble${y < 50 ? ' below' : ''}`;
  el.style.left = `clamp(calc(var(--sw) / 2), ${x}%, calc(100% - var(--sw) / 2))`; el.style.top = `${y}%`;
  el.textContent = text;
  $('table').append(el);
  bubbles[m.seat] = { el, timer: setTimeout(() => { el.remove(); delete bubbles[m.seat]; }, BUBBLE_MS) };
}

// 入口・待機画面・終了画面・振り返り（#overlay）が出ている間は、後ろのヘッダーと卓を inert にする（Tab・クリックが後ろに届かない）。
// overlay の class を書き換える所が多いので、ここで見張って揃える
const syncInert = () => { const on = $('overlay').className === 'on'; for (const el of document.querySelectorAll('body > header, body > main')) el.inert = on; };
new MutationObserver(syncInert).observe($('overlay'), { attributes: true, attributeFilter: ['class'] });
syncInert();
// オンライン対戦の間は、ヘッダーの「速さ」「ヒント」を隠す（どちらも CPU 戦にしか効かない: 速さは CPU が打つ間の長さで、オンラインの進行はサーバーが決める。
// ヒントはオンラインでは出さない）。online を入れ替える connectOnline・leaveOnline から呼ぶ。.switch は CSS で display を持つので hidden ではなく style で消す
function syncOnlineUi() { for (const id of ['speed', 'hint']) $(id).closest('label').style.display = online ? 'none' : ''; syncChatbar(false); clearBubbles(); }
$('new').onclick = () => { gameId++; stopSolving(); leaveOnline(true); dialog(); };
// ヘッダーの「遊び方」: ゲーム中に開いたら、閉じると卓に戻る（打っている途中の番はそのまま）
$('guide').onclick = () => guide(closeOverlay);
setInterval(() => { const c = $('clock'); if (c && online && online.deadline) c.textContent = `残り ${Math.max(0, Math.ceil((online.deadline - Date.now()) / 1000))} 秒`; }, 250);
$('speed').value = localStorage.getItem('speed') || 'normal';
$('speed').onchange = () => { localStorage.setItem('speed', $('speed').value); $('speed').blur(); };
// 解いている途中にオフ → オンにしても、計算し直さない（同じ局面の計算がもう走っている）
$('hint').onchange = () => { if (pending && !online && $('hint').checked && !hint && !(turnHint && turnHint.waiting)) computeHint(); if (H) renderHint(); };
document.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  // 遊び方・これまでの記録が出ている間は、後ろの卓にキーを届けない（ゲーム中に開くと、F・C・R で打ててしまう）。Esc で閉じる
  const top = $('overlay').className === 'on' && $('overlay').querySelector('.guide, .progress');
  if (top) { if (k === 'escape') ($('guide-close') || $('prog-close')).click(); return; }
  if (e.target.id === 'amt') {     // 額の入力欄: 数字はそのまま打てる。Enter で実行、Esc で欄を抜ける
    // 空欄（消して打ち直している途中）の Enter では打たない。直す前は、前の額のままレイズしていた
    if (k === 'enter' && pending && la.canRaise) { e.preventDefault(); if (e.target.value.trim() !== '') pending({ type: 'raise', to: raiseTo }); }
    else if (k === 'escape') e.target.blur();
    return;
  }
  // スイッチ（ヒント・知り合いだけ）に Tab で来ているとき: Space はそのまま切り替わる。Enter でも切り替える。ほかのキー（F / C / R など）は通常どおり
  if (e.target.type === 'checkbox') {
    if (k === 'enter') { e.preventDefault(); e.target.click(); return; }
    if (k === ' ') return;
  } else if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (pending && setRaise && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const d = { arrowright: 1, arrowup: 1, arrowleft: -1, arrowdown: -1 }[k];
    if (d) { e.preventDefault(); setRaise.step(d, e.shiftKey); return; }
    if (k >= '1' && k <= '6') { setRaise.preset(Number(k) - 1); return; }
  }
  if (e.target.id === 'nick') return;
  if (k === 'h') { if (online) return;   // オンラインではヒントを出さない（直す前は H で切り替わり、自分の番なら見えないヒントを計算していた）
    $('hint').checked = !$('hint').checked; $('hint').onchange(); }
  else if (nextResolve && k === 'v' && records.length && !online) review();
  else if (nextResolve && (k === ' ' || k === 'enter')) { e.preventDefault(); $('overlay').className = ''; nextResolve(); }
  else if (pending) {
    if (k === 'f' && la.canFold) pending({ type: 'fold' });
    else if (k === 'c') pending({ type: la.canCheck ? 'check' : 'call' });
    else if (k === 'r' && la.canRaise) pending({ type: 'raise', to: raiseTo });
  }
});
// 初めて開いた人には、入口の前に遊び方を 1 回出す（閉じると入口。オンラインの卓に戻るときは出さない）
const firstDialog = () => { let seen = true; try { seen = !!localStorage.getItem(GUIDE_SEEN); } catch { /* 読めなければ出さない */ } if (seen) dialog(); else guide(() => dialog()); };
resumeOnline().then(ok => { if (!ok) firstDialog(); }, firstDialog);
