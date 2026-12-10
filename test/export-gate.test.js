import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, groundTruth, makeSession } from './helpers.js';
import { verifyBidirectional, decodeFullIndependent } from '../src/verify.js';

// 重连规则：最后一个音符补齐但未收闭合标记时，
// 已确认拍位能回看，完整导出必须拒绝；
// 导出前按人工谱（确认台账）和实录（原始字节）双向核对。

test('独立解码器拒绝未闭合的实录', () => {
  assert.throws(() => decodeFullIndependent(load('half-end-marker.sbp')), /not closed/);
  assert.throws(() => decodeFullIndependent(load('cut-mid-record.sbp')), /not closed/);
});

test('双向核对：台账与实录两个方向不一致都拦得住', () => {
  const a = load('final-rest-complete.sbp');
  const b = load('long-rest-complete.sbp');
  const truthA = groundTruth(a);
  const truthB = groundTruth(b);

  assert.ok(verifyBidirectional(truthA.events, a).ok);
  assert.ok(verifyBidirectional(truthB.events, b).ok);
  assert.throws(() => verifyBidirectional(truthA.events, b), /does not reproduce/);

  // 台账里偷偷改一拍，重编码方向必须发现。
  const tampered = truthA.events.map((e) => ({ ...e }));
  tampered[0] = { ...tampered[0], durationTicks: tampered[0].durationTicks + 1 };
  assert.throws(() => verifyBidirectional(tampered, a));
});

test('重连：末音符补齐但闭合标记未到，可回看不可导出；补全后双向核对放行', () => {
  const full = Buffer.concat([load('half-end-marker.sbp'), load('half-end-marker.tail.bin')]);
  const endStart = full.length - 4;
  const truth = groundTruth(full);

  const s = makeSession('reconnect');
  // 第一段链路：刚好停在终曲记号之前（最后一个音符已补齐）。
  s.feed(full.subarray(0, endStart));
  assert.equal(s.status, 'receiving');
  assert.equal(s.parser.events.at(-1).type, 'note');

  // 已确认拍位可回看。
  const snap = s.snapshot();
  assert.equal(snap.lastConfirmedMeasure, 1);
  assert.equal(snap.confirmedBeats, 4);
  assert.equal(snap.deliverable, false);

  // 完整导出被拒绝。
  assert.throws(() => s.export(), (e) => e.code === 'EXPORT_NOT_READY');

  // 重连续传闭合标记：从会话已收偏移接着发。
  s.feed(full.subarray(s.parser.receivedBytes));
  assert.equal(s.status, 'complete');

  // 双向核对通过，导出清单与单次全量解析一致。
  const exp = s.export();
  assert.equal(exp.verification.ok, true);
  assert.equal(exp.verification.checkedBytes, full.length);
  assert.deepStrictEqual(exp.piece.events, truth.events);
  s.close();
});
