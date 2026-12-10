import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, groundTruth, makeSession } from './helpers.js';

// 半个尾标：最后一个音符已补齐，但 END 记录只到了一半。
// 已确认拍位能回看，完整导出必须锁住；另半个尾标补到后才放行。

test('半个尾标：末音符已确认，闭合标记未到，导出锁定', () => {
  const bytes = load('half-end-marker.sbp');
  const s = makeSession();
  s.feed(bytes);

  assert.equal(s.status, 'receiving');
  assert.equal(s.parser.events.length, 3, '3 个音符全部确认');
  assert.equal(s.parser.events.at(-1).type, 'note');
  assert.equal(s.parser.pendingBytes, 2, 'END 记录只到了前两个字节');
  assert.equal(s.canExport(), false);

  const snap = s.snapshot();
  assert.equal(snap.lastConfirmedMeasure, 1, '已确认拍位可回看');
  assert.equal(snap.deliverable, false, '训练回放不可交付');

  assert.throws(() => s.export(), (e) => e.code === 'EXPORT_NOT_READY');
  assert.throws(() => s.buildPlayable(), (e) => e.code === 'NOT_PLAYABLE');
  s.close();
});

test('半个尾标：补传另半个尾标后收全，清单与全量解析一致', () => {
  const bytes = load('half-end-marker.sbp');
  const tail = load('half-end-marker.tail.bin');
  const truth = groundTruth(Buffer.concat([bytes, tail]));

  const s = makeSession();
  s.feed(bytes);
  s.feed(tail);

  assert.equal(s.status, 'complete');
  assert.deepStrictEqual(s.parser.events, truth.events);

  const snap = s.snapshot();
  assert.equal(snap.deliverable, true);
  assert.equal(snap.final.endEvent.tick, truth.events.at(-1).tickStart);
  assert.equal(snap.final.lastEvent.durationTicks, truth.events.at(-2).durationTicks);

  const exp = s.export();
  assert.equal(exp.verification.ok, true);
  s.close();
});

test('尾标按 1/2/3 字节剪开：不到 4 字节一律不算终曲', () => {
  const full = Buffer.concat([load('half-end-marker.sbp'), load('half-end-marker.tail.bin')]);
  const endStart = full.length - 4;
  const truth = groundTruth(full);
  for (const k of [endStart, endStart + 1, endStart + 2, endStart + 3]) {
    const s = makeSession();
    s.feed(full.subarray(0, k));
    assert.equal(s.status, 'receiving', `cut at ${k}: 尾标不完整不能收全`);
    assert.equal(s.parser.events.length, truth.events.length - 1);
    s.feed(full.subarray(k));
    assert.equal(s.status, 'complete');
    assert.deepStrictEqual(s.parser.events, truth.events);
    s.close();
  }
});
