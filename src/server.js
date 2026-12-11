import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from './catalog.js';
import { PieceStore } from './store.js';
import { startAsyncDelivery } from './transport.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, '..', 'public');
const PORT = Number(process.env.PORT || 3737);

const catalog = await loadCatalog();
const store = new PieceStore(catalog);
const deliveries = new Map();

function stopDelivery(id) {
  const d = deliveries.get(id);
  if (d) {
    d.stop();
    deliveries.delete(id);
  }
}

// 从会话当前已收偏移继续投递，模拟断线重连后的续传。
function resumeDelivery(id) {
  const session = store.get(id);
  const meta = catalog.get(id);
  if (!session || session.closed || !meta) return;
  stopDelivery(id);
  const remaining = meta.bytes.subarray(session.parser.receivedBytes);
  if (remaining.length === 0) return;
  deliveries.set(id, startAsyncDelivery(session, remaining));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function statusOf(id) {
  const meta = catalog.get(id);
  const s = store.get(id);
  const base = {
    pieceId: id,
    title: meta.title,
    blurb: meta.blurb,
    monitorSilent: meta.monitorSilent,
    expectComplete: meta.expectComplete,
    hasTail: !!meta.tail,
  };
  if (s && !s.closed) return { ...s.snapshot(), ...base };
  return { ...base, status: 'closed', pending: false, deliverable: false };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (parts[0] !== 'api') {
      const file = url.pathname === '/' ? 'index.html' : parts.join('/');
      const full = path.join(publicDir, file);
      if (!full.startsWith(publicDir)) {
        res.writeHead(403);
        return res.end();
      }
      const data = await readFile(full);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      return res.end(data);
    }

    if (parts[1] === 'pieces') {
      const id = parts[2];
      if (req.method === 'GET' && !id) {
        return sendJson(res, 200, { pieces: [...catalog.keys()].map(statusOf) });
      }
      const meta = catalog.get(id);
      if (!meta) return sendJson(res, 404, { error: 'no such piece' });
      const action = parts[3];

      if (req.method === 'GET' && !action) {
        return sendJson(res, 200, statusOf(id));
      }
      if (req.method === 'POST' && action === 'open') {
        const s = store.open(id);
        resumeDelivery(id);
        return sendJson(res, 200, statusOf(id));
      }
      if (req.method === 'POST' && action === 'reconnect') {
        const s = store.get(id);
        if (!s || s.closed) return sendJson(res, 409, { error: 'window not open' });
        resumeDelivery(id);
        return sendJson(res, 200, statusOf(id));
      }
      if (req.method === 'POST' && action === 'retransmit') {
        const s = store.get(id);
        if (!s || s.closed) return sendJson(res, 409, { error: 'window not open' });
        if (!meta.tail) return sendJson(res, 409, { error: 'no pending tail for this piece' });
        if (s.status === 'complete') return sendJson(res, 409, { error: 'already complete' });
        s.feed(meta.tail);
        return sendJson(res, 200, statusOf(id));
      }
      if (req.method === 'POST' && action === 'close') {
        stopDelivery(id);
        store.close(id);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'GET' && action === 'export') {
        const s = store.get(id);
        if (!s || s.closed) return sendJson(res, 409, { error: 'window not open' });
        try {
          return sendJson(res, 200, s.export());
        } catch (e) {
          return sendJson(res, 409, { error: e.message, code: e.code, snapshot: e.snapshot ?? null });
        }
      }
      if (req.method === 'GET' && action === 'playable') {
        const s = store.get(id);
        if (!s || s.closed) return sendJson(res, 409, { error: 'window not open' });
        try {
          return sendJson(res, 200, s.buildPlayable());
        } catch (e) {
          return sendJson(res, 409, { error: e.message, code: e.code });
        }
      }
      if (req.method === 'GET' && action === 'audit') {
        if (!meta.recordings) return sendJson(res, 404, { error: 'no recording index for this piece' });
        const s = store.get(id);
        if (!s || s.closed) return sendJson(res, 409, { error: 'window not open' });
        const report = s.auditReport();
        if (!report) return sendJson(res, 404, { error: 'no recording index for this piece' });
        return sendJson(res, 200, report);
      }
      if (req.method === 'GET' && action === 'stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`data: ${JSON.stringify(statusOf(id))}\n\n`);
        const s = store.get(id);
        if (!s || s.closed) return res.end();
        const onProgress = (snap) => res.write(`data: ${JSON.stringify({ ...snap, hasTail: !!meta.tail, blurb: meta.blurb, expectComplete: meta.expectComplete })}\n\n`);
        s.on('progress', onProgress);
        const keepalive = setInterval(() => res.write(': ka\n\n'), 15000);
        req.on('close', () => {
          s.off('progress', onProgress);
          clearInterval(keepalive);
        });
        return;
      }
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    sendJson(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`短曲接收窗 demo: http://localhost:${PORT}`);
});
