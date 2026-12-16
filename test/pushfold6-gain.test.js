// 3〜6 人のプッシュ/フォールドの表が、縮めたゲームの中で均衡に近いこと（2026-12-16。表を 8000 回で作り直した）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gainPushFold6 } from '../src/solver/pushfold6.js';
import { pushFold6 } from '../src/ai/tables.js';
import data from '../src/data/pushfold6.js';

test('3〜6 人のプッシュ/フォールド: 表の遠さが小さい（3 人 6bb を測り直す・全部の記録が 0.002bb 未満）', () => {
  const n = 3, S = 6, t = pushFold6(n, S);
  const g = gainPushFold6(n, S, t.push, t.call);
  const gp = Math.max(...g.push), gc = Math.max(...g.call.flat().filter(x => x != null));
  assert.ok(gp < 0.001 && gc < 0.001, `push ${gp} call ${gc}`);
  // 作ったときに測った値（表の gain）は、全人数・全深さで入る側・受ける側とも 0.002bb 未満（400 回の表では受ける側が 0.042bb あった）
  for (const k of Object.keys(data.gain)) for (const r of data.gain[k]) assert.ok(r.push < 0.002 && r.call < 0.002, `${k} ${JSON.stringify(r)}`);
});
