// オンラインの CPU（Bot）を、本体のスレッドの外（worker_threads）で考えさせる。追加のパッケージなし。
// 前は Bot.act（ソルバーを含む。測った最大 2.1 秒）が本体のスレッドで同期で走り、その間サーバー全体（ほかの卓の持ち時間・SSE・/api/）が止まっていた。
//
// 作り:
// - ワーカーは 1〜数本のプール（環境変数 CPU_WORKERS、既定 2。0 = ワーカーを使わず本体で同期に計算する = 前と同じ）。卓ごとにワーカーを 1 本割り当て、
//   その卓の CPU はみなそのワーカーで考える（1 本のワーカーは知らせを届いた順に処理するので、beginHand → act … → endHand の順が崩れない）。
// - Bot の実体（乱数・搾取の統計・ゆらぎ・memo）はワーカーの中に置き、卓・席ごとに持ち続ける（状態を往復させない。乱数が関数の中に閉じているので運べない）。
//   本体の CpuBot は窓口だけで、渡すのは viewFor（その席から見える情報）だけ。
// - 逃げ道: ワーカーが落ちた（exit / error）・固まった（考え中のまま HANG_MS 応答が無い）・act が例外を返したときは、
//   その CPU を本体の Bot（作り直し。搾取の統計などはそこで初期化される）に切り替え、待っていた 1 手は本体で同期に計算する。
//   落ちたワーカーの卓はそのまま本体で続ける。落ちるのが MAX_CRASHES 回に達したら、以後の新しい卓もワーカーを使わない。
import { Worker } from 'node:worker_threads';
import { Bot } from '../ai/bot.js';
import { makeRng } from '../core/cards.js';

const WORKER_URL = new URL('./cpu-worker.js', import.meta.url);
const envN = Number(process.env.CPU_WORKERS);
let SIZE = Number.isFinite(envN) && envN >= 0 ? Math.floor(envN) : 2;
let HANG_MS = 20000;            // 考え中のまま応答が無ければ固まったとみなす（1 手は長くて 2 秒台。待ち行列が長くても、何かしら返ってくる）
const MAX_CRASHES = 5;
const workers = [];             // { w, rooms: Set, bots: Set<CpuBot>, pending: Map<id, {...}>, last, dead }
let seq = 0, crashes = 0, watch = null;
export const stats = { spawned: 0, crashes: 0, fallbacks: 0, acts: 0, maxMs: 0 };

function spawn() {
  const rec = { w: new Worker(WORKER_URL), rooms: new Set(), bots: new Set(), pending: new Map(), last: Date.now(), dead: false };
  rec.w.on('message', m => {
    rec.last = Date.now();
    const p = rec.pending.get(m.id);
    if (!p) return;
    rec.pending.delete(m.id);
    if (!rec.pending.size) rec.w.unref();
    if (m.error) { p.bot.toLocal(); runLocal(p); return; }
    stats.acts++; if (m.ms > stats.maxMs) stats.maxMs = m.ms;
    p.resolve(m.a);
  });
  rec.w.on('error', () => die(rec));
  rec.w.on('exit', () => die(rec));
  // listener を付けた後で unref する（先に unref すると、'message' の listener を付けたときに参照が戻り、プロセスが終われなくなった）
  rec.w.unref();
  workers.push(rec); stats.spawned++;
  if (!watch) { watch = setInterval(checkHang, 2000); watch.unref(); }
  return rec;
}

// ワーカーが落ちた・固まった。その卓の CPU を本体に移し、待っていた 1 手を本体で計算する（終わった卓の分は計算しない）
function die(rec) {
  if (rec.dead) return;
  rec.dead = true; stats.crashes++; crashes++;
  workers.splice(workers.indexOf(rec), 1);
  rec.w.terminate().catch(() => {});
  for (const b of [...rec.bots]) b.toLocal();
  const pend = [...rec.pending.values()];
  rec.pending.clear();
  for (const p of pend) runLocal(p);
}

// 待っていた 1 手を本体で計算する（卓が終わっていれば計算しない）
function runLocal(p) {
  if (p.stale()) { p.resolve(null); return; }
  p.bot.toLocal();
  let a = null;
  try { a = p.bot.local.act(p.st); } catch { /* 本体の Bot でも失敗したら null（卓の側でチェックかフォールドにする） */ }
  p.resolve(a);
}

function checkHang() {
  const now = Date.now();
  for (const rec of workers.slice()) if (rec.pending.size && now - rec.last > HANG_MS) die(rec);
}

// 卓にワーカーを割り当てる（受け持ちの卓がいちばん少ないもの。足りなければ起こす）。使わないなら null
function assign(roomId) {
  if (SIZE <= 0 || crashes >= MAX_CRASHES) return null;
  let rec = workers.length < SIZE ? spawn() : workers.reduce((a, b) => (b.rooms.size < a.rooms.size ? b : a));
  rec.rooms.add(roomId);
  return rec;
}

// 卓が閉じた: ワーカーの中のその卓の Bot を捨てる
export function dropRoom(roomId) {
  for (const rec of workers) if (rec.rooms.delete(roomId)) {
    for (const b of [...rec.bots]) if (b.room === roomId) rec.bots.delete(b);
    rec.w.postMessage({ op: 'drop', prefix: `${roomId}:` });
  }
}

// 1 卓ぶんの CPU を作る。specs = [{ seat, style }]。opts.rng = 本体で計算するときの乱数、opts.seed = 種（テスト用。席ごとに seed + seat）
export function makeBots(roomId, specs, opts = {}) {
  const rec = assign(roomId);
  return specs.map(sp => new CpuBot(roomId, sp.seat, sp.style, rec, opts));
}

// 本体側の窓口。Bot と同じ beginHand / endHand を持ち、1 手は act（Promise）か actSync（本体で同期に計算）
export class CpuBot {
  constructor(room, seat, style, rec, opts = {}) {
    this.room = room; this.seat = seat; this.style = style; this.key = `${room}:${seat}`;
    this.seed = opts.seed != null ? opts.seed + seat : null;
    this.rng = opts.rng || Math.random;
    this.rec = rec; this.local = null; this.lastBegin = null;
    if (rec) { rec.bots.add(this); rec.w.postMessage({ op: 'new', key: this.key, seat, style, seed: this.seed }); }
    else this.local = this.newBot();
  }
  get remote() { return !!this.rec; }
  newBot() { return new Bot(this.seat, this.style, this.seed != null ? makeRng(this.seed) : this.rng, { solve: true }); }
  // 本体の Bot に切り替える（ワーカーの Bot の状態は持ってこられないので作り直し。ハンドの途中なら、そのハンドの beginHand からやり直す）
  toLocal() {
    if (this.local) return;
    stats.fallbacks++;
    if (this.rec) this.rec.bots.delete(this);
    this.rec = null; this.local = this.newBot();
    if (this.lastBegin) this.local.beginHand(this.lastBegin);
  }
  beginHand(st) {
    this.lastBegin = st;
    if (this.local) this.local.beginHand(st); else this.rec.w.postMessage({ op: 'begin', key: this.key, st });
  }
  endHand(st) {
    this.lastBegin = null;
    if (this.local) this.local.endHand(st); else this.rec.w.postMessage({ op: 'end', key: this.key, st });
  }
  actSync(st) { this.toLocal(); return this.local.act(st); }
  // 1 手を考えさせる。stale() が true（卓が終わった・閉じた）なら、逃げ道で本体が計算し直すことはしない（null を返す）
  act(st, stale = () => false) {
    if (this.local) { let a = null; try { a = this.local.act(st); } catch { /* 卓の側でチェックかフォールド */ } return Promise.resolve(a); }
    const rec = this.rec, id = ++seq;
    if (!rec.pending.size) { rec.last = Date.now(); rec.w.ref(); }   // 答えを待っている間だけ参照する（待っている間にプロセスが終わらないように）
    return new Promise(resolve => {
      rec.pending.set(id, { resolve, bot: this, st, stale });
      rec.w.postMessage({ op: 'act', id, key: this.key, st });
    });
  }
}

// テスト・計測用
export const _cpu = {
  workers, stats,
  setSize(n) { const old = SIZE; SIZE = n; return old; },
  setHangMs(ms) { const old = HANG_MS; HANG_MS = ms; return old; },
  resetCrashes() { crashes = 0; },
  checkHang,
  // ワーカーを落とす / 固める（逃げ道のテスト）
  crash(rec) { rec.w.postMessage({ op: 'test', what: 'exit' }); },
  busy(rec, ms) { rec.w.postMessage({ op: 'test', what: 'busy', ms }); },
};
