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

  // 录制缺段核查块：仅对配了双机位录音索引的曲目显示。
  const auditBox = el('div', 'audit');
  auditBox.hidden = true;
  auditBox.append(el('h3', null, '录制缺段核查'));
  const auditStatus = el('p', 'audit-status');
  const auditMeters = el('div', 'audit-meters');
  const mkAuditMeter = (label) => {
    const box = el('div', 'audit-meter');
    box.append(el('label', null, label));
    const v = el('strong', null, '—');
    box.append(v);
    auditMeters.append(box);
    return v;
  };
  const aRests = mkAuditMeter('真实休止（不报缺）');
  const aCovered = mkAuditMeter('双机有效');
  const aSingle = mkAuditMeter('单机缺声（可佐证）');
  const aDual = mkAuditMeter('双机缺录（补录单）');
  auditBox.append(auditMeters);
  auditStatus.textContent = '';
  auditBox.append(auditStatus);
  const ordersBox = el('div', 'audit-orders');
  auditBox.append(ordersBox);
  const auditView = el('pre', 'export-view');
  auditView.hidden = true;
  auditBox.append(auditView);
  root.append(auditBox);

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
    ['audit', '查看缺段表'],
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
      auditBox, auditStatus, aRests, aCovered, aSingle, aDual, ordersBox, auditView,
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
  els.btns.audit.disabled = !open || !snap.audit;

  renderAudit(card, snap.audit);
}

function renderAudit(card, audit) {
  const { els } = card;
  els.auditBox.hidden = !audit;
  if (!audit) return;

  const c = audit.counts;
  els.aRests.textContent = String(c.intentionalRests);
  els.aCovered.textContent = String(c.covered);
  els.aSingle.textContent = String(c.singleSource);
  els.aDual.textContent = String(c.bothMissing);
  els.aDual.className = c.bothMissing > 0 ? 'bad' : 'ok';

  if (audit.status === 'sealed') {
    els.auditStatus.className = 'audit-status sealed';
    els.auditStatus.textContent =
      `谱流已封口：派 ${audit.orders} 张补录单，涉及第 ${audit.measuresToReRecord.join('、') || '—'} 小节；` +
      `${audit.evidence} 段单机缺声可拉另一机位音轨佐证。`;
    els.ordersBox.replaceChildren(...auditOrderRows(audit));
  } else if (audit.status === 'error') {
    els.auditStatus.className = 'audit-status error';
    els.auditStatus.textContent = '谱流解析错误，缺段核查停用。';
    els.ordersBox.replaceChildren();
  } else {
    const ps = audit.pendingSegment;
    els.auditStatus.className = 'audit-status pending';
    els.auditStatus.textContent =
      `待核：谱流尚未封口（第 ${ps?.measure ?? '?'} 小节起，` +
      `${ps?.pendingBytes ?? 0} B 半截缓冲），暂不派单；` +
      `已有 ${audit.provisional} 段候补。`;
    els.ordersBox.replaceChildren();
  }
}

function auditOrderRows(audit) {
  if (audit.orders === 0) return [el('p', 'audit-empty', '无补录单：所有有效演奏段至少一机位录到声音。')];
  const rows = [];
  for (const m of audit.measuresToReRecord) {
    rows.push(el('span', 'measure-chip', `第 ${m} 小节`));
  }
  return rows;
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
  } else if (act === 'audit') {
    const { ok, data } = await api(`/api/pieces/${id}/audit`);
    const view = card.els.auditView;
    view.hidden = false;
    if (!ok) {
      view.textContent = `缺段表不可用：${data.error ?? '未知原因'}`;
      return;
    }
    view.textContent = formatAudit(data);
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

function formatAudit(report) {
  const lines = [];
  const head = report.status === 'sealed'
    ? `谱流已封口 · 补录单 ${report.orders.length} 张 · 单机佐证 ${report.evidence.length} 段`
    : `待核（谱流未封口）· 候补 ${report.provisional.length} 段 · 暂不派单`;
  lines.push(head);
  if (report.measuresToReRecord.length) {
    lines.push(`需补录小节：第 ${report.measuresToReRecord.join('、')} 小节`);
  }
  lines.push('');
  lines.push('小节  时标(ticks)       判定         缺声机位  佐证音轨');
  for (const e of report.entries) {
    if (e.type === 'rest') continue; // 真实休止不刷屏
    const span = `[${e.tickStart}, ${e.tickEnd})`.padEnd(17);
    const verdict = ({
      covered: '双机有效',
      'single-source': '单机缺声',
      'both-missing': '双机缺录',
    })[e.verdict] ?? e.verdict;
    const miss = (e.missingOn.join(',') || '—').padEnd(9);
    const ev = e.evidence
      ? `${e.evidence.label} [${e.evidence.range.start}, ${e.evidence.range.end})`
      : '—';
    lines.push(`${String(e.measure).padEnd(5)} ${span} ${verdict.padEnd(11)} ${miss} ${ev}`);
  }
  lines.push('');
  lines.push(`真实休止 ${report.counts.intentionalRests} 段：按谱面依停，一律不计缺录。`);
  return lines.join('\n');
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
