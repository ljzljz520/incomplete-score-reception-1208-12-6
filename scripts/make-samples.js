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

console.log('samples written to', dir);
