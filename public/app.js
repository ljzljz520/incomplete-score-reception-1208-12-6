const board = document.getElementById('board');
const cards = new Map();

const STATUS_TEXT = {
  closed: '未打开',
  receiving: '待收中',
  complete: '已收全',
  error: '错误',
};

async function api(path, method = 'GET') {
  const r = await fetch(path, { method });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function buildCard(meta) {
  const root = el('section', 'card');
  const head = el('div', 'card-head');
  head.append(el('h2', null, meta.title));
  const pill = el('span', 'pill', '未打开');
  head.append(pill);
  root.append(head);
  root.append(el('p', 'blurb', meta.blurb || ''));

  const meters = el('div', 'meters');
  const mk = (label) => {
    const box = el('div', 'meter');
    box.append(el('label', null, label));
    const v = el('strong', null, '—');
    box.append(v);
    meters.append(box);
    return v;
  };
  const measure = mk('最后已确认小节号');
  const pending = mk('眼下状态');
  const beats = mk('已确认拍');
  const pendingBytes = mk('半截字节缓冲');
  root.append(meters);

  const tags = el('div', 'tags');
  const monitor = el('span', 'tag');
  const deliverable = el('span', 'tag');
  tags.append(monitor, deliverable);
  root.append(tags);

  const notice = el('p', 'notice', '最后一个音符已补齐，但闭合标记未到：拍位可回看，完整导出已锁定。');
  notice.hidden = true;
  root.append(notice);

  const finalBox = el('div', 'final');
  finalBox.hidden = true;
  finalBox.append(el('h3', null, '完整终曲状态'));
  const dl = el('dl');
  const mkRow = (label) => {
    const row = el('div');
    row.append(el('dt', null, label));
    const dd = el('dd');
    row.append(dd);
    dl.append(row);
    return dd;
  };
  const totalMeasures = mkRow('总小节数');
  const noteSeq = mkRow('音序');
  const finalBeat = mkRow('末拍时值');
  const endEvent = mkRow('终曲事件');
  finalBox.append(dl);
  root.append(finalBox);

  const exportView = el('pre', 'export-view');
  exportView.hidden = true;
  root.append(exportView);

  const actions = el('div', 'actions');
  const btns = {};
  for (const [act, label] of [
    ['open', '打开接收窗'],
    ['reconnect', '重连'],
    ['retransmit', '补传缺失字节'],
    ['play', '播放'],
    ['export', '导出'],
    ['close', '关闭'],
  ]) {
    const b = el('button', null, label);
    b.dataset.act = act;
    b.addEventListener('click', () => onAction(meta.pieceId ?? meta.id, act));
    actions.append(b);
    btns[act] = b;
  }
  root.append(actions);

  return {
    root, es: null,
    els: {
      pill, measure, pending, beats, pendingBytes, monitor, deliverable,
      notice, finalBox, totalMeasures, noteSeq, finalBeat, endEvent, exportView, btns,
    },
  };
}

function render(id, snap) {
  const card = cards.get(id);
  if (!card) return;
  const { els } = card;
  const open = snap.status !== 'closed';

  els.pill.textContent = STATUS_TEXT[snap.status] ?? snap.status;
  els.pill.className = `pill ${snap.status}`;

  els.measure.textContent = snap.lastConfirmedMeasure != null ? `第 ${snap.lastConfirmedMeasure} 小节` : '—';
  els.pending.textContent = snap.pending ? '待收' : open ? '已收全' : '未打开';
  els.pending.className = snap.pending ? 'pending-yes' : 'pending-no';
  els.beats.textContent = open ? `${(Math.round((snap.confirmedBeats ?? 0) * 100) / 100)} 拍` : '—';
  els.pendingBytes.textContent = open ? `${snap.pendingBytes ?? 0} B` : '—';

  els.monitor.textContent = snap.monitorSilent ? '监听：暂时无声' : '监听：可出声';
  els.monitor.className = `tag ${snap.monitorSilent ? 'warn' : 'ok'}`;
  els.deliverable.textContent = snap.deliverable ? '训练回放：可交付' : '训练回放：不可交付';
  els.deliverable.className = `tag ${snap.deliverable ? 'ok' : 'warn'}`;

  const awaitingClose = open && snap.pending && snap.eventCount > 0 && snap.pendingBytes > 0;
  els.notice.hidden = !awaitingClose;

  if (snap.final) {
    els.finalBox.hidden = false;
    els.totalMeasures.textContent = `${snap.final.totalMeasures} 小节（共 ${snap.final.totalBeats} 拍）`;
    els.noteSeq.textContent = snap.final.noteSequence.join(' → ') || '（全曲休止）';
    const le = snap.final.lastEvent;
    els.finalBeat.textContent = le
      ? `${le.durationTicks} ticks（${le.durationBeats} 拍）· ${le.type === 'rest' ? '休止符' : `音符 ${le.name}`}`
      : '—';
    const ev = snap.final.endEvent;
    els.endEvent.textContent = `END @ 第 ${ev.measure} 小节第 ${ev.beatInMeasure} 拍（tick ${ev.tick}）`;
  } else {
    els.finalBox.hidden = true;
  }

  els.btns.open.disabled = open;
  els.btns.reconnect.disabled = !open || snap.status !== 'receiving';
  els.btns.retransmit.disabled = !open || snap.status !== 'receiving' || !snap.hasTail;
  els.btns.play.disabled = !open || snap.status !== 'complete';
  els.btns.export.disabled = !open || snap.status !== 'complete';
  els.btns.close.disabled = !open;
}

function closeStream(id) {
  const card = cards.get(id);
  if (card?.es) {
    card.es.close();
    card.es = null;
  }
}

function openStream(id) {
  closeStream(id);
  const card = cards.get(id);
  const es = new EventSource(`/api/pieces/${id}/stream`);
  es.onmessage = (e) => render(id, JSON.parse(e.data));
  card.es = es;
}

let audio;
async function play(id) {
  const { ok, data } = await api(`/api/pieces/${id}/playable`);
  if (!ok) return;
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  const t0 = audio.currentTime + 0.05;
  for (const n of data.notes) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const start = t0 + n.startMs / 1000;
    const stop = t0 + (n.startMs + n.durMs) / 1000;
    osc.frequency.value = n.freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, stop);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(stop + 0.05);
  }
}

async function onAction(id, act) {
  const card = cards.get(id);
  if (act === 'open') {
    await api(`/api/pieces/${id}/open`, 'POST');
    openStream(id);
  } else if (act === 'reconnect') {
    await api(`/api/pieces/${id}/reconnect`, 'POST');
  } else if (act === 'retransmit') {
    await api(`/api/pieces/${id}/retransmit`, 'POST');
  } else if (act === 'play') {
    await play(id);
  } else if (act === 'export') {
    const { ok, data } = await api(`/api/pieces/${id}/export`);
    const view = card.els.exportView;
    view.hidden = false;
    view.textContent = ok
      ? `双向核对通过：${data.verification.checkedEvents} 事件 / ${data.verification.checkedBytes} 字节\n\n` +
        JSON.stringify(data.piece, null, 2)
      : `导出被拒：${data.error ?? '未知原因'}`;
  } else if (act === 'close') {
    await api(`/api/pieces/${id}/close`, 'POST');
    closeStream(id);
    card.els.exportView.hidden = true;
    const { data } = await api(`/api/pieces/${id}`);
    render(id, data);
  }
}

async function boot() {
  const { data } = await api('/api/pieces');
  for (const meta of data.pieces) {
    const id = meta.pieceId;
    const card = buildCard(meta);
    cards.set(id, card);
    board.append(card.root);
    render(id, meta);
  }
}

boot();
