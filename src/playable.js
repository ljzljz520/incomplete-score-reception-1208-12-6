// 从收全的曲子构建可播放时间表；未收闭合标记的曲子一律拒绝。

export function buildPlayable({ header, events }) {
  const end = events[events.length - 1];
  if (!end || end.type !== 'end') {
    const err = new Error('piece not closed: nothing playable yet');
    err.code = 'NOT_PLAYABLE';
    throw err;
  }
  const msPerTick = 60000 / (header.bpm * header.ticksPerBeat);
  const notes = [];
  for (const e of events) {
    if (e.type !== 'note') continue;
    notes.push({
      pitch: e.pitch,
      freq: 440 * Math.pow(2, (e.pitch - 69) / 12),
      startMs: e.tickStart * msPerTick,
      durMs: (e.tickEnd - e.tickStart) * msPerTick,
    });
  }
  return {
    pieceId: header.pieceId,
    bpm: header.bpm,
    beatsPerMeasure: header.beatsPerMeasure,
    ticksPerBeat: header.ticksPerBeat,
    totalMs: end.tickStart * msPerTick,
    notes,
  };
}
