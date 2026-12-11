import { EventEmitter } from 'node:events';
import { createParser } from './format.js';
import { verifyBidirectional } from './verify.js';
import { buildPlayable } from './playable.js';
import { RecordingAudit } from './audit.js';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = (pitch) => NAMES[pitch % 12] + (Math.floor(pitch / 12) - 1);

// 一条接收会话：喂字节、报进度、卡住导出闸门。
// 状态机：receiving（待收）→ complete（收全）/ error。
// 最后一个音符补齐但没收到闭合标记时仍是 receiving：拍位可回看，导出拒绝。
export class ReceiveSession extends EventEmitter {
  constructor({ pieceId, title, monitorSilent = false, recordings = null }) {
    super();
    this.pieceId = pieceId;
    this.title = title;
    this.monitorSilent = monitorSilent;
    this.parser = createParser();
    this.chunks = [];
    this.receivedLen = 0;
    this.closed = false;
    this._playable = null;
    this._receivedCache = null;
    // 双机位录音索引 → 增量缺段核查。只登记、不跨段：新确认的事件逐条并入。
    this.audit = recordings ? new RecordingAudit(recordings) : null;
  }

  feed(chunk) {
    if (this.closed) throw new Error('session closed');
    if (!chunk || chunk.length === 0) return [];
    this.chunks.push(Buffer.from(chunk));
    this.receivedLen += chunk.length;
    this._receivedCache = null;
    const fresh = this.parser.push(chunk);
    if (this.audit && fresh.length) this.audit.addEvents(fresh);
    this.emit('progress', this.snapshot());
    return fresh;
  }

  // 缺段核查快照；未配录音索引时返回 null，前端据此隐藏核查块。
  get auditSnapshot() {
    return this.audit ? this.audit.snapshot(this.auditParserState()) : null;
  }

  // 完整核查报告（含逐段台账）。同一解析状态内缓存，流式高频快照不重复构建。
  auditReport() {
    if (!this.audit) return null;
    const p = this.parser;
    const sig = `${p.events.length}:${p.ended}:${p.error}:${p.pendingBytes}`;
    if (this._auditReportSig !== sig) {
      this._auditReport = this.audit.snapshot(this.auditParserState());
      this._auditReportSig = sig;
    }
    return this._auditReport;
  }

  auditParserState() {
    const p = this.parser;
    return {
      ended: p.ended,
      error: p.error,
      pendingBytes: p.pendingBytes,
      confirmedTicks: p.confirmedTicks,
      header: p.header,
    };
  }

  get received() {
    if (!this._receivedCache) this._receivedCache = Buffer.concat(this.chunks, this.receivedLen);
    return this._receivedCache;
  }

  get status() {
    if (this.parser.error) return 'error';
    return this.parser.ended ? 'complete' : 'receiving';
  }

  canExport() {
    return this.status === 'complete';
  }

  export() {
    if (!this.canExport()) {
      const err = new Error('closing marker not confirmed: beats stay reviewable, export blocked');
      err.code = 'EXPORT_NOT_READY';
      err.snapshot = this.snapshot();
      throw err;
    }
    const verification = verifyBidirectional(this.parser.events, this.received);
    return { piece: { header: this.parser.header, events: this.parser.events }, verification };
  }

  buildPlayable() {
    if (!this.canExport()) {
      const err = new Error('piece not closed: nothing playable yet');
      err.code = 'NOT_PLAYABLE';
      throw err;
    }
    if (!this._playable) {
      this._playable = buildPlayable({ header: this.parser.header, events: this.parser.events });
    }
    return this._playable;
  }

  snapshot() {
    const p = this.parser;
    const header = p.header;
    const events = p.events;
    const last = events.length ? events[events.length - 1] : null;
    const snap = {
      pieceId: this.pieceId,
      title: this.title,
      status: this.status,
      pending: this.status === 'receiving',
      monitorSilent: this.monitorSilent,
      deliverable: this.canExport(),
      lastConfirmedMeasure: last ? last.measure : null,
      confirmedTicks: p.confirmedTicks,
      confirmedBeats: header ? p.confirmedTicks / header.ticksPerBeat : 0,
      eventCount: events.length,
      noteCount: events.filter((e) => e.type === 'note').length,
      restCount: events.filter((e) => e.type === 'rest').length,
      receivedBytes: p.receivedBytes,
      pendingBytes: p.pendingBytes,
      error: p.error,
      final: null,
      audit: null,
    };
    const report = this.auditReport();
    if (report) {
      snap.audit = {
        status: report.status,
        canIssueOrders: report.canIssueOrders,
        pendingSegment: report.pendingSegment,
        counts: report.counts,
        orders: report.orders.length,
        provisional: report.provisional.length,
        evidence: report.evidence.length,
        measuresToReRecord: report.measuresToReRecord,
        cameras: report.cameras,
      };
    }
    if (p.ended && header) {
      const end = events[events.length - 1];
      const lastBeat = events.length > 1 ? events[events.length - 2] : null;
      const ticksPerMeasure = header.ticksPerBeat * header.beatsPerMeasure;
      snap.final = {
        totalMeasures: end.measure,
        totalBeats: end.tickStart / header.ticksPerBeat,
        noteSequence: events.filter((e) => e.type === 'note').map((e) => midiName(e.pitch)),
        lastEvent: lastBeat
          ? {
              type: lastBeat.type,
              durationTicks: lastBeat.durationTicks,
              durationBeats: lastBeat.durationTicks / header.ticksPerBeat,
              ...(lastBeat.type === 'note'
                ? { pitch: lastBeat.pitch, name: midiName(lastBeat.pitch) }
                : {}),
            }
          : null,
        endEvent: {
          measure: end.measure,
          beatInMeasure: (end.tickStart % ticksPerMeasure) / header.ticksPerBeat + 1,
          tick: end.tickStart,
        },
      };
    }
    return snap;
  }

  close() {
    this.closed = true;
    this.chunks = [];
    this._receivedCache = null;
    this._playable = null;
    this._auditReport = null;
    this._auditReportSig = null;
    this.audit = null;
    this.removeAllListeners();
  }
}
