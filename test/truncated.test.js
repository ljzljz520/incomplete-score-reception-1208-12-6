import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, groundTruth, makeSession, confirmedCountAt, pendingBytesAt } from './helpers.js';

// 残缺曲：文件故意停在最后一条记录的半截腰上。
// 无论从哪里剪开、怎么补传，半截记录永远不被确认；
// 缺失字节续全后，整首清单必须与「原文件+尾巴」单次解析一致。

test('半截记录：悬空字节不确认，状态停在待收，导出与播放都拒绝', () => {
  const bytes = load('cut-mid-record.sbp');
  const s = makeSession();
  s.feed(bytes);

  assert.equal(s.status, 'receiving');
  assert.equal(s.parser.pendingBytes, 2, '最后一条记录只到了 2 个字节');
  assert.equal(s.parser.events.length, 3, '只有 3 个完整音符被确认');
  assert.ok(s.parser.events.every((e) => e.type === 'note'));
  assert.equal(s.snapshot().lastConfirmedMeasure, 1);

  assert.throws(() => s.export(), (e) => e.code === 'EXPORT_NOT_READY');
  assert.throws(() => s.buildPlayable(), (e) => e.code === 'NOT_PLAYABLE');
  s.close();
});

test('半截记录：每个剪开点续传都安全，补上尾巴后与全量解析一致', () => {
  const bytes = load('cut-mid-record.sbp');
  const tail = load('cut-mid-record.tail.bin');
  const truth = groundTruth(Buffer.concat([bytes, tail]));
  for (let k = 0; k <= bytes.length; k++) {
    const s = makeSession();
    s.feed(bytes.subarray(0, k));
    const n = confirmedCountAt(k, truth.events.length);
    assert.deepStrictEqual(s.parser.events, truth.events.slice(0, n), `cut at ${k}`);
    assert.equal(s.parser.pendingBytes, pendingBytesAt(k));

    s.feed(bytes.subarray(k));
    assert.equal(s.status, 'receiving', '没有终曲记号，不能收全');
    assert.equal(s.parser.events.length, 3);

    s.feed(tail);
    assert.equal(s.status, 'complete');
    assert.deepStrictEqual(s.parser.events, truth.events);
    assert.equal(s.export().verification.ok, true);
    s.close();
  }
});
