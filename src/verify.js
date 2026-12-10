// 双向核对：导出前把「已确认事件台账」与「实录原始字节」互相验证。
// decodeFullIndependent 是与增量解析器完全独立的一次性解码实现，
// 两个方向都严丝合缝才放行导出。

import { HEADER_LEN, RECORD_LEN, REC, MAGIC, END_RECORD, encodePiece } from './format.js';

export function decodeFullIndependent(buf) {
  if (buf.length < HEADER_LEN) throw new Error('header incomplete');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < 4; i++) {
    if (dv.getUint8(i) !== MAGIC[i]) throw new Error('bad magic');
  }
  const header = {
    pieceId: dv.getUint16(4, true),
    beatsPerMeasure: dv.getUint8(6),
    ticksPerBeat: dv.getUint16(8, true),
    bpm: dv.getUint16(10, true),
  };
  const ticksPerMeasure = header.ticksPerBeat * header.beatsPerMeasure;
  const events = [];
  let tick = 0;
  let off = HEADER_LEN;
  let ended = false;
  while (off + RECORD_LEN <= buf.length) {
    const t = dv.getUint8(off);
    if (t === REC.NOTE) {
      const pitch = dv.getUint8(off + 1);
      const dur = dv.getUint16(off + 2, true);
      if (pitch < 1 || pitch > 127 || dur < 1) throw new Error('bad note record');
      events.push({
        type: 'note', index: events.length, pitch, durationTicks: dur,
        tickStart: tick, tickEnd: tick + dur, measure: Math.floor(tick / ticksPerMeasure) + 1,
      });
      tick += dur;
    } else if (t === REC.REST) {
      const dur = dv.getUint16(off + 2, true);
      if (dv.getUint8(off + 1) !== 0 || dur < 1) throw new Error('bad rest record');
      events.push({
        type: 'rest', index: events.length, durationTicks: dur,
        tickStart: tick, tickEnd: tick + dur, measure: Math.floor(tick / ticksPerMeasure) + 1,
      });
      tick += dur;
    } else if (t === REC.END) {
      if (dv.getUint8(off + 1) !== END_RECORD[1] ||
          dv.getUint8(off + 2) !== END_RECORD[2] ||
          dv.getUint8(off + 3) !== END_RECORD[3]) {
        throw new Error('corrupt end marker');
      }
      events.push({
        type: 'end', index: events.length,
        tickStart: tick, tickEnd: tick, measure: Math.floor(tick / ticksPerMeasure) + 1,
      });
      ended = true;
      off += RECORD_LEN;
      break;
    } else {
      throw new Error(`unknown record type 0x${t.toString(16)}`);
    }
    off += RECORD_LEN;
  }
  if (!ended) throw new Error('stream not closed: end marker missing');
  if (off !== buf.length) throw new Error('trailing bytes after end marker');
  return { header, events };
}

const canon = (e) => [
  e.type, e.index,
  e.type === 'note' ? e.pitch : null,
  e.type === 'end' ? null : e.durationTicks,
  e.tickStart, e.tickEnd, e.measure,
];

export function verifyBidirectional(events, received) {
  // 方向一：实录 → 台账。独立解码原始字节，必须复现同一份事件清单。
  const again = decodeFullIndependent(received);
  const a = again.events.map(canon);
  const b = events.map(canon);
  if (a.length !== b.length || a.some((row, i) => JSON.stringify(row) !== JSON.stringify(b[i]))) {
    throw new Error('verification failed: recording does not reproduce the confirmed ledger');
  }
  // 方向二：台账 → 实录。用确认过的事件重新编码，必须逐字节等于原始实录。
  const reencoded = encodePiece({ header: again.header, events });
  if (!reencoded.equals(received)) {
    throw new Error('verification failed: ledger does not re-encode to the raw recording');
  }
  return { ok: true, checkedEvents: events.length, checkedBytes: received.length };
}
