import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, groundTruth, makeSession, confirmedCountAt, pendingBytesAt } from './helpers.js';
import { mulberry32, randomCuts } from '../src/transport.js';
import { midiName } from '../src/session.js';

const COMPLETE = ['final-rest-complete.sbp', 'long-rest-complete.sbp'];

for (const file of COMPLETE) {
  test(`${file}: 任意单点剪开再补传，确认清单与单次全量解析严丝合缝`, () => {
    const bytes = load(file);
    const truth = groundTruth(bytes);
    for (let k = 0; k <= bytes.length; k++) {
      const s = makeSession(file);
      s.feed(bytes.subarray(0, k));

      // 页面上只确认彻底解出来的拍位：恰好是完整记录前缀，半截记录不算。
      const n = confirmedCountAt(k, truth.events.length);
      assert.deepStrictEqual(s.parser.events, truth.events.slice(0, n), `cut at byte ${k}`);
      assert.equal(s.parser.pendingBytes, pendingBytesAt(k), `pending at cut ${k}`);
      assert.equal(s.status, k === bytes.length ? 'complete' : 'receiving');

      // 补传剩余字节后：音序、末拍时值、终曲事件必须与全量解析一致。
      s.feed(bytes.subarray(k));
      assert.equal(s.status, 'complete', `resume from cut ${k}`);
      assert.deepStrictEqual(s.parser.events, truth.events, `events after resume from ${k}`);

      const snap = s.snapshot();
      const truthEnd = truth.events[truth.events.length - 1];
      const truthLastBeat = truth.events[truth.events.length - 2];
      assert.equal(snap.final.totalMeasures, truthEnd.measure);
      assert.deepEqual(
        snap.final.noteSequence,
        truth.events.filter((e) => e.type === 'note').map((e) => midiName(e.pitch)),
      );
      assert.equal(snap.final.lastEvent.durationTicks, truthLastBeat.durationTicks);
      assert.equal(snap.final.endEvent.tick, truthEnd.tickStart);

      const exp = s.export();
      assert.equal(exp.verification.ok, true);
      s.close();
    }
  });

  test(`${file}: 随机多点剪开（含音长/休止/终曲记号字节），续全后清单一致`, () => {
    const bytes = load(file);
    const truth = groundTruth(bytes);
    const rng = mulberry32(0x5eed);
    for (let round = 0; round < 200; round++) {
      const s = makeSession(file);
      const cuts = randomCuts(bytes.length, rng, 10);
      let pos = 0;
      for (const cut of [...cuts, bytes.length]) {
        s.feed(bytes.subarray(pos, cut));
        pos = cut;
        // 每个剪开点上：已确认事件必须是真值前缀。
        const n = confirmedCountAt(pos, truth.events.length);
        assert.deepStrictEqual(s.parser.events, truth.events.slice(0, n), `round ${round} cut ${cut}`);
      }
      assert.equal(s.status, 'complete');
      assert.deepStrictEqual(s.parser.events, truth.events);
      assert.equal(s.export().verification.ok, true);
      s.close();
    }
  });
}

test('末拍带休止符的完整曲：末拍确实是休止，时值与终曲记号位置正确', () => {
  const truth = groundTruth(load('final-rest-complete.sbp'));
  const lastBeat = truth.events[truth.events.length - 2];
  assert.equal(lastBeat.type, 'rest');
  assert.equal(lastBeat.durationTicks, 240);
  const end = truth.events[truth.events.length - 1];
  assert.equal(end.type, 'end');
  assert.equal(end.measure, 3, '两整小节之后，终曲记号落在第 3 小节第 1 拍');
  assert.equal(end.tickStart, 8 * 240);
});

test('长休止短谱：50000 ticks 休止被完整确认且确实收尾', () => {
  const truth = groundTruth(load('long-rest-complete.sbp'));
  const rest = truth.events.find((e) => e.type === 'rest');
  assert.equal(rest.durationTicks, 50000);
  assert.equal(truth.events[truth.events.length - 1].type, 'end');
});
