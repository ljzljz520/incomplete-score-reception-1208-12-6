// 传输层：把字节流按「剪开点」分段投递给会话。
// 剪开可以落在任意字节（音长、休止、终曲记号中间都行），
// 续传从会话已收偏移接着发，半截记录由解析器缓冲拼接。

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomCuts(length, rng, maxCuts = 6) {
  if (length < 3) return [];
  const n = 1 + Math.floor(rng() * maxCuts);
  const cuts = new Set();
  while (cuts.size < n) cuts.add(1 + Math.floor(rng() * (length - 1)));
  return [...cuts].sort((a, b) => a - b);
}

export function deliverSync(session, bytes, cutPoints = []) {
  const cuts = [...new Set(cutPoints)]
    .filter((c) => c > 0 && c < bytes.length)
    .sort((a, b) => a - b);
  let pos = 0;
  for (const cut of [...cuts, bytes.length]) {
    session.feed(bytes.subarray(pos, cut));
    pos = cut;
  }
}

export function startAsyncDelivery(session, bytes, { minDelay = 15, maxDelay = 60, rng = Math.random } = {}) {
  const points = [...randomCuts(bytes.length, rng, 8), bytes.length];
  let pos = 0;
  let i = 0;
  let stopped = false;
  let timer = null;
  const step = () => {
    if (stopped || session.closed || i >= points.length) return;
    const next = points[i++];
    session.feed(bytes.subarray(pos, next));
    pos = next;
    if (pos < bytes.length) {
      timer = setTimeout(step, minDelay + rng() * (maxDelay - minDelay));
    }
  };
  timer = setTimeout(step, minDelay);
  return {
    get done() { return pos >= bytes.length; },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
