import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { load, loadJson, groundTruth } from './helpers.js';
import { createParser, encodePiece } from '../src/format.js';
import { ReceiveSession } from '../src/session.js';
import {
  auditPiece, normalizeRanges, coveringRange, RecordingAudit,
} from '../src/audit.js';
import { mulberry32, randomCuts } from '../src/transport.js';

const CAMS = loadJson('rec-cameras.json');

function auditFixture() {
  const bytes = load('acceptance-audit.sbp');
  const truth = groundTruth(bytes);
  const report = auditPiece({ events: truth.events, cameras: CAMS, header: truth.header, ended: true });
  return { bytes, truth, report };
}

function makeAuditSession(recordings = CAMS) {
  return new ReceiveSession({ pieceId: 5, title: 'audit', recordings });
}

test('验收样曲：32 个休止全部判为应停顿，8 段单机缺声、2 段双机缺录', () => {
  const { truth, report } = auditFixture();
  const notes = truth.events.filter((e) => e.type === 'note');
  const rests = truth.events.filter((e) => e.type === 'rest');

  assert.equal(rests.length, 32, '谱面真实休止 32 个');
  assert.equal(notes.length, 16, '有效演奏段 16 个');

  assert.equal(report.counts.intentionalRests, 32);
  assert.equal(report.counts.singleSource, 8, '仅单机缺声的 8 段');
  assert.equal(report.counts.bothMissing, 2, '双机都无有效声音的 2 段');

  // 所有休止段一律不是缺录，绝不进补录单。
  for (const e of rests) {
    const entry = report.entries.find((x) => x.index === e.index);
    assert.equal(entry.verdict, 'intentional-rest');
    assert.equal(entry.reRecord, false);
  }
  assert.ok(report.orders.every((o) => o.type === 'note'), '补录单里只有有效演奏段');

  assert.equal(report.orders.length, 2);
  assert.deepEqual(report.measuresToReRecord, [4, 18]);
});

test('单机缺声：能直接拉出另一机位的音轨作证，不作补录单', () => {
  const { report } = auditFixture();
  assert.equal(report.evidence.length, 8);
  for (const ev of report.evidence) {
    assert.equal(ev.verdict, 'single-source');
    assert.equal(ev.missingOn.length, 1);
    assert.equal(ev.evidence.camera, ev.availableOn[0]);
    assert.equal(ev.evidence.tickStart, ev.tickStart, '佐证音轨覆盖同一段时标');
    assert.equal(ev.evidence.tickEnd, ev.tickEnd);
    assert.ok(ev.evidence.range, '既有一机位音轨区间可直接拉取');
  }
  assert.equal(report.orders.some((o) => o.verdict === 'single-source'), false);
});

test('双机同段无有效声音 → 唯二的补录单，且落在全封口的谱流上', () => {
  const { report } = auditFixture();
  assert.equal(report.status, 'sealed');
  assert.equal(report.canIssueOrders, true);
  assert.equal(report.orders.length, 2);
  for (const o of report.orders) {
    assert.equal(o.verdict, 'both-missing');
    assert.deepEqual(o.missingOn, ['a', 'b']);
    assert.equal(o.reRecord, true);
  }
});

test('多字节休止长度与结束记号：逐字节断口切一遍，续全后补段清单完全对等', () => {
  const { bytes, truth, report } = auditFixture();
  const full = CAMS;
  for (let k = 0; k <= bytes.length; k++) {
    const s = makeAuditSession(full);
    s.feed(bytes.subarray(0, k));
    // 半段未封口：补录单一律不派，状态待核。
    if (k < bytes.length) {
      assert.equal(s.auditReport().status, 'pending', `cut ${k} should stay pending`);
      assert.equal(s.auditReport().canIssueOrders, false, `cut ${k} must not issue orders`);
      assert.deepEqual(s.auditReport().orders, [], `cut ${k} provisional only`);
    }
    s.feed(bytes.subarray(k));
    const r = s.auditReport();
    assert.equal(r.status, 'sealed', `resume from ${k}`);
    // 补段清单：双机缺录段与单机佐证清单都必须与整首一次性解析逐字段一致。
    assert.deepEqual(r.orders, report.orders, `orders mismatch at cut ${k}`);
    assert.deepEqual(r.evidence, report.evidence, `evidence mismatch at cut ${k}`);
    assert.deepEqual(r.measuresToReRecord, [4, 18], `measures mismatch at cut ${k}`);
    assert.deepEqual(s.parser.events, truth.events);
    s.close();
  }
});

test('50000 ticks 长休止 + 尾标的所有字节断口：只有封口后才出补录表', () => {
  const bytes = load('long-rest-complete.sbp');
  const truth = groundTruth(bytes);
  const notes = truth.events.filter((e) => e.type === 'note');
  const cam = notes.map((e) => ({ start: e.tickStart, end: e.tickEnd }));
  const cams = { a: cam, b: cam };
  const report = auditPiece({ events: truth.events, cameras: cams, header: truth.header, ended: true });

  for (let k = 0; k <= bytes.length; k++) {
    const s = makeAuditSession(cams);
    s.feed(bytes.subarray(0, k));
    if (k < bytes.length) {
      assert.equal(s.auditReport().status, 'pending', `long-rest cut ${k}`);
      assert.deepEqual(s.auditReport().orders, []);
    }
    s.feed(bytes.subarray(k));
    assert.equal(s.auditReport().status, 'sealed');
    assert.deepEqual(s.auditReport().orders, report.orders);
    s.close();
  }
});

test('流式多点剪开：两台机位汇总出的补段清单与整首一次性解析完全对等', () => {
  const { bytes, report } = auditFixture();
  const rng = mulberry32(0xa0d17);
  for (let round = 0; round < 200; round++) {
    const cutsA = randomCuts(bytes.length, rng, 12);
    const cutsB = randomCuts(bytes.length, rng, 12);
    const s = makeAuditSession();
    let pos = 0;
    const feedAt = (cuts) => {
      for (const cut of [...cuts, bytes.length]) {
        if (cut <= pos) continue;
        s.feed(bytes.subarray(pos, cut));
        pos = cut;
        if (pos < bytes.length) {
          assert.equal(s.auditReport().canIssueOrders, false, 'mid-stream must not issue');
          assert.deepEqual(s.auditReport().orders, []);
        }
      }
    };
    feedAt(cutsA);
    // 第二个会话用另一组剪开点，最终清单必须一致。
    const s2 = makeAuditSession();
    let p2 = 0;
    for (const cut of [...cutsB, bytes.length]) {
      if (cut <= p2) continue;
      s2.feed(bytes.subarray(p2, cut));
      p2 = cut;
    }
    assert.deepEqual(s.auditReport().orders, report.orders);
    assert.deepEqual(s2.auditReport().orders, report.orders);
    assert.deepEqual(s.auditReport().evidence, s2.auditReport().evidence);
    s.close();
    s2.close();
  }
});

test('数据卡在半段：最后一条记录只到半截时保持待核，不派单', () => {
  const { bytes } = auditFixture();
  const s = makeAuditSession();
  // 剪在 END 记号中间（最后 3 个字节之前），保证有半截记录待拼。
  s.feed(bytes.subarray(0, bytes.length - 1));
  const r = s.auditReport();
  assert.equal(r.status, 'pending');
  assert.equal(r.canIssueOrders, false);
  assert.equal(r.orders.length, 0, '半段未封口绝不派单');
  assert.ok(r.pendingSegment, '明确标出未封口的谱面位置');
  assert.equal(r.pendingSegment.pendingBytes, 3);
  assert.equal(r.provisional.length, 2, '预览可看，但明确不是补录单');

  // 收全尾字节后才放单。
  s.feed(bytes.subarray(bytes.length - 1));
  assert.equal(s.auditReport().status, 'sealed');
  assert.equal(s.auditReport().orders.length, 2);
  s.close();
});

test('双机位索引都为空时，休止仍不误报，只有音符段进补录单', () => {
  const truth = groundTruth(load('acceptance-audit.sbp'));
  const empty = { a: { label: 'A机位', ranges: [] }, b: { label: 'B机位', ranges: [] } };
  const report = auditPiece({ events: truth.events, cameras: empty, header: truth.header, ended: true });

  const rests = truth.events.filter((e) => e.type === 'rest');
  assert.equal(rests.length, 32);
  for (const r of rests) {
    const entry = report.entries.find((x) => x.index === r.index);
    assert.equal(entry.verdict, 'intentional-rest');
    assert.equal(entry.reRecord, false);
  }
  assert.equal(report.orders.length, 16, '16 段音符都双机缺录');
  assert.ok(report.orders.every((o) => o.type === 'note'));
  assert.ok(report.orders.every((o) => rests.every((r) => o.tickStart !== r.tickStart)));
});

test('区间索引：归一化合并重叠/相邻，部分覆盖不算有效声音', () => {
  const merged = normalizeRanges([
    { start: 100, end: 200 }, { start: 150, end: 260 }, { start: 260, end: 300 }, { start: 400, end: 450 },
    { start: 50, end: 50 }, null, { start: 10, end: 5 },
  ]);
  assert.deepEqual(merged, [{ start: 100, end: 300 }, { start: 400, end: 450 }]);

  assert.deepEqual(coveringRange(merged, 120, 180), { start: 100, end: 300 });
  assert.equal(coveringRange(merged, 120, 320), null, '部分覆盖不满足整段有效声音');
  assert.equal(coveringRange(merged, 50, 120), null);
  assert.deepEqual(coveringRange(merged, 400, 450), { start: 400, end: 450 }, '恰好等长的整段属于有效声音');
  assert.equal(coveringRange(merged, 390, 450), null, '左端早于索引起点不算覆盖');
  assert.equal(coveringRange(merged, 400, 460), null, '右端超出索引终点不算覆盖');
  assert.equal(coveringRange(merged, 350, 420), null);
});

test('60 分钟录音索引：四核体量下，第一份可操作缺段表 < 2 秒', () => {
  // 120 BPM、240 ticks/拍 → 每秒 2 拍，7200 拍 = 3600 秒 = 60 分钟。
  const TPB = 240;
  const TICKS_PER_MEASURE = TPB * 4;
  const NOTE_COUNT = 7200;
  const events = [];
  const a = [];
  const b = [];
  const dualDrop = new Set([100, 2500, 5000]);
  for (let i = 0; i < NOTE_COUNT; i++) {
    const start = i * TPB;
    const end = start + 200; // 留 40 tick 空档，让相邻机位区间不被合并
    events.push({
      type: 'note', index: i, pitch: 60, durationTicks: 200,
      tickStart: start, tickEnd: end, measure: Math.floor(start / TICKS_PER_MEASURE) + 1,
    });
    if (!dualDrop.has(i)) {
      a.push({ start, end });
      b.push({ start, end });
    } else {
      // 双机都空：a 缺声；b 只录到半段（部分覆盖也算无有效声音）。
      b.push({ start, end: start + 80 });
    }
  }

  const t0 = performance.now();
  const report = auditPiece({
    events,
    cameras: { a: { label: 'A机位', ranges: a }, b: { label: 'B机位', ranges: b } },
    header: { ticksPerBeat: TPB, beatsPerMeasure: 4 },
    ended: true,
  });
  const elapsed = performance.now() - t0;

  assert.equal(report.counts.notes, NOTE_COUNT);
  assert.equal(report.counts.bothMissing, 3);
  assert.deepEqual(report.orders.map((o) => o.index), [100, 2500, 5000]);
  assert.ok(elapsed < 2000, `缺段表耗时 ${elapsed.toFixed(1)}ms 超出 2s 预算`);
  console.log(`  [audit-perf] notes=${NOTE_COUNT} ranges=${a.length}x2 elapsed=${elapsed.toFixed(1)}ms`);
});

test('流式喂 60 分钟谱面：收全瞬间出表仍 < 2 秒且全程无提前派单', () => {
  const TPB = 240;
  const headers = { pieceId: 9, beatsPerMeasure: 4, ticksPerBeat: TPB, bpm: 120 };
  const NOTE_COUNT = 6000;
  const evs = [];
  for (let i = 0; i < NOTE_COUNT; i++) evs.push({ type: 'note', pitch: 60, durationTicks: TPB });
  evs.push({ type: 'end' });
  const bytes = encodePiece({ header: headers, events: evs });

  const notes = [];
  // 用一次性解析得到各音符区间，机身索引全覆盖（无缺录），只为压测流式构表。
  const p = createParser();
  p.push(bytes);
  for (const e of p.events) if (e.type === 'note') notes.push({ start: e.tickStart, end: e.tickEnd });
  const cams = { a: notes, b: notes };

  const s = makeAuditSession(cams);
  const rng = mulberry32(0xb16);
  const cuts = randomCuts(bytes.length, rng, 20);
  let pos = 0;
  const t0 = performance.now();
  for (const cut of [...cuts, bytes.length]) {
    if (cut <= pos) continue;
    s.feed(bytes.subarray(pos, cut));
    pos = cut;
    if (pos < bytes.length) {
      assert.deepEqual(s.auditReport().orders, [], '流式过程中未封口不得派单');
    }
  }
  const report = s.auditReport();
  const elapsed = performance.now() - t0;
  assert.equal(report.status, 'sealed');
  assert.equal(report.orders.length, 0);
  assert.ok(elapsed < 2000, `流式整首 + 出表 ${elapsed.toFixed(1)}ms 超出 2s`);
  console.log(`  [audit-stream-perf] notes=${NOTE_COUNT} bytes=${bytes.length} elapsed=${elapsed.toFixed(1)}ms`);
  s.close();
});
