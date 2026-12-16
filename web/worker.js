// 重い計算（ターンのソルバー）を画面と別のスレッドで走らせる。受け取るのは局面と設定、返すのは decide の結果
// opts.icmPf = { S, pay } のときは、浅い多人数のプッシュ/フォールド（src/ai/icmpf.js）を解いて、その答え（push・call・S）を返す（app.js の warmIcmPf）
import { decide } from '../src/ai/baseline.js';
import { icmPushFold } from '../src/ai/icmpf.js';

onmessage = e => {
  const { id, st, seat, opts } = e.data;
  try { postMessage({ id, res: opts && opts.icmPf ? icmPushFold(opts.icmPf.S, opts.icmPf.pay) : decide(st, seat, opts) }); }
  catch (err) { postMessage({ id, error: String(err) }); }
};
