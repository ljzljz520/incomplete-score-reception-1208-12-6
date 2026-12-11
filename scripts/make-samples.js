import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeHeader, encodeEvent, encodePiece } from '../src/format.js';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');
await mkdir(dir, { recursive: true });

const Q = 240; // 每拍 ticks

// 1) 末拍带休止符的完整曲：4/4，两小节，最后一拍是休止符。
const piece1 = {
  header: { pieceId: 1, beatsPerMeasure: 4, ticksPerBeat: Q, bpm: 96 },
  events: [
    { type: 'note', pitch: 60, durationTicks: Q }, // C4
    { type: 'note', pitch: 64, durationTicks: Q }, // E4
    { type: 'note', pitch: 67, durationTicks: Q }, // G4
    { type: 'note', pitch: 72, durationTicks: Q }, // C5
    { type: 'note', pitch: 76, durationTicks: Q }, // E5
    { type: 'note', pitch: 74, durationTicks: Q }, // D5
    { type: 'note', pitch: 72, durationTicks: Q }, // C5
    { type: 'rest', durationTicks: Q },            // 末拍休止
    { type: 'end' },
  ],
};
await writeFile(path.join(dir, 'final-rest-complete.sbp'), encodePiece(piece1));

// 2) 故意停在最后一条记录的半截腰上：3 个完整音符 + 半条音符记录（只有类型和音高两个字节）。
const head2 = encodeHeader({ pieceId: 2, beatsPerMeasure: 4, ticksPerBeat: Q, bpm: 104 });
const body2 = Buffer.concat([
  { type: 'note', pitch: 62, durationTicks: Q },
  { type: 'note', pitch: 65, durationTicks: Q },
  { type: 'note', pitch: 69, durationTicks: Q },
].map(encodeEvent));
const cutNote = encodeEvent({ type: 'note', pitch: 71, durationTicks: 2 * Q });
await writeFile(
  path.join(dir, 'cut-mid-record.sbp'),
  Buffer.concat([head2, body2, cutNote.subarray(0, 2)]),
);
await writeFile(
  path.join(dir, 'cut-mid-record.tail.bin'),
  Buffer.concat([cutNote.subarray(2), encodeEvent({ type: 'end' })]),
);

// 3) 休止很长但确实结束：一个长音 + 50000 ticks 超长休止 + 尾音 + 终曲记号。
const piece3 = {
  header: { pieceId: 3, beatsPerMeasure: 4, ticksPerBeat: Q, bpm: 72 },
  events: [
    { type: 'note', pitch: 69, durationTicks: 2 * Q },
    { type: 'rest', durationTicks: 50000 },
    { type: 'note', pitch: 69, durationTicks: Q },
    { type: 'end' },
  ],
};
await writeFile(path.join(dir, 'long-rest-complete.sbp'), encodePiece(piece3));

// 4) 在半个尾标后中断：音符齐全，END 记录只到了前两个字节。
const head4 = encodeHeader({ pieceId: 4, beatsPerMeasure: 4, ticksPerBeat: Q, bpm: 88 });
const body4 = Buffer.concat([
  { type: 'note', pitch: 67, durationTicks: Q },
  { type: 'note', pitch: 64, durationTicks: Q },
  { type: 'note', pitch: 60, durationTicks: 2 * Q },
].map(encodeEvent));
const endRec = encodeEvent({ type: 'end' });
await writeFile(
  path.join(dir, 'half-end-marker.sbp'),
  Buffer.concat([head4, body4, endRec.subarray(0, 2)]),
);
await writeFile(path.join(dir, 'half-end-marker.tail.bin'), endRec.subarray(2));

// 5) 缺段核查样曲：48 条记录 = 32 个真实休止 + 16 个有效演奏段。
//    其中 8 段只有单机缺声、2 段双机都无有效声音。
//    配套 rec-cameras.json 给出两台机位各自「录到有效声音」的 tick 区间索引。
const restDur = 2 * Q;
const duality = new Set([8, 41]); // 双机都缺录的有效演奏段
const acceptEvents = [];
// 每 3 条一个音符：48 条记录正好 16 个音符 + 32 个休止。
for (let i = 0; i < 48; i++) {
  if (i % 3 === 2) {
    acceptEvents.push({ type: 'note', pitch: 60 + (i % 12), durationTicks: Q });
  } else {
    acceptEvents.push({ type: 'rest', durationTicks: restDur });
  }
}
acceptEvents.push({ type: 'end' });
// 音符记录 index 是所有 i % 3 === 2：2,5,8,...47。
const singleDrop = new Set([5, 20, 32, 44]);   // A机位缺声：4 段
const singleDropB = new Set([11, 35, 14, 26]); // B机位缺声：4 段
const acceptPiece = {
  header: { pieceId: 5, beatsPerMeasure: 4, ticksPerBeat: Q, bpm: 90 },
  events: acceptEvents,
};
await writeFile(path.join(dir, 'acceptance-audit.sbp'), encodePiece(acceptPiece));

// 按谱面顺序累加 tick，算出每个音符段的区间，再挖掉应缺声的段。
const noteSpans = [];
let tick = 0;
for (let i = 0; i < acceptEvents.length; i++) {
  const e = acceptEvents[i];
  if (e.type === 'note') noteSpans.push({ rec: i, start: tick, end: tick + e.durationTicks });
  if (e.type === 'note' || e.type === 'rest') tick += e.durationTicks;
}
const dropA = new Set([...singleDrop, ...duality]);
const dropB = new Set([...singleDropB, ...duality]);
const camA = noteSpans.filter((n) => !dropA.has(n.rec)).map((n) => ({ start: n.start, end: n.end }));
const camB = noteSpans.filter((n) => !dropB.has(n.rec)).map((n) => ({ start: n.start, end: n.end }));
await writeFile(
  path.join(dir, 'rec-cameras.json'),
  JSON.stringify({
    a: { label: 'A机位', ranges: camA },
    b: { label: 'B机位', ranges: camB },
  }, null, 2),
);

console.log('samples written to', dir);
