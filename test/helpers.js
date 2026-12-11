import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createParser, HEADER_LEN, RECORD_LEN } from '../src/format.js';
import { ReceiveSession } from '../src/session.js';

export const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');
export const load = (name) => readFileSync(path.join(SAMPLES, name));

export function groundTruth(bytes) {
  const p = createParser();
  p.push(bytes);
  assert.equal(p.error, null);
  assert.equal(p.ended, true, 'expected a closed piece');
  return { header: p.header, events: p.events };
}

export function makeSession(title = 't') {
  return new ReceiveSession({ pieceId: 0, title });
}

// 剪到第 k 字节时，允许被确认的记录数：头不满 12 字节一个都不算，
// 之后每凑齐 4 字节才算一条，半截记录永远不算。
export function confirmedCountAt(k, totalRecords) {
  if (k <= HEADER_LEN) return 0;
  return Math.min(totalRecords, Math.floor((k - HEADER_LEN) / RECORD_LEN));
}

export function pendingBytesAt(k) {
  if (k < HEADER_LEN) return k;
  return (k - HEADER_LEN) % RECORD_LEN;
}

export function loadJson(name) {
  return JSON.parse(readFileSync(path.join(SAMPLES, name), 'utf8'));
}
