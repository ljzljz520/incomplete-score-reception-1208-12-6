// 录制缺段核查：把谱面已封口的事件段与双机位录音索引逐段对听。
//
// 硬规则：
// 1) 谱面休止段本身就是应停顿，永远不算缺录；
// 2) 只有 A、B 两台机位在同一「有效演奏段」（音符段）都无有效声音，
//    才形成补录候选；只有单机缺声的段只登记另一机位的音轨作为佐证；
// 3) 补录候选必须等谱流把该段正式封口（对应记录完整确认）后才计入，
//    且整条谱流未封口（仍有半截字节或终曲记号未到）时一律待核，不派单。
//
// 录音索引以 tick 区间表示「该机位在这一段录到了有效声音」。
// 区间先归一化（排序 + 合并），之后按谱面顺序做二分查覆盖，
// 60 分钟量级的索引也只线性扫一遍区间、每个音符段 O(log 区间数)。

const CAMERA_KEYS = ['a', 'b'];
const DEFAULT_LABELS = { a: 'A机位', b: 'B机位' };

function toRanges(camera) {
  if (Array.isArray(camera)) return camera;
  if (camera && Array.isArray(camera.ranges)) return camera.ranges;
  return null;
}

function cameraLabel(camera, key) {
  if (camera && !Array.isArray(camera) && typeof camera.label === 'string' && camera.label) {
    return camera.label;
  }
  return DEFAULT_LABELS[key];
}

// 排序并合并重叠/相邻区间，得到互不重叠的升序有效声音索引。
export function normalizeRanges(ranges) {
  const sorted = [];
  for (const r of ranges) {
    if (!r) continue;
    const start = Number(r.start);
    const end = Number(r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    sorted.push({ start, end });
  }
  sorted.sort((x, y) => x.start - y.start || x.end - y.end);
  const merged = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else {
      merged.push({ start: r.start, end: r.end });
    }
  }
  return merged;
}

// 在互不重叠的升序区间里，找完整覆盖 [start, end) 的那一段。
// 找不到返回 null；找到返回该有效声音区间本身（供佐证对听使用）。
export function coveringRange(intervals, start, end) {
  let lo = 0;
  let hi = intervals.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (intervals[mid].start <= start) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return null;
  const iv = intervals[idx];
  if (iv.end >= end) return { start: iv.start, end: iv.end };
  return null;
}

// 把可选的 cameras 参数解析成审计所需的双机位配置。
// 两端都提供了索引（哪怕是空数组）才算「已接入」。
export function resolveCameras(cameras) {
  if (!cameras) return null;
  const a = toRanges(cameras.a);
  const b = toRanges(cameras.b);
  if (!a || !b) return null;
  return {
    a: {
      key: 'a',
      label: cameraLabel(cameras.a, 'a'),
      intervals: normalizeRanges(a),
    },
    b: {
      key: 'b',
      label: cameraLabel(cameras.b, 'b'),
      intervals: normalizeRanges(b),
    },
  };
}

// 增量审计器：谱流每确认一条事件就补进来，只在封口时对外发补录单。
export class RecordingAudit {
  constructor(cameras) {
    this.cameras = resolveCameras(cameras);
    if (!this.cameras) throw new Error('recording index requires both camera a and b');
    this.entries = [];
    this.notes = 0;
    this.rests = 0;
    this.covered = 0;
    this.singleSource = [];
    this.bothMissing = [];
    this._measureSet = new Set();
  }

  addEvents(events) {
    for (const e of events) {
      if (!e) continue;
      if (e.type === 'rest') {
        this.rests += 1;
        this.entries.push({
          index: e.index,
          type: 'rest',
          measure: e.measure,
          tickStart: e.tickStart,
          tickEnd: e.tickEnd,
          durationTicks: e.durationTicks,
          verdict: 'intentional-rest',
          missingOn: [],
          availableOn: [],
          reRecord: false,
          evidence: null,
          sealed: true,
        });
        continue;
      }
      if (e.type !== 'note') continue; // END 不是可演奏/休止段
      this.notes += 1;

      const ca = coveringRange(this.cameras.a.intervals, e.tickStart, e.tickEnd);
      const cb = coveringRange(this.cameras.b.intervals, e.tickStart, e.tickEnd);
      const availableOn = [];
      if (ca) availableOn.push('a');
      if (cb) availableOn.push('b');
      const missingOn = CAMERA_KEYS.filter((k) => !availableOn.includes(k));

      let verdict;
      let evidence = null;
      if (missingOn.length === 0) {
        verdict = 'covered';
        this.covered += 1;
      } else if (missingOn.length === 1) {
        verdict = 'single-source';
        const source = availableOn[0];
        const range = source === 'a' ? ca : cb;
        evidence = {
          camera: source,
          label: this.cameras[source].label,
          tickStart: e.tickStart,
          tickEnd: e.tickEnd,
          range,
        };
      } else {
        verdict = 'both-missing';
      }

      const entry = {
        index: e.index,
        type: 'note',
        measure: e.measure,
        tickStart: e.tickStart,
        tickEnd: e.tickEnd,
        durationTicks: e.durationTicks,
        verdict,
        missingOn,
        availableOn,
        reRecord: verdict === 'both-missing',
        evidence,
        sealed: true,
      };
      this.entries.push(entry);
      if (verdict === 'both-missing') {
        this.bothMissing.push(entry);
        this._measureSet.add(e.measure);
      } else if (verdict === 'single-source') {
        this.singleSource.push(entry);
      }
    }
  }

  // parserState: { ended, error, pendingBytes, confirmedTicks, header }
  snapshot(parserState = {}) {
    const { ended = false, error = null, pendingBytes = 0, confirmedTicks = 0, header = null } = parserState;
    const status = error ? 'error' : ended ? 'sealed' : 'pending';
    const sealed = status === 'sealed';

    let pendingSegment = null;
    if (!error && !ended && header) {
      const ticksPerMeasure = header.ticksPerBeat * header.beatsPerMeasure;
      pendingSegment = {
        status: 'pending',
        tickStart: confirmedTicks,
        measure: Math.floor(confirmedTicks / ticksPerMeasure) + 1,
        pendingBytes,
        reason: pendingBytes > 0
          ? '下一段谱面记录只到半截，尚未封口'
          : '终曲记号未到，谱流尚未封口',
      };
    }

    return {
      status,
      canIssueOrders: sealed,
      pendingSegment,
      counts: {
        notes: this.notes,
        rests: this.rests,
        covered: this.covered,
        singleSource: this.singleSource.length,
        bothMissing: this.bothMissing.length,
        intentionalRests: this.rests,
      },
      entries: this.entries,
      // 真正可派的补录单：仅在整条谱流封口后放出。
      orders: sealed ? this.bothMissing : [],
      // 未封口时只作预览，明确不是补录单，避免半段误派。
      provisional: sealed ? [] : this.bothMissing,
      evidence: this.singleSource,
      measuresToReRecord: [...this._measureSet].sort((x, y) => x - y),
      cameras: {
        a: { label: this.cameras.a.label, ranges: this.cameras.a.intervals.length },
        b: { label: this.cameras.b.label, ranges: this.cameras.b.intervals.length },
      },
    };
  }
}

// 一次性审计整首（测试 / 导出核对用）：events 必须是完整封口的谱面事件。
export function auditPiece({ events, cameras, header = null, ended = true }) {
  const auditor = new RecordingAudit(cameras);
  auditor.addEvents(events);
  return auditor.snapshot({
    ended,
    pendingBytes: 0,
    confirmedTicks: header && events.length ? events[events.length - 1].tickEnd : 0,
    header,
  });
}
