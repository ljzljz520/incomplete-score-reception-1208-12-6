import { ReceiveSession } from './session.js';

// 会话仓库：开窗 open / 关窗 close。close 必须释放全部缓冲，
// 稳定性测试靠它验证 600 次开关后的内存残增。
export class PieceStore {
  constructor(catalog) {
    this.catalog = catalog; // Map id -> { bytes, title, monitorSilent, tail, ... }
    this.sessions = new Map();
  }

  open(id) {
    const meta = this.catalog.get(id);
    if (!meta) {
      const err = new Error(`unknown piece: ${id}`);
      err.code = 'NO_SUCH_PIECE';
      throw err;
    }
    const existing = this.sessions.get(id);
    if (existing && !existing.closed) return existing;
    const session = new ReceiveSession({
      pieceId: id,
      title: meta.title,
      monitorSilent: meta.monitorSilent,
      recordings: meta.recordings ?? null,
    });
    this.sessions.set(id, session);
    return session;
  }

  get(id) {
    return this.sessions.get(id);
  }

  close(id) {
    const session = this.sessions.get(id);
    if (session) {
      session.close();
      this.sessions.delete(id);
    }
  }

  get size() {
    return this.sessions.size;
  }
}
