'use strict';
/* Tick replay practice app v26 (market selector 全部/NQ/ES/XAUUSD + XAUUSD pool; v25 prior-day VWAP + collapsible explanations; v24 (developing today VP POC/VAH/VAL,
   incremental tick-count proxy from 08:00 Taipei, no look-ahead;
   v23 session VWAP toggle, tick-count
   weighted, anchored 08:00 Taipei, no look-ahead; v22 trade lines decluttered: connector +
   buy/sell markers only, PnL/R info in hover/tap tooltip; v21
   right-click / tap / long-press chart
   opens buy/sell order menu at clicked price — direction chosen every
   time, never silently long; v20 Tradovate-style trade execution lines:
   green=profit / red=loss connector from entry to exit point with
   buy/sell markers, open position dashed to current price; v19 drag
   freeze; v18 均線三刀流 MA20/60/240 toggle, follows
   chart TF, H1/M15 prior closes embedded per day so MA240 works at
   session start; v17 loading-failure fix: draw() segs typo,
   guarded init with stage badge, fetch retry, visible reload button;
   v16 chained day, fully continuous: asia (chained day, fully continuous: asia
   08:00 Taipei -> 07:30 London incl. midday -> euro 07:30-11:00 London
   -> overlap 06:00-09:30 ET, one blind day 08:00 Taipei -> US open,
   position/orders carry across segment boundaries, auto-flat 09:30 ET
   only; no session-type selector. v13 SMC recent-segment scope; v11/v12
   SuperTrend/Squeeze/SMC; v10 H1 trend badge; v9 adjustable day risk;
   v8 prior-day POC; v5-v7 drawings in data coordinates).
   Data: Dukascopy CFD bid ticks (not CME). Tradovate-like: prior-days candles, click chart to place trigger order
   with bracket, drag entry/SL/TP lines pre- and post-fill, pan/zoom. */
const $ = id => document.getElementById(id);
const VERSION = '28';
/* reveal is base64 of UTF-8 text ("NQ 2025-11-20 三時段串聯"); atob alone
   yields a Latin-1 byte string -> Chinese mojibake. Decode bytes as UTF-8. */
function decodeReveal(b64) {
  try {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch { try { return atob(b64); } catch { return ''; } }
}
/* localStorage may throw (privacy mode / corrupt data): never block loading */
function storageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
let durationMs = 14.5 * 3600 * 1000; // per chained day (Asia start -> 09:30 ET)
let sessions = [], session = null, ticks = [], cursor = 0;
let ctxCandles1m = [], ctxDays = [];
let sim = null, playing = false, speed = 1;
const TF_KEY = 'tickPracticeTf';
let tfMin = [1,5,15,60].includes(+storageGet(TF_KEY)) ? +storageGet(TF_KEY) : 5;
let simNowMs = 0, lastFrame = null, revealed = false, sessionSaved = false;
const MARKET_KEY = 'tickPracticeMarket';
let marketPref = TickEngine.parseMarketPref(storageGet(MARKET_KEY));
let orderMenu = null; // {price} frozen at open (v21 buy/sell menu)
/* v28 hover/focus preview bracket (engine.previewBracket result) —
   display only: never enters sim/orders/PnL/log, excluded from y
   auto-scale and grab targets, cleared on leave/close/place. */
let orderPreview = null;
/* v22 trade-line tooltip: {key, x, y, pinned, tMs, price} — hover
   (desktop, follows cursor) or tap-pinned (mobile, anchored in data
   coords so it follows the segment). Info lives here, not on chart. */
let tradeTip = null;
let view = { tMin: -18 * 3600e3, tMax: 15 * 60e3, pMin: 0, pMax: 1, plotW: 1, plotH: 1 };
let follow = true;
let crosshair = null; // {x,y}
const pointers = new Map();
let gesture = null; // {kind:'line'|'pan'|'pinch'|'drawing', ...}
/* v19 drag feel: while a line/drawing drag is active the y-scale is
   frozen (dragFreeze, expand-only if the line is pulled past the plot
   edge) and the finger->price mapping uses the scale captured at grab
   (gesture.scale0) with the grab offset preserved. Before, draw()
   auto-rescaled including the dragged line on every pointermove, so
   the price under the finger kept changing (line raced/stall­ed, felt
   like the drag broke after a short pull) and the line snapped to the
   finger on first move. */
let dragFreeze = null; // {pMin,pMax} display range during line/drawing drag
/* v5 drawings: data coordinates (tMs rel. 07:30 + price), per-session
   localStorage, rendered identically at every timeframe. */
let tool = 'cursor'; // 'cursor' | 'hline' | 'trend'
let drawings = [], selectedDrawingId = null, pendingTrend = null; // {tMs,price}
const DRAW_KEY = 'tickPracticeDrawingsV1';
/* v8 prior-day VP toggles: POC default on, VAH/VAL default off, persisted */
const POC_KEY = 'tickPracticeShowPoc', VA_KEY = 'tickPracticeShowVa';
let showPoc = TickEngine.parseBoolPref(storageGet(POC_KEY), true);
let showVa = TickEngine.parseBoolPref(storageGet(VA_KEY), false);
/* v24 developing today VP: default off, persisted; incremental state
   synced to cursor (only replayed ticks counted, no look-ahead) */
const DEVVP_KEY = 'tickPracticeShowDevVp';
let showDevVP = TickEngine.parseBoolPref(storageGet(DEVVP_KEY), false);
let devVp = null; // TickEngine.createDevVp state for current session
const DEVVP_COLOR = '#2dd4bf';
function syncDevVp() {
  if (!session) return null;
  if (!devVp) devVp = TickEngine.createDevVp(TickEngine.devVpBin(session.symbol));
  return TickEngine.devVpSync(devVp, ticks, cursor);
}
/* v10 H1 trend-state badge toggle: default on, persisted */
const H1_TREND_KEY = 'tickPracticeShowH1Trend';
let showH1Trend = TickEngine.parseBoolPref(storageGet(H1_TREND_KEY), true);
/* v11/v12 indicator toggles: default off, persisted, follow chart TF */
const ST_KEY='tickPracticeShowSuperTrend', SQ_KEY='tickPracticeShowSqueeze', SMC_KEY='tickPracticeShowSmc';
let showST = TickEngine.parseBoolPref(storageGet(ST_KEY), false);
let showSQ = TickEngine.parseBoolPref(storageGet(SQ_KEY), false);
let showSMC = TickEngine.parseBoolPref(storageGet(SMC_KEY), false);
/* v18 均線三刀流 MA20/60/240: default off, persisted, follows chart TF */
const MA_KEY = 'tickPracticeShowMaTriple';
let showMA = TickEngine.parseBoolPref(storageGet(MA_KEY), false);
/* v23 session VWAP: default off, persisted; prefix sums per session */
const VWAP_KEY = 'tickPracticeShowVwap';
let showVWAP = TickEngine.parseBoolPref(storageGet(VWAP_KEY), false);
let vwapPref = null; // Float64Array prefix sums of tick prices
const VWAP_COLOR = '#c792ea';
const PRIOR_VWAP_COLOR = '#e2c6ff'; // v25 prior-day VWAP dashed line
/* v20 成交線 (trade execution lines): default ON, persisted */
const TRADE_LINE_KEY = 'tickPracticeShowTradeLines';
let showTradeLines = TickEngine.parseBoolPref(storageGet(TRADE_LINE_KEY), true);
/* v13 SMC display scope: default 最近一段 (latest structure leg only),
   persisted; display-only, computation/no-lookahead unchanged */
const SMC_SCOPE_KEY = 'tickPracticeSmcScope';
let smcScope = TickEngine.parseSmcScopePref(storageGet(SMC_SCOPE_KEY));
let indCache = { key:'', st:null, sq:null, smc:null, ma:null };
/* chained day helpers (no session-type selector) */
function segments() { return (session && session.segments) || []; }
function curSegment() { return TickEngine.segmentAt(segments(), simNowMs); }
function startMin() { return session && session.startMin != null ? session.startMin : 480; }
function updateSegProgress() {
  const cur = curSegment();
  for (const t of TickEngine.SEGMENT_ORDER) {
    const el = $('seg-' + t); if (!el) continue;
    const seg = segments().find(x => x.type === t);
    el.classList.toggle('current', !!cur && cur.type === t);
    el.classList.toggle('done', !!seg && simNowMs >= seg.endMs);
  }
  const sc = $('segClock');
  if (sc) sc.textContent = cur
    ? `目前：${TickEngine.SESSION_TYPES[cur.type].label} · 台北 ${fmtClock(simNowMs)}`
    : (simNowMs >= durationMs ? '本日結束（09:30 ET 美股開盤平倉）' : '');
}
/* v18: embedded prior closes [[dMin, close]...] -> [[tMs, close]...];
   only H1/M15 need them (context < 240 bars), M1/M5 context suffices */
let maPriorCache = { id: null, h1: null, m15: null };
function maPriorFor(tf) {
  if (!session || !session.maPrior) return null;
  if (maPriorCache.id !== session.id) {
    const conv = a => Array.isArray(a)
      ? a.filter(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]))
          .map(p => [p[0] * 60000, p[1]]) : null;
    maPriorCache = { id: session.id,
      h1: conv(session.maPrior.h1), m15: conv(session.maPrior.m15) };
  }
  return tf === 60 ? maPriorCache.h1 : tf === 15 ? maPriorCache.m15 : null;
}
function indicators(cs) {
  const stepMs = tfMin*60000;
  // session id in key: cursor/simNow reset to 0 on load/new day, without
  // it the cache would serve the previous day's (or empty pre-load) values
  const key = [session ? session.id : '',tfMin,cursor,Math.floor(simNowMs/stepMs),showST,showSQ,showSMC,smcScope,showMA].join(':');
  if (indCache.key !== key) {
    indCache = { key,
      st: showST ? TickEngine.superTrend(cs, stepMs, simNowMs) : null,
      sq: showSQ ? TickEngine.squeeze(cs, stepMs, simNowMs) : null,
      smc: showSMC ? TickEngine.smcScopeFilter(TickEngine.smc(cs, stepMs, simNowMs), smcScope) : null,
      ma: showMA ? TickEngine.maTriple(cs, stepMs, simNowMs, maPriorFor(tfMin)) : null };
  }
  return indCache;
}
function tfLabel(){ return tfMin>=60?'H1':'M'+tfMin; }
function updateIndUI(cs) {
  for (const [id,on] of [['chipST',showST],['chipSQ',showSQ],['chipSMC',showSMC],['chipMA',showMA],['chipVWAP',showVWAP],['chipDevVp',showDevVP],['chipTradeLines',showTradeLines]]) {
    const el=$(id); if(el) el.classList.toggle('active',on);
  }
  const scopeSel = $('smcScope');
  if (scopeSel) { scopeSel.value = smcScope; scopeSel.disabled = !showSMC; }
  const el=$('indInfo'); if(!el) return;
  if(!showST && !showSQ && !showSMC && !showMA && !showVWAP && !showDevVP){ el.textContent=''; return; }
  const ind = (showST||showSQ||showSMC||showMA) ? indicators(cs || allCandles()) : null;
  const parts=[tfLabel()];
  if(showDevVP) parts.push(TickEngine.devVpStatusText(
    TickEngine.devVpStatus(syncDevVp(), sim ? sim.lastPrice : null)));
  if(showVWAP) parts.push(TickEngine.vwapStatusText(
    TickEngine.vwapStatus(vwapPref, ticks, cursor, simNowMs, sim ? sim.lastPrice : null),
    session && session.priorVwap ? session.priorVwap.value : null));
  if(ind && ind.ma){ const c=ind.ma.confirmed;
    const v=(x)=>x==null?'暖機中':x.toFixed(2);
    parts.push(c?`三刀流 ${TickEngine.maAlignmentLabel(ind.ma.alignment)}・MA20 ${v(c.ma20)}・MA60 ${v(c.ma60)}・MA240 ${v(c.ma240)}`+
      (ind.ma.warmup240>0?`（MA240 還差 ${ind.ma.warmup240} 根）`:''):'三刀流 暖機中'); }
  if(ind && ind.st){ const c=ind.st.confirmed;
    parts.push(c?`SuperTrend ${c.dir>0?'多頭':'空頭'}・線 ${c.value.toFixed(2)}・距現價 ${Math.abs((sim?sim.lastPrice:c.value)-c.value).toFixed(2)}pt`:'SuperTrend 暖機中'); }
  if(ind && ind.sq){ const c=ind.sq.confirmed;
    parts.push(c?(ind.sq.released?'Squeeze 剛釋放':c.squeezeOn?'Squeeze 壓縮中':'Squeeze 未壓縮')+`・動能${c.mom==null?'暖機中':(c.mom>=0?'向上':'向下')}`:'Squeeze 暖機中'); }
  if(ind && ind.smc){ const m=ind.smc;
    const live=m.zones.filter(z=>z.invalidT==null);
    const near=live.length&&sim&&sim.lastPrice!=null?live.reduce((a,z)=>{
      const d=sim.lastPrice>z.top?sim.lastPrice-z.top:sim.lastPrice<z.bottom?z.bottom-sim.lastPrice:0;
      return !a||d<a.d?{z,d}:a;},null):null;
    parts.push(`SMC 顯示範圍：${TickEngine.smcScopeLabel(m.scope)}（區 ${m.zones.length}/${m.totalZones}・事件 ${m.events.length}/${m.totalEvents}）・結構${m.trend>0?'多頭':m.trend<0?'空頭':'未定'}`+
      (near?`・最近${near.z.dir>0?'多':'空'}${near.z.kind} ${near.z.bottom.toFixed(2)}–${near.z.top.toFixed(2)}（距 ${near.d.toFixed(2)}pt${near.d===0?'，價格在區內':''}）`:'・無有效區')); }
  el.textContent = parts.join('｜');
}
function updateH1TrendBadge() {
  const chip = $('chipH1Trend'), badge = $('h1TrendBadge');
  if (!chip || !badge) return;
  chip.classList.toggle('active', showH1Trend);
  const r = showH1Trend && session
    ? TickEngine.regimeAt(session.h1Regime, simNowMs) : null;
  if (!r) { badge.style.display = 'none'; badge.textContent = ''; return; }
  badge.style.display = 'inline-flex';
  badge.className = r.state;
  badge.innerHTML = `H1 趨勢：${TickEngine.regimeLabel(r.state)}` +
    `<small>EMA20 ${r.ema20.toFixed(1)} · EMA50 ${r.ema50.toFixed(1)}</small>`;
}
/* v9 day-risk settings: persisted, applied to the live sim immediately */
const DAY_RISK_KEY = 'tickPracticeDayRiskV1';
let dayRisk = TickEngine.parseDayRiskSettings(storageGet(DAY_RISK_KEY));
function updateDayRiskUI() {
  const stopBtn = $('chipDayStop'), profitBtn = $('chipDayProfit');
  if (!stopBtn || !profitBtn) return;
  stopBtn.textContent = dayRisk.dayStopEnabled ? '日停損：啟用' : '日停損：已取消';
  profitBtn.textContent = dayRisk.dayProfitEnabled ? '日獲利：啟用' : '日獲利：已取消';
  stopBtn.classList.toggle('active', dayRisk.dayStopEnabled);
  profitBtn.classList.toggle('active', dayRisk.dayProfitEnabled);
  stopBtn.setAttribute('aria-pressed', String(dayRisk.dayStopEnabled));
  profitBtn.setAttribute('aria-pressed', String(dayRisk.dayProfitEnabled));
  if (document.activeElement !== $('dayStopUsd')) $('dayStopUsd').value = dayRisk.dayStopUsd;
  if (document.activeElement !== $('dayProfitUsd')) $('dayProfitUsd').value = dayRisk.dayProfitUsd;
  $('dayStopUsd').disabled = !dayRisk.dayStopEnabled;
  $('dayProfitUsd').disabled = !dayRisk.dayProfitEnabled;
  $('dayRiskStatus').textContent = TickEngine.dayRiskStatusText(dayRisk) +
    (sim && sim.locked ? ' · 🔒 已鎖定停手' : '');
}
function syncLockBanner() {
  const b = $('lockBanner');
  if (sim && sim.locked) {
    b.style.display = 'block';
    b.textContent = '🔒 ' + sim.lockReason +
      '（可在右側「日風控」取消該邊或放寬門檻解除鎖定，或重跑／開新場）';
  } else b.style.display = 'none';
}
function applyDayRisk(next, note) {
  dayRisk = TickEngine.normalizeDayRiskSettings(next, dayRisk);
  localStorage.setItem(DAY_RISK_KEY, TickEngine.serializeDayRiskSettings(dayRisk));
  if (sim) {
    const before = sim.events.length;
    const r = sim.setDayRiskSettings(dayRisk, simNowMs);
    for (let i = before; i < sim.events.length; i++)
      logLine(`[${fmtClock(sim.events[i].tMs)}] ${sim.events[i].text}`);
    if (r.unlocked) logLine('日風控已變更，鎖定解除，可繼續交易：' + TickEngine.dayRiskStatusText(dayRisk));
    else if (r.newlyLocked) logLine('日風控已變更並觸發鎖定：' + TickEngine.dayRiskStatusText(dayRisk));
    else if (note) logLine(note + '：' + TickEngine.dayRiskStatusText(dayRisk));
    syncLockBanner();
  }
  updateDayRiskUI();
  if (sim) refresh();
}
function updateVpChips() {
  $('chipPoc').classList.toggle('active', showPoc);
  $('chipVa').classList.toggle('active', showVa);
  const vp = session && session.priorVP;
  $('vpInfo').textContent = vp
    ? `前日POC ${vp.poc.toFixed(2)} · VAH ${vp.vah.toFixed(2)} · VAL ${vp.val.toFixed(2)}` +
      (vp.lowVol ? '（前日量低，僅供參考）' : '') +
      (revealed && vp.priorDate ? ` · 前日 ${vp.priorDate}` : '')
    : '';
}
function loadAllDrawings() { try { const v = JSON.parse(storageGet(DRAW_KEY)); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; } catch { return {}; } }
function loadDrawingsFor(id) {
  const all = loadAllDrawings();
  drawings = TickEngine.deserializeDrawings(JSON.stringify(all[id] || []));
  selectedDrawingId = null; pendingTrend = null;
}
function saveDrawings() {
  if (!session) return;
  const all = loadAllDrawings();
  all[session.id] = JSON.parse(TickEngine.serializeDrawings(drawings));
  localStorage.setItem(DRAW_KEY, JSON.stringify(all));
}
function selectedDrawing() { return drawings.find(d => d.id === selectedDrawingId) || null; }
function updateDrawHint() {
  const el = $('drawHint'); if (!el) return;
  const n = drawings.length;
  if (tool === 'hline') el.textContent = `水平線模式：點空白處放水平線（所有週期都看得到）；直接拖已畫的線即可移動。可連續畫，按「游標/下單」結束。已畫 ${n} 條。`;
  else if (tool === 'trend') el.textContent = pendingTrend
    ? '趨勢線：已定第一點，再點第二點完成（線會向右延伸）；直接拖已畫的線也可移動。按「游標/下單」取消/結束。'
    : `趨勢線模式：點空白處兩下定兩點（所有週期都看得到）；直接拖已畫的線即可移動（拖端點只移該端）。可連續畫，按「游標/下單」結束。已畫 ${n} 條。`;
  else el.textContent = n
    ? `游標/下單模式：點空白處、右鍵或長按選買入/賣出掛單；直接拖已畫的線即可移動（拖趨勢線端點只移該端），點線選取後可刪除。已畫 ${n} 條（所有週期顯示）。`
    : '游標/下單模式：點圖、右鍵或長按選買入或賣出。要畫支撐壓力/趨勢線，選上方「水平線」或「趨勢線」。';
  $('btnDelDrawing').disabled = !selectedDrawing();
  $('btnClearDrawings').disabled = !drawings.length;
}

function decodeTicks(b64) {
  const raw = atob(b64); const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  let i = 0, t = 0, p = 0; const out = [];
  const rv = () => { let shift = 0, val = 0; while (true) { const x = bytes[i++]; val += (x & 0x7f) * Math.pow(2, shift); if (!(x & 0x80)) return val; shift += 7; } };
  while (i < bytes.length) { t += rv(); const z = rv(); p += (z % 2 === 0) ? z / 2 : -(z + 1) / 2; out.push([t, p / 1000]); }
  return out;
}
/* relative local clock label: tMs from session start (per type); day label from ctxDays */
function dayLabel(tMs) {
  let lab = '本日';
  for (const d of ctxDays) if (tMs >= d.tMs) lab = d.label;
  return lab;
}
function fmtClock(ms) {
  const total = startMin() * 60 + Math.floor(ms / 1000);
  const daySec = ((total % 86400) + 86400) % 86400;
  const h = String(Math.floor(daySec / 3600)).padStart(2, '0');
  const m = String(Math.floor(daySec % 3600 / 60)).padStart(2, '0');
  const s = String(daySec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}
function fmtUsd(v) { return (v < 0 ? '-US$' : 'US$') + Math.abs(v).toFixed(0); }
function fmtSignedUsd(v) { return (v >= 0 ? '+' : '-') + 'US$' + Math.abs(v).toFixed(0); }
function fmtSignedUsd2(v) { return (v >= 0 ? '+' : '-') + 'US$' + Math.abs(v).toFixed(2); }

/* ---------- v22 trade-line tooltip (hover / tap, info off-chart) ---------- */
function tradeSegKey(s) { return (s.open ? 'o' : 'c') + s.t1 + ':' + s.p1 + ':' + (s.open ? '' : s.t2); }
function currentTradeSegs() {
  if (!showTradeLines || !sim) return [];
  return TickEngine.tradeLineSegments(
    sim.trades, sim.position, sim.lastPrice, simNowMs, sim.spec.dollarPerPt);
}
function tradeTipText(s) {
  const side = s.side > 0 ? '多' : '空';
  if (s.open)
    return `${side} ×${s.qty} 進場 ${s.p1.toFixed(2)}　浮動 ${fmtSignedUsd2(s.usd)}`;
  return `${side} ×${s.qty} ${s.p1.toFixed(2)} → ${s.p2.toFixed(2)}　${fmtSignedUsd2(s.usd)}` +
    (s.r != null ? ' ' + (s.r >= 0 ? '+' : '') + s.r.toFixed(2) + 'R'
                 : ' ' + (s.pts >= 0 ? '+' : '') + s.pts.toFixed(2) + 'pt');
}
function hideTradeTip() {
  tradeTip = null;
  const el = $('tradeTip'); if (el) el.style.display = 'none';
}
/* Nearest trade segment within tolPx of chart point p, or null.
   Endpoints are the buy/sell markers, so segment distance covers
   marker hits too. Uses the transform from the latest draw(). */
function tradeLineHit(p, tolPx) {
  if (!view.X || !view.Y || p.x > view.plotW || p.y > view.plotH) return null;
  let best = null;
  for (const s of currentTradeSegs()) {
    const x1 = view.X(s.t1), y1 = view.Y(s.p1), x2 = view.X(s.t2), y2 = view.Y(s.p2);
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    const u = len2 ? Math.max(0, Math.min(1, ((p.x - x1) * dx + (p.y - y1) * dy) / len2)) : 0;
    const nx = x1 + u * dx, ny = y1 + u * dy;
    const d = Math.hypot(p.x - nx, p.y - ny);
    if (d <= tolPx && (!best || d < best.d)) best = { seg: s, d, nx, ny };
  }
  return best;
}
function showTradeTip(hit, p, pinned) {
  tradeTip = { key: tradeSegKey(hit.seg), x: p.x, y: p.y, pinned: !!pinned,
    tMs: view.tMin + hit.nx / view.plotW * (view.tMax - view.tMin),
    price: priceAtY(hit.ny) };
  draw(); // syncTradeTip positions/fills the overlay + highlights segment
}
/* Called from draw() with the segments just rendered: keep tooltip
   content live (open-position PnL) and anchored; hide if its segment
   is gone (toggle off / restart / position closed into a trade). */
function syncTradeTip(segs) {
  const el = $('tradeTip'); if (!el) return;
  if (!tradeTip) { el.style.display = 'none'; return; }
  const s = segs.find(x => tradeSegKey(x) === tradeTip.key);
  if (!s) { hideTradeTip(); return; }
  el.textContent = tradeTipText(s);
  el.style.borderColor = s.color;
  const cv = $('chart');
  const wrapW = cv.clientWidth || 390, wrapH = cv.clientHeight || 420;
  const tw = el.offsetWidth || Math.min(300, el.textContent.length * 8 + 20);
  const th = el.offsetHeight || 34;
  let ax = tradeTip.x, ay = tradeTip.y;
  if (tradeTip.pinned && view.X && view.Y) { ax = view.X(tradeTip.tMs); ay = view.Y(tradeTip.price); }
  el.style.left = Math.max(8, Math.min(ax + 12, wrapW - tw - 8)) + 'px';
  el.style.top = (ay - th - 12 >= 8 ? ay - th - 12
    : Math.min(ay + 16, wrapH - th - 8)) + 'px';
  el.style.display = 'block';
}

/* v17: loading must never fail silently (stuck 載入中…). Stage is shown in
   the badge, fetches bypass cache and auto-retry once with a cache-bust
   timestamp, and any failure surfaces a plain-Chinese error + retry button. */
let loadStage = '場次清單';
function setLoading(stage) {
  loadStage = stage;
  $('symBadge').textContent = `載入${stage}…`;
  const b = $('btnRetryLoad'); if (b) b.style.display = 'none';
}
function showLoadError(stage, err) {
  const msg = err && err.message ? err.message : String(err || '未知錯誤');
  $('symBadge').textContent = `⚠ 載入失敗（${stage}）：${msg}，請按「重新載入」再試`;
  const b = $('btnRetryLoad'); if (b) { b.style.display = ''; b.disabled = false; }
  try { logLine(`⚠ 載入失敗（${stage}）：${msg}。網路或快取問題可按上方「重新載入」再試。`); } catch {}
}
async function fetchJson(url) {
  const attempt = async u => {
    const r = await fetch(u, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  try { return await attempt(url); }
  catch (e) { return attempt(url + '&_=' + Date.now()); } // one auto-retry, cache-busted
}
async function loadSessions() {
  setLoading('場次清單');
  const j = await fetchJson('data/sessions.json?v=' + VERSION);
  if (!j || !Array.isArray(j.sessions) || !j.sessions.length)
    throw new Error('場次清單格式不正確');
  sessions = j.sessions;
}
async function newSession(meta) {
  setLoading('當日資料');
  if (!meta) meta = TickEngine.pickSession(sessions, marketPref, session && session.id);
  if (!meta || !meta.file) throw new Error('場次清單尚未載入');
  const j = await fetchJson(meta.file + '?v=' + VERSION);
  if (!j || !j.ticks || !j.symbol) throw new Error('當日資料格式不正確');
  session = j; ticks = decodeTicks(j.ticks); durationMs = j.durationMs;
  vwapPref = TickEngine.vwapPrefix(ticks); // once per load, O(1) queries
  devVp = TickEngine.createDevVp(TickEngine.devVpBin(j.symbol));
  loadDrawingsFor(j.id); updateDrawHint();
  ctxCandles1m = j.context ? TickEngine.decodeContext(j.context) : [];
  ctxDays = j.ctxDays || [];
  // default bracket offsets per symbol
  const sl = j.symbol === 'NQ' ? 10 : j.symbol === 'XAUUSD' ? 5 : 2.5;
  $('slPts').value = sl; $('tpPts').value = sl * 2;
  resetSim();
  const rb = $('btnRetryLoad'); if (rb) rb.style.display = 'none';
  $('symBadge').textContent = `${j.symbol}（${(TickEngine.SPECS[j.symbol] || {}).micro || ''} 練習）· 亞盤→歐盤→歐美重疊 · 前 ${j.ctxPriorDays || 0} 日 K 線 + ${ticks.length.toLocaleString()} ticks`;
  $('revealInfo').textContent = ''; revealed = false; sessionSaved = false;
  updateVpChips();
  logLine('新的一天（亞盤→歐盤→歐美重疊串聯，全天連續）：左邊是前幾日 K 線（可拖曳往回看），按播放從亞盤 08:00 台北開始，中午不中斷一路到最後 09:30 ET 美股開盤自動平倉。持倉與掛單跨時段保留。');
}
function resetSim() {
  closeOrderMenu(); hideTradeTip();
  sim = new TickEngine.Sim(session.symbol, {
    riskBudget: +$('riskBudget').value || 200,
    dayRisk,
    sessionEndMs: durationMs,
    sessionEndLabel: '09:30',
    segments: segments()
  });
  cursor = 0; simNowMs = 0; playing = false; $('btnPlay').textContent = '▶ 播放';
  $('log').innerHTML = ''; $('lockBanner').style.display = 'none';
  updateDayRiskUI();
  if (ticks.length) { sim.lastPrice = ticks[0][1]; sim.lastTimeMs = 0; }
  follow = true; $('btnFollow').classList.add('active');
  view.tMax = 15 * 60e3; view.tMin = view.tMax - TickEngine.defaultSpanMs(tfMin);
  updateQtyInfo(); refresh();
}
function advanceTo(targetMs) {
  targetMs = Math.min(targetMs, durationMs);
  const before = sim.events.length;
  // v16: fully continuous day (midday included) — plain tick advance,
  // segment boundaries are labels only, normal fills throughout.
  while (cursor < ticks.length && ticks[cursor][0] <= targetMs) {
    sim.onTick(ticks[cursor][0], ticks[cursor][1]);
    cursor++;
  }
  simNowMs = targetMs;
  if (follow) {
    const span = view.tMax - view.tMin;
    view.tMax = Math.max(view.tMax, simNowMs + 15 * 60e3);
    view.tMin = view.tMax - span;
  }
  if (targetMs >= durationMs && cursor >= ticks.length) {
    sim.onTick(durationMs, ticks[ticks.length - 1][1]);
    playing = false; $('btnPlay').textContent = '▶ 播放';
    finishSession();
  }
  for (let i = before; i < sim.events.length; i++)
    logLine(`[${fmtClock(sim.events[i].tMs)}] ${sim.events[i].text}`);
  syncLockBanner();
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

/* ---------- candles: prior-days context + live session ticks ---------- */
let candleCache = { key: '', list: [] };
function allCandles() {
  const key = tfMin + ':' + cursor + ':' + (session ? session.id : '');
  if (candleCache.key === key) return candleCache.list;
  // wall-clock aligned buckets (H1 =整點), see engine.aggregateCandles
  const list = TickEngine.aggregateCandles(ctxCandles1m, ticks, cursor, tfMin, startMin());
  candleCache = { key, list };
  return list;
}

/* ---------- order lines with $/R labels ---------- */
function bracketLabel(kind, price, refEntry, qty, sideSign, initialRiskUsd) {
  const usd = (price - refEntry) * sideSign * sim.spec.dollarPerPt * qty;
  const r = initialRiskUsd > 0 ? usd / initialRiskUsd : null;
  return `${kind === 'sl' ? '停損' : '停利'} ${price.toFixed(2)} ${fmtSignedUsd(usd)}${r != null ? ' (' + (r >= 0 ? '+' : '') + r.toFixed(2) + 'R)' : ''}`;
}
function orderLines() {
  const out = [];
  if (!sim) return out;
  if (sim.orders.length) {
    const o = sim.orders[0];
    const risk = o.sl != null ? Math.abs(o.price - o.sl) * sim.spec.dollarPerPt * o.qty : 0;
    out.push({
      kind: 'order', price: o.price, color: '#58a6ff',
      label: `${o.side > 0 ? '買' : '賣'}${o.type === 'limit' ? '限價' : '觸價'} ×${o.qty} @ ${o.price.toFixed(2)}`
    });
    if (o.sl != null) out.push({ kind: 'sl', price: o.sl, color: '#f85149', label: bracketLabel('sl', o.sl, o.price, o.qty, o.side, risk) });
    if (o.tp != null) out.push({ kind: 'tp', price: o.tp, color: '#3fb950', label: bracketLabel('tp', o.tp, o.price, o.qty, o.side, risk) });
  }
  if (sim.position) {
    const p = sim.position;
    out.push({
      kind: 'entry', price: p.entry, color: '#e6edf3',
      label: `${p.side > 0 ? '多' : '空'} ×${p.qty} 進場 ${p.entry.toFixed(2)} 浮動 ${fmtSignedUsd(sim.unrealizedUsd())}`
    });
    if (p.sl != null) out.push({ kind: 'sl', price: p.sl, color: '#f85149', label: bracketLabel('sl', p.sl, p.entry, p.qty, p.side, p.initialRiskUsd) });
    if (p.tp != null) out.push({ kind: 'tp', price: p.tp, color: '#3fb950', label: bracketLabel('tp', p.tp, p.entry, p.qty, p.side, p.initialRiskUsd) });
  }
  return out;
}

/* ---------- chart ---------- */
function draw() {
  const cv = $('chart'), ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = W * dpr; cv.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, W, H);
  const axisW = 68, plotW = W - axisW;
  const cs = allCandles();
  const ind = (showST||showSQ||showSMC||showMA) ? indicators(cs) : null;
  const subH = showSQ ? Math.round((H-24)*0.22) : 0;
  const plotH = H - 24 - subH;
  const stepMs = tfMin * 60000;
  const lines = orderLines();
  // v6: price auto-scale from visible candles + order/last prices ONLY.
  // Drawings never enter the scale (a far H1 support line used to pin the
  // y-range and crush candles/order lines); off-screen lines are clipped
  // and hline tags clamp to the axis edge with an arrow instead.
  const extra = lines.map(L => L.price);
  if (sim && sim.lastPrice != null) extra.push(sim.lastPrice);
  const range = TickEngine.priceRangeForView(cs, view, tfMin, extra);
  let pMin, pMax;
  if (dragFreeze) { pMin = dragFreeze.pMin; pMax = dragFreeze.pMax; }
  else if (range) { pMin = range.pMin; pMax = range.pMax; }
  else { pMin = (ticks[0] ? ticks[0][1] : 0) - 10; pMax = pMin + 20; }
  view.pMin = pMin; view.pMax = pMax; view.plotW = plotW; view.plotH = plotH;
  const X = t => (t - view.tMin) / (view.tMax - view.tMin) * plotW;
  const Y = p => plotH - (p - pMin) / (pMax - pMin) * plotH;
  view.X = X; view.Y = Y;
  ctx.font = '11px sans-serif';
  // price grid + axis
  const rawStep = (pMax - pMin) / 8, mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= rawStep) || 10 * mag;
  ctx.strokeStyle = '#21262d'; ctx.fillStyle = '#8b949e'; ctx.lineWidth = 1;
  for (let p = Math.ceil(pMin / step) * step; p <= pMax; p += step) {
    ctx.beginPath(); ctx.moveTo(0, Y(p)); ctx.lineTo(plotW, Y(p)); ctx.stroke();
    ctx.fillText(p.toFixed(step < 1 ? 2 : 0), plotW + 6, Y(p) + 4);
  }
  // time grid: choose spacing by span
  const spanH = (view.tMax - view.tMin) / 3600e3;
  const tStep = spanH > 48 ? 12 * 3600e3 : spanH > 12 ? 3 * 3600e3 : spanH > 4 ? 3600e3 : 30 * 60e3;
  ctx.fillStyle = '#8b949e';
  const gridOff = startMin() * 60000; // grid lines on local wall-clock boundaries
  for (let t = Math.ceil((view.tMin + gridOff) / tStep) * tStep - gridOff; t <= view.tMax; t += tStep) {
    ctx.strokeStyle = '#1a1f27';
    ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), plotH); ctx.stroke();
    ctx.fillText(fmtClock(t).slice(0, 5), X(t) - 14, H - 7);
  }
  // day separators with relative labels
  for (const d of ctxDays) {
    if (d.tMs < view.tMin || d.tMs > view.tMax) continue;
    ctx.strokeStyle = '#30363d'; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(X(d.tMs), 0); ctx.lineTo(X(d.tMs), plotH); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#8b949e'; ctx.fillText(d.label, X(d.tMs) + 4, 14);
  }
  // chained-day segment markers
  const marks = TickEngine.chainMarkers(segments());
  for (const [t, lab, col] of marks) {
    if (t < view.tMin || t > view.tMax) continue;
    ctx.strokeStyle = col; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), plotH); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.fillText(lab, X(t) + 3, 26);
  }
  // candles (prior days dimmer)
  const cw = Math.max(1.5, stepMs / (view.tMax - view.tMin) * plotW * 0.7);
  for (const c of cs) {
    const x = X(c.t + stepMs / 2); if (x < -cw || x > plotW + cw) continue;
    const up = c.c >= c.o;
    ctx.globalAlpha = c.t < 0 ? 0.55 : 1;
    ctx.strokeStyle = ctx.fillStyle = up ? '#3fb950' : '#f85149';
    ctx.beginPath(); ctx.moveTo(x, Y(c.h)); ctx.lineTo(x, Y(c.l)); ctx.stroke();
    const y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c));
    ctx.fillRect(x - cw / 2, y1, cw, Math.max(1, y2 - y1));
  }
  ctx.globalAlpha = 1;
  // v12 SMC zones/events (confirmed only; zones extend right from
  // confirmation time, invalidated stay visible faded, never deleted)
  if (ind && ind.smc) {
    const zones = ind.smc.zones.slice(-14);
    for (const z of zones) {
      const x1 = X(z.confirmT); if (x1 > plotW) continue;
      const yT = Y(z.top), yB = Y(z.bottom);
      if (yB < 0 || yT > plotH) continue;
      const dead = z.invalidT != null, touched = z.touchedT != null;
      ctx.globalAlpha = dead ? 0.10 : touched ? 0.16 : 0.28;
      ctx.fillStyle = z.dir > 0 ? '#3fb950' : '#f85149';
      ctx.fillRect(Math.max(0,x1), Math.max(0,yT), plotW-Math.max(0,x1), Math.min(plotH,yB)-Math.max(0,yT));
      ctx.globalAlpha = dead ? 0.45 : 0.9;
      ctx.strokeStyle = z.kind==='OB' ? (z.dir>0?'#3fb950':'#f85149') : (z.dir>0?'#79c0ff':'#d2a8ff');
      ctx.setLineDash(z.kind==='OB' ? [] : [4,3]);
      ctx.strokeRect(Math.max(0,x1), Math.max(0,yT), plotW-Math.max(0,x1), Math.min(plotH,yB)-Math.max(0,yT));
      ctx.setLineDash([]);
      if (x1 >= 0 && x1 < plotW-70 && yT > 12 && yT < plotH) {
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillText(`${z.dir>0?'多':'空'}${z.kind}${dead?' 失效':touched?' 已觸及':''}`, x1+3, yT-3);
      }
      ctx.globalAlpha = 1;
    }
    ctx.font = 'bold 11px sans-serif';
    for (const ev of ind.smc.events.slice(-20)) {
      const x = X(ev.t+stepMs/2), y = Y(ev.price);
      if (x < 0 || x > plotW || y < 14 || y > plotH) continue;
      ctx.fillStyle = ev.dir > 0 ? '#3fb950' : '#f85149';
      ctx.fillText(ev.kind, x-12, ev.dir>0 ? y-8 : y+16);
    }
    ctx.font = '11px sans-serif';
  }
  // v18 均線三刀流 MA20/60/240: solid = completed bars, dashed tail =
  // forming bar (live value); excluded from y auto-scale, clipped to
  // plot; right-edge labels with values, clamped ▲▼ when off-screen
  if (ind && ind.ma) {
    const maCols = [['ma20', '#f778ba', 'MA20'], ['ma60', '#e3b341', 'MA60'],
                    ['ma240', '#39c5cf', 'MA240']];
    const pts = ind.ma.points;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
    for (const [field, col] of maCols) {
      ctx.strokeStyle = col; ctx.lineWidth = 1.8;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1][field], b = pts[i][field];
        if (a == null || b == null) continue;
        const x1 = X(pts[i - 1].t + stepMs / 2), x2 = X(pts[i].t + stepMs / 2);
        if (x2 < 0 || x1 > plotW) continue;
        ctx.setLineDash(i >= ind.ma.completed ? [4, 4] : []);
        ctx.beginPath(); ctx.moveTo(x1, Y(a)); ctx.lineTo(x2, Y(b)); ctx.stroke();
      }
    }
    ctx.restore(); ctx.setLineDash([]); ctx.lineWidth = 1;
    // labels: latest value (forming if present else confirmed),
    // de-overlapped vertically, inside right edge of the plot
    const latest = ind.ma.forming || ind.ma.confirmed;
    if (latest) {
      ctx.font = 'bold 11px sans-serif';
      const labs = maCols.filter(([f]) => latest[f] != null).map(([f, col, name]) => {
        const y = Y(latest[f]);
        return { col, text: `${name} ${latest[f].toFixed(2)}`,
                 arrow: y < 10 ? '▲' : y > plotH - 10 ? '▼' : '',
                 y: Math.max(10, Math.min(plotH - 10, y)) };
      }).sort((a, b) => a.y - b.y);
      for (let i = 1; i < labs.length; i++)
        if (labs[i].y - labs[i - 1].y < 19) labs[i].y = labs[i - 1].y + 19;
      for (let i = labs.length - 2; i >= 0; i--)
        if (labs[i + 1].y - labs[i].y < 19) labs[i].y = labs[i + 1].y - 19;
      for (const L of labs) {
        const tw = ctx.measureText(L.arrow + L.text).width + 12;
        ctx.fillStyle = '#161b22';
        ctx.beginPath(); ctx.roundRect(plotW - tw - 2, L.y - 9, tw, 18, 4); ctx.fill();
        ctx.strokeStyle = L.col; ctx.stroke();
        ctx.fillStyle = L.col; ctx.fillText(L.arrow + L.text, plotW - tw + 4, L.y + 4);
      }
      ctx.font = '11px sans-serif';
    }
  }
  // v23 session VWAP: anchored t=0 (08:00 Taipei), tick-count weighted,
  // only ticks already replayed (future part never drawn), same line at
  // every TF, excluded from y auto-scale, clipped, right-edge label
  // with ▲▼ when off-screen. Downsampled to the visible window.
  // v25 prior-day VWAP: fixed dashed horizontal line (prior US regular
  // session, same window as 前日POC), shown with the VWAP toggle,
  // display-only, excluded from auto-scale, ▲▼ axis tag when off-screen
  if (showVWAP && session && session.priorVwap && isFinite(session.priorVwap.value)) {
    const pv = session.priorVwap.value, y = Y(pv);
    if (y >= 0 && y <= plotH) {
      ctx.strokeStyle = PRIOR_VWAP_COLOR; ctx.lineWidth = 1.6;
      ctx.setLineDash([8, 5]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
    }
    { // label always visible, clamped to edge with ▲▼ when off-screen
      const arrow = y < 10 ? '▲' : y > plotH - 10 ? '▼' : '';
      const lab = arrow + '前日VWAP ' + pv.toFixed(2);
      const ly = Math.max(10, Math.min(plotH - 10, y));
      ctx.font = 'bold 11px sans-serif';
      const tw = ctx.measureText(lab).width + 12;
      ctx.fillStyle = '#2a1a3e';
      ctx.beginPath(); ctx.roundRect(plotW - tw - 2, ly - 10, tw, 20, 4); ctx.fill();
      ctx.strokeStyle = PRIOR_VWAP_COLOR; ctx.stroke();
      ctx.fillStyle = PRIOR_VWAP_COLOR; ctx.fillText(lab, plotW - tw + 4, ly + 4);
      ctx.font = '11px sans-serif';
    }
    const ty = Math.max(9, Math.min(plotH - 9, y));
    const arrow = y < 0 ? '▲' : y > plotH ? '▼' : '';
    ctx.fillStyle = '#2a1a3e';
    ctx.fillRect(plotW + 1, ty - 9, axisW - 2, 18);
    ctx.fillStyle = PRIOR_VWAP_COLOR; ctx.fillText(arrow + pv.toFixed(2), plotW + 6, ty + 4);
  }
  if (showVWAP && vwapPref) {
    const pts = TickEngine.vwapSeries(vwapPref, ticks, cursor, simNowMs,
      view.tMin, view.tMax, Math.max(50, Math.floor(plotW / 2)));
    if (pts.length) {
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
      ctx.strokeStyle = VWAP_COLOR; ctx.lineWidth = 2.2; ctx.setLineDash([]);
      ctx.beginPath();
      pts.forEach(([t, v], i) => i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v)));
      ctx.stroke(); ctx.restore(); ctx.lineWidth = 1;
      const cur = TickEngine.vwapAt(vwapPref, ticks, cursor, simNowMs);
      if (cur != null) {
        const y = Y(cur);
        const arrow = y < 10 ? '▲' : y > plotH - 10 ? '▼' : '';
        const text = arrow + 'VWAP ' + cur.toFixed(2);
        ctx.font = 'bold 11px sans-serif';
        const tw = ctx.measureText(text).width + 12;
        const ly = Math.max(10, Math.min(plotH - 10, y));
        ctx.fillStyle = '#2a1a3e';
        ctx.beginPath(); ctx.roundRect(plotW - tw - 2, ly - 9, tw, 18, 4); ctx.fill();
        ctx.strokeStyle = VWAP_COLOR; ctx.stroke();
        ctx.fillStyle = VWAP_COLOR; ctx.fillText(text, plotW - tw + 4, ly + 4);
        ctx.font = '11px sans-serif';
      }
    }
  }
  // v11 SuperTrend line: solid = confirmed bars, dashed tail = forming bar
  if (ind && ind.st) {
    const pts = ind.st.points;
    for (let i=1;i<pts.length;i++){
      if(!pts[i]||!pts[i-1]) continue;
      const x1=X(pts[i-1].t+stepMs/2), x2=X(pts[i].t+stepMs/2);
      if(x2<0||x1>plotW) continue;
      const formingSeg = i >= ind.st.completed;
      ctx.strokeStyle = pts[i].dir>0 ? '#3fb950' : '#f85149';
      ctx.lineWidth = 2; ctx.setLineDash(formingSeg?[4,4]:[]);
      ctx.beginPath(); ctx.moveTo(x1,Y(pts[i-1].value)); ctx.lineTo(x2,Y(pts[i].value)); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.lineWidth=1;
    const c = ind.st.confirmed;
    if (c) { const y=Y(c.value);
      if(y>=0&&y<=plotH){ ctx.fillStyle=c.dir>0?'#14532d':'#5b1a1a';
        ctx.fillRect(plotW+1,y-9,axisW-2,18); ctx.fillStyle=c.dir>0?'#7ee787':'#ffb4ae';
        ctx.fillText('ST '+c.value.toFixed(2),plotW+4,y+4); } }
  }
  // v11 Squeeze subpanel: momentum bars + squeeze dots (amber=on)
  if (ind && ind.sq && subH > 30) {
    const y0 = plotH+4, hh = subH-8, midY = y0+hh/2;
    ctx.strokeStyle='#30363d'; ctx.strokeRect(0,y0,plotW,hh);
    ctx.fillStyle='#8b949e'; ctx.fillText('Squeeze',4,y0+12);
    let maxMom=0;
    for(const q of ind.sq.points){ if(q&&q.mom!=null&&q.t>=view.tMin&&q.t<=view.tMax) maxMom=Math.max(maxMom,Math.abs(q.mom)); }
    if(maxMom>0){
      const bw=Math.max(1.5, stepMs/(view.tMax-view.tMin)*plotW*0.7);
      ctx.strokeStyle='#484f58'; ctx.beginPath(); ctx.moveTo(0,midY); ctx.lineTo(plotW,midY); ctx.stroke();
      let prevMom=null;
      for(let i=0;i<ind.sq.points.length;i++){
        const q=ind.sq.points[i]; if(!q||q.mom==null) continue;
        const x=X(q.t+stepMs/2); if(x<-bw||x>plotW+bw){prevMom=q.mom;continue;}
        const up=q.mom>=0, rising=prevMom==null||q.mom>=prevMom;
        ctx.fillStyle=up?(rising?'#3fb950':'#2ea043'):(rising?'#f85149':'#b62324');
        ctx.globalAlpha=i>=ind.sq.completed?0.45:1;
        const bh=Math.abs(q.mom)/maxMom*(hh/2-4);
        ctx.fillRect(x-bw/2, up?midY-bh:midY, bw, Math.max(1,bh));
        ctx.fillStyle=q.squeezeOn?'#d29922':'#484f58';
        ctx.beginPath(); ctx.arc(x,midY,2.2,0,7); ctx.fill();
        ctx.globalAlpha=1; prevMom=q.mom;
      }
    }
  }
  // v8 prior-day POC/VAH/VAL indicator lines: fixed price, all TFs,
  // display-only (not in pickGrabTarget, not in price auto-scale);
  // clipped off-screen with clamped ▲▼ axis tag like drawings
  for (const L of TickEngine.indicatorLines(session && session.priorVP, showPoc, showVa)) {
    const y = Y(L.price);
    const isPoc = L.kind === 'poc';
    const col = isPoc ? '#f0883e' : '#bc8cff';
    if (y >= 0 && y <= plotH) {
      ctx.strokeStyle = col; ctx.lineWidth = isPoc ? 2 : 1.4;
      ctx.setLineDash(isPoc ? [] : [6, 4]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
      const lab = `${L.label} ${L.price.toFixed(2)}`;
      const tw = ctx.measureText(lab).width + 12;
      ctx.fillStyle = isPoc ? '#5a2d0c' : '#35255c';
      ctx.beginPath(); ctx.roundRect(2, y - 10, tw, 20, 4); ctx.fill();
      ctx.fillStyle = col; ctx.fillText(lab, 8, y + 4);
    }
    const ty = Math.max(9, Math.min(plotH - 9, y));
    const arrow = y < 0 ? '▲' : y > plotH ? '▼' : '';
    ctx.fillStyle = isPoc ? '#5a2d0c' : '#35255c';
    ctx.fillRect(plotW + 1, ty - 9, axisW - 2, 18);
    ctx.fillStyle = col; ctx.fillText(arrow + L.price.toFixed(2), plotW + 6, ty + 4);
  }
  // v24 developing today VP lines: synced incrementally to cursor
  // (only replayed ticks, t>=0 = 08:00 Taipei start), display-only,
  // not in pickGrabTarget / auto-scale; labels at right inside plot
  // to avoid colliding with prior-day labels on the left.
  if (showDevVP) {
    const dv = TickEngine.devVpValue(syncDevVp());
    for (const L of TickEngine.devVpLines(dv)) {
      const y = Y(L.price);
      const isPoc = L.kind === 'devpoc';
      if (y >= 0 && y <= plotH) {
        ctx.strokeStyle = DEVVP_COLOR; ctx.lineWidth = isPoc ? 2 : 1.4;
        ctx.setLineDash(isPoc ? [] : [6, 4]);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
        const lab = `${L.label} ${L.price.toFixed(2)}`;
        const tw = ctx.measureText(lab).width + 12;
        ctx.fillStyle = '#042f2e';
        ctx.beginPath(); ctx.roundRect(plotW - tw - 2, y - 10, tw, 20, 4); ctx.fill();
        ctx.fillStyle = DEVVP_COLOR; ctx.fillText(lab, plotW - tw + 4, y + 4);
      }
      const ty = Math.max(9, Math.min(plotH - 9, y));
      const arrow = y < 0 ? '▲' : y > plotH ? '▼' : '';
      ctx.fillStyle = '#042f2e';
      ctx.fillRect(plotW + 1, ty - 9, axisW - 2, 18);
      ctx.fillStyle = DEVVP_COLOR; ctx.fillText(arrow + L.price.toFixed(2), plotW + 6, ty + 4);
    }
  }
  // v5 drawings (data coords -> same place at M1/M5/M15/H1), under order
  // lines; v6: clipped to the plot, they do not affect the price scale
  for (const d of drawings) {
    const sel = d.id === selectedDrawingId;
    const grabbed = gesture && gesture.kind === 'drawing' && gesture.id === d.id;
    if (d.kind === 'hline') {
      const y = Y(d.p);
      if (y >= 0 && y <= plotH) {
        ctx.strokeStyle = grabbed ? '#a5f3fc' : '#39c5cf'; ctx.lineWidth = grabbed ? 4 : sel ? 3 : 1.8;
        ctx.setLineDash([8, 4]);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.setLineDash([]);
        ctx.lineWidth = 1;
        if (sel) { // big centre handle + live price label while dragging
          ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(plotW / 2, y, 8, 0, 7); ctx.fill();
          ctx.strokeStyle = '#0e4a52'; ctx.stroke();
          const lab = d.p.toFixed(2), tw = ctx.measureText(lab).width + 12;
          ctx.fillStyle = '#0e4a52'; ctx.beginPath(); ctx.roundRect(plotW / 2 + 12, y - 10, tw, 20, 4); ctx.fill();
          ctx.fillStyle = '#7ee8f2'; ctx.fillText(lab, plotW / 2 + 18, y + 4);
        }
      }
      // axis tag always shown; clamped to edge with arrow when off-screen
      const ty = Math.max(9, Math.min(plotH - 9, y));
      const arrow = y < 0 ? '▲' : y > plotH ? '▼' : '';
      ctx.fillStyle = '#0e4a52'; ctx.fillRect(plotW + 1, ty - 9, axisW - 2, 18);
      ctx.fillStyle = '#7ee8f2'; ctx.fillText(arrow + d.p.toFixed(2), plotW + 6, ty + 4);
    } else {
      const x1 = X(d.t1), y1 = Y(d.p1), x2 = X(d.t2), y2 = Y(d.p2);
      // ray extension to right edge (or left if drawn right-to-left)
      let xe = x2, ye = y2;
      if (x2 !== x1) {
        const dir = x2 > x1 ? 1 : -1;
        xe = dir > 0 ? plotW : 0;
        ye = y1 + (y2 - y1) * (xe - x1) / (x2 - x1);
      }
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
      ctx.strokeStyle = grabbed ? '#fde68a' : '#e3b341'; ctx.lineWidth = grabbed ? 4 : sel ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(xe, ye); ctx.stroke(); ctx.lineWidth = 1;
      ctx.restore();
      for (const [hx, hy, hp] of [[x1, y1, d.p1], [x2, y2, d.p2]]) {
        if (hx < 0 || hx > plotW || hy < 0 || hy > plotH) continue;
        ctx.fillStyle = sel ? '#fff' : '#e3b341';
        ctx.beginPath(); ctx.arc(hx, hy, sel ? 9 : 5, 0, 7); ctx.fill();
        ctx.strokeStyle = '#0d1117'; ctx.stroke();
        if (sel) { ctx.fillStyle = '#e3b341'; ctx.fillText(hp.toFixed(2), hx + 8, hy - 8); }
      }
    }
  }
  if (pendingTrend) { // first trend point + preview to crosshair
    const x = X(pendingTrend.tMs), y = Y(pendingTrend.price);
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill();
    ctx.strokeStyle = '#e3b341'; ctx.stroke();
    if (crosshair) {
      ctx.strokeStyle = '#e3b341'; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(crosshair.x, crosshair.y); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  // v20 成交線 Tradovate-style trade execution lines, v22 decluttered:
  // ONLY the connector (green profit / red loss / gray flat; open
  // position dashed entry -> current price/time, colored by unrealized
  // PnL) + small buy/sell triangle markers — no permanent text on the
  // chart (PnL/R labels and 買/賣 glyphs removed, they covered
  // candles). Info shows in the hover/tap tooltip (syncTradeTip).
  // Data coordinates (same at every TF), clipped to plot, excluded
  // from y auto-scale, never grabbable (not passed to pickGrabTarget);
  // drawn above candles/indicators/drawings, below last-price and
  // order lines/labels. Hovered/tapped segment is drawn thicker.
  {
    const segs = currentTradeSegs();
    if (segs.length) {
      const marker = (x, y, buy, col) => {
        if (x < -8 || x > plotW + 8 || y < -8 || y > plotH + 8) return;
        ctx.fillStyle = col; ctx.strokeStyle = '#0d1117'; ctx.lineWidth = 1;
        ctx.beginPath();
        if (buy) { ctx.moveTo(x, y - 6); ctx.lineTo(x - 5, y + 4); ctx.lineTo(x + 5, y + 4); }
        else { ctx.moveTo(x, y + 6); ctx.lineTo(x - 5, y - 4); ctx.lineTo(x + 5, y - 4); }
        ctx.closePath(); ctx.fill(); ctx.stroke();
      };
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
      for (const s of segs) {
        const x1 = X(s.t1), y1 = Y(s.p1), x2 = X(s.t2), y2 = Y(s.p2);
        if ((x1 < 0 && x2 < 0) || (x1 > plotW && x2 > plotW)) continue;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = tradeTip && tradeTip.key === tradeSegKey(s) ? 3.5 : 2;
        ctx.setLineDash(s.open ? [6, 4] : []);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
        // entry marker direction = trade side (long 買 / short 賣);
        // exit marker is the opposite side (closed trades only — the
        // open segment's far end is the live price, no exit yet)
        marker(x1, y1, s.side > 0, s.color);
        if (!s.open) marker(x2, y2, s.side < 0, s.color);
      }
      ctx.restore();
    }
    syncTradeTip(segs);
  }
  // last price line + tag
  if (sim && sim.lastPrice != null) {
    const y = Y(sim.lastPrice);
    ctx.strokeStyle = '#58a6ff'; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#1f6feb'; ctx.fillRect(plotW + 1, y - 9, axisW - 2, 18);
    ctx.fillStyle = '#fff'; ctx.fillText(sim.lastPrice.toFixed(2), plotW + 6, y + 4);
  }
  // order / bracket lines with label boxes (draggable)
  ctx.font = 'bold 11.5px sans-serif';
  for (const L of lines) {
    const y = Y(L.price);
    if (y < -20 || y > plotH + 20) continue;
    const dragged = gesture && gesture.kind === 'line' && gesture.line.kind === L.kind;
    ctx.font = dragged ? 'bold 13px sans-serif' : 'bold 11.5px sans-serif';
    ctx.strokeStyle = L.color; ctx.lineWidth = dragged ? 3.5 : 1.8;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.lineWidth = 1;
    const tw = ctx.measureText(L.label).width + 12;
    ctx.fillStyle = L.color;
    ctx.beginPath(); ctx.roundRect(Math.max(2, plotW - tw - 4), y - (dragged ? 12 : 10), tw, dragged ? 24 : 20, 4); ctx.fill();
    ctx.fillStyle = '#0d1117';
    ctx.fillText(L.label, Math.max(8, plotW - tw + 2), y + 4);
    // drag handle grip on left
    if (L.kind !== 'entry') {
      ctx.fillStyle = L.color; ctx.beginPath(); ctx.roundRect(2, y - 10, 18, 20, 4); ctx.fill();
      ctx.fillStyle = '#0d1117'; ctx.fillText('↕', 6, y + 4);
    }
  }
  // v28 order-menu hover preview: dashed semi-transparent bracket
  // (entry/SL/TP) exactly as clicking would place it; labels clamped
  // to plot edge with ▲▼ when off-scale; not in auto-scale (extra
  // above only takes real order lines), never a grab target.
  if (orderPreview) {
    const pv = orderPreview;
    const pvLines = [
      { price: pv.price, color: '#58a6ff',
        label: `預覽 ${pv.side > 0 ? '買入' : '賣出'}${pv.type === 'limit' ? '限價' : '觸價'} @ ${pv.price.toFixed(2)} ×${pv.qty}` }
    ];
    if (pv.sl != null) pvLines.push({ price: pv.sl, color: '#f85149',
      label: `預覽 停損 @ ${pv.sl.toFixed(2)} −US$${pv.riskUsd.toFixed(0)}` });
    if (pv.tp != null) pvLines.push({ price: pv.tp, color: '#3fb950',
      label: `預覽 停利 @ ${pv.tp.toFixed(2)} +US$${pv.rewardUsd.toFixed(0)}` });
    ctx.font = 'bold 11.5px sans-serif';
    ctx.globalAlpha = 0.8;
    for (const L of pvLines) {
      const y = Y(L.price);
      if (y >= 0 && y <= plotH) {
        ctx.strokeStyle = L.color; ctx.lineWidth = 1.8; ctx.setLineDash([7, 5]);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 1;
      }
      const arrow = y < 10 ? '▲' : y > plotH - 10 ? '▼' : '';
      const lab = arrow + L.label;
      const ly = Math.max(10, Math.min(plotH - 10, y));
      const tw = ctx.measureText(lab).width + 12;
      ctx.fillStyle = '#161b22';
      ctx.beginPath(); ctx.roundRect(Math.max(2, plotW - tw - 4), ly - 10, tw, 20, 4); ctx.fill();
      ctx.strokeStyle = L.color; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = L.color;
      ctx.fillText(lab, Math.max(8, plotW - tw + 2), ly + 4);
    }
    ctx.globalAlpha = 1;
  }
  ctx.font = '11px sans-serif';
  // crosshair
  if (crosshair && crosshair.x <= plotW && crosshair.y <= plotH) {
    const { x, y } = crosshair;
    ctx.strokeStyle = '#484f58'; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.setLineDash([]);
    const p = priceAtY(y), t = view.tMin + x / plotW * (view.tMax - view.tMin);
    ctx.fillStyle = '#30363d'; ctx.fillRect(plotW + 1, y - 9, axisW - 2, 18);
    ctx.fillStyle = '#e6edf3'; ctx.fillText(p.toFixed(2), plotW + 6, y + 4);
    const lab = `${dayLabel(t)} ${fmtClock(t).slice(0, 5)}`;
    const tw = ctx.measureText(lab).width + 10;
    ctx.fillStyle = '#30363d'; ctx.fillRect(Math.min(x, plotW - tw), plotH + 2, tw, 18);
    ctx.fillStyle = '#e6edf3'; ctx.fillText(lab, Math.min(x, plotW - tw) + 5, plotH + 15);
  }
}
function priceAtY(y) {
  const p = view.pMin + (view.plotH - y) / view.plotH * (view.pMax - view.pMin);
  return Math.round(p / 0.25) * 0.25;
}
function timeAtX(x) { // snap drawing times to whole minutes (clean across TFs)
  return Math.round((view.tMin + x / view.plotW * (view.tMax - view.tMin)) / 60000) * 60000;
}

/* ---------- click-to-place (v21: buy/sell menu) ---------- */
function clickPlace(price, sideSign) {
  if (!sim) return;
  sim.riskBudget = +$('riskBudget').value || 200;
  const qty = Math.max(1, Math.floor(+$('qty').value || 1));
  // choosing from the menu replaces any working order (Tradovate-like)
  if (sim.orders.length && !sim.position && !sim.locked && !sim.ended) {
    sim.cancelOrder(sim.orders[0].id);
    logLine(`[${fmtClock(simNowMs)}] 以新掛單取代原掛單`);
  }
  const r = sim.placeClickOrder({
    side: sideSign, price, qty,
    slPts: +$('slPts').value || 0,
    tpPts: +$('tpPts').value || 0
  });
  if (!r.ok) { logLine('⚠ ' + r.error); refresh(); return; }
  const o = r.order;
  logLine(`[${fmtClock(simNowMs)}] 圖上掛單：${o.side > 0 ? '買' : '賣'}${o.type === 'limit' ? '限價' : '觸價'} @ ${o.price.toFixed(2)} ×${o.qty}` +
    (o.sl ? `，停損 ${o.sl.toFixed(2)}` : '') + (o.tp ? `，停利 ${o.tp.toFixed(2)}` : '') + '（拖線可改價）');
  refresh();
}
/* Why chart orders are currently blocked, or null. Menu still opens so
   the reason is visible where the user tapped (options disabled). */
function orderMenuGuard() {
  if (!sim || sim.lastPrice == null) return '尚無報價，無法掛單';
  if (sim.locked) return '當日已鎖定停手（' + sim.lockReason + '）';
  if (sim.ended) return '本日已結束，可重跑或開新的一天';
  if (sim.position) return '已有持倉，先全部出場再下新單';
  return null;
}
function clearOrderPreview() {
  if (!orderPreview) return;
  orderPreview = null;
  if (session && sim) draw();
}
/* v28: hover/focus on 買入/賣出 previews the exact bracket a click
   would place (same frozen price, sl/tp inputs, qty input). Guarded
   states (position/day-lock/ended/no quote) never preview. */
function showOrderPreview(sideSign) {
  if (!orderMenu || !sim || !session || orderMenuGuard()) {
    clearOrderPreview(); return;
  }
  orderPreview = TickEngine.previewBracket({
    side: sideSign, price: orderMenu.price, lastPrice: sim.lastPrice,
    slPts: +$('slPts').value || 0, tpPts: +$('tpPts').value || 0,
    qty: Math.max(1, Math.floor(+$('qty').value || 1)),
    symbol: session.symbol
  });
  draw();
}
function closeOrderMenu() {
  orderMenu = null;
  clearOrderPreview();
  const m = $('orderMenu'); if (m) m.style.display = 'none';
}
/* Open buy/sell menu at chart point p. Price is frozen at open — that
   frozen price is the order price even if replay keeps running. */
function openOrderMenu(p) {
  const m = $('orderMenu'); if (!m || !sim) return;
  hideTradeTip();
  const price = priceAtY(p.y);
  orderMenu = { price };
  orderPreview = null; // preview only on hover/focus of an option
  const last = sim.lastPrice;
  const sl = +$('slPts').value || 0, tp = +$('tpPts').value || 0;
  const typeOf = sgn => (sgn > 0 ? price <= last : price >= last) ? '限價' : '觸價';
  $('orderMenuPrice').textContent =
    `掛單價 ${price.toFixed(2)}（現價 ${last != null ? last.toFixed(2) : '—'}）`;
  const guard = orderMenuGuard();
  $('orderMenuReason').textContent = guard || '';
  $('orderMenuReason').style.display = guard ? 'block' : 'none';
  const buy = $('orderMenuBuy'), sell = $('orderMenuSell');
  buy.innerHTML = `買入${typeOf(1)} @ ${price.toFixed(2)}<small>停損 ${sl} 點 · 停利 ${tp} 點</small>`;
  sell.innerHTML = `賣出${typeOf(-1)} @ ${price.toFixed(2)}<small>停損 ${sl} 點 · 停利 ${tp} 點</small>`;
  buy.disabled = !!guard; sell.disabled = !!guard;
  const cv = $('chart');
  const wrapW = cv.clientWidth || 390, wrapH = cv.clientHeight || 420;
  m.style.left = Math.max(8, Math.min(p.x, wrapW - 256)) + 'px';
  m.style.top = Math.max(8, Math.min(p.y, wrapH - 208)) + 'px';
  m.style.display = 'block';
}

/* ---------- UI refresh ---------- */
function refresh() {
  draw();
  $('clock').textContent = fmtClock(simNowMs) + ' 台北';
  updateSegProgress();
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
      (o.sl ? `，停損 ${o.sl.toFixed(2)}` : '') + (o.tp ? `，停利 ${o.tp.toFixed(2)}` : '') + '（拖曳圖上線改價）';
  } else $('orderInfo').textContent = sim && sim.position ? '持倉中（停損/停利線可拖曳，停損可拖過進場價保本）' : '無掛單 — 點圖、右鍵或長按選買入或賣出';
  if (sim) {
    const bs = sim.buttonState();
    $('btnBuyMkt').disabled = !bs.canBuy;
    $('btnSellMkt').disabled = !bs.canSell;
    $('btnFlatAll').disabled = !bs.canFlatten;
    $('orderHint').textContent = bs.hint;
  }
  updateDayRiskUI();
  updateH1TrendBadge();
  updateIndUI();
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
function loadHist() {
  try {
    const v = JSON.parse(storageGet(HIST_KEY));
    if (!Array.isArray(v)) return [];
    return v.filter(h => h && typeof h === 'object').map(h => ({
      ...h,
      symbol: typeof h.symbol === 'string' ? h.symbol : '?',
      trades: Array.isArray(h.trades) ? h.trades.filter(t => t && typeof t === 'object') : [],
      realizedUsd: Number.isFinite(h.realizedUsd) ? h.realizedUsd : 0,
      totalR: Number.isFinite(h.totalR) ? h.totalR : 0
    }));
  } catch { return []; }
}
function finishSession() {
  if (sessionSaved || !sim) return; sessionSaved = true;
  const hist = loadHist();
  const totalR = sim.trades.reduce((a, t) => a + (t.r || 0), 0);
  hist.push({
    at: new Date().toISOString(), symbol: session.symbol,
    sessionType: 'chain',
    reveal: revealed ? decodeReveal(session.reveal) : null,
    trades: sim.trades, realizedUsd: sim.realizedUsd, totalR,
    drawings: JSON.parse(TickEngine.serializeDrawings(drawings)),
    dayRiskSettings: { ...dayRisk },
    locked: sim.locked, lockReason: sim.lockReason
  });
  localStorage.setItem(HIST_KEY, JSON.stringify(hist));
  logLine(`本日結束：${sim.trades.length} 筆，${fmtUsd(sim.realizedUsd)}，${totalR >= 0 ? '+' : ''}${totalR.toFixed(2)}R`);
  renderHist();
}
function renderHist() {
  try { renderHistInner(); }
  catch { try { $('stats').textContent = '歷史紀錄讀取失敗（不影響練習）'; } catch {} }
}
function renderHistInner() {
  const hist = loadHist();
  const all = hist.flatMap(h => h.trades);
  const wins = all.filter(t => t.usd > 0).length;
  const totUsd = hist.reduce((a, h) => a + h.realizedUsd, 0);
  const totR = hist.reduce((a, h) => a + h.totalR, 0);
  const segStats = TickEngine.SEGMENT_ORDER.map(t => {
    const ts = all.filter(x => x.entrySegment === t);
    if (!ts.length) return null;
    const u = ts.reduce((a, x) => a + x.usd, 0);
    return `${TickEngine.SESSION_TYPES[t].label} ${ts.length}筆 ${fmtUsd(u)}`;
  }).filter(Boolean).join(' · ');
  $('stats').textContent = hist.length
    ? `${hist.length} 場/日 · ${all.length} 筆 · 勝率 ${all.length ? Math.round(wins / all.length * 100) : 0}% · 累計 ${fmtUsd(totUsd)} · ${totR >= 0 ? '+' : ''}${totR.toFixed(2)}R` +
      (segStats ? `（進場時段：${segStats}）` : '')
    : '尚無紀錄';
  $('histTable').querySelector('tbody').innerHTML = hist.slice(-8).reverse().map(h =>
    `<tr><td>${h.symbol} ${TickEngine.sessionTypeLabel(TickEngine.sessionTypeOf(h))}${h.reveal ? ' ' + h.reveal.split(' ')[1] : '（盲測）'}</td><td>${h.trades.length}</td>` +
    `<td class="${h.realizedUsd >= 0 ? 'pos' : 'neg'}">${fmtUsd(h.realizedUsd)}</td><td>${h.totalR >= 0 ? '+' : ''}${h.totalR.toFixed(2)}</td></tr>`).join('');
}

/* ---------- zoom / pan helpers ---------- */
function zoomAt(factor, centerT) {
  const span = view.tMax - view.tMin;
  const newSpan = Math.min(5 * 24 * 3600e3, Math.max(5 * 60e3, span * factor));
  const c = centerT != null ? centerT : (view.tMin + view.tMax) / 2;
  const ratio = (c - view.tMin) / span;
  view.tMin = c - ratio * newSpan; view.tMax = view.tMin + newSpan;
  draw();
}
function jumpToNow() {
  const span = view.tMax - view.tMin;
  view.tMax = simNowMs + 15 * 60e3; view.tMin = view.tMax - span;
  follow = true; $('btnFollow').classList.add('active');
  draw();
}

/* ---------- events ---------- */
function bind() {
  $('btnPlay').onclick = () => {
    if (simNowMs >= durationMs) { resetSim(); sessionSaved = false; }
    playing = !playing; $('btnPlay').textContent = playing ? '⏸ 暫停' : '▶ 播放';
  };
  document.querySelectorAll('.spd').forEach(b => b.onclick = () => {
    speed = +b.dataset.speed;
    document.querySelectorAll('.spd').forEach(x => x.classList.toggle('active', x === b));
  });
  const applyTf = () => document.querySelectorAll('.tf').forEach(x =>
    x.classList.toggle('active', +x.dataset.tf === tfMin));
  applyTf();
  document.querySelectorAll('.tf').forEach(b => b.onclick = () => {
    tfMin = +b.dataset.tf;
    localStorage.setItem(TF_KEY, tfMin);
    applyTf();
    // v6: each timeframe gets its default span (M1 90m/M5 6h/M15 24h/H1 72h)
    // anchored at the right edge; v5 only widened, so M5 inherited H1's
    // 72h span and candles stayed minimum-width. Replay/orders/position/
    // PnL/drawings untouched.
    const nv = TickEngine.tfSwitchView(view, tfMin);
    view.tMin = nv.tMin; view.tMax = nv.tMax;
    updateIndUI(); draw();
  });
  const setTool = t => {
    tool = t; pendingTrend = null; closeOrderMenu(); hideTradeTip();
    document.querySelectorAll('.tool').forEach(x => x.classList.toggle('active', x.dataset.tool === t));
    updateDrawHint(); draw();
  };
  document.querySelectorAll('.tool').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  $('btnDelDrawing').onclick = () => {
    const d = selectedDrawing(); if (!d) return;
    drawings = drawings.filter(x => x.id !== d.id);
    selectedDrawingId = null; saveDrawings(); updateDrawHint();
    logLine('已刪除選取的畫線'); draw();
  };
  $('btnClearDrawings').onclick = () => {
    if (!drawings.length) return;
    if (!confirm(`確定清除本日全部 ${drawings.length} 條畫線？`)) return;
    drawings = []; selectedDrawingId = null; pendingTrend = null;
    saveDrawings(); updateDrawHint(); logLine('已清除全部畫線'); draw();
  };
  updateDrawHint();
  $('btnStepTick').onclick = () => { if (cursor < ticks.length) advanceTo(ticks[cursor][0]); };
  $('btnStep10').onclick = () => advanceTo(simNowMs + 10000);
  $('btnNew').onclick = () => { newSession().catch(e => showLoadError(loadStage, e)); };
  const applyMarket = () => document.querySelectorAll('.mkt').forEach(x =>
    x.classList.toggle('active', x.dataset.market === marketPref));
  applyMarket();
  document.querySelectorAll('.mkt').forEach(b => b.onclick = () => {
    if (b.dataset.market === marketPref && session) return;
    marketPref = TickEngine.parseMarketPref(b.dataset.market);
    try { localStorage.setItem(MARKET_KEY, marketPref); } catch {}
    applyMarket();
    newSession().catch(e => showLoadError(loadStage, e));
  });
  $('btnRestart').onclick = () => { resetSim(); sessionSaved = false; $('revealInfo').textContent = revealed ? decodeReveal(session.reveal) : ''; };
  $('btnReveal').onclick = () => { revealed = true; $('revealInfo').textContent = decodeReveal(session.reveal); updateVpChips(); draw(); };
  updateVpChips();
  $('chipPoc').onclick = () => { showPoc = !showPoc; localStorage.setItem(POC_KEY, showPoc ? '1' : '0'); updateVpChips(); draw(); };
  $('chipVa').onclick = () => { showVa = !showVa; localStorage.setItem(VA_KEY, showVa ? '1' : '0'); updateVpChips(); draw(); };
  $('chipH1Trend').onclick = () => { showH1Trend = !showH1Trend; localStorage.setItem(H1_TREND_KEY, showH1Trend ? '1' : '0'); updateH1TrendBadge(); };
  updateH1TrendBadge();
  const indChip=(id,get,set,key)=>{ $(id).onclick=()=>{ set(!get()); localStorage.setItem(key,get()?'1':'0'); indCache.key=''; updateIndUI(); draw(); }; };
  indChip('chipST',()=>showST,v=>showST=v,ST_KEY);
  indChip('chipSQ',()=>showSQ,v=>showSQ=v,SQ_KEY);
  indChip('chipSMC',()=>showSMC,v=>showSMC=v,SMC_KEY);
  indChip('chipMA',()=>showMA,v=>showMA=v,MA_KEY);
  indChip('chipVWAP',()=>showVWAP,v=>showVWAP=v,VWAP_KEY);
  // v25 collapsible indicator explanations (default collapsed)
  const helpBtn = $('btnIndHelp'), helpPanel = $('indHelp');
  const setHelp = open => {
    if (helpPanel) helpPanel.style.display = open ? '' : 'none';
    if (helpBtn) { helpBtn.classList.toggle('active', open);
      helpBtn.textContent = open ? '說明 ▲' : '說明 ▼';
      helpBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  };
  if (helpBtn) helpBtn.onclick = () =>
    setHelp(!helpPanel || helpPanel.style.display === 'none');
  const helpClose = $('btnIndHelpClose');
  if (helpClose) helpClose.onclick = () => setHelp(false);
  setHelp(false);
  indChip('chipDevVp',()=>showDevVP,v=>showDevVP=v,DEVVP_KEY);
  $('chipTradeLines').onclick = () => {
    showTradeLines = !showTradeLines;
    if (!showTradeLines) hideTradeTip();
    try { localStorage.setItem(TRADE_LINE_KEY, showTradeLines ? '1' : '0'); } catch {}
    updateIndUI(); draw();
  };
  $('smcScope').onchange = () => {
    smcScope = TickEngine.parseSmcScopePref($('smcScope').value);
    localStorage.setItem(SMC_SCOPE_KEY, smcScope);
    indCache.key=''; updateIndUI(); draw();
  };
  updateIndUI();
  const zoomCenter = () => Math.max(view.tMin, Math.min(view.tMax, simNowMs));
  $('btnZoomIn').onclick = () => zoomAt(0.6, zoomCenter());
  $('btnZoomOut').onclick = () => zoomAt(1.7, zoomCenter());
  $('btnResetView').onclick = () => {
    view.tMax = simNowMs + 15 * 60e3;
    view.tMin = view.tMax - TickEngine.defaultSpanMs(tfMin);
    follow = true; $('btnFollow').classList.add('active');
    draw();
  };
  $('btnFollow').onclick = () => {
    follow = !follow;
    $('btnFollow').classList.toggle('active', follow);
    if (follow) jumpToNow();
  };
  $('btnNow').onclick = jumpToNow;
  $('modeHint').textContent = '掛限價/觸價單：點圖、右鍵或長按圖表價格位置，選買入或賣出（買：現價下=限價、上=觸價；賣：現價上=限價、下=觸價）';
  $('orderMenuBuy').onclick = () => { if (orderMenu) { const pr = orderMenu.price; closeOrderMenu(); clickPlace(pr, 1); } };
  $('orderMenuSell').onclick = () => { if (orderMenu) { const pr = orderMenu.price; closeOrderMenu(); clickPlace(pr, -1); } };
  $('orderMenuCancel').onclick = () => closeOrderMenu();
  // v28 hover/focus preview (desktop; touch tap places directly as
  // before — no touch handler, so tap placement is never delayed)
  for (const [id, sgn] of [['orderMenuBuy', 1], ['orderMenuSell', -1]]) {
    const btn = $(id);
    btn.addEventListener('mouseenter', () => showOrderPreview(sgn));
    btn.addEventListener('mouseleave', clearOrderPreview);
    btn.addEventListener('focus', () => showOrderPreview(sgn));
    btn.addEventListener('blur', clearOrderPreview);
  }
  $('orderMenu').addEventListener('mouseleave', clearOrderPreview);
  $('slPts').oninput = () => {
    const sl = +$('slPts').value || 0;
    if (sl > 0) $('tpPts').value = sl * 2;
    updateQtyInfo();
  };
  $('riskBudget').oninput = updateQtyInfo;
  // v9 day-risk controls: toggles + amounts apply immediately, persist,
  // and recompute the lock on the live sim (unlock / tighten-lock).
  updateDayRiskUI();
  $('chipDayStop').onclick = () =>
    applyDayRisk({ ...dayRisk, dayStopEnabled: !dayRisk.dayStopEnabled }, '日風控設定已更新');
  $('chipDayProfit').onclick = () =>
    applyDayRisk({ ...dayRisk, dayProfitEnabled: !dayRisk.dayProfitEnabled }, '日風控設定已更新');
  const dayRiskAmount = (inputId, field, label) => {
    const el = $(inputId);
    const v = TickEngine.validDayRiskAmount(el.value);
    if (v == null) {
      el.value = dayRisk[field];
      $('dayRiskHint').textContent = `${label}金額需大於 0，已回復 US$${dayRisk[field]}（設定未變更）。`;
      updateDayRiskUI();
      return;
    }
    $('dayRiskHint').textContent = '改金額或按啟用／已取消即時生效並記住：鎖定中取消該邊、或把門檻放寬到目前損益之外，會解除鎖定可繼續交易；把門檻收緊到目前損益之內，會立即鎖定停手（平倉＋取消掛單）。';
    applyDayRisk({ ...dayRisk, [field]: v }, '日風控設定已更新');
  };
  $('dayStopUsd').onchange = () => dayRiskAmount('dayStopUsd', 'dayStopUsd', '日停損');
  $('dayProfitUsd').onchange = () => dayRiskAmount('dayProfitUsd', 'dayProfitUsd', '日獲利');
  $('btnProfit300').onclick = () =>
    applyDayRisk({ ...dayRisk, dayProfitEnabled: true, dayProfitUsd: 300 }, '日獲利已設為 +US$300（早期）');
  const drainEvents = before => {
    for (let i = before; i < sim.events.length; i++)
      logLine(`[${fmtClock(sim.events[i].tMs)}] ${sim.events[i].text}`);
  };
  const marketEntry = sideSign => {
    if (!sim) return;
    sim.riskBudget = +$('riskBudget').value || 200;
    const before = sim.events.length;
    const r = sim.placeMarketBracket(sideSign,
      Math.max(1, Math.floor(+$('qty').value || 1)),
      +$('slPts').value || 0, +$('tpPts').value || 0);
    if (!r.ok) { logLine('⚠ ' + r.error); refresh(); return; }
    drainEvents(before);
    logLine(`[${fmtClock(simNowMs)}] ${sideSign > 0 ? '買入' : '賣出'}市價成交 @ ${r.fillPrice.toFixed(2)}，停損/停利線可拖曳`);
    refresh();
  };
  $('btnBuyMkt').onclick = () => marketEntry(1);
  $('btnSellMkt').onclick = () => marketEntry(-1);
  $('btnFlatAll').onclick = () => {
    if (!sim) return;
    const before = sim.events.length;
    const r = sim.flattenAll();
    drainEvents(before);
    if (!r.trade && !r.cancelled) logLine('無持倉也無掛單');
    refresh();
  };
  $('btnExport').onclick = () => {
    const payload = JSON.stringify({
      history: loadHist(),
      drawingsBySession: loadAllDrawings(),
      dayRiskSettings: { ...dayRisk }
    }, null, 1);
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'tick-practice-history.json'; a.click(); URL.revokeObjectURL(a.href);
  };
  $('btnClear').onclick = () => { if (confirm('確定清除全部練習歷史？')) { localStorage.removeItem(HIST_KEY); renderHist(); } };

  const cv = $('chart');
  const posOf = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  // tap (no drag) action per tool: draw a line/point, or place an order.
  // Used for taps on empty chart AND taps that land on an existing line
  // without dragging, so drawing near an existing line still works.
  const tapAction = p => {
    if (tool === 'hline') {
      const d = TickEngine.makeHLine(priceAtY(p.y));
      if (d) {
        drawings.push(d); selectedDrawingId = d.id;
        saveDrawings(); updateDrawHint();
        logLine(`畫水平線 @ ${d.p.toFixed(2)}（所有週期顯示，直接拖線可移動）`);
        draw();
      }
    } else if (tool === 'trend') {
      const pt = { tMs: timeAtX(p.x), price: priceAtY(p.y) };
      if (!pendingTrend) { pendingTrend = pt; updateDrawHint(); draw(); }
      else {
        const d = TickEngine.makeTrend(pendingTrend.tMs, pendingTrend.price, pt.tMs, pt.price);
        pendingTrend = null;
        if (d) {
          drawings.push(d); selectedDrawingId = d.id;
          saveDrawings();
          logLine(`畫趨勢線 ${d.p1.toFixed(2)} → ${d.p2.toFixed(2)}（所有週期顯示，直接拖線可移動）`);
        }
        updateDrawHint(); draw();
      }
    } else {
      selectedDrawingId = null; updateDrawHint();
      // v22: tap on/near a trade line or marker shows its info tooltip
      // instead of the order menu (order/drawing-line grabs already
      // took priority in pointerdown, so drags are unaffected);
      // tap elsewhere hides the tooltip and opens the menu as before
      const hit = tradeLineHit(p, 16);
      if (hit) { showTradeTip(hit, p, true); return; }
      hideTradeTip();
      openOrderMenu(p); // v21: choose 買入/賣出 every time, never silently long
    }
  };
  // finish an interrupted drawing drag (pinch/cancel): keep + persist a
  // real move, revert a mere touch so tap semantics stay clean
  const settleDrawingGesture = () => {
    if (!gesture || gesture.kind !== 'drawing') return;
    const d = drawings.find(x => x.id === gesture.id);
    if (d && !gesture.moved) Object.assign(d, JSON.parse(JSON.stringify(gesture.orig)));
    if (gesture.moved) { saveDrawings(); updateDrawHint(); }
  };
  cv.addEventListener('contextmenu', e => {
    e.preventDefault(); // Tradovate-like: right-click = buy/sell menu
    if (tool !== 'cursor') return;
    const p = posOf(e);
    if (p.x <= view.plotW && p.y <= view.plotH) openOrderMenu(p);
  });
  cv.addEventListener('pointerdown', e => {
    if (e.button === 2) return; // right-click handled by contextmenu
    const p = posOf(e);
    if (orderMenu) { closeOrderMenu(); return; } // tap outside closes, consumed
    hideTradeTip(); // drag/pan/pinch starts clean; tap-on-line re-shows on release
    pointers.set(e.pointerId, p);
    cv.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      settleDrawingGesture(); dragFreeze = null;
      if (gesture && gesture.longPressTimer) clearTimeout(gesture.longPressTimer);
      const [a, b] = [...pointers.values()];
      gesture = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), span: view.tMax - view.tMin, midT: view.tMin + ((a.x + b.x) / 2) / view.plotW * (view.tMax - view.tMin) };
      return;
    }
    /* v7: grab in ANY tool mode (right after drawing the tool is still
       hline/trend — v6 required switching to cursor first, so dragging
       the fresh line just panned). 24px body / 28px endpoint targets;
       nearest wins, order lines win when closer. A press that doesn't
       drag falls back to the tap action on release. */
    const grab = TickEngine.pickGrabTarget(drawings, orderLines(), view, p.x, p.y);
    if (grab && grab.kind === 'order') {
      gesture = { kind: 'line', line: grab.line, moved: false,
        offsetPx: view.Y(grab.line.price) - p.y,
        scale0: { pMin: view.pMin, pMax: view.pMax, plotH: view.plotH } };
      dragFreeze = { pMin: view.pMin, pMax: view.pMax };
      draw(); return;
    }
    if (grab && grab.kind === 'drawing') {
      const hit = drawings.find(d => d.id === grab.id);
      selectedDrawingId = hit.id; updateDrawHint();
      gesture = {
        kind: 'drawing', id: hit.id, endpoint: grab.endpoint, moved: false,
        startX: p.x, startY: p.y, startT: timeAtX(p.x), startP: priceAtY(p.y),
        scale0: { pMin: view.pMin, pMax: view.pMax, plotH: view.plotH },
        spanMs: view.tMax - view.tMin,
        orig: JSON.parse(JSON.stringify(hit))
      };
      dragFreeze = { pMin: view.pMin, pMax: view.pMax };
      draw(); return;
    }
    gesture = { kind: 'pan', startX: p.x, startY: p.y, tMin: view.tMin, tMax: view.tMax, moved: false };
    // touch long-press (~500ms, no move) opens the same buy/sell menu
    if (tool === 'cursor' && p.x <= view.plotW && p.y <= view.plotH) {
      const g = gesture;
      g.longPressTimer = setTimeout(() => {
        if (gesture === g && !g.moved && pointers.size === 1) {
          g.longPressed = true;
          openOrderMenu({ x: g.startX, y: g.startY });
        }
      }, 500);
    }
  });
  cv.addEventListener('pointermove', e => {
    const p = posOf(e);
    crosshair = p;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (!gesture) {
      // v22 hover: desktop pointer (no buttons) near a trade segment
      // or marker shows its tooltip + highlights it; moving away hides
      if (tool === 'cursor' && !orderMenu && !e.buttons && e.pointerType !== 'touch') {
        const hit = tradeLineHit(p, 8);
        if (hit) {
          tradeTip = { key: tradeSegKey(hit.seg), x: p.x, y: p.y, pinned: false,
            tMs: view.tMin + hit.nx / view.plotW * (view.tMax - view.tMin),
            price: priceAtY(hit.ny) };
        } else if (tradeTip) hideTradeTip();
      }
      draw(); return;
    }
    if (gesture.kind === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 0) {
        const newSpan = Math.min(5 * 24 * 3600e3, Math.max(5 * 60e3, gesture.span * gesture.dist / dist));
        const ratio = (gesture.midT - view.tMin) / (view.tMax - view.tMin);
        view.tMin = gesture.midT - ratio * newSpan; view.tMax = view.tMin + newSpan;
      }
      draw(); return;
    }
    if (gesture.kind === 'line') {
      gesture.moved = true;
      const s0 = gesture.scale0, targetY = p.y + gesture.offsetPx;
      const raw = s0.pMin + (s0.plotH - targetY) / s0.plotH * (s0.pMax - s0.pMin);
      const price = Math.round(raw / 0.25) * 0.25;
      if (gesture.line.kind === 'order') { if (sim.orders[0]) sim.modifyOrderPrice(sim.orders[0].id, price); }
      else sim.modifyBracket(gesture.line.kind, price);
      // pulled past the plot edge: expand the frozen display range just
      // enough to keep the line visible (mapping above stays on scale0,
      // so reversing resumes 1:1 without re-grabbing)
      if (dragFreeze && price > 0) {
        const margin = (dragFreeze.pMax - dragFreeze.pMin) * 0.04;
        if (price > dragFreeze.pMax - margin) dragFreeze.pMax = price + margin;
        if (price < dragFreeze.pMin + margin) dragFreeze.pMin = price - margin;
      }
      refresh(); return;
    }
    if (gesture.kind === 'drawing') {
      const d = drawings.find(x => x.id === gesture.id);
      if (d) {
        if (Math.hypot(p.x - gesture.startX, p.y - gesture.startY) > 6) gesture.moved = true;
        const s0 = gesture.scale0;
        const dtMs = Math.round((p.x - gesture.startX) / view.plotW * gesture.spanMs / 60000) * 60000;
        const dp = -(p.y - gesture.startY) / s0.plotH * (s0.pMax - s0.pMin);
        Object.assign(d, TickEngine.applyDrawingDrag(gesture.orig, gesture.endpoint, dtMs, dp));
      }
      draw(); return;
    }
    if (gesture.kind === 'pan') {
      const dx = p.x - gesture.startX;
      if (Math.abs(dx) > 6 || Math.abs(p.y - gesture.startY) > 6) {
        gesture.moved = true;
        if (gesture.longPressTimer) { clearTimeout(gesture.longPressTimer); gesture.longPressTimer = null; }
      }
      if (gesture.moved) {
        const dt = -dx / view.plotW * (gesture.tMax - gesture.tMin);
        view.tMin = gesture.tMin + dt; view.tMax = gesture.tMax + dt;
        if (follow) { follow = false; $('btnFollow').classList.remove('active'); }
      }
      draw();
    }
  });
  const endPointer = e => {
    const p = posOf(e);
    pointers.delete(e.pointerId);
    if (gesture && gesture.longPressTimer) { clearTimeout(gesture.longPressTimer); gesture.longPressTimer = null; }
    if (!gesture) return;
    if (gesture.kind === 'drawing') {
      if (gesture.moved) {
        saveDrawings(); updateDrawHint();
        const d = drawings.find(x => x.id === gesture.id);
        if (d) logLine(d.kind === 'hline'
          ? `水平線移到 ${d.p.toFixed(2)}`
          : `趨勢線移到 ${d.p1.toFixed(2)} → ${d.p2.toFixed(2)}`);
        draw();
      } else {
        // press without drag on a line: revert, then tap semantics —
        // draw modes add a line/point here, cursor mode just selects
        settleDrawingGesture();
        if (tool !== 'cursor' && p.x <= view.plotW && p.y <= view.plotH) tapAction({ x: gesture.startX, y: gesture.startY });
        else draw();
      }
    }
    if (gesture.kind === 'pan' && !gesture.moved && !gesture.longPressed && p.x <= view.plotW && p.y <= view.plotH) tapAction(p);
    if (pointers.size === 0) { gesture = null; if (dragFreeze) { dragFreeze = null; refresh(); } }
  };
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); if (gesture && gesture.longPressTimer) clearTimeout(gesture.longPressTimer); settleDrawingGesture(); if (!pointers.size) { gesture = null; dragFreeze = null; } draw(); });
  cv.addEventListener('pointerleave', e => {
    crosshair = null;
    // touch fires leave after tap-up: keep the tap-pinned tooltip
    if (!(tradeTip && tradeTip.pinned && e && e.pointerType === 'touch')) hideTradeTip();
    draw();
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const p = posOf(e);
    const centerT = view.tMin + p.x / view.plotW * (view.tMax - view.tMin);
    zoomAt(e.deltaY > 0 ? 1.2 : 0.83, centerT);
  }, { passive: false });
  window.addEventListener('resize', draw);
  if (typeof document.addEventListener === 'function')
    document.addEventListener('pointerdown', e => {
      if (!orderMenu) return;
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('#orderMenu')) return;
      if (t === cv) return; // canvas handler closes (and consumes) itself
      closeOrderMenu();
    });
  window.addEventListener('keydown', e => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawing() &&
        !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
      drawings = drawings.filter(x => x.id !== selectedDrawingId);
      selectedDrawingId = null; saveDrawings(); updateDrawHint(); draw();
    }
    if (e.key === 'Escape') { const hp = $('indHelp');
      if (orderMenu) closeOrderMenu();
      else if (hp && hp.style.display !== 'none') { hp.style.display = 'none';
        const hb = $('btnIndHelp'); if (hb) { hb.classList.remove('active'); hb.textContent = '說明 ▼'; } }
      else if (tradeTip) { hideTradeTip(); draw(); } else setTool('cursor'); }
  });
}

async function initLoad() {
  try {
    if (!sessions.length) await loadSessions();
    await newSession();
  } catch (e) { showLoadError(loadStage, e); }
}
(async () => {
  requestAnimationFrame(frame); // animation loop starts regardless of load outcome
  const rb = $('btnRetryLoad');
  if (rb) rb.onclick = () => { initLoad(); };
  try { bind(); } catch (e) { showLoadError('初始化', e); }
  try { renderHist(); } catch { /* history must never block loading */ }
  await initLoad();
})();
