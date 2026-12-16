// スポット練習の画面（2026-12-16）。中身の計算は src/ai/drill.js、ここは出題・採点の表示・成績だけ。
// 出すのは 1 対 1 のプッシュ/フォールド（本物の均衡が分かっている局面）だけ。近似の局面は出さない。
import { RANKS } from '../src/core/cards.js';
import { CLASS_COMBOS, COMBOS, className } from '../src/core/handclass.js';
import { DRILL_STACKS, BANDS, makeSpot, grade, roleFreq, roleRange, loadDrill, saveDrill, addResult, drillSummary, emptyDrill } from '../src/ai/drill.js';

const $ = id => document.getElementById(id);
const SUIT = ['♣', '♦', '♥', '♠'], SUITCLS = ['c', 'd', 'h', 's'];
const NAME = { push: 'オールイン', fold: 'フォールド', call: 'コール' };
const ROLE = { sb: 'SB（先に打つ）', bb: 'BB（オールインを受ける）' };
const OPT_KEY = 'yomisuji.drill.opts';
const STORE = (() => { try { const s = globalThis.localStorage; s.getItem('x'); return s; } catch { return { getItem: () => null, setItem() {}, removeItem() {} }; } })();

let opts = { role: 'both', band: 'all', edge: true };
try { opts = { ...opts, ...JSON.parse(STORE.getItem(OPT_KEY) || '{}') }; } catch { /* 壊れていれば既定のまま */ }
let rec = loadDrill(STORE);
let spot = null, result = null, hole = null, streak = 0;

const cardHtml = c => `<div class="card ${SUITCLS[c & 3]}"><b>${RANKS[c >> 2] === 'T' ? '10' : RANKS[c >> 2]}</b><i>${SUIT[c & 3]}</i></div>`;
const bb = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + 'bb';
const pct = v => Math.round(v * 100) + '%';

function stacksFor(band) {
  if (band === 'all') return DRILL_STACKS;
  const [lo, hi] = band.split('-').map(Number);
  return DRILL_STACKS.filter(s => s >= lo && s <= hi);
}

function next() {
  spot = makeSpot(Math.random, { role: opts.role, stacks: stacksFor(opts.band), edge: opts.edge ? 0.6 : 0 });
  const combos = CLASS_COMBOS[spot.cls];
  hole = COMBOS[combos[Math.floor(Math.random() * combos.length)]];
  result = null;
  render();
}

function answer(act) {
  if (!spot || result) return;
  result = grade(spot, act);
  streak = result.correct ? streak + 1 : 0;
  rec = addResult(rec, spot, result);
  saveDrill(STORE, rec);
  render();
}

function question() {
  const { role, S } = spot;
  const acts = role === 'sb' ? ['push', 'fold'] : ['call', 'fold'];
  const keys = role === 'sb' ? { push: 'A', fold: 'F' } : { call: 'C', fold: 'F' };
  const situ = role === 'sb'
    ? `あなたは <b>SB</b>（0.5bb を出している）。相手は BB（1bb）。有効スタックは <b>${S}bb</b>。オールインかフォールドか。`
    : `あなたは <b>BB</b>（1bb を出している）。SB が <b>${S}bb</b> のオールイン。コールかフォールドか。`;
  let html = `<div class="dq"><p class="dsitu">${situ}</p><div class="dhand">${hole.map(cardHtml).join('')}<span>${className(spot.cls)}</span></div>`;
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
  const why = role === 'sb'
    ? `相手（BB）が均衡どおりに ${pct(roleFreq('bb', S))} の手でコールしてくるとしたときの値です。`
    : `相手（SB）が均衡どおりに ${pct(roleFreq('sb', S))} の手でオールインしてくるとしたときの値です。`;
  return `<div class="dfb ${head[0]}"><h3>${head[1]}${g.verdict === 'miss' || g.verdict === 'close' ? `<span>損 ${g.loss.toFixed(2)}bb</span>` : ''}</h3>
    <table class="devs"><tr class="cols"><th></th><th>値（手の初めから）</th><th>均衡の頻度</th></tr>${rows}</table>
    <p class="dimtxt">${why}${streak >= 3 ? ` 連続正解 ${streak}。` : ''}</p>
    <h4>${S}bb で ${role === 'sb' ? 'SB がオールインする手' : 'BB がコールする手'}（全体の ${pct(roleFreq(role, S))}）</h4>${grid(role, S, spot.cls)}</div>`;
}

// 13×13 の表。色の幅が頻度、白枠があなたの手
function grid(role, S, mine) {
  const f = roleRange(role, S), color = role === 'sb' ? '#c98f2e' : '#3f9468';
  let cells = '';
  for (let i = 12; i >= 0; i--) for (let j = 12; j >= 0; j--) {
    const hi = Math.max(i, j), lo = Math.min(i, j), cls = i === j ? hi * 14 : i > j ? hi * 13 + lo : lo * 13 + hi;
    const p = f[cls] * 100;
    cells += `<i class="${cls === mine ? 'you' : ''}" title="${className(cls)} ${Math.round(p)}%" style="background:linear-gradient(90deg,${color} 0 ${p}%,#1b212c ${p}% 100%)">${RANKS[hi]}${RANKS[lo]}${i === j ? '' : i > j ? 's' : 'o'}</i>`;
  }
  return `<div class="grid">${cells}</div><p class="legend"><b style="background:${color}"></b>${role === 'sb' ? 'オールイン' : 'コール'} <b style="background:#1b212c"></b>フォールド　白枠＝あなたの手</p>`;
}

function side() {
  const s = drillSummary(rec);
  const opt = (name, v, label) => `<option value="${v}"${opts[name] === v ? ' selected' : ''}>${label}</option>`;
  let html = `<section><h2>出題の設定</h2>
    <label class="drow">役割 <select id="o-role">${opt('role', 'both', 'SB と BB')}${opt('role', 'sb', 'SB だけ')}${opt('role', 'bb', 'BB だけ')}</select></label>
    <label class="drow">深さ <select id="o-band">${opt('band', 'all', '1〜20bb')}${BANDS.map(([lo, hi]) => opt('band', `${lo}-${hi}`, `${lo}〜${hi}bb`)).join('')}</select></label>
    <label class="drow"><input type="checkbox" id="o-edge"${opts.edge ? ' checked' : ''}> 迷いやすい手を多めに出す</label></section>`;
  html += `<section><h2>成績</h2>`;
  if (!s.all.n) html += `<p class="dimtxt">まだ答えていません。</p>`;
  else {
    html += `<p>${s.all.n} 問中 正解 ${s.all.ok}（${pct(s.all.ok / s.all.n)}）、損の合計 ${s.all.loss.toFixed(2)}bb</p>`;
    html += `<p class="dimtxt">直近 ${s.recent.n} 問: 正解 ${pct(s.recent.ok / s.recent.n)}、1 問あたりの損 ${(s.recent.loss / s.recent.n).toFixed(3)}bb</p>`;
    html += `<table class="dcells"><tr class="cols"><th></th>${BANDS.map(([lo, hi]) => `<th>${lo}〜${hi}</th>`).join('')}</tr>`;
    for (const role of ['sb', 'bb']) {
      html += `<tr><td>${role.toUpperCase()}</td>${s.cells.filter(c => c.role === role).map(c => `<td>${c.n ? `${pct(c.ok / c.n)}<small>${c.n} 問</small>` : '—'}</td>`).join('')}</tr>`;
    }
    html += `</table>`;
    if (s.weak) html += `<p class="dimtxt">損がいちばん大きいのは ${s.weak.role.toUpperCase()} の ${s.weak.lo}〜${s.weak.hi}bb です（1 問あたり ${(s.weak.loss / s.weak.n).toFixed(3)}bb）。</p>`;
    html += `<button class="ghost danger" id="o-clear">成績を消す</button>`;
  }
  html += `</section><section><h2>この練習について</h2><p class="dimtxt">1 対 1 のプッシュ/フォールド（SB 0.5bb・BB 1bb、アンティなし）は、計算で均衡がほぼ厳密に出せる局面です（CFR+、均衡からの遠さ 0.00001bb/ハンド未満）。値は相手が均衡どおりに打つときの期待値で、損はいちばん良い選び方との差です。勝率の表は 1 組 2500 回の試行で作っているので、境目の手は 1% ほどの誤差を含みます。</p>
    <p class="dimtxt">キー: ${'A'}＝オールイン、C＝コール、F＝フォールド、Enter＝次の問題</p></section>`;
  return html;
}

function render() {
  $('drill-q').innerHTML = question();
  $('drill-side').innerHTML = side();
  const s = drillSummary(rec);
  $('status').innerHTML = s.all.n ? `正解 <b>${s.all.ok}</b> / ${s.all.n}` : '';
  for (const b of document.querySelectorAll('.dact[data-a]')) b.onclick = () => answer(b.dataset.a);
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
  if (result && (k === 'enter' || k === ' ')) { e.preventDefault(); next(); return; }
  if (!result && spot) {
    const map = spot.role === 'sb' ? { a: 'push', f: 'fold' } : { c: 'call', f: 'fold' };
    if (map[k]) { e.preventDefault(); answer(map[k]); }
  }
});

next();
