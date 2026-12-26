'use strict';
/* Tick replay practice app. Data: Dukascopy CFD bid ticks (not CME). */
const $ = id => document.getElementById(id);
const DURATION_MS = 3.5 * 3600 * 1000;
let sessions = [], session = null, ticks = [], cursor = 0; // cursor = ticks processed
let sim = null, playing = false, speed = 1, tfMin = 1;
let simNowMs = 0, lastFrame = null, side = 1, revealed = false, sessionSaved = false;
let view = { pMin: 0, pMax: 1, tMin: 0, tMax: DURATION_MS };
let drag = null; // {kind:'order'|'sl'|'tp'}

function decodeTicks(b64) {
  const raw = atob(b64); const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  let i = 0, t = 0, p = 0; const out = [];
  const rv = () => { let shift = 0, val = 0; while (true) { const x = bytes[i++]; val |= (x & 0x7f) << shift; if (!(x & 0x80)) return val; shift += 7; } };
  while (i < bytes.length) { t += rv(); const z = rv(); p += (z % 2 === 0) ? (z >> 1) : -((z + 1) >> 1); out.push([t, p / 1000]); }
  return out;
}
function fmtClock(ms) {
  const total = 450 * 60 + Math.floor(ms / 1000);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor(total % 3600 / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}
function fmtUsd(v) { return (v < 0 ? '-US$' : 'US$') + Math.abs(v).toFixed(0); }

async function loadSessions() {
  const r = await fetch('data/sessions.json'); const j = await r.json();
  sessions = j.sessions;
}
async function newSession(meta) {
  meta = meta || sessions[Math.floor(Math.random() * sessions.length)];
  const r = await fetch(meta.file); const j = await r.json();
  session = j; ticks = decodeTicks(j.ticks);
  resetSim();
  $('symBadge').textContent = `${j.symbol}（${j.symbol === 'NQ' ? 'MNQ' : 'MES'} 練習）· ${ticks.length.toLocaleString()} ticks`;
  $('revealInfo').textContent = ''; revealed = false; sessionSaved = false;
  logLine('新場次開始（盲測）。按播放，08:00 後找機會掛單。');
}
function resetSim() {
  sim = new TickEngine.Sim(session.symbol, {
    riskBudget: +$('riskBudget').value || 200,
    dayProfitTarget: +$('profitTarget').value || 500,
    sessionEndMs: DURATION_MS
  });
  cursor = 0; simNowMs = 0; playing = false; $('btnPlay').textContent = '▶ 播放';
  $('log').innerHTML = ''; $('lockBanner').style.display = 'none';
  if (ticks.length) { $('ordPrice').value = ticks[0][1].toFixed(2); }
  updateQtyInfo(); refresh();
}
function advanceTo(targetMs) {
  targetMs = Math.min(targetMs, DURATION_MS);
  const before = sim.events.length;
  while (cursor < ticks.length && ticks[cursor][0] <= targetMs) {
    sim.onTick(ticks[cursor][0], ticks[cursor][1]); cursor++;
  }
  simNowMs = targetMs;
  if (targetMs >= DURATION_MS && cursor >= ticks.length) {
    sim.onTick(DURATION_MS, ticks[ticks.length - 1][1]);
    playing = false; $('btnPlay').textContent = '▶ 播放';
    finishSession();
  }
  for (let i = before; i < sim.events.length; i++)
    logLine(`[${fmtClock(sim.events[i].tMs)}] ${sim.events[i].text}`);
  if (sim.locked) {
    const b = $('lockBanner'); b.style.display = 'block';
    b.textContent = '🔒 ' + sim.lockReason + '（本場停手，可重跑或開新場）';
  }
  refresh();
}
function frame(ts) {
  if (playing) {
    if (lastFrame != null) advanceTo(simNowMs + (ts - lastFrame) * speed);
    lastFrame = ts;
  } else lastFrame = null;
  requestAnimationFrame(frame);
}
function logLine(text) {
  const d = document.createElement('div'); d.textContent = text;
  $('log').prepend(d);
}

/* ---------- chart ---------- */
function candles() {
  const step = tfMin * 60000, map = new Map();
  for (let i = 0; i < cursor; i++) {
    const [t, p] = ticks[i]; const k = Math.floor(t / step) * step;
    let c = map.get(k);
    if (!c) { c = { t: k, o: p, h: p, l: p, c: p }; map.set(k, c); }
    c.h = Math.max(c.h, p); c.l = Math.min(c.l, p); c.c = p;
  }
  return [...map.values()];
}
function draw() {
  const cv = $('chart'), ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H);
  const cs = candles();
  const axisW = 64, plotW = W - axisW, plotH = H - 22;
  // time window: show up to now, min 60min span, max full session
  const span = Math.max(60 * 60000, Math.min(DURATION_MS, simNowMs + 15 * 60000));
  view.tMax = Math.min(DURATION_MS, Math.max(span, simNowMs + 5 * 60000));
  view.tMin = view.tMax - span;
  let pMin = Infinity, pMax = -Infinity;
  for (const c of cs) if (c.t >= view.tMin - tfMin * 60000) { pMin = Math.min(pMin, c.l); pMax = Math.max(pMax, c.h); }
  const lines = orderLines();
  for (const L of lines) { pMin = Math.min(pMin, L.price); pMax = Math.max(pMax, L.price); }
  if (!isFinite(pMin)) { pMin = (ticks[0] ? ticks[0][1] : 0) - 10; pMax = pMin + 20; }
  const pad = (pMax - pMin) * 0.12 + 1; pMin -= pad; pMax += pad;
  view.pMin = pMin; view.pMax = pMax; view.plotW = plotW; view.plotH = plotH;
  const X = t => (t - view.tMin) / (view.tMax - view.tMin) * plotW;
  const Y = p => plotH - (p - pMin) / (pMax - pMin) * plotH;
  view.X = X; view.Y = Y;
  // grid + price axis
  ctx.font = '11px sans-serif';
  const rawStep = (pMax - pMin) / 8, mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= rawStep) || 10 * mag;
  ctx.strokeStyle = '#21262d'; ctx.fillStyle = '#8b949e';
  for (let p = Math.ceil(pMin / step) * step; p <= pMax; p += step) {
    ctx.beginPath(); ctx.moveTo(0, Y(p)); ctx.lineTo(plotW, Y(p)); ctx.stroke();
    ctx.fillText(p.toFixed(step < 1 ? 2 : 0), plotW + 6, Y(p) + 4);
  }
  // time axis every 30min
  for (let t = 0; t <= DURATION_MS; t += 30 * 60000) {
    if (t < view.tMin || t > view.tMax) continue;
    ctx.fillText(fmtClock(t).slice(0, 5), X(t) - 14, H - 6);
    ctx.strokeStyle = '#1a1f27'; ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), plotH); ctx.stroke();
  }
  // 08:00 marker
  const t8 = 30 * 60000;
  if (t8 >= view.tMin && t8 <= view.tMax) {
    ctx.strokeStyle = '#d29922'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(t8), 0); ctx.lineTo(X(t8), plotH); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#d29922'; ctx.fillText('08:00', X(t8) + 3, 14);
  }
  // candles
  const cw = Math.max(2, (tfMin * 60000) / (view.tMax - view.tMin) * plotW * 0.7);
  for (const c of cs) {
    const x = X(c.t + tfMin * 30000); if (x < -cw || x > plotW + cw) continue;
    const up = c.c >= c.o; ctx.strokeStyle = ctx.fillStyle = up ? '#3fb950' : '#f85149';
    ctx.beginPath(); ctx.moveTo(x, Y(c.h)); ctx.lineTo(x, Y(c.l)); ctx.stroke();
    const y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c));
    ctx.fillRect(x - cw / 2, y1, cw, Math.max(1, y2 - y1));
  }
  // last price
  if (sim && sim.lastPrice != null) {
    ctx.strokeStyle = '#58a6ff'; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(0, Y(sim.lastPrice)); ctx.lineTo(plotW, Y(sim.lastPrice)); ctx.stroke();
    ctx.setLineDash([]); ctx.fillStyle = '#58a6ff';
    ctx.fillText(sim.lastPrice.toFixed(2), plotW + 6, Y(sim.lastPrice) + 4);
  }
  // order / bracket lines
  for (const L of lines) {
    ctx.strokeStyle = L.color; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(0, Y(L.price)); ctx.lineTo(plotW, Y(L.price)); ctx.stroke();
    ctx.lineWidth = 1; ctx.fillStyle = L.color;
    ctx.fillText(`${L.label} ${L.price.toFixed(2)}`, 8, Y(L.price) - 4);
  }
}
function orderLines() {
  const out = [];
  if (!sim) return out;
  if (sim.orders.length) {
    const o = sim.orders[0];
    out.push({ kind: 'order', price: o.price, color: '#58a6ff', label: (o.side > 0 ? '買' : '賣') + (o.type === 'limit' ? '限價' : '觸價') + '×' + o.qty });
    if (o.sl) out.push({ kind: 'sl', price: o.sl, color: '#f85149', label: '停損' });
    if (o.tp) out.push({ kind: 'tp', price: o.tp, color: '#3fb950', label: '停利' });
  }
  if (sim.position) {
    const p = sim.position;
    out.push({ kind: 'entry', price: p.entry, color: '#e6edf3', label: (p.side > 0 ? '多' : '空') + '×' + p.qty + ' 進場' });
    if (p.sl) out.push({ kind: 'sl', price: p.sl, color: '#f85149', label: '停損' });
    if (p.tp) out.push({ kind: 'tp', price: p.tp, color: '#3fb950', label: '停利' });
  }
  return out;
}
function priceAtY(y) {
  const p = view.pMin + (view.plotH - y) / view.plotH * (view.pMax - view.pMin);
  return Math.round(p / 0.25) * 0.25;
}

/* ---------- UI refresh ---------- */
function refresh() {
  draw();
  $('clock').textContent = fmtClock(simNowMs);
  $('lastPrice').textContent = sim && sim.lastPrice != null ? sim.lastPrice.toFixed(2) : '—';
  const pnl = sim ? sim.dayPnlUsd() : 0;
  const el = $('dayPnl'); el.textContent = fmtUsd(pnl);
  el.className = pnl > 0 ? 'pos' : pnl < 0 ? 'neg' : '';
  if (sim && sim.position) {
    const p = sim.position, u = sim.unrealizedUsd();
    $('posInfo').textContent = `${p.side > 0 ? '多' : '空'} ${sim.spec.micro} ×${p.qty} @ ${p.entry.toFixed(2)}，浮動 ${fmtUsd(u)}`;
    $('posInfo').className = u >= 0 ? 'pos' : 'neg';
  } else { $('posInfo').textContent = '無持倉'; $('posInfo').className = 'muted'; }
  if (sim && sim.orders.length) {
    const o = sim.orders[0];
    $('orderInfo').textContent = `掛單：${o.side > 0 ? '買' : '賣'}${o.type === 'limit' ? '限價' : '觸價'} @ ${o.price.toFixed(2)} ×${o.qty}` +
      (o.sl ? `，停損 ${o.sl.toFixed(2)}` : '') + (o.tp ? `，停利 ${o.tp.toFixed(2)}` : '') + '（可拖曳圖上線改價）';
  } else $('orderInfo').textContent = sim && sim.position ? '持倉中（停損/停利線可拖曳）' : '無掛單';
}
function updateQtyInfo() {
  if (!session) return;
  const spec = TickEngine.SPECS[session.symbol];
  const sl = +$('slPts').value || 0;
  const probe = new TickEngine.Sim(session.symbol, { riskBudget: +$('riskBudget').value || 200 });
  const q = probe.autoQty(sl);
  $('qty').value = q.qty;
  $('qtyInfo').innerHTML = `自動口數：停損 ${sl} 點 × US$${spec.dollarPerPt}/點（${spec.micro}）→ ${q.qty} 口，實際風險 ${fmtUsd(q.riskUsd)}` +
    (q.exceeds ? ' <span class="neg">⚠ 1 口已超過風險預算</span>' : '');
}

/* ---------- history ---------- */
const HIST_KEY = 'tickPracticeHistoryV1';
function loadHist() { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch { return []; } }
function finishSession() {
  if (sessionSaved || !sim) return; sessionSaved = true;
  const hist = loadHist();
  const totalR = sim.trades.reduce((a, t) => a + (t.r || 0), 0);
  hist.push({
    at: new Date().toISOString(), symbol: session.symbol,
    reveal: revealed ? atob(session.reveal) : null,
    trades: sim.trades, realizedUsd: sim.realizedUsd, totalR,
    locked: sim.locked, lockReason: sim.lockReason
  });
  localStorage.setItem(HIST_KEY, JSON.stringify(hist));
  logLine(`本場結束：${sim.trades.length} 筆，${fmtUsd(sim.realizedUsd)}，${totalR >= 0 ? '+' : ''}${totalR.toFixed(2)}R`);
  renderHist();
}
function renderHist() {
  const hist = loadHist();
  const all = hist.flatMap(h => h.trades);
  const wins = all.filter(t => t.usd > 0).length;
  const totUsd = hist.reduce((a, h) => a + h.realizedUsd, 0);
  const totR = hist.reduce((a, h) => a + h.totalR, 0);
  $('stats').textContent = hist.length
    ? `${hist.length} 場 · ${all.length} 筆 · 勝率 ${all.length ? Math.round(wins / all.length * 100) : 0}% · 累計 ${fmtUsd(totUsd)} · ${totR >= 0 ? '+' : ''}${totR.toFixed(2)}R`
    : '尚無紀錄';
  $('histTable').querySelector('tbody').innerHTML = hist.slice(-8).reverse().map(h =>
    `<tr><td>${h.symbol}${h.reveal ? ' ' + h.reveal.split(' ')[1] : '（盲測）'}</td><td>${h.trades.length}</td>` +
    `<td class="${h.realizedUsd >= 0 ? 'pos' : 'neg'}">${fmtUsd(h.realizedUsd)}</td><td>${h.totalR >= 0 ? '+' : ''}${h.totalR.toFixed(2)}</td></tr>`).join('');
}

/* ---------- events ---------- */
function bind() {
  $('btnPlay').onclick = () => {
    if (simNowMs >= DURATION_MS) { resetSim(); }
    playing = !playing; $('btnPlay').textContent = playing ? '⏸ 暫停' : '▶ 播放';
  };
  document.querySelectorAll('.spd').forEach(b => b.onclick = () => {
    speed = +b.dataset.speed;
    document.querySelectorAll('.spd').forEach(x => x.classList.toggle('active', x === b));
  });
  document.querySelectorAll('.tf').forEach(b => b.onclick = () => {
    tfMin = +b.dataset.tf;
    document.querySelectorAll('.tf').forEach(x => x.classList.toggle('active', x === b));
    draw();
  });
  $('btnStepTick').onclick = () => { if (cursor < ticks.length) advanceTo(ticks[cursor][0]); };
  $('btnStep10').onclick = () => advanceTo(simNowMs + 10000);
  $('btnNew').onclick = () => newSession();
  $('btnRestart').onclick = () => { resetSim(); sessionSaved = false; $('revealInfo').textContent = revealed ? atob(session.reveal) : ''; };
  $('btnReveal').onclick = () => { revealed = true; $('revealInfo').textContent = atob(session.reveal); };
  $('sideBuy').onclick = () => { side = 1; $('sideBuy').classList.add('active'); $('sideSell').classList.remove('active'); };
  $('sideSell').onclick = () => { side = -1; $('sideSell').classList.add('active'); $('sideBuy').classList.remove('active'); };
  ['slPts', 'riskBudget'].forEach(id => $(id).oninput = updateQtyInfo);
  $('profitTarget').onchange = () => { if (sim) sim.dayProfitTarget = +$('profitTarget').value; };
  $('btnPlace').onclick = () => {
    const type = $('ordType').value;
    const price = type === 'market' ? (sim.lastPrice || 0) : +$('ordPrice').value;
    const slPts = +$('slPts').value || 0, tpPts = +$('tpPts').value || 0;
    sim.riskBudget = +$('riskBudget').value || 200;
    const r = sim.placeOrder({
      side, type, price, qty: Math.max(1, Math.floor(+$('qty').value || 1)),
      sl: slPts > 0 ? price - side * slPts : null,
      tp: tpPts > 0 ? price + side * tpPts : null
    });
    if (!r.ok) { alert(r.error); return; }
    if (type === 'market') logLine(`[${fmtClock(simNowMs)}] 市價成交 @ ${r.fillPrice.toFixed(2)}`);
    else logLine(`[${fmtClock(simNowMs)}] 掛單送出 @ ${price.toFixed(2)}`);
    refresh();
  };
  $('btnCancel').onclick = () => { if (sim.orders.length) { sim.cancelOrder(sim.orders[0].id); logLine('取消掛單'); refresh(); } };
  $('btnFlat').onclick = () => { const t = sim.flatten('手動平倉'); if (t) logLine(`[${fmtClock(simNowMs)}] 手動平倉 @ ${t.exit.toFixed(2)}，${fmtUsd(t.usd)}`); refresh(); };
  $('btnExport').onclick = () => {
    const blob = new Blob([localStorage.getItem(HIST_KEY) || '[]'], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'tick-practice-history.json'; a.click(); URL.revokeObjectURL(a.href);
  };
  $('btnClear').onclick = () => { if (confirm('確定清除全部練習歷史？')) { localStorage.removeItem(HIST_KEY); renderHist(); } };

  const cv = $('chart');
  const posOf = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener('pointerdown', e => {
    const { y } = posOf(e);
    for (const L of orderLines()) {
      if (L.kind !== 'entry' && Math.abs(view.Y(L.price) - y) < 8) { drag = L; cv.setPointerCapture(e.pointerId); return; }
    }
    $('ordPrice').value = priceAtY(y).toFixed(2);
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const p = priceAtY(posOf(e).y);
    if (drag.kind === 'order') sim.modifyOrderPrice(sim.orders[0].id, p);
    else sim.modifyBracket(drag.kind, p);
    refresh();
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  window.addEventListener('resize', draw);
}

(async () => {
  bind(); renderHist();
  await loadSessions();
  await newSession();
  requestAnimationFrame(frame);
})();
