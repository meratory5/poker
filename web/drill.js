// スポット練習の画面（2026-12-16）。中身の計算は src/ai/drill.js、ここは出題・採点の表示・成績だけ。
// 1 対 1 のプッシュ/フォールド（本物の均衡が分かっている局面）が主。3〜6 人のプッシュ/フォールド（src/ai/drill6.js、縮めたゲームの近似）は
// 種類を選んだときだけ出し、画面に「近似」と出す（2026-12-16）。
import { RANKS } from '../src/core/cards.js';
import { CLASS_COMBOS, COMBOS, className } from '../src/core/handclass.js';
import { DRILL_STACKS, BANDS, makeSpot, grade, roleFreq, roleRange, explain, loadDrill, saveDrill, addResult, drillSummary, emptyDrill, missPool, makeToy, gradeToy, addToy, toyBluff, toyCall, sizeLabel, addSolved, situationKey, weakestSituation } from '../src/ai/drill.js';
import { MULTI_N, makeSpot6, grade6, spotText6, posName, tableGain, addMulti } from '../src/ai/drill6.js';
import { pushFold6 } from '../src/ai/tables.js';
import { RIVER_STACKS, gradeRiver, actLabel, histText, CLOSE_RIVER, MIX_RIVER } from '../src/ai/drill-river.js';
import { gradeTurn, turnHistText, CLOSE_TURN, MIX_TURN } from '../src/ai/drill-turn.js';
import { PRE_STACKS, PRE_GROUPS, gradePre, pathText, CLOSE_PRE, MIX_PRE } from '../src/ai/drill-pre.js';

const $ = id => document.getElementById(id);
const SUIT = ['♣', '♦', '♥', '♠'], SUITCLS = ['c', 'd', 'h', 's'];
const NAME = { push: 'オールイン', fold: 'フォールド', call: 'コール' };
const ROLE = { sb: 'SB（先に打つ）', bb: 'BB（オールインを受ける）' };
const OPT_KEY = 'yomisuji.drill.opts';
const STORE = (() => { try { const s = globalThis.localStorage; s.getItem('x'); return s; } catch { return { getItem: () => null, setItem() {}, removeItem() {} }; } })();

let opts = { kind: 'pf', role: 'both', band: 'all', edge: true, review: true, mn: 'all', mk: 'both', rs: 'all', rp: 'both', ps: 'all', pp: 'all' };
try { opts = { ...opts, ...JSON.parse(STORE.getItem(OPT_KEY) || '{}') }; } catch { /* 壊れていれば既定のまま */ }
let rec = loadDrill(STORE);
let spot = null, result = null, hole = null, streak = 0, toy = null, toyPick = null, m6 = null;   // m6 = 3〜6 人の問題
let rv = null, rvWait = false, rvErr = null, rvId = 0;   // rv = リバーの問題（その場で解く。ワーカーで作る）
// リバーの問題はワーカーで作る。ワーカーが使えない所（古いブラウザ・テスト）ではこの画面の中で作る
let rvWorker = null;
try { if (typeof Worker === 'function') rvWorker = new Worker(new URL('./drill-worker.js', import.meta.url), { type: 'module' }); } catch { rvWorker = null; }
const RIVER_PATHS_OF = { both: null, act: [[], [0]], face: [[1], [2], [0, 1], [0, 2]] };
const SOLVED = k => k === 'river' || k === 'pre' || k === 'turn';
const TURN_PATHS_OF = { both: null, act: ['first', 'check'], face: ['bet'] };   // その場で解く種類
// その場で解く種類の出題の設定（ワーカーに渡す形）
function solvedOpts(kind) {
  return kind === 'pre'
    ? { stacks: opts.ps === 'all' ? PRE_STACKS : [Number(opts.ps)], paths: PRE_GROUPS[opts.pp] || undefined, edge: opts.edge ? 0.6 : 0 }
    : { stacks: opts.rs === 'all' ? RIVER_STACKS : [Number(opts.rs)], paths: (kind === 'turn' ? TURN_PATHS_OF : RIVER_PATHS_OF)[opts.rp] || undefined, edge: opts.edge ? 0.6 : 0 };
}
// ワーカーへの頼みは id で返事を振り分ける（先読みと、いま待っている問題が重なることがある。2026-12-17）
const waiting = new Map();
function ask(kind, o, cb) {
  const id = ++rvId;
  if (rvWorker) {
    waiting.set(id, cb);
    rvWorker.onmessage = e => { const f = waiting.get(e.data && e.data.id); if (f) { waiting.delete(e.data.id); f(e.data); } };
    rvWorker.onerror = () => { rvWorker = null; const fs = [...waiting.values()]; waiting.clear(); for (const f of fs) f({ retry: true }); };
    rvWorker.postMessage({ id, kind, opts: o });
    return id;
  }
  setTimeout(async () => {
    try {
      if (kind === 'pre') { const { makePreSpot } = await import('../src/ai/drill-pre.js'); cb({ spot: makePreSpot(Math.random, o) }); }
      else if (kind === 'turn') { const { makeTurnSpot } = await import('../src/ai/drill-turn.js'); cb({ spot: makeTurnSpot(Math.random, o) }); }
      else { const { makeRiverSpot } = await import('../src/ai/drill-river.js'); cb({ spot: makeRiverSpot(Math.random, o) }); }
    }
    catch (err) { cb({ error: String(err && err.message || err) }); }
  }, 30);
  return id;
}
// 先読み: 答えを見ている間に次の問題をワーカーで作っておく（ターンは 1 問 3〜7 秒かかるため）。
// ahead = { key, data（届いた返事。まだなら null）, then（届いたら呼ぶ） }。設定が変わったら key が合わず捨てる
let ahead = null;
const aheadKey = kind => JSON.stringify([kind, solvedOpts(kind)]);
function prefetch() {
  if (!rvWorker || !SOLVED(opts.kind)) return;
  const kind = opts.kind, key = aheadKey(kind);
  if (ahead && ahead.key === key) return;
  const a = { key, data: null, then: null };
  ahead = a;
  ask(kind, solvedOpts(kind), d => { a.data = d; if (a.then) a.then(d); });
}
function requestRiver() {
  const kind = opts.kind, key = aheadKey(kind), mine = {};
  current = mine;
  const done = d => {
    if (current !== mine) return;   // 設定を変えた後に届いた古い問題は捨てる
    if (d.retry) { requestRiver(); return; }   // ワーカーが落ちた: 画面の中で作り直す
    rvWait = false;
    if (d.error || !d.spot) { rvErr = d.error || '問題を作れませんでした'; rv = null; } else { rv = { ...d.spot, kind }; rvErr = null; }
    render();
  };
  if (ahead && ahead.key === key) {
    const a = ahead;
    ahead = null;
    if (a.data) { done(a.data); return; }
    a.then = done;
    return;
  }
  ahead = null;
  ask(kind, solvedOpts(kind), done);
}
let current = null;

const cardHtml = c => `<div class="card ${SUITCLS[c & 3]}"><b>${RANKS[c >> 2] === 'T' ? '10' : RANKS[c >> 2]}</b><i>${SUIT[c & 3]}</i></div>`;
const bb = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + 'bb';
const pct = v => Math.round(v * 100) + '%';

function stacksFor(band) {
  if (band === 'all') return DRILL_STACKS;
  const [lo, hi] = band.split('-').map(Number);
  return DRILL_STACKS.filter(s => s >= lo && s <= hi);
}

function next() {
  if (opts.kind === 'toy') { toy = makeToy(); toyPick = null; spot = null; result = null; render(); return; }
  toy = null; m6 = null; rv = null; rvErr = null;
  if (SOLVED(opts.kind)) { spot = null; result = null; rvWait = true; render(); requestRiver(); return; }
  if (opts.kind === 'pf6') {
    spot = null;
    m6 = makeSpot6(Math.random, { n: opts.mn === 'all' ? MULTI_N : [Number(opts.mn)], kind: opts.mk === 'both' ? null : opts.mk, edge: opts.edge ? 0.6 : 0 });
    const cs = CLASS_COMBOS[m6.cls];
    hole = COMBOS[cs[Math.floor(Math.random() * cs.length)]];
    result = null;
    render();
    return;
  }
  spot = makeSpot(Math.random, { role: opts.role, stacks: stacksFor(opts.band), edge: opts.edge ? 0.6 : 0, review: opts.review ? missPool(rec) : [] });
  const combos = CLASS_COMBOS[spot.cls];
  hole = COMBOS[combos[Math.floor(Math.random() * combos.length)]];
  result = null;
  render();
}

function answer(act) {
  if (rv && !result) {
    result = rv.kind === 'pre' ? gradePre(rv, Number(act)) : rv.kind === 'turn' ? gradeTurn(rv, Number(act)) : gradeRiver(rv, Number(act));
    streak = result.correct ? streak + 1 : 0;
    rec = addSolved(rec, rv.kind, result, situationKey(rv.kind, rv));
    saveDrill(STORE, rec);
    render();
    prefetch();
    return;
  }
  if (m6 && !result) {
    result = grade6(m6, act);
    streak = result.correct ? streak + 1 : 0;
    rec = addMulti(rec, result);
    saveDrill(STORE, rec);
    render();
    return;
  }
  if (!spot || result) return;
  result = grade(spot, act);
  streak = result.correct ? streak + 1 : 0;
  rec = addResult(rec, spot, result);
  saveDrill(STORE, rec);
  render();
}

function answerToy(v) {
  if (!toy || toyPick != null) return;
  toyPick = v;
  const ok = gradeToy(toy, v);
  streak = ok ? streak + 1 : 0;
  rec = addToy(rec, ok);
  saveDrill(STORE, rec);
  render();
}

function toyQuestion() {
  const q = toy, size = sizeLabel(q.f);
  const text = q.kind === 'bluff'
    ? `リバー。あなたは賭ける側で、手は<b>ナッツか、必ず負けるブラフ</b>のどちらか。<b>${size}</b> を賭けるとき、賭ける手の中のブラフの割合を何 % にすると、相手はコールしてもフォールドしても同じになる？`
    : `リバー。相手が <b>${size}</b> を賭けてきた。相手の手はナッツかブラフのどちらかで、あなたの手は<b>ブラフにだけ勝つ</b>。何 % の頻度でコールすれば、相手のブラフが得も損もしなくなる？`;
  let html = `<div class="dq"><p class="dsitu">${text}</p>`;
  if (toyPick == null) return html + `<div class="dacts">${q.choices.map((v, i) => `<button class="dact" data-t="${v}">${v}%<kbd>${i + 1}</kbd></button>`).join('')}</div></div>`;
  const ok = gradeToy(q, toyPick), f = q.f;
  const how = q.kind === 'bluff'
    ? `ポットを 1 とすると、相手はコールに ${f.toFixed(2)} 払って ${(1 + f).toFixed(2)} を取りに行きます。ブラフの割合 b が ${f.toFixed(2)} ÷ (1 + 2×${f.toFixed(2)}) = ${(toyBluff(f) * 100).toFixed(1)}% のとき、コールの得（b × ${(1 + f).toFixed(2)}）と損（(1 − b) × ${f.toFixed(2)}）が釣り合います。`
    : `ポットを 1 とすると、相手のブラフは ${f.toFixed(2)} を賭けて 1 を取りに行きます。コールの頻度 c が 1 ÷ (1 + ${f.toFixed(2)}) = ${(toyCall(f) * 100).toFixed(1)}% のとき、ブラフの得（(1 − c) × 1）と損（c × ${f.toFixed(2)}）が釣り合います。`;
  html += `<div class="dfb ${ok ? 'dok' : 'dmiss'}"><h3>${ok ? '正解' : `ちがいます（答えは ${q.correct}%）`}</h3><p>${how}</p>
    <p class="dimtxt">これは「ナッツかブラフ」と「ブラフにだけ勝つ手」だけのおもちゃのゲームの、厳密な均衡です。実際のリバーでは手の強さが連続しているので、ゲームの中のヒント（その場で解くリバー）の答えはこれと少しずれます。${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p></div>`;
  return html + `<div class="dacts"><button class="dact next" id="dnext">次の問題<kbd>Enter</kbd></button></div></div>`;
}

// 3〜6 人のプッシュ/フォールドの問題（縮めたゲームの近似）
function question6() {
  const s = m6, open = s.q == null, acts = open ? ['push', 'fold'] : ['call', 'fold'], keys = open ? { push: 'A', fold: 'F' } : { call: 'C', fold: 'F' };
  let html = `<div class="dq"><p class="dtag">近似（3 人以上は本物の均衡が分からないので、縮めたゲームの均衡の近似で答え合わせします）</p><p class="dsitu">${spotText6(s)}。</p><div class="dhand">${hole.map(cardHtml).join('')}<span>${className(s.cls)}</span></div>`;
  if (!result) return html + `<div class="dacts">${acts.map(a => `<button class="dact ${a}" data-a="${a}">${NAME[a]}<kbd>${keys[a]}</kbd></button>`).join('')}</div></div>`;
  const g = result, t = pushFold6(s.n, s.S), p1 = v => (v * 100).toFixed(1) + '%';
  const head = { ok: ['dok', '正解'], mixed: ['dok', '正解（表では混ぜる手）'], close: ['dclose', 'ほぼ互角（表とは逆だが差は小さい）'], miss: ['dmiss', 'ミス'] }[g.verdict];
  const rows = g.acts.map((a, i) => `<tr class="${a === g.act ? 'you' : ''}"><td>${NAME[a]}</td><td>${bb(g.ev[i])}</td><td>${pct(i === 0 ? g.freq : 1 - g.freq)}</td></tr>`).join('');
  const why = open
    ? `後ろの人が表どおりに受けてくるとしたときの値です。この手だと全員が降りるのは ${p1(g.fold)}。${g.callers.filter(c => c.p > 0.0005).map(c => `${posName(s.n, c.pos)} が受ける ${p1(c.p)}（勝率 ${p1(c.eq)}）`).join('、')}。`
    : `${posName(s.n, s.p)} が表どおりの範囲（全体の ${pct(avg(t.push[s.p]))}）でオールインしてくるとしたときの値です。その範囲に対するこの手の勝率は ${p1(g.eq)}、コールが得になる境目の勝率は ${p1(g.need)} です。`;
  const gn = tableGain(s.n, s.S), range = open ? t.push[s.p] : t.call[s.p][s.q];
  html += `<div class="dfb ${head[0]}"><h3>${head[1]}${g.verdict === 'miss' || g.verdict === 'close' ? `<span>損 ${g.loss.toFixed(2)}bb</span>` : ''}</h3>
    <table class="devs"><tr class="cols"><th></th><th>値（手の初めから）</th><th>表の頻度</th></tr>${rows}</table>
    <p class="dimtxt">${why}${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p>
    <h4>${s.n} 人・${s.S}bb で ${open ? `${posName(s.n, s.p)} が最初にオールインする手` : `${posName(s.n, s.p)} のオールインを ${posName(s.n, s.q)} が受ける手`}（全体の ${pct(avg(range))}）</h4>${gridHtml(range, open ? '#c98f2e' : '#3f9468', open ? 'オールイン' : 'コール', s.cls)}
    <p class="dimtxt">この表の打ち方から 1 人だけ打ち方を替えて得られる量は、縮めたゲームの中で最大 ${gn.push.toFixed(4)}bb（入る側）・${gn.call.toFixed(4)}bb（受ける側）。2 人目のコール・相手どうしの札の重なり・順位の重み（ICM）は入っていません。</p></div>`;
  return html + `<div class="dacts"><button class="dact next" id="dnext">次の問題<kbd>Enter</kbd></button></div></div>`;
}
// 範囲の大きさ（組み合わせの数の重み付き）
const avg = f => { let a = 0, w = 0; for (let c = 0; c < 169; c++) { const n = CLASS_COMBOS[c].length; a += f[c] * n; w += n; } return a / w; };

// リバーの問題（その場で解いたリバーの部分ゲームの均衡）
function questionRiver() {
  const T = opts.kind === 'turn';
  const tag = T ? '<p class="dtag">近似（ターンからリバーの終わりまでを解いた均衡。両者の手を 1 人 120 通りに間引く。前提: プリフロップは 1 対 1 の表の範囲、フロップは両者チェック）</p>'
    : '<p class="dtag">リバーだけを解いた均衡（前提: プリフロップは 1 対 1 の表の範囲、フロップとターンは両者チェック）</p>';
  if (rvWait) return `<div class="dq">${tag}<p class="dsitu">${T ? 'ターン' : 'リバー'}を解いています…（${T ? '3〜7 秒' : '数秒'}かかります）</p></div>`;
  if (rvErr || !rv) return `<div class="dq">${tag}<p class="dsitu">問題を作れませんでした（${rvErr || '局面が見つかりません'}）。</p><div class="dacts"><button class="dact next" id="dnext">もう一度<kbd>Enter</kbd></button></div></div>`;
  const s = rv, hText = T ? turnHistText(s) : histText(s);
  const situ = `${s.S}bb の 1 対 1。SB が 2bb にオープンし、BB がコール。${T ? 'フロップは両者チェック。ターンで' : 'フロップとターンは両者チェック。'}ポット <b>${s.pot}bb</b>、残りは各 ${s.stacks[0]}bb。<br>あなたは <b>${s.actor}</b>${s.actor === 'BB' ? '（先に打つ）' : '（後に打つ）'}。${s.hist.length ? `ここまで: ${hText}。` : 'あなたが先に打つ番です。'}`;
  let html = `<div class="dq">${tag}<p class="dsitu">${situ}</p><div class="dboard">${s.board.map(cardHtml).join('')}</div><div class="dhand">${s.combo.map(cardHtml).join('')}<span>${className(s.cls)}</span></div>`;
  if (!result) return html + `<div class="dacts">${s.actions.map((a, i) => `<button class="dact" data-a="${i}">${actLabel(a, s.pot)}<kbd>${i + 1}</kbd></button>`).join('')}</div></div>`;
  const g = result, close = T ? CLOSE_TURN : CLOSE_RIVER, mix = T ? MIX_TURN : MIX_RIVER;
  const head = { ok: ['dok', '正解'], mixed: ['dok', '正解（均衡では混ぜる手）'], close: ['dclose', 'ほぼ互角（均衡とは違うが差は小さい）'], miss: ['dmiss', 'ミス'] }[g.verdict];
  const rows = s.actions.map((a, i) => `<tr class="${i === g.act ? 'you' : ''}"><td>${actLabel(a, s.pot)}</td><td>${bb(s.values[i])}</td><td>${pct(s.freq[i])}</td><td>${pct(s.rangeFreq[i])}</td></tr>`).join('');
  const valNote = T ? '値は、相手がこの均衡どおりに打つとしたときの期待値で、この判断の時点から数えます（降りると ±0、ポットは取ったときに足す）。'
    : '値は、相手がこのリバーの均衡どおりに打つとしたときの期待値です（降りる・チェックの後に負けるなども含めて、リバーが始まった時点から数える）。';
  const tree = T ? `ターンの賭けは 1/3 ポットと 3/4 ポット、レイズは 3/4 ポット。リバーの賭けは 2/3 ポット、レイズは 3/4 ポット 1 回の木で、${s.iters} 回解いた均衡からの遠さは ${s.exploitability.toFixed(4)}bb/ハンドです（間引いた手の上での値）。${s.actor === 'SB' ? 'SB の局面は、BB の最初を解いて取った範囲で解き直しています。' : ''}`
    : `このリバーを ${s.iters} 回解いた均衡からの遠さは ${s.exploitability.toFixed(4)}bb/ハンドです。賭けの額は 1/3 ポットと 3/4 ポット、レイズは 3/4 ポットだけの木で解いています。`;
  html += `<div class="dfb ${head[0]}"><h3>${head[1]}${g.verdict === 'miss' || g.verdict === 'close' ? `<span>損 ${g.loss.toFixed(2)}bb</span>` : ''}</h3>
    <table class="devs"><tr class="cols"><th></th><th>${T ? '値（この判断から）' : '値（リバーの始めから）'}</th><th>この手の頻度</th><th>範囲全体</th></tr>${rows}</table>
    <p class="dimtxt">${valNote}「範囲全体」は、この局面に来る手全体でそのアクションを選ぶ割合です。${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p>
    <p class="dimtxt">正解の決め方: その手でいちばん多く選ぶアクションが答え。${Math.round(mix * 100)}% 以上選ぶアクションも混ぜる手として正解、損が ${close}bb 未満なら「ほぼ互角」。${tree}</p></div>`;
  return html + `<div class="dacts"><button class="dact next" id="dnext">次の問題<kbd>Enter</kbd></button></div></div>`;
}

// 1 対 1 のプリフロップ 12〜25bb（縮めたゲームをその場で解き直した均衡。近似）
function questionPre() {
  const tag = '<p class="dtag">近似（縮めたゲームの均衡: 賭け額は 1 種類ずつ、フロップ以降は「勝率のうち取れる割合」の経験則で分ける）</p>';
  if (rvWait) return `<div class="dq">${tag}<p class="dsitu">プリフロップを解いています…（その深さの最初の 1 問だけ数秒かかります）</p></div>`;
  if (rvErr || !rv) return `<div class="dq">${tag}<p class="dsitu">問題を作れませんでした（${rvErr || '局面が見つかりません'}）。</p><div class="dacts"><button class="dact next" id="dnext">もう一度<kbd>Enter</kbd></button></div></div>`;
  const s = rv, cs = CLASS_COMBOS[s.cls], hc = COMBOS[cs[(s.cls * 7) % cs.length]];
  const situ = `1 対 1、有効スタック <b>${s.S}bb</b>（SB 0.5bb・BB 1bb）。あなたは <b>${s.actor}</b>。${s.path ? `ここまで: ${pathText(s.path, s.S)}。` : 'あなたが最初に打つ番です。'}`;
  let html = `<div class="dq">${tag}<p class="dsitu">${situ}</p><div class="dhand">${hc.map(cardHtml).join('')}<span>${className(s.cls)}</span></div>`;
  if (!result) return html + `<div class="dacts">${s.labels.map((l, i) => `<button class="dact" data-a="${i}">${l}<kbd>${i + 1}</kbd></button>`).join('')}</div></div>`;
  const g = result;
  const head = { ok: ['dok', '正解'], mixed: ['dok', '正解（縮めたゲームの均衡では混ぜる手）'], close: ['dclose', 'ほぼ互角（均衡とは違うが差は小さい）'], miss: ['dmiss', 'ミス'] }[g.verdict];
  const rows = s.labels.map((l, i) => `<tr class="${i === g.act ? 'you' : ''}"><td>${l}</td><td>${bb(s.values[i])}</td><td>${pct(s.freq[i])}</td><td>${pct(s.rangeFreq[i])}</td></tr>`).join('');
  html += `<div class="dfb ${head[0]}"><h3>${head[1]}${g.verdict === 'miss' || g.verdict === 'close' ? `<span>損 ${g.loss.toFixed(2)}bb</span>` : ''}</h3>
    <table class="devs"><tr class="cols"><th></th><th>値（手の初めから）</th><th>この手の頻度</th><th>ここに来る手全体</th></tr>${rows}</table>
    <p class="dimtxt">値は、相手がこの縮めたゲームの均衡どおりに打つとしたときの期待値です（手の初めから。降りると出したチップを失う）。正解の決め方: いちばん多く選ぶアクションが答え、${Math.round(MIX_PRE * 100)}% 以上選ぶアクションも正解、損が ${CLOSE_PRE}bb 未満なら「ほぼ互角」。${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p>
    <p class="dimtxt">ゲームのヒントの 1 対 1 のプリフロップ（10bb より深いとき）と同じ縮めたゲームを ${s.iters} 回解き直したもの（その中での均衡からの遠さ ${s.exploitability.toFixed(5)}bb/ハンド）。フロップ以降を経験則で近似しているので、本物のゲームの均衡ではありません。</p></div>`;
  return html + `<div class="dacts"><button class="dact next" id="dnext">次の問題<kbd>Enter</kbd></button></div></div>`;
}

function question() {
  if (opts.kind === 'pre') return questionPre();
  if (opts.kind === 'river' || opts.kind === 'turn') return questionRiver();
  if (toy) return toyQuestion();
  if (m6) return question6();
  const { role, S } = spot;
  const acts = role === 'sb' ? ['push', 'fold'] : ['call', 'fold'];
  const keys = role === 'sb' ? { push: 'A', fold: 'F' } : { call: 'C', fold: 'F' };
  const situ = role === 'sb'
    ? `あなたは <b>SB</b>（0.5bb を出している）。相手は BB（1bb）。有効スタックは <b>${S}bb</b>。オールインかフォールドか。`
    : `あなたは <b>BB</b>（1bb を出している）。SB が <b>${S}bb</b> のオールイン。コールかフォールドか。`;
  let html = `<div class="dq">${spot.review ? '<p class="dtag">復習（前に外した問題）</p>' : ''}<p class="dsitu">${situ}</p><div class="dhand">${hole.map(cardHtml).join('')}<span>${className(spot.cls)}</span></div>`;
  if (!result) {
    html += `<div class="dacts">${acts.map(a => `<button class="dact ${a}" data-a="${a}">${NAME[a]}<kbd>${keys[a]}</kbd></button>`).join('')}</div>`;
  } else {
    html += feedback();
    html += `<div class="dacts"><button class="dact next" id="dnext">次の問題<kbd>Enter</kbd></button></div>`;
  }
  return html + '</div>';
}

function feedback() {
  const g = result, { role, S } = spot;
  const head = { ok: ['dok', '正解'], mixed: ['dok', '正解（均衡では混ぜる手）'], close: ['dclose', 'ほぼ互角（均衡とは逆だが差は小さい）'], miss: ['dmiss', 'ミス'] }[g.verdict];
  const rows = g.acts.map((a, i) => `<tr class="${a === g.act ? 'you' : ''}"><td>${NAME[a]}</td><td>${bb(g.ev[i])}</td><td>${pct(i === 0 ? g.freq : 1 - g.freq)}</td></tr>`).join('');
  const x = explain(role, S, spot.cls), p1 = v => (v * 100).toFixed(1) + '%';
  const why = role === 'sb'
    ? `相手（BB）が均衡どおりに ${pct(roleFreq('bb', S))} の手でコールしてくるとしたときの値です。この手だと相手が降りるのは ${p1(x.fold)}、受けられたときの勝率は ${p1(x.eq)}。オールインがフォールドより得になる境目の勝率は ${p1(x.need)} です。`
    : `相手（SB）が均衡どおりに ${pct(roleFreq('sb', S))} の手でオールインしてくるとしたときの値です。その範囲に対するこの手の勝率は ${p1(x.eq)}。あと ${S - 1}bb 払って ${S + 1}bb を取りに行くので、コールが得になる境目の勝率は ${p1(x.need)} です。`;
  return `<div class="dfb ${head[0]}"><h3>${head[1]}${g.verdict === 'miss' || g.verdict === 'close' ? `<span>損 ${g.loss.toFixed(2)}bb</span>` : ''}</h3>
    <table class="devs"><tr class="cols"><th></th><th>値（手の初めから）</th><th>均衡の頻度</th></tr>${rows}</table>
    <p class="dimtxt">${why}${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p>
    <h4>${S}bb で ${role === 'sb' ? 'SB がオールインする手' : 'BB がコールする手'}（全体の ${pct(roleFreq(role, S))}）</h4>${grid(role, S, spot.cls)}</div>`;
}

// 13×13 の表。色の幅が頻度、白枠があなたの手
function grid(role, S, mine) {
  return gridHtml(roleRange(role, S), role === 'sb' ? '#c98f2e' : '#3f9468', role === 'sb' ? 'オールイン' : 'コール', mine);
}
function gridHtml(f, color, actLabel, mine) {
  let cells = '';
  for (let i = 12; i >= 0; i--) for (let j = 12; j >= 0; j--) {
    const hi = Math.max(i, j), lo = Math.min(i, j), cls = i === j ? hi * 14 : i > j ? hi * 13 + lo : lo * 13 + hi;
    const p = f[cls] * 100;
    cells += `<i class="${cls === mine ? 'you' : ''}" title="${className(cls)} ${Math.round(p)}%" style="background:linear-gradient(90deg,${color} 0 ${p}%,#1b212c ${p}% 100%)">${RANKS[hi]}${RANKS[lo]}${i === j ? '' : i > j ? 's' : 'o'}</i>`;
  }
  return `<div class="grid">${cells}</div><p class="legend"><b style="background:${color}"></b>${actLabel} <b style="background:#1b212c"></b>フォールド　白枠＝あなたの手</p>`;
}

// その場で解く問題の成績に足す 1 文: 損がいちばん大きい場面（3 問以上答えた場面から）
function weakText(r) {
  const w = weakestSituation(r);
  return w ? `。損がいちばん大きいのは「${w.label}」（${w.n} 問、1 問あたり ${(w.loss / w.n).toFixed(3)}bb）` : '';
}
function side() {
  const s = drillSummary(rec);
  const opt = (name, v, label) => `<option value="${v}"${opts[name] === v ? ' selected' : ''}>${label}</option>`;
  let html = `<section><h2>出題の設定</h2>
    <label class="drow">種類 <select id="o-kind">${opt('kind', 'pf', 'プッシュ/フォールド（1 対 1）')}${opt('kind', 'pf6', 'プッシュ/フォールド（3〜6 人・近似）')}${opt('kind', 'pre', 'プリフロップ 12〜25bb（1 対 1・近似）')}${opt('kind', 'turn', 'ターン（その場で解く・1 対 1・手を間引く）')}${opt('kind', 'river', 'リバー（その場で解く・1 対 1）')}${opt('kind', 'toy', 'リバーの釣り合い（おもちゃのゲーム）')}</select></label>
    <label class="drow"${opts.kind === 'pre' ? '' : ' hidden'}>深さ <select id="o-ps">${opt('ps', 'all', '12〜25bb')}${PRE_STACKS.map(S => opt('ps', String(S), `${S}bb`)).join('')}</select></label>
    <label class="drow"${opts.kind === 'pre' ? '' : ' hidden'}>場面 <select id="o-pp">${opt('pp', 'all', 'すべて')}${opt('pp', 'first', 'SB の最初')}${opt('pp', 'vsOpen', 'SB の入り方を受ける（BB）')}${opt('pp', 'later', 'その先（レイズ・オールインを受ける）')}</select></label>
    <label class="drow"${opts.kind === 'river' || opts.kind === 'turn' ? '' : ' hidden'}>深さ <select id="o-rs">${opt('rs', 'all', '25・40・100bb')}${RIVER_STACKS.map(S => opt('rs', String(S), `${S}bb`)).join('')}</select></label>
    <label class="drow"${opts.kind === 'river' || opts.kind === 'turn' ? '' : ' hidden'}>場面 <select id="o-rp">${opt('rp', 'both', 'すべて')}${opt('rp', 'act', '先に打つ・チェックされた後')}${opt('rp', 'face', 'ベットを受ける')}</select></label>
    <label class="drow"${opts.kind === 'pf6' ? '' : ' hidden'}>人数 <select id="o-mn">${opt('mn', 'all', '3〜6 人')}${MULTI_N.map(n => opt('mn', String(n), `${n} 人`)).join('')}</select></label>
    <label class="drow"${opts.kind === 'pf6' ? '' : ' hidden'}>場面 <select id="o-mk">${opt('mk', 'both', '入る・受ける')}${opt('mk', 'open', '最初に入る')}${opt('mk', 'call', 'オールインを受ける')}</select></label>
    <label class="drow">役割 <select id="o-role">${opt('role', 'both', 'SB と BB')}${opt('role', 'sb', 'SB だけ')}${opt('role', 'bb', 'BB だけ')}</select></label>
    <label class="drow">深さ <select id="o-band">${opt('band', 'all', '1〜20bb')}${BANDS.map(([lo, hi]) => opt('band', `${lo}-${hi}`, `${lo}〜${hi}bb`)).join('')}</select></label>
    <label class="drow"><input type="checkbox" id="o-edge"${opts.edge ? ' checked' : ''}> 迷いやすい手を多めに出す</label>
    <label class="drow"><input type="checkbox" id="o-review"${opts.review ? ' checked' : ''}> 前に外した問題を混ぜる（いま ${missPool(rec).length} 問）</label></section>`;
  html += `<section><h2>成績</h2>`;
  const mu = rec.multi && rec.multi.n ? rec.multi : null, ru = rec.river && rec.river.n ? rec.river : null, pu = rec.pre && rec.pre.n ? rec.pre : null, tu = rec.turn && rec.turn.n ? rec.turn : null;
  if (!s.all.n && !(rec.toy && rec.toy.n) && !mu && !ru && !pu && !tu) html += `<p class="dimtxt">まだ答えていません。</p>`;
  else if (s.all.n) {
    html += `<p>${s.all.n} 問中 正解 ${s.all.ok}（${pct(s.all.ok / s.all.n)}）、損の合計 ${s.all.loss.toFixed(2)}bb</p>`;
    html += `<p class="dimtxt">直近 ${s.recent.n} 問: 正解 ${pct(s.recent.ok / s.recent.n)}、1 問あたりの損 ${(s.recent.loss / s.recent.n).toFixed(3)}bb</p>`;
    html += `<table class="dcells"><tr class="cols"><th></th>${BANDS.map(([lo, hi]) => `<th>${lo}〜${hi}</th>`).join('')}</tr>`;
    for (const role of ['sb', 'bb']) {
      html += `<tr><td>${role.toUpperCase()}</td>${s.cells.filter(c => c.role === role).map(c => `<td>${c.n ? `${pct(c.ok / c.n)}<small>${c.n} 問</small>` : '—'}</td>`).join('')}</tr>`;
    }
    html += `</table>`;
    if (s.weak) html += `<p class="dimtxt">損がいちばん大きいのは ${s.weak.role.toUpperCase()} の ${s.weak.lo}〜${s.weak.hi}bb です（1 問あたり ${(s.weak.loss / s.weak.n).toFixed(3)}bb）。</p>`;
  }
  if (rec.toy && rec.toy.n) html += `<p class="dimtxt">リバーの釣り合い: ${rec.toy.n} 問中 正解 ${rec.toy.ok}（${pct(rec.toy.ok / rec.toy.n)}）</p>`;
  if (mu) html += `<p class="dimtxt">3〜6 人（近似）: ${mu.n} 問中 正解 ${mu.ok}（${pct(mu.ok / mu.n)}）、損の合計 ${mu.loss.toFixed(2)}bb</p>`;
  if (tu) html += `<p class="dimtxt">ターン（その場で解く）: ${tu.n} 問中 正解 ${tu.ok}（${pct(tu.ok / tu.n)}）、損の合計 ${tu.loss.toFixed(2)}bb${weakText(tu)}</p>`;
  if (ru) html += `<p class="dimtxt">リバー（その場で解く）: ${ru.n} 問中 正解 ${ru.ok}（${pct(ru.ok / ru.n)}）、損の合計 ${ru.loss.toFixed(2)}bb${weakText(ru)}</p>`;
  if (pu) html += `<p class="dimtxt">プリフロップ 12〜25bb（近似）: ${pu.n} 問中 正解 ${pu.ok}（${pct(pu.ok / pu.n)}）、損の合計 ${pu.loss.toFixed(2)}bb${weakText(pu)}</p>`;
  if (s.all.n || (rec.toy && rec.toy.n) || mu || ru || pu || tu) html += `<button class="ghost danger" id="o-clear">成績を消す</button>`;
  html += `</section><section><h2>この練習について</h2><p class="dimtxt">1 対 1 のプッシュ/フォールド（SB 0.5bb・BB 1bb、アンティなし）は、計算で均衡がほぼ厳密に出せる局面です（CFR+、均衡からの遠さ 0.00001bb/ハンド未満）。値は相手が均衡どおりに打つときの期待値で、損はいちばん良い選び方との差です。勝率の表は 1 組 2500 回の試行で作っているので、境目の手は 1% ほどの誤差を含みます。</p>
    <p class="dimtxt">「3〜6 人・近似」は、全員同じスタック（2〜12bb）で、最初に入る人はオールインか降りる、後ろは受けるか降りる、誰かが受けたら残りは降りる、という縮めたゲームを仮想プレイで解いた表で答え合わせします。3 人以上は均衡を厳密には出せないので、答えは近似です。</p>
    <p class="dimtxt">「プリフロップ 12〜25bb（近似）」は、ゲームのヒントと同じ 1 対 1 のプリフロップの縮めたゲーム（賭け額は 1 種類ずつ、フロップ以降は経験則の「取れる割合」）をその場で解き直し、SB の最初・BB の受け方・その先の判断を出します。縮めたゲームの均衡なので「近似」です。</p>
    <p class="dimtxt">「リバー（その場で解く）」は、ボードを配るたびにリバーだけを CFR+ で解き、その均衡で答え合わせします。リバーの中では本物の均衡ですが、そこに来る範囲は「プリフロップは 1 対 1 の表（縮めたゲームの均衡）の範囲、フロップとターンは両者チェック」という仮定から作っています。</p>
    <p class="dimtxt">「ターン（その場で解く）」は、ボードを 4 枚配るたびにターンからリバーの終わりまでを解き（DCFR）、その均衡で答え合わせします。前提はリバーと同じ範囲で、フロップは両者チェック。速さのため両者の手を 1 人 120 通りに間引き、SB の判断は BB の最初を解いて取ったチェック・ベットの範囲で解き直すので、リバーより近似の度合いが大きくなります。1 問に 3〜7 秒かかります。</p>
    <p class="dimtxt">「リバーの釣り合い」は、賭ける側がナッツかブラフ、受ける側がブラフにだけ勝つ手、という形だけのゲームの厳密な均衡（ブラフの割合とコールの頻度）を問います。</p>
    <p class="dimtxt">キー: A＝オールイン、C＝コール、F＝フォールド、1〜4＝選択肢（リバーはボタンの番号）、Enter＝次の問題</p></section>`;
  return html;
}

function render() {
  $('drill-q').innerHTML = question();
  $('drill-side').innerHTML = side();
  const s = drillSummary(rec);
  const cnt = k => (rec[k] && rec[k].n) || 0, oks = k => (rec[k] && rec[k].ok) || 0;
  const tn = cnt('toy') + cnt('multi') + cnt('river') + cnt('pre') + cnt('turn'), tok = oks('toy') + oks('multi') + oks('river') + oks('pre') + oks('turn');
  $('status').innerHTML = s.all.n + tn ? `正解 <b>${s.all.ok + tok}</b> / ${s.all.n + tn}` : '';
  for (const b of document.querySelectorAll('.dact[data-a]')) b.onclick = () => answer(b.dataset.a);
  for (const b of document.querySelectorAll('.dact[data-t]')) b.onclick = () => answerToy(Number(b.dataset.t));
  $('o-kind').onchange = e => setOpt('kind', e.target.value);
  $('o-review').onchange = e => setOpt('review', e.target.checked);
  for (const id of ['o-role', 'o-band', 'o-review']) $(id).disabled = opts.kind !== 'pf';
  $('o-edge').disabled = opts.kind === 'toy';
  $('o-rs').onchange = e => setOpt('rs', e.target.value);
  $('o-ps').onchange = e => setOpt('ps', e.target.value);
  $('o-pp').onchange = e => setOpt('pp', e.target.value);
  $('o-rp').onchange = e => setOpt('rp', e.target.value);
  $('o-mn').onchange = e => setOpt('mn', e.target.value);
  $('o-mk').onchange = e => setOpt('mk', e.target.value);
  if ($('dnext')) { $('dnext').onclick = next; $('dnext').focus(); }
  $('o-role').onchange = e => setOpt('role', e.target.value);
  $('o-band').onchange = e => setOpt('band', e.target.value);
  $('o-edge').onchange = e => setOpt('edge', e.target.checked);
  if ($('o-clear')) $('o-clear').onclick = () => { if (confirm('スポット練習の成績を消しますか？')) { rec = emptyDrill(); saveDrill(STORE, rec); streak = 0; render(); } };
}

function setOpt(k, v) {
  opts = { ...opts, [k]: v };
  try { STORE.setItem(OPT_KEY, JSON.stringify(opts)); } catch { /* 保存できなくても続ける */ }
  next();
}

document.addEventListener('keydown', e => {
  if (e.target.closest && e.target.closest('select, input')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if ((result || (toy && toyPick != null)) && (k === 'enter' || k === ' ')) { e.preventDefault(); next(); return; }
  if (toy && toyPick == null && /^[1-4]$/.test(k)) { e.preventDefault(); answerToy(toy.choices[Number(k) - 1]); return; }
  if (SOLVED(opts.kind)) {
    if (rvErr && (k === 'enter' || k === ' ')) { e.preventDefault(); next(); return; }
    if (rv && !result && /^[1-9]$/.test(k) && Number(k) <= rv.actions.length) { e.preventDefault(); answer(String(Number(k) - 1)); }
    return;
  }
  if (!result && (spot || m6)) {
    const map = (m6 ? m6.q == null : spot.role === 'sb') ? { a: 'push', f: 'fold' } : { c: 'call', f: 'fold' };
    if (map[k]) { e.preventDefault(); answer(map[k]); }
  }
});

next();
