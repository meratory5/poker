// オンライン対戦。サーバーが正で、ルールは src/core をそのまま動かす。
// サーバー → 画面は SSE（/api/events）、画面 → サーバーは POST（/api/join, /api/start, /api/action）、待っている卓の一覧は GET /api/tables。追加のパッケージは要らない。
// 知り合いだけの卓（合言葉つき）は一覧・おまかせに出さず、POST /api/join の pass でだけ入れる。
// 画面へ送るのは viewFor で作った「その席から見える情報」だけ（他人の手札と山札は送らない）。ヒントは計算も送信もしない。
import { randomBytes, randomInt, webcrypto } from 'node:crypto';
import { applyAction, legalActions, viewFor } from '../core/game.js';
import { createTournament, startHand, endHand, isOver, standings, placings, liveSeats } from '../core/tournament.js';
import { makeBots, dropRoom, _cpu } from './cpu.js';

const WAIT_MS = 20000;      // 人を待つ時間。過ぎたら空席に CPU を入れて始める
const TURN_MS = 25000;      // 持ち時間
const AWAY_MS = 2500;       // 接続が切れている人の持ち時間
const LEAVE_MS = 10000;     // 始まる前に切れた人の席を残しておく時間（再読み込みで戻れるように）
let GONE_MS = 60000;        // 人が誰も繋がっていない卓を残しておく時間（再読み込み・開き直しで戻れるように）。テストは _test.setGoneMs で短くする
const DONE_MS = 60000;      // 終わった卓を片づけるまでの時間
const BOT_MS = 900, NEXT_MS = 4500;
const CPU_NAMES = ['ハル', 'ミオ', 'レン', 'ソラ', 'カイ'];
const CPU_STYLES = ['gto', 'tight', 'loose', 'aggro', 'station', 'adaptive'];

// 山札用の乱数は暗号用のものを使う（種つきの mulberry32 は並びを予測できる）
const secureRng = () => webcrypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

// 知り合いだけの卓の合言葉: 紛らわしい字（0 O 1 I L）を除いた 31 字から 6 字（31^6 ≈ 8.9 億通り）。暗号用の乱数（randomInt）で作る
const PASS_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', PASS_LEN = 6;
// 合言葉の総当たり対策: 同じ接続元から FAIL_MAX 回続けて外れたら、LOCK_MS の間は合言葉で入れない（合っていても断る）
const FAIL_MAX = 5, LOCK_MS = 30000, FAIL_FORGET_MS = 10 * 60000;

// 上限（インターネットに出しても 1 つの接続元がサーバーを埋められないように）。一覧は仕様書 9 章「要求数・参加数の上限」
const envInt = (k, d) => { const v = Number(process.env[k]); return Number.isInteger(v) && v > 0 ? v : d; };
const LIMITS = {
  rooms: envInt('MAX_ROOMS', 30),            // サーバー全体で同時に開いている卓（待っている・打っている。終わって片づけ待ちの卓は数えない）
  seatsPerAddr: envInt('SEATS_PER_ADDR', 6), // 1 つの接続元が同時に持てる席。SSE は 1 席 1 本（同じトークンで繋ぎ直すと前の本は閉じる）なので、SSE の本数もこれで決まる
  body: 4096,                                 // POST の本文（バイト）
  name: 12, title: 16, pass: 32,              // 名前・卓の名前・合言葉の入力（文字。サロゲートを割らないように code point で数える）
};
// 接続元ごとのトークンバケツ: burst = ためられる数、per = 1 秒に戻る数。POST と GET（/api/ の分だけ。画面のファイルは数えない）で別に持つ
const BUCKETS = { post: { burst: 20, per: 3 }, get: { burst: 30, per: 3 } };
const CHAT_MS = 3000;                         // 決まり文句のチャットを同じ人が続けて送れる間隔
const HEARTBEAT_MS = 25000;                   // SSE の空送信（中継が黙った接続を切らないように。nginx の既定の読み取り待ちは 60 秒）
// 決まり文句のチャット。自由入力は受けない（仕様書 9 章「決まり文句のチャット」）。画面（web/app.js の CHAT）と同じ並び
export const CHAT = ['よろしく', 'ナイスハンド', 'ありがとう', 'おつかれさま', '考え中…'];

// 中継（https のリバースプロキシ）の後ろに置くときだけ TRUST_PROXY=1。X-Forwarded-For の最後の値（すぐ前の中継が付けた接続元）を使う。
// 既定はソケットのアドレス（中継なしで X-Forwarded-For を信じると、誰でも接続元を名乗れてしまう）
let TRUST_PROXY = process.env.TRUST_PROXY === '1';
const normAddr = a => String(a || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
export function clientAddr(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    const last = xff ? String(xff).split(',').pop().trim() : '';
    if (last) return normAddr(last);
  }
  return normAddr(req.socket.remoteAddress);
}

// 表示に使う文字列を揃える: 改行・タブは空白に、ほかの制御文字・書式文字（右から左への切り替えなど）は捨て、空白を 1 つにまとめ、code point で max 字まで
const cleanText = (s, max) => Array.from(String(s ?? '').normalize('NFC').replace(/[\t\n\r\v\f\p{Zl}\p{Zp}]/gu, ' ').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()).slice(0, max).join('').trim();

const rooms = new Map(), players = new Map(), passes = new Map(), fails = new Map(), buckets = new Map();
let roomSeq = 0;

// トークンバケツ。足りなければ false
function take(from, kind, now = Date.now()) {
  const c = BUCKETS[kind], key = `${kind} ${from}`;
  const b = buckets.get(key) || { n: c.burst, at: now };
  b.n = Math.min(c.burst, b.n + ((now - b.at) / 1000) * c.per); b.at = now;
  buckets.set(key, b);
  if (b.n < 1) return false;
  b.n -= 1;
  return true;
}
// 古い記録を捨てる（接続元をたくさん使われても表が膨らみ続けないように）。プロセスの終わりを止めないよう unref
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now - b.at > 10 * 60000) buckets.delete(k);
  for (const [k, f] of fails) if (now - f.last > FAIL_FORGET_MS) fails.delete(k);
}, 60000).unref();
const activeRooms = () => [...rooms.values()].filter(r => r.status === 'waiting' || r.status === 'playing').length;
const seatsOf = from => [...players.values()].filter(p => p.from === from && (p.room.status === 'waiting' || p.room.status === 'playing')).length;

function send(pl, msg) { if (pl.res) pl.res.write(`data: ${JSON.stringify(msg)}\n\n`); }
const humans = room => room.seats.filter(s => s && s.kind === 'human');

// 合言葉の入力を揃える（小文字・空白・ハイフンを許す）
const normPass = p => String(p ?? '').toUpperCase().replace(/[\s-]/g, '');
function newPass() {
  for (;;) {
    let p = '';
    for (let i = 0; i < PASS_LEN; i++) p += PASS_CHARS[randomInt(PASS_CHARS.length)];
    if (!passes.has(p)) return p;
  }
}

// 知り合いだけの卓は自動では始めない（startsIn は null）。合言葉は同じ卓の人にだけ送る（入るときに知っている人たち）
function lobby(room) {
  const msg = { type: 'lobby', count: room.seats.filter(Boolean).length, size: room.size, names: room.seats.filter(Boolean).map(s => s.name), title: room.title,
    startsIn: room.pass ? null : Math.max(0, Math.ceil((room.startAt - Date.now()) / 1000)), ...(room.pass ? { pass: room.pass } : {}) };
  for (const s of humans(room)) send(s.player, msg);
}

// 全員に共通の部分。手札は入れない（席ごとに viewFor で足す）
function stateBase(room, extra = {}) {
  const t = room.t;
  return {
    // 札: CPU / 退出（自分で抜けた。戻れない）/ 離席（切れているだけ。戻れる）
    type: 'state', handId: room.handId, names: room.seats.map(s => s.name), tags: room.seats.map(s => (s.kind === 'bot' ? 'CPU' : s.player.left ? '退出' : s.player.res ? '' : '離席')),
    t: { n: t.n, stacks: room.hand.startStacks, handNo: room.handId, levels: t.levels, handsPerLevel: t.handsPerLevel, eliminated: t.eliminated, button: room.hand.button },
    deadline: room.deadline, status: room.status, ...extra,
  };
}

function broadcast(room, extra = {}) {
  const base = stateBase(room, extra);
  for (const s of humans(room)) send(s.player, { ...base, you: s.seat, hand: viewFor(room.hand, s.seat) });
}

// 繋がっている人が誰もいなければ、GONE_MS 後に卓を閉じる（その間に戻れば続く）
function checkGone(room) {
  clearTimeout(room.goneTimer);
  if (room.status === 'playing' && !humans(room).some(s => s.player.res)) room.goneTimer = setTimeout(() => close(room), GONE_MS);
}

const open = r => r.status === 'waiting' && r.seats.some(s => !s);
const listed = r => open(r) && !r.pass;          // 知り合いだけの卓は一覧にもおまかせにも出さない

// 待っている卓（まだ始まっていない・空席がある・知り合いだけではない）の一覧。トークン・手札・席の中身は入れない（誰が見てもよいものだけ）
export function listTables() {
  const now = Date.now();
  return [...rooms.values()].filter(listed).map(r => ({
    id: r.id, title: r.title, size: r.size, count: r.seats.filter(Boolean).length,
    names: r.seats.filter(Boolean).map(s => s.name), startsIn: Math.max(0, Math.ceil((r.startAt - now) / 1000)),
  }));
}

// 合言葉の外れを数える（接続元ごと）。戻り値は、いま締め出し中なら残りミリ秒
function lockedFor(from, now = Date.now()) {
  for (const [k, f] of fails) if (now - f.last > FAIL_FORGET_MS) fails.delete(k);   // 古いものを捨てる（表が膨らまないように）
  const f = fails.get(from);
  return f && f.until > now ? f.until - now : 0;
}
function failPass(from, now = Date.now()) {
  const f = fails.get(from) || { n: 0, until: 0, last: 0 };
  f.n++; f.last = now;
  if (f.n >= FAIL_MAX) { f.until = now + LOCK_MS; f.n = 0; }
  fails.set(from, f);
}

// 参加する。opts.room = その卓に入る（満席・開始済み・無い卓ならエラー）、opts.create = 新しい卓を作る（opts.private なら知り合いだけの卓）、
// opts.pass = 合言葉の卓に入る（opts.from = 接続元。外れが続くと締め出す）、どれも無ければおまかせ。opts.title = 新しく作る卓の名前（任意）
// opts.from があれば、その接続元の席の数を LIMITS.seatsPerAddr までにする（HTTP の口は必ず付ける。テストで直接呼ぶときは付けなくてよい）
// 返すのは { token, seat, room, size }（知り合いだけの卓なら pass も）、だめなら { code, error }
export function join(name, size, opts = {}) {
  size = [2, 4, 6].includes(size) ? size : 6;
  name = cleanText(String(name ?? '').replace(/[<>&"'\s]/g, ''), LIMITS.name) || 'ゲスト';
  if (opts.from != null && seatsOf(String(opts.from)) >= LIMITS.seatsPerAddr)
    return { code: 429, error: `同じ接続元から同時に入れるのは ${LIMITS.seatsPerAddr} 席までです。ほかの卓を抜けてから入ってください。` };
  let room = null;
  if (opts.pass != null) {
    const from = String(opts.from ?? ''), wait = lockedFor(from);
    if (wait) return { code: 429, error: `合言葉の間違いが続いたので、${Math.ceil(wait / 1000)} 秒おいてからもう一度入れてください。` };
    room = passes.get(normPass(String(opts.pass).slice(0, LIMITS.pass)));
    if (!room) { failPass(from); return { code: 404, error: 'その合言葉の卓はありません（合言葉が違うか、卓が閉じました）。' }; }
    fails.delete(from);
    if (room.status !== 'waiting') return { code: 409, error: 'その卓はもう始まりました。' };
    if (!room.seats.some(s => !s)) return { code: 409, error: 'その卓は満席です。' };
  } else if (opts.room != null) {
    room = rooms.get(Number(opts.room));
    if (!room || room.pass) return { code: 404, error: 'その卓はもうありません。' };   // 知り合いだけの卓は番号では入れない（有ることも明かさない）
    if (room.status !== 'waiting') return { code: 409, error: 'その卓はもう始まりました。' };
    if (!room.seats.some(s => !s)) return { code: 409, error: 'その卓は満席になりました。' };
  } else if (!opts.create) room = [...rooms.values()].find(r => listed(r) && r.size === size);
  if (!room) {
    if (activeRooms() >= LIMITS.rooms) return { code: 503, error: `いまサーバーの卓がいっぱいです（${LIMITS.rooms} 卓まで）。待っている卓に入るか、しばらくしてから作ってください。` };
    room = { id: ++roomSeq, size, status: 'waiting', seats: new Array(size).fill(null), startAt: Date.now() + WAIT_MS, timer: null, handId: 0, deadline: 0, pass: null,
      title: cleanText(opts.title, LIMITS.title) || null };
    if (opts.create && opts.private) { room.pass = newPass(); passes.set(room.pass, room); }
    rooms.set(room.id, room);
    room.tick = setInterval(() => {
      if (room.status !== 'waiting') return;
      if (!room.pass && Date.now() >= room.startAt) start(room); else lobby(room);   // 知り合いだけの卓は「今すぐ始める」まで待つ
    }, 1000);
  }
  const seat = room.seats.findIndex(s => !s), token = randomBytes(16).toString('hex');
  const player = { token, room, seat, name, res: null, left: false, dropTimer: null, from: opts.from != null ? String(opts.from) : null, chatAt: 0 };
  room.seats[seat] = { kind: 'human', name, seat, player };
  players.set(token, player);
  dropLater(player);                          // 参加したまま SSE を繋がなかった人も席を空ける
  if (room.seats.every(Boolean)) setTimeout(() => start(room), 300);   // 満席なら（知り合いだけの卓も）始める
  return { token, seat, room: room.id, size: room.size, ...(room.pass ? { pass: room.pass } : {}) };
}

export function start(room) {
  if (room.status !== 'waiting') return;
  clearInterval(room.tick);
  room.status = 'playing';
  const styles = CPU_STYLES.slice().sort(() => secureRng() - 0.5);
  // CPU の判断はワーカー（src/server/cpu.js）で行う。seat.bot は Bot と同じ beginHand / endHand を持つ窓口
  const specs = [];
  room.seats.forEach((s, i) => { if (!s) specs.push({ seat: i, style: styles[specs.length % styles.length] }); });
  makeBots(room.id, specs, { rng: secureRng }).forEach((bot, k) => {
    room.seats[bot.seat] = { kind: 'bot', name: CPU_NAMES[k % CPU_NAMES.length], seat: bot.seat, bot };
  });
  room.t = createTournament({ nPlayers: room.size, rng: secureRng });
  nextHand(room);
  checkGone(room);
}

function nextHand(room) {
  room.handId++;
  room.hand = startHand(room.t);
  // CPU に渡すのはその席から見える情報だけ（Bot は自分の手札しか読まないので、打ち方は全部を渡したときと同じ。test/online-cpu.test.js）
  for (const s of room.seats) if (s.kind === 'bot' && !room.hand.players[s.seat].out) s.bot.beginHand(viewFor(room.hand, s.seat));
  step(room);
}

function step(room) {
  clearTimeout(room.timer);
  const h = room.hand;
  if (h.done) {
    room.deadline = 0;
    for (const s of room.seats) if (s.kind === 'bot' && h.startStacks[s.seat] > 0) s.bot.endHand(viewFor(h, s.seat));
    endHand(room.t, h);
    // 切れているだけの人は残っている扱い（戻れるように）。誰も繋がっていない卓は checkGone が閉じる
    const alive = humans(room).some(s => room.t.stacks[s.seat] > 0 && !s.player.left);
    if (isOver(room.t) || !alive) {           // 終わり。人が誰も残っていなければ CPU だけで続けない
      room.status = 'done';
      // places は同順位つきの順位（tournament.js の placings）。endTags は終了画面の札: CPU、チップを残したまま抜けた人は「途中で退出」。
      // 飛んだ後に抜けた人・切れているだけの人には付けない（順位はそのまま有効なので。前は抜けた人がみな「離席」と並んだ）
      const endTags = room.seats.map(s => (s.kind === 'bot' ? 'CPU' : s.player.left && s.player.leftAlive ? '途中で退出' : ''));
      // チップを残して抜けた人は、残っている席の下・飛んだ人の上に並べる（抜けた人がチップの量で賞金を取らないように）
      const gone = room.seats.filter(s => s.kind !== 'bot' && s.player.left && s.player.leftAlive).map(s => s.seat);
      broadcast(room, { standings: standings(room.t, gone), places: placings(room.t, gone), endTags, stacks: room.t.stacks });
      room.doneTimer = setTimeout(() => close(room), DONE_MS);
    } else {
      broadcast(room);
      room.timer = setTimeout(() => nextHand(room), NEXT_MS + (h.result.showdown ? 1500 : 0));
    }
    return;
  }
  const s = room.seats[h.toAct];
  if (s.kind === 'bot') {
    room.deadline = 0;
    broadcast(room);
    const id = room.botWait = (room.botWait || 0) + 1;
    // 考えている間に卓が終わった・閉じた・ほかの経路で進んだら、返ってきた手は捨てる
    const stale = () => room.botWait !== id || room.status !== 'playing' || room.hand !== h || h.done || h.toAct !== s.seat;
    if (s.bot.remote) {
      // ワーカーで考えさせる（本体は止まらない）。見せるための間（BOT_MS）は考えている時間と重ねる
      const t0 = Date.now();
      s.bot.act(viewFor(h, s.seat), stale).then(a => {
        if (stale()) return;
        clearTimeout(room.timer);
        room.timer = setTimeout(() => { if (!stale()) botMove(room, a); }, Math.max(0, BOT_MS - (Date.now() - t0)));
      });
    } else room.timer = setTimeout(() => { let a = null; try { a = s.bot.actSync(viewFor(h, s.seat)); } catch { /* botMove がチェックかフォールドにする */ } botMove(room, a); }, BOT_MS);   // ワーカーを使わないとき（CPU_WORKERS=0）は前と同じ
  } else {
    room.turnAt = Date.now(); room.away = !s.player.res;
    turnTimer(room, room.turnAt + (room.away ? AWAY_MS : TURN_MS));
    broadcast(room);
  }
}

// CPU の 1 手を当てる。手が無い・当てられない（どちらも起きないはず）ときは、チェックできればチェック、できなければフォールド
function botMove(room, a) {
  const h = room.hand;
  try { if (!a) throw new Error('手がない'); applyAction(h, a); }
  catch { applyAction(h, { type: legalActions(h).canCheck ? 'check' : 'fold' }); }
  step(room);
}

// 人の番の時間切れ（チェックできればチェック、できなければフォールド）を until に仕掛ける
function turnTimer(room, until) {
  clearTimeout(room.timer);
  const h = room.hand;
  room.deadline = until;
  room.timer = setTimeout(() => { applyAction(h, { type: legalActions(h).canCheck ? 'check' : 'fold' }); step(room); }, Math.max(0, until - Date.now()));
}

function dropLater(pl) {
  clearTimeout(pl.dropTimer);
  pl.dropTimer = setTimeout(() => { if (!pl.res && pl.room.status === 'waiting') leave(pl.token); }, LEAVE_MS);
}

// SSE を繋ぐ（初めても、繋ぎ直しも同じ）。res は write と end を持つもの。だめなら理由の文字列
export function attach(token, res) {
  const pl = players.get(token);
  if (!pl) return '知らない参加者です';
  const room = pl.room;
  if (room.status !== 'waiting' && room.status !== 'playing') return 'この卓は終わりました';
  if (pl.res && pl.res !== res) { send(pl, { type: 'replaced' }); const old = pl.res; pl.res = null; old.end(); }   // 別の窓が繋いだ
  pl.res = res;
  clearTimeout(pl.dropTimer); clearTimeout(room.goneTimer);
  if (room.status === 'waiting') { lobby(room); return null; }
  const h = room.hand;
  // 離席の持ち時間（2.5 秒）で待っていた自分の番に戻ったら、番が来たときから数えて通常の持ち時間に延ばす
  if (h && !h.done && h.toAct === pl.seat && room.away && room.turnAt + TURN_MS > Date.now()) { room.away = false; turnTimer(room, room.turnAt + TURN_MS); }
  // 戻った人にはいまの卓を、ほかの人には「離席」が消えたことを、それぞれの席から見える情報（viewFor）だけで送る
  if (h) broadcast(room);
  return null;
}

// SSE が切れた。席は残す（始まる前は LEAVE_MS、始まった後は誰も繋がっていなければ GONE_MS で片づける）
export function detach(token, res) {
  const pl = players.get(token);
  if (!pl || pl.res !== res) return;            // 繋ぎ直しで置き換わった古い接続
  pl.res = null;
  if (pl.room.status === 'waiting') dropLater(pl);
  else if (pl.room.status === 'playing') {
    checkGone(pl.room);
    if (pl.room.hand) broadcast(pl.room);       // ほかの人の画面に「離席」をすぐ出す（切れた本人には送らない。res が無いので）
  }
}

// 自分で抜ける（「やめる」「新しいゲーム」）。トークンは無効になる
export function leave(token) {
  const pl = players.get(token);
  if (!pl) return;
  const room = pl.room;
  players.delete(token); clearTimeout(pl.dropTimer); pl.left = true;
  // チップを残したまま抜けたか（終了画面の「途中で退出」に使う）。ハンドが終わっていれば endHand 済みの t.stacks、途中ならそのハンドの開始時
  const h = room.hand;
  pl.leftAlive = !h || (h.done ? room.t.stacks[pl.seat] > 0 : h.startStacks[pl.seat] > 0);
  if (pl.res) { const r = pl.res; pl.res = null; r.end(); }
  if (room.status === 'waiting') {
    room.seats[pl.seat] = null;
    if (!room.seats.some(Boolean)) close(room); else lobby(room);
  } else if (room.status === 'playing') {
    if (!humans(room).some(s => !s.player.left)) close(room);   // 人が誰も残っていない
    else { checkGone(room); if (room.hand) broadcast(room); }   // 切れているだけの人は戻れる。抜けた人の「離席」をすぐ出す
  }
}

// 保存したトークンで戻れるか（画面の再読み込み・開き直し）
export function resume(token) {
  const pl = players.get(token);
  if (!pl) return { code: 404, error: '知らない参加者です' };
  if (pl.room.status !== 'waiting' && pl.room.status !== 'playing') return { code: 410, error: 'この卓は終わりました' };
  return { code: 200, seat: pl.seat, room: pl.room.id, size: pl.room.size, status: pl.room.status };
}

export function act(token, a) {
  const pl = players.get(token);
  if (!pl) return '知らない参加者です';
  const room = pl.room, h = room.hand;
  if (room.status !== 'playing' || !h || h.done || h.toAct !== pl.seat) return 'あなたの番ではありません';
  if (!['fold', 'check', 'call', 'raise'].includes(a.type)) return '知らないアクションです';
  try { applyAction(h, { type: a.type, to: Number(a.to) }); } catch (e) { return e.message; }
  step(room);
  return null;
}

// 決まり文句のチャット。id は CHAT の番号（自由な文は受けない）。始まった卓で、抜けていない人なら送れる（飛んで観戦している人も送れる）。
// 同じ人は CHAT_MS に 1 回まで。届け先は同じ卓の人全員（送った本人にも返す。画面はそれで吹き出しを出す）。だめなら { code, error }
export function chat(token, id, now = Date.now()) {
  const pl = players.get(token);
  if (!pl) return { code: 404, error: '知らない参加者です' };
  if (pl.room.status !== 'playing') return { code: 409, error: '卓が始まってから送れます。' };
  const k = typeof id === 'number' ? id : Number.NaN;
  if (!Number.isInteger(k) || k < 0 || k >= CHAT.length) return { code: 400, error: '送れるのは決まった文だけです。' };
  if (now - pl.chatAt < CHAT_MS) return { code: 429, error: `続けて送れるのは ${CHAT_MS / 1000} 秒おきです。` };
  pl.chatAt = now;
  const msg = { type: 'chat', seat: pl.seat, id: k, text: CHAT[k] };
  for (const s of humans(pl.room)) send(s.player, msg);
  return null;
}

function close(room) {
  room.status = 'closed';
  dropRoom(room.id);
  clearTimeout(room.timer); clearInterval(room.tick); clearTimeout(room.goneTimer); clearTimeout(room.doneTimer);
  if (room.pass) passes.delete(room.pass);
  for (const s of humans(room)) {
    const pl = s.player;
    clearTimeout(pl.dropTimer); players.delete(pl.token);
    if (pl.res) { const r = pl.res; pl.res = null; r.end(); }
  }
  rooms.delete(room.id);
}

// 本文を読む。LIMITS.body を超えたら TOO_BIG（Content-Length で先に分かれば読まない）。JSON でなければ {}（今までどおり）
const TOO_BIG = Symbol('too big');
function readJson(req) {
  return new Promise(resolve => {
    if (Number(req.headers['content-length']) > LIMITS.body) { resolve(TOO_BIG); return; }
    const chunks = []; let size = 0, over = false;
    req.on('data', c => { if (over) return; size += c.length; if (size > LIMITS.body) { over = true; resolve(TOO_BIG); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

// /api/ で始まる要求を処理する。処理したら true
export async function handleApi(req, res, url) {
  if (!url.pathname.startsWith('/api/')) return false;
  const json = (code, obj, head = {}) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...head }).end(JSON.stringify(obj));
  const from = clientAddr(req);
  if (!take(from, req.method === 'POST' ? 'post' : 'get')) {
    json(429, { error: '要求が多すぎます。少し待ってからもう一度試してください。' }, { 'Retry-After': '2' }); return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    const token = url.searchParams.get('token'), r = resume(token);
    if (r.code !== 200) { json(r.code, { error: r.error }); return true; }
    // 中継の後ろでも溜めずにすぐ流す: X-Accel-Buffering（nginx）、no-transform（途中で圧縮などをさせない）
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const beat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, HEARTBEAT_MS);   // コメント行。EventSource は読み飛ばす
    req.on('close', () => { clearInterval(beat); detach(token, res); });
    attach(token, res);
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/tables') { res.setHeader('Cache-Control', 'no-store'); json(200, { tables: listTables() }); return true; }
  if (req.method !== 'POST') { json(405, { error: 'POST で送ってください' }); return true; }
  const body = await readJson(req);
  if (body === TOO_BIG) { json(413, { error: '送られた中身が大きすぎます。' }, { Connection: 'close' }); return true; }
  if (url.pathname === '/api/join') {
    const r = join(body.name, Number(body.size), { room: body.room ?? null, create: !!body.create, private: !!body.private,
      pass: body.pass != null ? String(body.pass).slice(0, LIMITS.pass) : null, title: body.title != null ? String(body.title).slice(0, 200) : null, from });
    json(r.error ? r.code : 200, r);
  }
  else if (url.pathname === '/api/start') { const pl = players.get(body.token); if (pl) start(pl.room); json(200, { ok: !!pl }); }
  else if (url.pathname === '/api/resume') { const r = resume(body.token); json(r.code, r); }
  else if (url.pathname === '/api/leave') { leave(body.token); json(200, { ok: true }); }
  else if (url.pathname === '/api/action') { const err = act(body.token, body); json(err ? 400 : 200, err ? { error: err } : { ok: true }); }
  else if (url.pathname === '/api/chat') { const r = chat(body.token, body.id); json(r ? r.code : 200, r ? { error: r.error } : { ok: true }); }
  else json(404, { error: 'not found' });
  return true;
}

export const _test = { cpu: _cpu, rooms, players, passes, fails, buckets, liveSeats, close, step, take, cleanText, LIMITS, BUCKETS, CHAT_MS, FAIL_MAX, PASS_CHARS, TURN_MS, AWAY_MS,
  setGoneMs: ms => { const old = GONE_MS; GONE_MS = ms; return old; }, setTrustProxy: v => { const old = TRUST_PROXY; TRUST_PROXY = !!v; return old; } };
