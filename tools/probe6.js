// 6 人卓（人数は変えられる）で、基準戦略の穴を探す道具。席 0 だけ打ち方をずらし、残りは決めた性格のまま打たせて、
// 「ずらさない」との差を出す。同じ札を配るので、差はハンドごとの差の平均（対応のある比較）。
// 全員が基準戦略の卓で、ずらしたほうが得になるなら、基準戦略のその部分は均衡から外れている。
// 毎ハンド、全員のスタックを決めた深さに戻す（トーナメントではなくリングの形）。順位の重み（ICM）は切る。環境変数 ICM=1 で切らずに測る。
// 使い方: node tools/probe6.js <ハンド数> '<JSON の配列。例 [{"open":-0.3},{"bluff":0.5}]>' [種] [深さ bb 既定 100] [相手の性格 カンマ区切り 既定 gto を 5 人]
// 例: node tools/probe6.js 100000 '[{"open":-0.3,"call":0.05,"bluff":-0.5}]' 1 100 gto,gto,gto,gto,gto
import { makeRng } from '../src/core/cards.js';
import { createHand, applyAction } from '../src/core/game.js';
import { Bot, STYLES } from '../src/ai/bot.js';

const N = Number(process.argv[2] || 20000), variants = JSON.parse(process.argv[3] || '[]'), seed = Number(process.argv[4] || 1);
const depth = Number(process.argv[5] || 100), field = (process.argv[6] || 'gto,gto,gto,gto,gto').split(',');
const n = field.length + 1, POS = n === 6 ? ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'] : null;

// 環境変数 FIELDADJ='{"call6":0.08}' で、卓の全員（バランスの相手と、席 0 の比べる元・ずらしの両方）の既定を替える。
// 「既定をこう変えたら、その卓で 1 席だけずらして得になるか」を、コードを書き換えずに測るため
const FA = JSON.parse(process.env.FIELDADJ || '{}');
STYLES.gto = { ...STYLES.gto, adj: { ...STYLES.gto.adj, ...FA } };
function run(adj) {
  STYLES._probe = { label: 'probe', adj: { widen: {}, ...FA, ...adj } };
  const deal = makeRng(seed), bots = [new Bot(0, '_probe', makeRng(seed + 1)), ...field.map((s, i) => new Bot(i + 1, s, makeRng(seed + 2 + i)))];
  const nets = new Float64Array(N), stat = { vpip: 0, pfr: 0 };
  for (let g = 0; g < N; g++) {
    const h = createHand({ stacks: Array(n).fill(depth * 20), button: g % n, sb: 10, bb: 20, rng: deal });
    if (!process.env.ICM) h.payouts = [1];   // リング形式なので順位の重み（ICM）を切る。ICM=1 で、6 人卓の賞金配分のまま測る（2026-12-04 より前の計測はこの状態だった）
    for (const b of bots) b.beginHand(h);
    let v = false, r = false;
    while (!h.done) {
      const a = bots[h.toAct].act(h);
      if (h.toAct === 0 && h.street === 0) { if (a.type === 'call' || a.type === 'raise') v = true; if (a.type === 'raise') r = true; }
      applyAction(h, a);
    }
    bots[0].endHand(h);   // 席 0 の相手の観測（adj.readBet 用。2026-12-06、6 回目）。相手の席は呼ばない（適応型・突き（切り替え）が切り替わらない、前からの測り方のまま）
    if (v) stat.vpip++; if (r) stat.pfr++;
    nets[g] = h.result.net[0] / 20;
  }
  return { nets, stat };
}
const st = xs => { let s = 0, q = 0; for (const x of xs) { s += x; q += x * x; } const m = s / xs.length; return [m * 100, Math.sqrt((q / xs.length - m * m) / xs.length) * 100]; };
const pc = x => (x / N * 100).toFixed(1) + '%';
const base = run({}), [b, bse] = st(base.nets);
console.log(`${n} 人卓  深さ ${depth}bb  相手 ${field.join(',')}  ${N} ハンド`);
console.log(`ずらさない: ${b >= 0 ? '+' : ''}${b.toFixed(1)} ± ${bse.toFixed(1)} bb/100   参加率 ${pc(base.stat.vpip)}  レイズ率 ${pc(base.stat.pfr)}`);
if (POS) {   // 席ごと（ボタンから数えた位置）の成績
  const by = POS.map(() => []);
  for (let g = 0; g < N; g++) by[(n - g % n) % n].push(base.nets[g]);
  console.log('  位置ごと: ' + POS.map((p, i) => { const [m] = st(by[i]); return `${p} ${m >= 0 ? '+' : ''}${m.toFixed(0)}`; }).join('  '));
}
for (const v of variants) {
  const r = run(v), diff = r.nets.map((x, i) => x - base.nets[i]), [dm, dse] = st(diff);
  console.log(`${JSON.stringify(v).padEnd(40)} 差 ${dm >= 0 ? '+' : ''}${dm.toFixed(1)} ± ${dse.toFixed(1)}   参加率 ${pc(r.stat.vpip)}  レイズ率 ${pc(r.stat.pfr)}`);
  if (POS) {   // 差を位置ごとに分ける（どの席で得・損をしたか）
    const by = POS.map(() => []);
    for (let g = 0; g < N; g++) by[(n - g % n) % n].push(diff[g]);
    console.log('  位置ごとの差: ' + POS.map((p, i) => { const [m, e] = st(by[i]); return `${p} ${m >= 0 ? '+' : ''}${m.toFixed(0)}±${e.toFixed(0)}`; }).join('  '));
  }
}
