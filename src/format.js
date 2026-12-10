// 短曲二进制格式（SBP1）：12 字节头 + 定长 4 字节记录。
// 记录类型：音符 N / 休止 R / 终曲记号 END\x1A。
// 增量解析器只在凑齐完整记录后才确认事件，半截字节一律留在缓冲里。

export const HEADER_LEN = 12;
export const RECORD_LEN = 4;
export const MAGIC = Object.freeze([0x53, 0x42, 0x50, 0x31]); // "SBP1"
export const REC = Object.freeze({ NOTE: 0x4e, REST: 0x52, END: 0x45 });
export const END_RECORD = Object.freeze([REC.END, 0x4e, 0x44, 0x1a]); // "END\x1A"

export function encodeHeader(header) {
  const b = Buffer.alloc(HEADER_LEN);
  b.set(MAGIC, 0);
  b.writeUInt16LE(header.pieceId & 0xffff, 4);
  b.writeUInt8(header.beatsPerMeasure, 6);
  b.writeUInt8(0, 7);
  b.writeUInt16LE(header.ticksPerBeat, 8);
  b.writeUInt16LE(header.bpm, 10);
  return b;
}

export function encodeEvent(event) {
  if (event.type === 'end') return Buffer.from(END_RECORD);
  const b = Buffer.alloc(RECORD_LEN);
  if (event.type === 'note') {
    b[0] = REC.NOTE;
    b[1] = event.pitch;
    b.writeUInt16LE(event.durationTicks, 2);
    return b;
  }
  if (event.type === 'rest') {
    b[0] = REC.REST;
    b[1] = 0;
    b.writeUInt16LE(event.durationTicks, 2);
    return b;
  }
  throw new Error(`unknown event type: ${event.type}`);
}

export function encodePiece(piece) {
  return Buffer.concat([encodeHeader(piece.header), ...piece.events.map(encodeEvent)]);
}

export function createParser() {
  let pending = []; // 已收但未凑齐解析条件的字节
  let received = 0; // 累计收到的字节数（= 重连时的续传偏移）
  let header = null;
  const events = [];
  let tickPos = 0;
  let ended = false;
  let error = null;

  const measureOf = (tick) =>
    Math.floor(tick / (header.ticksPerBeat * header.beatsPerMeasure)) + 1;

  function drain(fresh) {
    if (!header) {
      if (pending.length < HEADER_LEN) return;
      const h = pending.slice(0, HEADER_LEN);
      for (let i = 0; i < 4; i++) {
        if (h[i] !== MAGIC[i]) {
          error = `bad magic at byte ${i}`;
          return;
        }
      }
      header = {
        pieceId: h[4] | (h[5] << 8),
        beatsPerMeasure: h[6],
        ticksPerBeat: h[8] | (h[9] << 8),
        bpm: h[10] | (h[11] << 8),
      };
      pending = pending.slice(HEADER_LEN);
      if (header.beatsPerMeasure < 1 || header.ticksPerBeat < 1 || header.bpm < 1) {
        error = 'invalid header fields';
        header = null;
        return;
      }
    }
    while (!ended) {
      if (pending.length < RECORD_LEN) return;
      const [t, b1, b2, b3] = pending;
      const dur = b2 | (b3 << 8);
      if (t === REC.NOTE) {
        if (b1 < 1 || b1 > 127) {
          error = `invalid pitch ${b1}`;
          return;
        }
        if (dur < 1) {
          error = 'invalid note duration';
          return;
        }
        events.push({
          type: 'note', index: events.length, pitch: b1, durationTicks: dur,
          tickStart: tickPos, tickEnd: tickPos + dur, measure: measureOf(tickPos),
        });
        tickPos += dur;
      } else if (t === REC.REST) {
        if (b1 !== 0) {
          error = 'invalid rest record';
          return;
        }
        if (dur < 1) {
          error = 'invalid rest duration';
          return;
        }
        events.push({
          type: 'rest', index: events.length, durationTicks: dur,
          tickStart: tickPos, tickEnd: tickPos + dur, measure: measureOf(tickPos),
        });
        tickPos += dur;
      } else if (t === REC.END) {
        if (b1 !== END_RECORD[1] || b2 !== END_RECORD[2] || b3 !== END_RECORD[3]) {
          error = 'corrupt end marker';
          return;
        }
        events.push({
          type: 'end', index: events.length,
          tickStart: tickPos, tickEnd: tickPos, measure: measureOf(tickPos),
        });
        ended = true;
      } else {
        error = `unknown record type 0x${t.toString(16).padStart(2, '0')}`;
        return;
      }
      pending = pending.slice(RECORD_LEN);
      fresh.push(events[events.length - 1]);
    }
    if (pending.length > 0) error = 'trailing bytes after end marker';
  }

  return {
    push(chunk) {
      if (error) return [];
      for (let i = 0; i < chunk.length; i++) pending.push(chunk[i]);
      received += chunk.length;
      const fresh = [];
      drain(fresh);
      return fresh;
    },
    get header() { return header; },
    get events() { return events.slice(); },
    get ended() { return ended; },
    get error() { return error; },
    get receivedBytes() { return received; },
    get pendingBytes() { return pending.length; },
    get confirmedTicks() { return tickPos; },
  };
}
