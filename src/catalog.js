import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAMPLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples');

// 四支单机样曲：
// 1) 末拍带休止符的完整曲；2) 故意停在最后一条记录半截腰的残缺曲；
// 3) 休止很长但确实结束（监听暂时无声，可交付）；
// 4) 半个尾标后中断（监听暂时无声，未收闭合标记不可交付）。
// 5) 缺段核查样曲：32 个真实休止 + 8 段单机缺声 + 2 段双机缺录，配双机位录音索引。
export const CATALOG_DEFS = [
  {
    id: 'final-rest-complete',
    file: 'final-rest-complete.sbp',
    title: '末拍休止 · 完整曲',
    monitorSilent: false,
    expectComplete: true,
    blurb: '末拍是休止符的完整短曲，终曲记号齐全。',
  },
  {
    id: 'cut-mid-record',
    file: 'cut-mid-record.sbp',
    tailFile: 'cut-mid-record.tail.bin',
    title: '半截记录 · 残缺曲',
    monitorSilent: false,
    expectComplete: false,
    blurb: '故意停在最后一条记录的半截腰上，补传缺失字节后才能收尾。',
  },
  {
    id: 'long-rest-complete',
    file: 'long-rest-complete.sbp',
    title: '长休止 · 完整收尾',
    monitorSilent: true,
    expectComplete: true,
    blurb: '休止很长但确实结束；监听暂时无声，训练回放可交付。',
  },
  {
    id: 'half-end-marker',
    file: 'half-end-marker.sbp',
    tailFile: 'half-end-marker.tail.bin',
    title: '半个尾标 · 中断曲',
    monitorSilent: true,
    expectComplete: false,
    blurb: '在半个尾标后中断；监听暂时无声，未收闭合标记不可交付。',
  },
  {
    id: 'acceptance-audit',
    file: 'acceptance-audit.sbp',
    title: '缺段核查 · 双机位录音',
    monitorSilent: false,
    expectComplete: true,
    recordingsFile: 'rec-cameras.json',
    blurb: '32 个真实休止与 8 段单机缺声、2 段双机缺录的有效演奏段；配 A/B 机位录音索引。',
  },
];

export async function loadCatalog(dir = SAMPLE_DIR) {
  const map = new Map();
  for (const def of CATALOG_DEFS) {
    const bytes = await readFile(path.join(dir, def.file));
    const tail = def.tailFile ? await readFile(path.join(dir, def.tailFile)) : null;
    const recordings = def.recordingsFile
      ? JSON.parse(await readFile(path.join(dir, def.recordingsFile), 'utf8'))
      : null;
    map.set(def.id, { ...def, bytes, tail, recordings });
  }
  return map;
}
