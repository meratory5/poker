// スポット練習（src/ai/drill.js）と、画面を静的なページとしても開けること（2026-12-16）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRILL_STACKS, spotValues, grade, makeSpot, roleFreq, explain, missPool, makeToy, gradeToy, addToy, toyBluff, toyCall, TOY_SIZES, loadDrill, saveDrill, addResult, drillSummary, emptyDrill, DRILL_KEY, spotHand } from '../src/ai/drill.js';
import { makeRng } from '../src/core/cards.js';

const cls = name => [...Array(169).keys()].find(c => spotHand(c) === name);
const memStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

test('drill: 値は均衡の表と食い違わない（押す手は押した方が得、降りる手は降りた方が得）', () => {
  let n = 0;
  for (const S of DRILL_STACKS) for (const role of ['sb', 'bb']) for (let c = 0; c < 169; c++) {
    const v = spotValues(role, S, c), d = v.ev[0] - v.ev[1];
    if (v.freq > 0.98) assert.ok(d > -0.01, `${role} ${S}bb ${spotHand(c)} d=${d}`);
    if (v.freq < 0.02) assert.ok(d < 0.01, `${role} ${S}bb ${spotHand(c)} d=${d}`);
    n++;
  }
  assert.equal(n, 20 * 2 * 169);
  // 既知の点: 10bb で SB は 57.9% を押す。AA を押す値はフォールド（−0.5）より大きい
  assert.ok(Math.abs(roleFreq('sb', 10) - 0.579) < 0.002);
  assert.ok(spotValues('sb', 10, cls('AA')).ev[0] > 2.5);
});

test('drill: 値の中身（降りる確率・勝率・境目）から値を組み直すと一致し、境目の勝率の側に答えがある', () => {
  for (const S of [1, 4, 10, 17, 20]) for (const role of ['sb', 'bb']) for (let c = 0; c < 169; c += 7) {
    const x = explain(role, S, c), v = spotValues(role, S, c);
    const ev = role === 'sb' ? x.fold + (1 - x.fold) * (2 * x.eq - 1) * S : (2 * x.eq - 1) * S;
    assert.ok(Math.abs(ev - v.ev[0]) < 1e-9, `${role} ${S} ${spotHand(c)}`);
    if (Math.abs(v.ev[0] - v.ev[1]) > 1e-6) assert.equal(x.eq > x.need, v.ev[0] > v.ev[1], `${role} ${S} ${spotHand(c)}`);
  }
});

test('drill: 採点（正解・ほぼ互角・ミス・混ぜる手）', () => {
  const aa = grade({ role: 'sb', S: 10, cls: cls('AA') }, 'push');
  assert.equal(aa.verdict, 'ok'); assert.equal(aa.loss, 0);
  const aaFold = grade({ role: 'sb', S: 10, cls: cls('AA') }, 'fold');
  assert.equal(aaFold.verdict, 'miss'); assert.ok(aaFold.loss > 3);
  const trash = grade({ role: 'sb', S: 10, cls: cls('72o') }, 'push');
  assert.equal(trash.verdict, 'miss'); assert.ok(trash.loss > 0.3 && trash.loss < 0.6, String(trash.loss));
  // 混ぜる手（10bb で頻度が 0 と 1 の間の手）はどちらでも正解
  const mixed = [...Array(169).keys()].map(c => ({ c, f: spotValues('sb', 10, c).freq })).find(x => x.f > 0.02 && x.f < 0.98);
  assert.ok(mixed, '10bb に混ぜる手がある');
  for (const a of ['push', 'fold']) assert.equal(grade({ role: 'sb', S: 10, cls: mixed.c }, a).verdict, 'mixed');
  // 均衡と逆でも差が 0.05bb 未満なら「ほぼ互角」
  let close = null;
  for (const S of DRILL_STACKS) for (const role of ['sb', 'bb']) for (let c = 0; c < 169 && !close; c++) {
    const v = spotValues(role, S, c);
    if ((v.freq < 0.02 || v.freq > 0.98) && Math.abs(v.ev[0] - v.ev[1]) < 0.05 && Math.abs(v.ev[0] - v.ev[1]) > 0) close = { role, S, cls: c, wrong: v.freq > 0.5 ? v.acts[1] : v.acts[0] };
  }
  assert.ok(close);
  const g = grade(close, close.wrong);
  assert.equal(g.verdict, 'close'); assert.ok(g.correct); assert.ok(g.loss < 0.05);
  assert.throws(() => grade({ role: 'bb', S: 10, cls: 0 }, 'push'));
});

test('drill: 出題は設定（役割・深さ・境目）を守り、同じ乱数なら同じ問題', () => {
  const a = Array.from({ length: 30 }, ((r) => () => makeSpot(r))(makeRng(7)));
  const b = Array.from({ length: 30 }, ((r) => () => makeSpot(r))(makeRng(7)));
  assert.deepEqual(a, b);
  const r = makeRng(3);
  for (let i = 0; i < 200; i++) {
    const s = makeSpot(r, { role: 'bb', stacks: [6, 7, 8], edge: 1 });
    assert.equal(s.role, 'bb'); assert.ok([6, 7, 8].includes(s.S));
    const v = spotValues(s.role, s.S, s.cls);
    assert.ok(Math.abs(v.ev[0] - v.ev[1]) < 1, '境目の手だけ');
  }
  const roles = new Set(Array.from({ length: 50 }, () => makeSpot(r).role));
  assert.deepEqual([...roles].sort(), ['bb', 'sb']);
});

test('drill: 成績の保存・壊れたデータ・集計', () => {
  const st = memStore();
  assert.deepEqual(loadDrill(st), emptyDrill());
  st.setItem(DRILL_KEY, '{broken');
  assert.deepEqual(loadDrill(st), emptyDrill());
  let p = emptyDrill();
  const r = makeRng(11);
  for (let i = 0; i < 12; i++) {
    const s = makeSpot(r, { role: 'sb', stacks: [3] });
    p = addResult(p, s, grade(s, 'fold'), 1000 + i);
  }
  p = addResult(p, { role: 'bb', S: 20, cls: cls('AA') }, grade({ role: 'bb', S: 20, cls: cls('AA') }, 'fold'));
  assert.ok(saveDrill(st, p));
  const back = loadDrill(st);
  assert.equal(back.log.length, 13);
  // 変な行は読み捨てる
  st.setItem(DRILL_KEY, JSON.stringify({ v: 1, log: [...back.log, { role: 'x' }, { role: 'sb', S: 99, cls: 1, act: 'push', loss: 0, verdict: 'ok' }, null] }));
  assert.equal(loadDrill(st).log.length, 13);
  const s = drillSummary(back);
  assert.equal(s.all.n, 13);
  const sb15 = s.cells.find(c => c.role === 'sb' && c.lo === 1);
  assert.equal(sb15.n, 12);
  assert.ok(s.weak && s.weak.role === 'sb' && s.weak.lo === 1, '3bb で降り続けたので SB 1〜5bb がいちばん損');
  assert.equal(saveDrill({ setItem() { throw new Error('full'); } }, p), false);
});

test('drill: 復習（外したままの問題）と、リバーの釣り合いの問題', () => {
  const aa = cls('AA'), k9 = cls('K9o');
  let p = emptyDrill();
  p = addResult(p, { role: 'sb', S: 3, cls: aa }, grade({ role: 'sb', S: 3, cls: aa }, 'fold'));
  p = addResult(p, { role: 'bb', S: 10, cls: k9 }, grade({ role: 'bb', S: 10, cls: k9 }, 'fold'));
  assert.deepEqual(missPool(p), [{ role: 'bb', S: 10, cls: k9 }, { role: 'sb', S: 3, cls: aa }]);
  p = addResult(p, { role: 'sb', S: 3, cls: aa }, grade({ role: 'sb', S: 3, cls: aa }, 'push'));
  assert.deepEqual(missPool(p), [{ role: 'bb', S: 10, cls: k9 }], '正解した問題は復習から抜ける');
  const r = makeRng(5);
  let rev = 0;
  for (let i = 0; i < 300; i++) { const s = makeSpot(r, { role: 'bb', stacks: [10], review: missPool(p) }); if (s.review) { rev++; assert.equal(s.cls, k9); } }
  assert.ok(rev > 50 && rev < 150, String(rev));
  // 設定に合わない復習は出さない
  for (let i = 0; i < 50; i++) assert.ok(!makeSpot(r, { role: 'sb', stacks: [10], review: missPool(p) }).review);
  // おもちゃのゲーム: 既知の値（ポットの賭けでブラフ 1/3・コール 1/2）。選択肢は 4 つで答えを含み、3 ポイント以上離れる
  assert.ok(Math.abs(toyBluff(1) - 1 / 3) < 1e-12 && Math.abs(toyCall(1) - 0.5) < 1e-12);
  for (const f of TOY_SIZES) {
    // ブラフの割合で受けるとコールが損得なし、コールの頻度で打つとブラフが損得なし
    const b = toyBluff(f), c = toyCall(f);
    assert.ok(Math.abs(b * (1 + f) - (1 - b) * f) < 1e-12);
    assert.ok(Math.abs((1 - c) * 1 - c * f) < 1e-12);
  }
  for (let i = 0; i < 200; i++) {
    const q = makeToy(r);
    assert.equal(q.choices.length, 4);
    assert.ok(q.choices.includes(q.correct));
    const sorted = q.choices.slice().sort((a, b) => a - b);
    for (let j = 1; j < 4; j++) assert.ok(sorted[j] - sorted[j - 1] >= 3);
    assert.ok(gradeToy(q, q.correct)); assert.ok(!gradeToy(q, q.choices.find(v => v !== q.correct)));
  }
  const t = addToy(addToy(emptyDrill(), true), false);
  assert.deepEqual(t.toy, { n: 2, ok: 1 });
  const st = memStore(); saveDrill(st, t); assert.deepEqual(loadDrill(st).toy, { n: 2, ok: 1 });
  st.setItem(DRILL_KEY, JSON.stringify({ v: 1, log: [], toy: { n: 1, ok: 5 } }));
  assert.deepEqual(loadDrill(st).toy, { n: 1, ok: 0 }, '正解が問題数より多いのは壊れている');
});

// 静的なページ（node なし、どこかのファイル置き場）でも開けるように、画面の読み込みは相対パスにしてある
test('web: 画面の読み込みは相対パスで、指している先のファイルがある', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const web = join(root, 'web');
  for (const f of readdirSync(web).filter(f => f.endsWith('.html'))) {
    const html = readFileSync(join(web, f), 'utf8');
    for (const [, url] of html.matchAll(/(?:href|src)="([^"#?]+)"/g)) {
      assert.ok(!url.startsWith('/'), `${f}: ${url} は / から始まっている`);
      if (/^https?:/.test(url)) continue;
      assert.ok(existsSync(join(web, url)), `${f}: ${url} が無い`);
    }
  }
  const files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
  walk(web); walk(join(root, 'src'));
  for (const f of files) {
    if (f.includes(join('src', 'server'))) continue;   // サーバー側（node だけで動く）は対象外
    const js = readFileSync(f, 'utf8');
    for (const [, spec] of js.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(spec.startsWith('.'), `${f}: ${spec} は相対パスでない`);
      assert.ok(existsSync(resolve(dirname(f), spec)), `${f}: ${spec} が無い`);
    }
    assert.ok(!/['"]\/(web|src)\//.test(js), `${f} に / から始まる web・src のパスがある`);
  }
});

test('solved drills: results are kept by situation, and the weakest situation is found', async () => {
  const { addSolved, situationKey, weakestSituation, loadDrill, emptyDrill, SITUATIONS } = await import('../src/ai/drill.js');
  assert.equal(situationKey('river', { path: [] }), 'bb-first');
  assert.equal(situationKey('river', { path: [0] }), 'sb-checked');
  assert.equal(situationKey('river', { path: [2] }), 'sb-facebet');
  assert.equal(situationKey('river', { path: [0, 1] }), 'bb-facebet');
  assert.equal(situationKey('turn', { path: 'bet' }), 'sb-facebet');
  assert.equal(situationKey('pre', { path: '' }), 'pre-first');
  assert.equal(situationKey('pre', { path: 'r' }), 'pre-vsopen');
  assert.equal(situationKey('pre', { path: 'cra' }), 'pre-later');
  let d = emptyDrill();
  for (let k = 0; k < 3; k++) d = addSolved(d, 'turn', { correct: false, loss: 0.2 }, 'sb-facebet');
  for (let k = 0; k < 3; k++) d = addSolved(d, 'turn', { correct: true, loss: 0 }, 'bb-first');
  d = addSolved(d, 'turn', { correct: false, loss: 5 }, 'sb-checked');   // 1 問だけの場面は選ばない
  assert.deepEqual({ n: d.turn.n, ok: d.turn.ok }, { n: 7, ok: 3 });
  assert.equal(weakestSituation(d.turn).key, 'sb-facebet');
  assert.equal(weakestSituation(d.turn).label, SITUATIONS['sb-facebet']);
  assert.equal(weakestSituation(emptyDrill().turn), null);
  // 保存して読み直しても内訳が残り、知らない鍵は捨てる
  const raw = JSON.parse(JSON.stringify(d));
  raw.turn.by.bogus = { n: 9, ok: 0, loss: 1 };
  const back = loadDrill({ getItem: () => JSON.stringify(raw) });
  assert.deepEqual(Object.keys(back.turn.by).sort(), ['bb-first', 'sb-checked', 'sb-facebet']);
  assert.equal(back.turn.by['sb-facebet'].n, 3);
});
