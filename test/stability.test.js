import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { encodePiece } from '../src/format.js';
import { PieceStore } from '../src/store.js';
import { deliverSync, mulberry32, randomCuts } from '../src/transport.js';

// 稳定性：来回开关 600 首短曲。
// 指标一：从曲子收尾（END 确认）到点开能播（可播放对象+导出就绪）的 P95 < 70ms。
// 指标二：全部关窗并 GC 后，堆内存残增 < 14 MiB。

const CYCLES = 600;
const P95_BUDGET_MS = 70;
const MEM_BUDGET_BYTES = 14 * 1024 * 1024;

function makeCatalog(n) {
  const rng = mulberry32(20261210);
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const events = [];
    const count = 8 + Math.floor(rng() * 17);
    for (let j = 0; j < count; j++) {
      if (rng() < 0.25) {
        events.push({ type: 'rest', durationTicks: 120 + Math.floor(rng() * 480) });
      } else {
        events.push({ type: 'note', pitch: 48 + Math.floor(rng() * 36), durationTicks: 120 + Math.floor(rng() * 480) });
      }
    }
    if (i % 3 === 0) events.push({ type: 'rest', durationTicks: 240 }); // 部分末拍带休止
    events.push({ type: 'end' });
    const bytes = encodePiece({
      header: { pieceId: 1000 + i, beatsPerMeasure: 4, ticksPerBeat: 240, bpm: 80 + Math.floor(rng() * 60) },
      events,
    });
    map.set(`bench-${i}`, { id: `bench-${i}`, title: `bench ${i}`, monitorSilent: false, bytes, tail: null });
  }
  return map;
}

test(`稳定性：${CYCLES} 次开关，P95 < ${P95_BUDGET_MS}ms，内存残增 < 14 MiB`, () => {
  const catalog = makeCatalog(CYCLES);
  const store = new PieceStore(catalog);
  const rng = mulberry32(42);
  const latencies = [];

  const cycle = (i, measure) => {
    const id = `bench-${i}`;
    const s = store.open(id);
    deliverSync(s, catalog.get(id).bytes, randomCuts(catalog.get(id).bytes.length, rng, 6));
    assert.equal(s.status, 'complete');

    const t0 = performance.now(); // 曲子收尾（END 已确认）
    const playable = s.buildPlayable(); // 点开能播
    const exp = s.export();
    JSON.stringify(playable);
    JSON.stringify(exp);
    const t1 = performance.now();
    if (measure) latencies.push(t1 - t0);

    store.close(id);
  };

  for (let i = 0; i < 50; i++) cycle(i, false); // 预热
  if (global.gc) {
    global.gc();
    global.gc();
  }
  const baseHeap = process.memoryUsage().heapUsed;

  for (let i = 0; i < CYCLES; i++) cycle(i, true);

  assert.equal(store.size, 0, '所有窗口都必须关净');
  if (global.gc) {
    global.gc();
    global.gc();
  }
  const residual = process.memoryUsage().heapUsed - baseHeap;

  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95) - 1];
  const max = latencies[latencies.length - 1];
  console.log(
    `  [bench] cpus=${os.cpus().length} cycles=${CYCLES} ` +
    `p95=${p95.toFixed(3)}ms max=${max.toFixed(3)}ms ` +
    `heapResidual=${(residual / 1048576).toFixed(2)} MiB`,
  );

  assert.ok(p95 < P95_BUDGET_MS, `P95 ${p95.toFixed(3)}ms 超出 ${P95_BUDGET_MS}ms 预算`);
  if (global.gc) {
    assert.ok(residual < MEM_BUDGET_BYTES, `内存残增 ${(residual / 1048576).toFixed(2)} MiB 超出 14 MiB 预算`);
  }
});
