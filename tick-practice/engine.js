/* Tick practice matching engine. Pure logic, no DOM. UMD for browser + node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TickEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var SPECS = {
    NQ: { micro: 'MNQ', dollarPerPt: 2, slippage: 1.0, tick: 0.25 },
    ES: { micro: 'MES', dollarPerPt: 5, slippage: 0.25, tick: 0.25 },
    XAUUSD: { micro: 'MGC', dollarPerPt: 10, slippage: 0.10, tick: 0.10 }
  };
  /* v26 market selector: 全部/NQ/ES/XAUUSD pool filter + no immediate repeat */
  var MARKET_FILTERS = ['all', 'NQ', 'ES', 'XAUUSD'];
  function parseMarketPref(v) { return MARKET_FILTERS.indexOf(v) >= 0 ? v : 'all'; }
  function marketPool(sessions, market) {
    var m = parseMarketPref(market);
    return (sessions || []).filter(function (x) { return m === 'all' || x.symbol === m; });
  }
  function pickSession(sessions, market, currentId, rnd) {
    var pool = marketPool(sessions, market);
    if (!pool.length) return null;
    var cands = pool.length > 1 ? pool.filter(function (x) { return x.id !== currentId; }) : pool;
    if (!cands.length) cands = pool;
    var r = typeof rnd === 'function' ? rnd() : Math.random();
    return cands[Math.min(cands.length - 1, Math.floor(r * cands.length))];
  }

  /* v16 chained practice day: ONE blind day = same market, same date,
     three segments in sequence, fully continuous (asia 08:00 Taipei ->
     07:30 London incl. midday, euro 07:30-11:00 London, overlap
     06:00-09:30 ET ending at US open). No skipped interval: replay runs
     08:00 Taipei straight through to the US open; position/working
     orders carry across segment boundaries.
     SESSION_TYPES keeps per-segment labels/windows (also used to label
     legacy v14 single-segment history records). */
  var SESSION_TYPES = {
    euro: { label: '歐盤', window: '歐盤 07:30–11:00 London', startMin: 450,
      endLabel: '11:00' },
    asia: { label: '亞盤', window: '亞盤 08:00 台北→07:30 London', startMin: 480,
      endLabel: '07:30' },
    overlap: { label: '歐美重疊', window: '歐美重疊 06:00–09:30 ET', startMin: 360,
      endLabel: '09:30' },
    chain: { label: '三時段串聯', window: '亞盤→歐盤→歐美重疊（一日串聯）', startMin: 480,
      endLabel: '09:30' }
  };
  var SEGMENT_ORDER = ['asia', 'euro', 'overlap'];
  function sessionTypeOf(x) {
    var t = x && (typeof x === 'string' ? x : x.sessionType);
    return SESSION_TYPES[t] ? t : 'euro'; // legacy sessions/logs = euro
  }
  function sessionTypeLabel(t) {
    if (t === 'all') return '全部';
    return SESSION_TYPES[sessionTypeOf(t)].label;
  }
  /* Segment containing tMs (ms from Asia start), or null outside the
     day. Segments are contiguous: asia.endMs === euro.startMs and
     euro.endMs === overlap.startMs. */
  function segmentAt(segments, tMs) {
    if (!segments) return null;
    for (var i = 0; i < segments.length; i++)
      if (tMs >= segments[i].startMs && tMs < segments[i].endMs) return segments[i];
    return null;
  }
  function segmentTypeAt(segments, tMs) {
    var seg = segmentAt(segments, tMs);
    return seg ? seg.type : null;
  }
  /* Chart markers for a chained day: [tMs, label, color]. */
  function chainMarkers(segments) {
    var by = {};
    (segments || []).forEach(function (sg) { by[sg.type] = sg; });
    var out = [];
    if (by.asia) {
      out.push([by.asia.startMs, '08:00 台北', '#58a6ff']);
      out.push([by.asia.startMs + 90 * 60e3, '09:30 陸股開盤', '#d29922']);
    }
    if (by.euro) {
      out.push([by.euro.startMs, '歐盤 07:30', '#58a6ff']);
      out.push([by.euro.startMs + 30 * 60e3, '08:00 London 開盤', '#d29922']);
    }
    if (by.overlap) {
      out.push([by.overlap.startMs, '06:00 ET', '#58a6ff']);
      out.push([by.overlap.startMs + 150 * 60e3, '08:30 數據', '#d29922']);
      out.push([by.overlap.endMs, '09:30 美股開盤', '#f85149']);
    }
    return out;
  }

  /* v9 day-risk settings: daily stop / daily profit thresholds, each
     adjustable and independently cancellable. Amounts are positive US$;
     invalid amounts fall back to the previous/default value so a bad
     input can never break the engine or silently disable a side. */
  var DAY_RISK_DEFAULTS = {
    dayStopEnabled: true, dayStopUsd: 400,
    dayProfitEnabled: true, dayProfitUsd: 500
  };
  function validDayRiskAmount(v) {
    var n = typeof v === 'string' ? Number(v.trim()) : Number(v);
    return isFinite(n) && n > 0 ? Math.min(n, 1000000) : null;
  }
  function normalizeDayRiskSettings(input, fallback) {
    var fb = fallback || DAY_RISK_DEFAULTS;
    var src = input || {};
    var stop = validDayRiskAmount(src.dayStopUsd);
    var profit = validDayRiskAmount(src.dayProfitUsd);
    return {
      dayStopEnabled: src.dayStopEnabled != null ? !!src.dayStopEnabled : !!fb.dayStopEnabled,
      dayStopUsd: stop != null ? stop : fb.dayStopUsd,
      dayProfitEnabled: src.dayProfitEnabled != null ? !!src.dayProfitEnabled : !!fb.dayProfitEnabled,
      dayProfitUsd: profit != null ? profit : fb.dayProfitUsd
    };
  }
  function serializeDayRiskSettings(settings) {
    return JSON.stringify(normalizeDayRiskSettings(settings));
  }
  function parseDayRiskSettings(stored) {
    if (!stored) return normalizeDayRiskSettings(null);
    try { return normalizeDayRiskSettings(JSON.parse(stored)); }
    catch (e) { return normalizeDayRiskSettings(null); }
  }
  function dayRiskStatusText(settings) {
    var s = normalizeDayRiskSettings(settings);
    return (s.dayStopEnabled ? '日停損 −US$' + s.dayStopUsd : '日停損已取消') +
      '／' + (s.dayProfitEnabled ? '日獲利 +US$' + s.dayProfitUsd : '日獲利已取消');
  }

  function Sim(symbol, opts) {
    opts = opts || {};
    this.symbol = symbol;
    this.spec = SPECS[symbol];
    this.riskBudget = opts.riskBudget != null ? opts.riskBudget : 200;
    // v9 settings, with legacy opts still honored (dayLossLimit is the
    // signed negative threshold, dayProfitTarget the positive one;
    // null in either legacy field means that side is cancelled).
    var legacy = {};
    if (opts.dayLossLimit !== undefined) {
      legacy.dayStopEnabled = opts.dayLossLimit != null;
      if (opts.dayLossLimit != null) legacy.dayStopUsd = Math.abs(opts.dayLossLimit);
    }
    if (opts.dayProfitTarget !== undefined) {
      legacy.dayProfitEnabled = opts.dayProfitTarget != null;
      if (opts.dayProfitTarget != null) legacy.dayProfitUsd = opts.dayProfitTarget;
    }
    this.dayRisk = normalizeDayRiskSettings(opts.dayRisk || legacy);
    this.dayLossLimit = this.dayRisk.dayStopEnabled ? -this.dayRisk.dayStopUsd : null;
    this.dayProfitTarget = this.dayRisk.dayProfitEnabled ? this.dayRisk.dayProfitUsd : null;
    this.sessionEndMs = opts.sessionEndMs != null ? opts.sessionEndMs : 3.5 * 3600 * 1000;
    this.sessionEndLabel = opts.sessionEndLabel || '09:30';
    this.segments = opts.segments || null; // chained day segments (contiguous)
    this.orders = [];        // working entry orders
    this.position = null;    // {side:+1/-1, qty, entry, sl, tp, initialRiskUsd, entryTimeMs}
    this.realizedUsd = 0;
    this.trades = [];        // closed trades
    this.events = [];        // human-readable event log entries {tMs, text}
    this.locked = false;
    this.ended = false;
    this.lockReason = '';
    this.lastPrice = null;
    this.lastTimeMs = 0;
    this._oid = 1;
  }

  Sim.prototype.log = function (tMs, text) { this.events.push({ tMs: tMs, text: text }); };
  Sim.prototype.segmentOf = function (tMs) { return segmentTypeAt(this.segments, tMs); };

  Sim.prototype.autoQty = function (stopDistancePts) {
    if (!stopDistancePts || stopDistancePts <= 0) return { qty: 1, riskUsd: 0, exceeds: false };
    var per = stopDistancePts * this.spec.dollarPerPt;
    var qty = Math.floor(this.riskBudget / per);
    if (qty < 1) return { qty: 1, riskUsd: per, exceeds: per > this.riskBudget };
    return { qty: qty, riskUsd: qty * per, exceeds: false };
  };

  Sim.prototype.placeOrder = function (o) {
    if (this.locked) return { ok: false, error: '當日已鎖定（' + this.lockReason + '）' };
    if (this.position) return { ok: false, error: '已有持倉，先平倉再下新單' };
    if (this.orders.length) return { ok: false, error: '已有掛單，先取消再下新單' };
    if (!(o.qty >= 1)) return { ok: false, error: '口數需 ≥ 1' };
    if (o.type !== 'market' && !(o.price > 0)) return { ok: false, error: '掛單價不正確' };
    var order = {
      id: this._oid++, side: o.side, type: o.type, price: o.price || null,
      qty: o.qty, sl: o.sl || null, tp: o.tp || null
    };
    if (o.type === 'market') {
      if (this.lastPrice == null) return { ok: false, error: '尚無報價' };
      var fill = this.lastPrice + o.side * this.spec.slippage;
      this.openPosition(order, fill, this.lastTimeMs, '市價成交');
      return { ok: true, filled: true, fillPrice: fill };
    }
    this.orders.push(order);
    this.log(this.lastTimeMs, (o.side > 0 ? '買進' : '賣出') + (o.type === 'limit' ? '限價' : '觸價') +
      '掛單 @ ' + o.price.toFixed(2) + ' ×' + o.qty);
    return { ok: true, order: order };
  };

  Sim.prototype.cancelOrder = function (id) {
    var n = this.orders.length;
    this.orders = this.orders.filter(function (o) { return o.id !== id; });
    if (this.orders.length < n) this.log(this.lastTimeMs, '取消掛單');
    return this.orders.length < n;
  };

  Sim.prototype.openPosition = function (order, fillPrice, tMs, how) {
    var riskPts = order.sl ? Math.abs(fillPrice - order.sl) : 0;
    this.position = {
      side: order.side, qty: order.qty, entry: fillPrice,
      sl: order.sl, tp: order.tp, entryTimeMs: tMs,
      entrySegment: this.segmentOf(tMs),
      initialRiskUsd: riskPts * this.spec.dollarPerPt * order.qty
    };
    this.orders = [];
    this.log(tMs, how + '：' + (order.side > 0 ? '多' : '空') + ' ' + this.spec.micro +
      ' ×' + order.qty + ' @ ' + fillPrice.toFixed(2) +
      (order.sl ? '，停損 ' + order.sl.toFixed(2) : '') +
      (order.tp ? '，停利 ' + order.tp.toFixed(2) : ''));
  };

  Sim.prototype.closePosition = function (fillPrice, tMs, reason) {
    var p = this.position; if (!p) return null;
    var pts = (fillPrice - p.entry) * p.side;
    var usd = pts * this.spec.dollarPerPt * p.qty;
    this.realizedUsd += usd;
    var trade = {
      side: p.side, qty: p.qty, entry: p.entry, exit: fillPrice,
      entryTimeMs: p.entryTimeMs, exitTimeMs: tMs, pts: pts, usd: usd,
      entrySegment: p.entrySegment || null, exitSegment: this.segmentOf(tMs),
      r: p.initialRiskUsd > 0 ? usd / p.initialRiskUsd : null, reason: reason
    };
    this.trades.push(trade);
    this.position = null;
    this.log(tMs, '平倉（' + reason + '）@ ' + fillPrice.toFixed(2) + '，' +
      (pts >= 0 ? '+' : '') + pts.toFixed(2) + ' 點 / ' +
      (usd >= 0 ? '+US$' : '-US$') + Math.abs(usd).toFixed(0) +
      (trade.r != null ? ' / ' + (trade.r >= 0 ? '+' : '') + trade.r.toFixed(2) + 'R' : ''));
    return trade;
  };

  Sim.prototype.flatten = function (reason) {
    if (!this.position || this.lastPrice == null) return null;
    var fill = this.lastPrice - this.position.side * this.spec.slippage;
    return this.closePosition(fill, this.lastTimeMs, reason || '手動平倉');
  };

  Sim.prototype.unrealizedUsd = function () {
    if (!this.position || this.lastPrice == null) return 0;
    return (this.lastPrice - this.position.entry) * this.position.side *
      this.spec.dollarPerPt * this.position.qty;
  };

  Sim.prototype.dayPnlUsd = function () { return this.realizedUsd + this.unrealizedUsd(); };

  /* Breach reason under current settings, or null. PnL basis is the
     existing day PnL (realized + unrealized), unchanged from v8 —
     only the thresholds / enabled flags are configurable in v9.
     A cancelled side never breaches. */
  Sim.prototype.dayLockBreach = function () {
    var pnl = this.dayPnlUsd(), s = this.dayRisk;
    if (s.dayStopEnabled && pnl <= -s.dayStopUsd)
      return '日虧損達 US$' + s.dayStopUsd + '，停手';
    if (s.dayProfitEnabled && pnl >= s.dayProfitUsd)
      return '日獲利達 US$' + s.dayProfitUsd + '，收工';
    return null;
  };
  Sim.prototype.checkDayLock = function (tMs) {
    if (this.locked) return;
    var reason = this.dayLockBreach();
    if (reason) {
      if (this.position) this.flatten('日鎖定平倉');
      this.orders = [];
      this.locked = true; this.lockReason = reason;
      this.log(tMs, '🔒 ' + reason);
    }
  };
  /* v9: apply new day-risk settings mid-session and recompute the lock
     immediately. Disabling the breached side, or moving its threshold
     beyond current PnL, unlocks so trading can resume; tightening a
     threshold past current PnL engages the lock (flatten + cancel,
     same as a tick-triggered lock). Returns the resulting state. */
  Sim.prototype.setDayRiskSettings = function (settings, tMs) {
    var wasLocked = this.locked;
    this.dayRisk = normalizeDayRiskSettings(settings, this.dayRisk);
    this.dayLossLimit = this.dayRisk.dayStopEnabled ? -this.dayRisk.dayStopUsd : null;
    this.dayProfitTarget = this.dayRisk.dayProfitEnabled ? this.dayRisk.dayProfitUsd : null;
    var t = tMs != null ? tMs : this.lastTimeMs;
    var reason = this.ended ? null : this.dayLockBreach();
    if (reason) {
      if (!wasLocked) {
        if (this.position) this.flatten('日鎖定平倉');
        this.orders = [];
        this.locked = true; this.lockReason = reason;
        this.log(t, '🔒 ' + reason + '（日風控設定變更後觸發）');
      } else {
        this.lockReason = reason;
      }
    } else if (wasLocked && !this.ended) {
      this.locked = false; this.lockReason = '';
      this.log(t, '🔓 日風控設定變更：已解除日鎖定，可繼續交易（' +
        dayRiskStatusText(this.dayRisk) + '）');
    }
    return { settings: this.dayRisk, locked: this.locked,
             lockReason: this.lockReason, unlocked: wasLocked && !this.locked,
             newlyLocked: !wasLocked && this.locked };
  };

  /* Process one tick. tMs = ms from Asia start (chained day, continuous
     08:00 Taipei -> 09:30 ET; normal fills throughout, incl. midday). */
  Sim.prototype.onTick = function (tMs, price) {
    this.lastPrice = price; this.lastTimeMs = tMs;

    // auto-flat only at final segment end (09:30 ET US open)
    if (tMs >= this.sessionEndMs) {
      this.ended = true;
      if (this.position) this.flatten(this.sessionEndLabel + ' 自動平倉');
      if (this.orders.length) { this.orders = []; this.log(tMs, this.sessionEndLabel + ' 取消未成交掛單'); }
      return;
    }
    if (this.locked) return;

    // working entry orders (carry across segment boundaries)
    if (!this.position && this.orders.length) {
      var o = this.orders[0];
      var fill = null, how = '';
      if (o.type === 'limit') {
        if ((o.side > 0 && price <= o.price) || (o.side < 0 && price >= o.price)) {
          fill = o.price;
          how = '限價成交';
        }
      } else if (o.type === 'stop') {
        if ((o.side > 0 && price >= o.price) || (o.side < 0 && price <= o.price)) {
          fill = price + o.side * this.spec.slippage;
          how = '觸價成交（含滑價）';
        }
      }
      if (fill != null) this.openPosition(o, fill, tMs, how);
    }

    // bracket exits (OCO: first hit closes, other implicitly cancelled)
    if (this.position) {
      var p = this.position;
      if (p.sl != null && ((p.side > 0 && price <= p.sl) || (p.side < 0 && price >= p.sl))) {
        this.closePosition(price - p.side * this.spec.slippage, tMs, '停損');
      } else if (p.tp != null && ((p.side > 0 && price >= p.tp) || (p.side < 0 && price <= p.tp))) {
        this.closePosition(p.tp, tMs, '停利');
      }
    }

    this.checkDayLock(tMs);
  };

  /* v3: big-button market entry with bracket attached.
     Replaces (cancels) any working order first; rejected while position open. */
  Sim.prototype.placeMarketBracket = function (side, qty, slPts, tpPts) {
    if (this.locked) return { ok: false, error: '當日已鎖定（' + this.lockReason + '）' };
    if (this.ended) return { ok: false, error: '本日已結束（' + this.sessionEndLabel + ' 美股開盤平倉）' };
    if (this.position) return { ok: false, error: '已有持倉，先全部出場再下新單' };
    if (this.lastPrice == null) return { ok: false, error: '尚無報價' };
    if (!(qty >= 1)) return { ok: false, error: '口數需 ≥ 1' };
    var replaced = false;
    if (this.orders.length) { this.orders = []; replaced = true; this.log(this.lastTimeMs, '市價進場前先取消原掛單'); }
    var fill = this.lastPrice + side * this.spec.slippage;
    var r = this.placeOrder({
      side: side, type: 'market', qty: qty,
      sl: slPts > 0 ? fill - side * slPts : null,
      tp: tpPts > 0 ? fill + side * tpPts : null
    });
    if (r.ok) r.replacedOrder = replaced;
    return r;
  };

  /* v3: Tradovate flatten-all = close position at market + cancel working order. */
  Sim.prototype.flattenAll = function () {
    var cancelled = this.orders.length;
    if (cancelled) { this.orders = []; this.log(this.lastTimeMs, '全部出場：取消掛單'); }
    var trade = this.position ? this.flatten('全部出場') : null;
    return { cancelled: cancelled, trade: trade };
  };

  /* v3: enable/disable state for the big 買入/賣出/全部出場 buttons. */
  Sim.prototype.buttonState = function () {
    if (this.locked) return { canBuy: false, canSell: false, canFlatten: false, hint: '當日已鎖定停手（' + this.lockReason + '）' };
    if (this.ended) return { canBuy: false, canSell: false, canFlatten: false, hint: '本日已結束（' + this.sessionEndLabel + ' 美股開盤平倉），可重跑或開新的一天' };
    if (this.lastPrice == null) return { canBuy: false, canSell: false, canFlatten: false, hint: '尚無報價' };
    if (this.position) return { canBuy: false, canSell: false, canFlatten: true, hint: '持倉中：買入/賣出停用（不加碼、不反手），要離場按「全部出場」；停損/停利線可直接拖曳' };
    if (this.orders.length) return { canBuy: true, canSell: true, canFlatten: true, hint: '有掛單中：按買入/賣出會先取消掛單再市價進場；「全部出場」只取消掛單' };
    return { canBuy: true, canSell: true, canFlatten: false, hint: '買入/賣出＝立即市價進場並自動掛停損停利；或點圖／右鍵／長按選買入或賣出掛限價/觸價單' };
  };

  /* Tradovate-like click placement: type inferred from side vs last price.
     Buy at/below last = limit, above = stop; Sell at/above = limit, below = stop. */
  function clickOrderType(side, price, lastPrice) {
    if (side > 0) return price <= lastPrice ? 'limit' : 'stop';
    return price >= lastPrice ? 'limit' : 'stop';
  }
  /* v28 hover preview of the click bracket: EXACTLY what
     placeClickOrder would place (same type inference, same SL/TP
     offsets) without touching sim state. Returns null when the
     inputs could not place an order. */
  function previewBracket(o) {
    if (!o || (o.side !== 1 && o.side !== -1)) return null;
    if (!(o.price > 0) || o.lastPrice == null) return null;
    var spec = SPECS[o.symbol]; if (!spec) return null;
    var slPts = o.slPts > 0 ? o.slPts : 0;
    var tpPts = o.tpPts > 0 ? o.tpPts : 0;
    var qty = Math.max(1, Math.floor(o.qty || 1));
    return {
      side: o.side, type: clickOrderType(o.side, o.price, o.lastPrice),
      price: o.price, qty: qty,
      sl: slPts ? o.price - o.side * slPts : null,
      tp: tpPts ? o.price + o.side * tpPts : null,
      riskUsd: slPts * spec.dollarPerPt * qty,
      rewardUsd: tpPts * spec.dollarPerPt * qty
    };
  }
  Sim.prototype.placeClickOrder = function (o) {
    if (this.lastPrice == null) return { ok: false, error: '尚無報價' };
    if (!(o.price > 0)) return { ok: false, error: '掛單價不正確' };
    var type = clickOrderType(o.side, o.price, this.lastPrice);
    var slPts = o.slPts > 0 ? o.slPts : 0;
    var tpPts = o.tpPts > 0 ? o.tpPts : 0;
    return this.placeOrder({
      side: o.side, type: type, price: o.price, qty: o.qty,
      sl: slPts ? o.price - o.side * slPts : null,
      tp: tpPts ? o.price + o.side * tpPts : null
    });
  };

  /* Dragging the working entry line moves SL/TP with it, keeping offsets. */
  Sim.prototype.modifyOrderPrice = function (id, price) {
    for (var i = 0; i < this.orders.length; i++) {
      var o = this.orders[i];
      if (o.id === id) {
        var delta = price - o.price;
        o.price = price;
        if (o.sl != null) o.sl += delta;
        if (o.tp != null) o.tp += delta;
        // crossing the last price flips limit<->stop, like a real trigger order
        if (this.lastPrice != null) o.type = clickOrderType(o.side, o.price, this.lastPrice);
        return true;
      }
    }
    return false;
  };
  /* Independent SL/TP drag, pre-fill (working order) or post-fill (position).
     SL may be dragged across entry (breakeven / lock-in) after fill. */
  Sim.prototype.modifyBracket = function (kind, price) {
    if (!(price > 0)) return false;
    if (this.position) { this.position[kind] = price; return true; }
    if (this.orders.length) { this.orders[0][kind] = price; return true; }
    return false;
  };

  /* Decode prior-days context candles (delta-varint base64, see build/add_context.py).
     Returns [{t,o,h,l,c}] with t = ms relative to session start (negative). */
  function decodeContext(b64) {
    var raw;
    if (typeof atob === 'function') raw = atob(b64);
    else raw = Buffer.from(b64, 'base64').toString('binary');
    var bytes = new Uint8Array(raw.length);
    for (var k = 0; k < raw.length; k++) bytes[k] = raw.charCodeAt(k);
    var i = 0;
    function rv() { var shift = 0, val = 0; while (true) { var x = bytes[i++]; val += (x & 0x7f) * Math.pow(2, shift); if (!(x & 0x80)) return val; shift += 7; } }
    function rz() { var z = rv(); return z % 2 === 0 ? z / 2 : -(z + 1) / 2; }
    var out = [];
    var t = rz(), o = rz();
    var h = o + rv(), l = o - rv(), c = o + rz();
    out.push({ t: t, o: o / 1000, h: h / 1000, l: l / 1000, c: c / 1000 });
    var prevT = t, prevC = c;
    while (i < bytes.length) {
      t = prevT + rv() * 60000;
      o = prevC + rz(); h = o + rv(); l = o - rv(); c = o + rz();
      out.push({ t: t, o: o / 1000, h: h / 1000, l: l / 1000, c: c / 1000 });
      prevT = t; prevC = c;
    }
    return out;
  }

  /* Aggregate 1m context candles + live session ticks into tfMin bars.
     t is ms relative to session start 07:30 London, so wall-clock minute
     = 450 + t/60000. Buckets align to Europe/London wall-clock boundaries:
     bucket start t satisfies (450 + t/60000) % tfMin === 0. For M1/M5/M15
     (tfMin divides 450) this equals floor(t/step)*step; for H1 buckets start
     at t = -30min, +30min, +90min... i.e. 07:00, 08:00, 09:00 London.
     ctxCandles: [{t,o,h,l,c}] 1m, ticks: [[tMs,price]...], cursor: ticks consumed. */
  var SESSION_START_MIN = 450; // euro 07:30 London (legacy default)
  function bucketStart(tMs, tfMin, startMin) {
    var step = tfMin * 60000;
    var off = (startMin != null ? startMin : SESSION_START_MIN) * 60000;
    return Math.floor((tMs + off) / step) * step - off;
  }
  function aggregateCandles(ctxCandles, ticks, cursor, tfMin, startMin) {
    var map = new Map();
    function put(t, o, h, l, c) {
      var k = bucketStart(t, tfMin, startMin);
      var x = map.get(k);
      if (!x) { x = { t: k, o: o, h: h, l: l, c: c }; map.set(k, x); }
      if (h > x.h) x.h = h;
      if (l < x.l) x.l = l;
      x.c = c;
    }
    for (var i = 0; i < ctxCandles.length; i++) {
      var c = ctxCandles[i]; put(c.t, c.o, c.h, c.l, c.c);
    }
    var n = Math.min(cursor, ticks.length);
    for (var j = 0; j < n; j++) put(ticks[j][0], ticks[j][1], ticks[j][1], ticks[j][1], ticks[j][1]);
    return Array.from(map.values()).sort(function (a, b) { return a.t - b.t; });
  }

  /* v5 drawings: stored in DATA coordinates (tMs relative to session
     start 07:30 London + price), never pixels or timeframe buckets, so a
     line drawn on H1 renders at the same time/price on M1/M5/M15 and
     vice versa, across pan/zoom and during replay.
     hline: {id, kind:'hline', p}
     trend: {id, kind:'trend', t1, p1, t2, p2} (segment + ray to the right) */
  var _did = 1;
  function makeHLine(price) {
    if (!(price > 0)) return null;
    return { id: 'd' + (_did++), kind: 'hline', p: price };
  }
  function makeTrend(t1, p1, t2, p2) {
    if (!(p1 > 0) || !(p2 > 0) || !isFinite(t1) || !isFinite(t2)) return null;
    if (t1 === t2 && p1 === p2) return null;
    return { id: 'd' + (_did++), kind: 'trend', t1: t1, p1: p1, t2: t2, p2: p2 };
  }
  function trendPriceAt(d, tMs) {
    if (d.kind !== 'trend' || d.t2 === d.t1) return null;
    return d.p1 + (d.p2 - d.p1) * (tMs - d.t1) / (d.t2 - d.t1);
  }
  /* Hit test in data coords. tolPrice/tolTimeMs come from pixel tolerance
     converted through the current view, so touch targets stay ~constant
     in pixels at any zoom/timeframe. Returns nearest drawing or null. */
  function hitDrawing(drawings, tMs, price, tolPrice, tolTimeMs) {
    var best = null, bestScore = Infinity;
    for (var i = 0; i < drawings.length; i++) {
      var d = drawings[i], score = null;
      if (d.kind === 'hline') {
        var dp = Math.abs(price - d.p);
        if (dp <= tolPrice) score = dp / tolPrice;
      } else if (d.kind === 'trend') {
        // distance point->segment in tolerance-normalized coords,
        // segment extended as a ray beyond the second point (rightward
        // in time direction of p1->p2)
        var ax = d.t1 / tolTimeMs, ay = d.p1 / tolPrice;
        var bx = d.t2 / tolTimeMs, by = d.p2 / tolPrice;
        var px = tMs / tolTimeMs, py = price / tolPrice;
        var dx = bx - ax, dy = by - ay;
        var len2 = dx * dx + dy * dy;
        var u = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        if (u < 0) u = 0; // ray: clamp only at first endpoint
        var qx = ax + u * dx, qy = ay + u * dy;
        var dist = Math.hypot(px - qx, py - qy);
        if (dist <= 1) score = dist;
      }
      if (score != null && score < bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  function moveDrawing(d, dtMs, dPrice) {
    if (d.kind === 'hline') { d.p += dPrice; }
    else { d.t1 += dtMs; d.t2 += dtMs; d.p1 += dPrice; d.p2 += dPrice; }
    return d;
  }
  function moveTrendEndpoint(d, which, tMs, price) {
    if (d.kind !== 'trend' || !(price > 0)) return false;
    if (which === 1) { d.t1 = tMs; d.p1 = price; }
    else { d.t2 = tMs; d.p2 = price; }
    return true;
  }
  /* v7 grab picking (bug fix: 「線畫好之後，就不能移動了」). v6 only
     grabbed drawings in cursor mode with a 14px tolerance, but after
     drawing the tool stays in hline/trend mode, so dragging the line
     just panned the chart (and a tap added another line); a finger
     landing 20px off the line also missed. Now picking is in PIXELS
     with generous touch targets, mode-independent (app calls this in
     every tool mode; a tap that doesn't drag still draws/places):
       order line / drawing body: 24px, trend endpoint: 28px.
     Nearest candidate wins; order lines win ties and win whenever they
     are closer, so bracket dragging is never stolen by a drawing.
     Returns {kind:'order',line,distPx} | {kind:'drawing',id,endpoint,
     distPx} | null (null = empty chart: pan / tap action). */
  var GRAB_TOL_PX = 24, ENDPOINT_TOL_PX = 28;
  function drawingPixelDistance(d, view, x, y) {
    var a = dataToView(view, d.kind === 'hline' ? view.tMin : d.t1, d.kind === 'hline' ? d.p : d.p1);
    if (d.kind === 'hline') return Math.abs(a.y - y);
    var b = dataToView(view, d.t2, d.p2);
    // segment extended as ray beyond second point (same as rendering)
    var dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    var u = len2 > 0 ? ((x - a.x) * dx + (y - a.y) * dy) / len2 : 0;
    if (u < 0) u = 0;
    return Math.hypot(x - (a.x + u * dx), y - (a.y + u * dy));
  }
  function pickGrabTarget(drawings, orderLines, view, x, y) {
    if (x < 0 || x > view.plotW || y < 0 || y > view.plotH) return null;
    var best = null;
    var consider = function (cand) {
      if (!best || cand.distPx < best.distPx ||
          (cand.distPx === best.distPx && cand.kind === 'order')) best = cand;
    };
    (orderLines || []).forEach(function (L) {
      if (L.kind === 'entry') return;
      var dist = Math.abs(dataToView(view, view.tMin, L.price).y - y);
      if (dist <= GRAB_TOL_PX) consider({ kind: 'order', line: L, distPx: dist });
    });
    (drawings || []).forEach(function (d) {
      var body = drawingPixelDistance(d, view, x, y);
      var endpoint = 0, eff = body;
      if (d.kind === 'trend') {
        var a = dataToView(view, d.t1, d.p1), b = dataToView(view, d.t2, d.p2);
        var d1 = Math.hypot(a.x - x, a.y - y), d2 = Math.hypot(b.x - x, b.y - y);
        if (Math.min(d1, d2) <= ENDPOINT_TOL_PX) {
          endpoint = d1 <= d2 ? 1 : 2;
          eff = Math.min(body, Math.min(d1, d2));
        }
      }
      if (body <= GRAB_TOL_PX || endpoint)
        consider({ kind: 'drawing', id: d.id, endpoint: endpoint, distPx: eff });
    });
    return best;
  }
  /* Apply a drag delta to a copy of the original drawing (grab offset is
     preserved, the line doesn't jump to the finger). Endpoint drags move
     only that endpoint, also by delta. */
  function applyDrawingDrag(orig, endpoint, dtMs, dPrice) {
    var d = JSON.parse(JSON.stringify(orig));
    if (endpoint && d.kind === 'trend') {
      if (endpoint === 1) { d.t1 += dtMs; d.p1 += dPrice; }
      else { d.t2 += dtMs; d.p2 += dPrice; }
    } else moveDrawing(d, dtMs, dPrice);
    return d;
  }
  function serializeDrawings(drawings) {
    return JSON.stringify(drawings.map(function (d) {
      return d.kind === 'hline'
        ? { id: d.id, kind: 'hline', p: d.p }
        : { id: d.id, kind: 'trend', t1: d.t1, p1: d.p1, t2: d.t2, p2: d.p2 };
    }));
  }
  function deserializeDrawings(json) {
    var arr;
    try { arr = JSON.parse(json); } catch (e) { return []; }
    if (!Array.isArray(arr)) return [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i];
      if (!d || typeof d.id !== 'string') continue;
      if (d.kind === 'hline' && d.p > 0) out.push({ id: d.id, kind: 'hline', p: +d.p });
      else if (d.kind === 'trend' && d.p1 > 0 && d.p2 > 0 && isFinite(d.t1) && isFinite(d.t2))
        out.push({ id: d.id, kind: 'trend', t1: +d.t1, p1: +d.p1, t2: +d.t2, p2: +d.p2 });
      var n = parseInt(String(d.id).slice(1), 10);
      if (isFinite(n) && n >= _did) _did = n + 1;
    }
    return out;
  }
  /* View mapping helpers (pure): data <-> pixel for a given view.
     Timeframe only changes the view span, never the data coords, so
     viewToData(dataToView(pt)) roundtrips identically at M1/M5/M15/H1. */
  function dataToView(view, tMs, price) {
    return {
      x: (tMs - view.tMin) / (view.tMax - view.tMin) * view.plotW,
      y: view.plotH - (price - view.pMin) / (view.pMax - view.pMin) * view.plotH
    };
  }
  function viewToData(view, x, y) {
    return {
      tMs: view.tMin + x / view.plotW * (view.tMax - view.tMin),
      price: view.pMin + (view.plotH - y) / view.plotH * (view.pMax - view.pMin)
    };
  }
  /* v6 view scale (bug fix): drawings must NOT enter the price auto-scale.
     v5 forced every drawing price into pMin/pMax, so a support line drawn
     on H1 ~600pt away pinned the y-range forever: zooming x never enlarged
     candles vertically and entry/SL/TP stayed a few px apart. Likewise the
     TF switch only widened the x-span, so M5 inherited H1's 72h span and
     candle width stayed clamped at minimum. Fixes: price range from
     visible candles + order/last prices only (drawings clip off-screen),
     and each timeframe gets a sensible default span on switch. */
  function defaultSpanMs(tfMin) {
    if (tfMin >= 60) return 72 * 3600e3;
    if (tfMin >= 15) return 24 * 3600e3;
    if (tfMin >= 5) return 6 * 3600e3;
    return 90 * 60e3;
  }
  /* View after switching timeframe: default span for the new TF, anchored
     at the current right edge so pan/follow position is preserved. */
  function tfSwitchView(view, tfMin) {
    return { tMin: view.tMax - defaultSpanMs(tfMin), tMax: view.tMax };
  }
  /* Price auto-scale: visible candles + extraPrices (order lines, last
     price) only. Drawings are deliberately not a parameter. */
  function priceRangeForView(candles, view, tfMin, extraPrices) {
    var stepMs = tfMin * 60000, pMin = Infinity, pMax = -Infinity;
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i];
      if (c.t + stepMs < view.tMin || c.t > view.tMax) continue;
      if (c.l < pMin) pMin = c.l;
      if (c.h > pMax) pMax = c.h;
    }
    var ex = extraPrices || [];
    for (var j = 0; j < ex.length; j++) {
      if (ex[j] == null || !isFinite(ex[j])) continue;
      if (ex[j] < pMin) pMin = ex[j];
      if (ex[j] > pMax) pMax = ex[j];
    }
    if (!isFinite(pMin)) return null;
    if (pMax - pMin < 1) { pMax += 0.5; pMin -= 0.5; }
    var pad = (pMax - pMin) * 0.10;
    return { pMin: pMin - pad, pMax: pMax + pad };
  }

  /* v8 prior-day volume profile indicator lines. Computed offline
     (build/add_prior_vp.py): prior US regular session 09:30-16:00 ET,
     Dukascopy CFD tick volume (not CME), bin NQ 5pt / ES 1pt / XAUUSD 1pt.
     Indicator lines are display-only: app never passes them to
     pickGrabTarget or priceRangeForView, so they cannot be grabbed,
     dragged, deleted, or pin the auto-scale. */
  function indicatorLines(priorVP, showPoc, showVa) {
    var out = [];
    if (!priorVP) return out;
    if (showVa && isFinite(priorVP.vah))
      out.push({ kind: 'vah', price: priorVP.vah, label: '前日VAH' });
    if (showPoc && isFinite(priorVP.poc))
      out.push({ kind: 'poc', price: priorVP.poc, label: '前日POC' });
    if (showVa && isFinite(priorVP.val))
      out.push({ kind: 'val', price: priorVP.val, label: '前日VAL' });
    return out;
  }
  /* v20 Tradovate-style trade execution lines: one straight connector
     per completed trade from entry point (entryTimeMs, entry) to exit
     point (exitTimeMs, exit), green when usd>0, red when usd<0, gray
     when exactly 0; plus, while a position is open, a live segment
     from the entry point to (lastTimeMs, lastPrice) colored by the
     current unrealized PnL. Pure data coordinates (ms + price), so the
     app renders them identically at M1/M5/M15/H1; display-only — app
     never passes them to pickGrabTarget or priceRangeForView, so they
     cannot be grabbed or pin the auto-scale. Partial exits would each
     be their own trade record, hence their own segment. */
  var TRADE_LINE_COLORS = { win: '#3fb950', loss: '#f85149', flat: '#8b949e' };
  function tradeLineTone(usd) { return usd > 0 ? 'win' : usd < 0 ? 'loss' : 'flat'; }
  function tradeLineSegments(trades, position, lastPrice, lastTimeMs, dollarPerPt) {
    var out = [];
    (trades || []).forEach(function (t) {
      if (!t || !isFinite(t.entryTimeMs) || !isFinite(t.exitTimeMs) ||
          !isFinite(t.entry) || !isFinite(t.exit) || !isFinite(t.usd)) return;
      var tone = tradeLineTone(t.usd);
      out.push({ open: false, side: t.side, qty: t.qty,
        t1: t.entryTimeMs, p1: t.entry, t2: t.exitTimeMs, p2: t.exit,
        pts: t.pts, usd: t.usd, r: t.r != null ? t.r : null,
        tone: tone, color: TRADE_LINE_COLORS[tone] });
    });
    if (position && lastPrice != null && isFinite(lastPrice) &&
        isFinite(position.entryTimeMs) && isFinite(position.entry)) {
      var pts = (lastPrice - position.entry) * position.side;
      var usd = pts * (dollarPerPt || 0) * (position.qty || 1);
      var tone2 = tradeLineTone(usd);
      out.push({ open: true, side: position.side, qty: position.qty,
        t1: position.entryTimeMs, p1: position.entry,
        t2: lastTimeMs, p2: lastPrice,
        pts: pts, usd: usd,
        r: position.initialRiskUsd > 0 ? usd / position.initialRiskUsd : null,
        tone: tone2, color: TRADE_LINE_COLORS[tone2] });
    }
    return out;
  }
  /* v10 H1 trend-state (regime) label. Exact definition from the
     prior-low validation: H1 EMA20/50 (Dukascopy CFD bid, adjust=False,
     min 60 bars), evaluated on the last completed H1 bar:
       up:    close > EMA20 > EMA50 AND EMA20 > EMA20[3 bars ago]
       down:  close < EMA20 < EMA50 AND EMA20 < EMA20[3 bars ago]
       range: otherwise
     Computed offline (build/add_h1_regime.py) into session.h1Regime:
     [{tMs, state, close, ema20, ema50}] at 07:30 London + each H1
     completion (08/09/10/11:00). Context filter only, not a signal. */
  function classifyH1Regime(close, ema20, ema50, ema20_3) {
    if (close > ema20 && ema20 > ema50 && ema20 > ema20_3) return 'up';
    if (close < ema20 && ema20 < ema50 && ema20 < ema20_3) return 'down';
    return 'range';
  }
  /* State in force at replay elapsed ms: latest entry with tMs <= elapsed.
     Entries only exist at H1 completions, so the state can never change
     mid-hour or use an unfinished bar (no look-ahead). */
  function regimeAt(entries, elapsedMs) {
    if (!entries || !entries.length) return null;
    var cur = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].tMs <= elapsedMs) cur = entries[i];
      else break;
    }
    return cur;
  }
  function regimeLabel(state) {
    return state === 'up' ? '上漲' : state === 'down' ? '下跌' : '盤整';
  }
  /* localStorage toggle preference: null (unset) -> default. */
  function parseBoolPref(stored, def) {
    if (stored == null) return !!def;
    return stored === '1' || stored === 'true';
  }

  /* v11/v12 indicators (SuperTrend, Squeeze, SMC simplified).
     Blind-safe contract: functions receive ONLY candles visible at the
     replay cursor (context + ticks consumed so far). A candle is
     "completed" when t+stepMs <= nowMs; the last candle may be forming.
     Confirmed events (SuperTrend flip, BOS/CHoCH, OB/FVG creation and
     invalidation) use completed candles only. Zones are stamped with
     confirmT = confirmation candle start and rendered from there, never
     back-drawn to their origin candle. Truncating future candles must
     not change any confirmed output at or before the truncation point. */
  function completedCount(candles, stepMs, nowMs) {
    var n = 0;
    while (n < candles.length && candles[n].t + stepMs <= nowMs) n++;
    return n;
  }
  function atrSeries(candles, period) {
    var out = new Array(candles.length).fill(null), trs = [];
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i], pc = i ? candles[i - 1].c : c.c;
      trs.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
      if (i === period - 1) {
        var s = 0; for (var j = 0; j < period; j++) s += trs[j];
        out[i] = s / period;
      } else if (i >= period) out[i] = (out[i - 1] * (period - 1) + trs[i]) / period;
    }
    return out;
  }
  /* SuperTrend(10,3): dir +1 line below price (uptrend), -1 above.
     Standard ratcheting bands; flip only on close through the line. */
  function superTrend(candles, stepMs, nowMs, period, mult) {
    period = period || 10; mult = mult || 3;
    var atr = atrSeries(candles, period), pts = [];
    var dir = 1, upper = null, lower = null, prevClose = null;
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i];
      if (atr[i] == null) { pts.push(null); prevClose = c.c; continue; }
      var mid = (c.h + c.l) / 2;
      var bu = mid + mult * atr[i], bl = mid - mult * atr[i];
      if (upper == null) { upper = bu; lower = bl; dir = c.c >= mid ? 1 : -1; }
      else {
        upper = (bu < upper || prevClose > upper) ? bu : upper;
        lower = (bl > lower || prevClose < lower) ? bl : lower;
        if (dir === 1 && c.c < lower) dir = -1;
        else if (dir === -1 && c.c > upper) dir = 1;
      }
      pts.push({ t: c.t, value: dir === 1 ? lower : upper, dir: dir });
      prevClose = c.c;
    }
    var done = completedCount(candles, stepMs, nowMs);
    var confirmed = null, flips = [];
    for (var k = 0; k < done; k++) {
      if (!pts[k]) continue;
      if (confirmed && pts[k].dir !== confirmed.dir)
        flips.push({ t: pts[k].t, dir: pts[k].dir, value: pts[k].value });
      confirmed = pts[k];
    }
    var forming = (done < candles.length && pts[done]) ? pts[done] : null;
    return { points: pts, confirmed: confirmed, forming: forming, flips: flips,
             completed: done };
  }
  function smaAt(vals, i, n) {
    if (i < n - 1) return null;
    var s = 0; for (var j = i - n + 1; j <= i; j++) s += vals[j];
    return s / n;
  }
  /* Squeeze Momentum (LazyBear definition, parameter bug fixed):
     BB(20,2sd population) inside KC(EMA20 +/- 1.5*SMA(TR,20)) = squeeze on.
     Momentum = linreg(close - avg(avg(HH20,LL20), SMA20), 20). */
  function squeeze(candles, stepMs, nowMs) {
    var n = 20, closes = candles.map(function (c) { return c.c; });
    var ema = null, k = 2 / (n + 1), emas = [], trs = [], pts = [];
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i], pc = i ? candles[i - 1].c : c.c;
      trs.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
      ema = ema == null ? c.c : c.c * k + ema * (1 - k);
      emas.push(ema);
    }
    var dev = [];
    for (var i2 = 0; i2 < candles.length; i2++) {
      if (i2 < n - 1) { dev.push(null); pts.push(null); continue; }
      var sma = smaAt(closes, i2, n), hh = -Infinity, ll = Infinity, varSum = 0;
      for (var j = i2 - n + 1; j <= i2; j++) {
        hh = Math.max(hh, candles[j].h); ll = Math.min(ll, candles[j].l);
        varSum += (closes[j] - sma) * (closes[j] - sma);
      }
      var sd = Math.sqrt(varSum / n), rangeMa = smaAt(trs, i2, n);
      var bbU = sma + 2 * sd, bbL = sma - 2 * sd;
      var kcU = emas[i2] + 1.5 * rangeMa, kcL = emas[i2] - 1.5 * rangeMa;
      dev.push(candles[i2].c - (((hh + ll) / 2 + sma) / 2));
      pts.push({ t: candles[i2].t, squeezeOn: bbU < kcU && bbL > kcL, mom: null });
    }
    for (var i3 = 0; i3 < candles.length; i3++) {
      if (!pts[i3] || i3 < 2 * n - 2) continue;
      // linear regression endpoint over last n deviation values
      var sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (var m = 0; m < n; m++) {
        var y = dev[i3 - n + 1 + m];
        sx += m; sy += y; sxx += m * m; sxy += m * y;
      }
      var slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
      var intercept = (sy - slope * sx) / n;
      pts[i3].mom = intercept + slope * (n - 1);
    }
    var done = completedCount(candles, stepMs, nowMs);
    var confirmed = null, prev = null;
    for (var q = 0; q < done; q++) if (pts[q]) { prev = confirmed; confirmed = pts[q]; }
    return { points: pts, confirmed: confirmed, prev: prev, completed: done,
             released: !!(confirmed && prev && prev.squeezeOn && !confirmed.squeezeOn) };
  }
  /* SMC simplified, internal structure pivot length 5.
     Swing at bar i confirmed only when bar i+5 completes.
     BOS = break with trend, CHoCH = break against trend (first break = BOS).
     OB = last opposite candle within 10 bars before the breaking candle,
     zone = its high-low, created at break confirmation.
     FVG = 3-candle gap, created at third candle completion.
     Zones keep history: touched (mitigated) and invalidated states are
     recorded, never deleted. */
  function smc(candles, stepMs, nowMs, pivot) {
    pivot = pivot || 5;
    var done = completedCount(candles, stepMs, nowMs);
    var events = [], zones = [], trend = 0;
    var swingHigh = null, swingLow = null; // {price, idx, broken}
    var lastSwingT = null; // candle time of most recent confirmed swing extreme
    function updateZones(c, idx) {
      zones.forEach(function (z) {
        if (z.invalidT != null || idx <= z.confirmIdx) return;
        if (z.dir > 0) {
          if (c.c < z.bottom) z.invalidT = c.t;
          else if (c.l <= z.top && z.touchedT == null) z.touchedT = c.t;
        } else {
          if (c.c > z.top) z.invalidT = c.t;
          else if (c.h >= z.bottom && z.touchedT == null) z.touchedT = c.t;
        }
      });
    }
    for (var i = 0; i < done; i++) {
      var c = candles[i];
      updateZones(c, i);
      // confirm swing centred at i-pivot now that bar i is complete
      var sIdx = i - pivot;
      if (sIdx >= pivot) {
        var isH = true, isL = true;
        for (var j = sIdx - pivot; j <= sIdx + pivot; j++) {
          if (j === sIdx) continue;
          if (candles[j].h >= candles[sIdx].h) isH = false;
          if (candles[j].l <= candles[sIdx].l) isL = false;
        }
        if (isH) swingHigh = { price: candles[sIdx].h, idx: sIdx, broken: false };
        if (isL) swingLow = { price: candles[sIdx].l, idx: sIdx, broken: false };
        if (isH || isL) lastSwingT = candles[sIdx].t;
      }
      // FVG confirmed at this (third) candle
      if (i >= 2) {
        var a = candles[i - 2];
        if (c.l > a.h) zones.push({ kind: 'FVG', dir: 1, top: c.l, bottom: a.h,
          confirmT: c.t, confirmIdx: i, touchedT: null, invalidT: null });
        else if (c.h < a.l) zones.push({ kind: 'FVG', dir: -1, top: a.l, bottom: c.h,
          confirmT: c.t, confirmIdx: i, touchedT: null, invalidT: null });
      }
      // structure break on completed close
      var brk = 0;
      if (swingHigh && !swingHigh.broken && c.c > swingHigh.price) brk = 1;
      else if (swingLow && !swingLow.broken && c.c < swingLow.price) brk = -1;
      if (brk) {
        var kind = (trend === 0 || trend === brk) ? 'BOS' : 'CHoCH';
        var brokenSwing = brk > 0 ? swingHigh : swingLow;
        events.push({ kind: kind, dir: brk, t: c.t, price: brokenSwing.price,
          swingT: candles[brokenSwing.idx].t, swingIdx: brokenSwing.idx });
        if (brk > 0) swingHigh.broken = true; else swingLow.broken = true;
        trend = brk;
        // order block: last opposite candle before breaking candle
        for (var b = i - 1; b >= Math.max(0, i - 10); b--) {
          var oc = candles[b];
          if ((brk > 0 && oc.c < oc.o) || (brk < 0 && oc.c > oc.o)) {
            zones.push({ kind: 'OB', dir: brk, top: oc.h, bottom: oc.l,
              confirmT: c.t, confirmIdx: i, touchedT: null, invalidT: null });
            break;
          }
        }
      }
    }
    return { events: events, zones: zones, trend: trend,
             swingHigh: swingHigh, swingLow: swingLow, completed: done,
             lastSwingT: lastSwingT };
  }
  /* v18 均線三刀流 MA20/60/240: simple MAs of closes, following the
     chart timeframe. prior = [[tMs, close], ...] completed bucket closes
     before the first chart candle (embedded per day for H1/M15, whose
     3-day context alone is < 240 bars; M1/M5 context suffices). Prior
     entries at/after the first candle time are dropped (overlap dedupe,
     candle close authoritative). A line exists only where the full
     window exists — never partial-window. Completed bars never repaint;
     the forming bar point updates live. Alignment （多頭/空頭/糾結） is
     judged on the last COMPLETED bar to avoid flicker. Blind-safe:
     candles contain only context + ticks consumed so far, prior is all
     before session start. */
  var MA_PERIODS = [20, 60, 240];
  function maAlignment(p) {
    if (!p || p.ma20 == null || p.ma60 == null || p.ma240 == null) return null;
    if (p.ma20 > p.ma60 && p.ma60 > p.ma240) return 'bull';
    if (p.ma20 < p.ma60 && p.ma60 < p.ma240) return 'bear';
    return 'mixed';
  }
  function maAlignmentLabel(a) {
    return a === 'bull' ? '多頭排列' : a === 'bear' ? '空頭排列'
      : a === 'mixed' ? '糾結' : '暖機中';
  }
  function maTriple(candles, stepMs, nowMs, prior) {
    var closes = [], times = [];
    var firstT = candles.length ? candles[0].t : Infinity;
    (prior || []).forEach(function (p) {
      if (p && p[0] < firstT && isFinite(p[1])) { times.push(p[0]); closes.push(p[1]); }
    });
    var priorCount = closes.length;
    candles.forEach(function (c) { times.push(c.t); closes.push(c.c); });
    // prefix sums for O(1) window means
    var pref = [0];
    for (var i = 0; i < closes.length; i++) pref.push(pref[i] + closes[i]);
    function maAt(idx, n) {
      return idx >= n - 1 ? (pref[idx + 1] - pref[idx + 1 - n]) / n : null;
    }
    var points = candles.map(function (c, k) {
      var idx = priorCount + k;
      return { t: c.t, ma20: maAt(idx, 20), ma60: maAt(idx, 60),
               ma240: maAt(idx, 240) };
    });
    var done = completedCount(candles, stepMs, nowMs);
    var confirmed = done > 0 ? points[done - 1] : null;
    var forming = done < candles.length ? points[done] : null;
    // bars available at the confirmed point (for warmup status)
    var confirmedBars = priorCount + done;
    return { points: points, confirmed: confirmed, forming: forming,
             completed: done, priorCount: priorCount,
             alignment: maAlignment(confirmed),
             warmup240: Math.max(0, 240 - confirmedBars),
             warmup60: Math.max(0, 60 - confirmedBars),
             warmup20: Math.max(0, 20 - confirmedBars) };
  }

  /* v13 SMC display scope (display-only; computation unchanged).
     One "leg/segment" = one structure break (BOS/CHoCH). A leg starts
     at the broken swing extreme candle (event.swingT): zones confirmed
     at/after that candle belong to the leg — this keeps the OB created
     at the break and FVGs formed during the breakout move, and drops
     everything from older legs. 'recent1' (default) shows only the
     latest leg, 'recent3' the last three legs, 'all' is v12 behaviour.
     Before any break, the current segment starts at the most recent
     confirmed swing extreme (lastSwingT); zones confirmed before it
     are hidden. As replay advances and a new break forms, the cutoff
     moves forward and older elements drop off — intended. */
  var SMC_SCOPES = ['recent1', 'recent3', 'all'];
  function parseSmcScopePref(stored) {
    return SMC_SCOPES.indexOf(stored) >= 0 ? stored : 'recent1';
  }
  function smcScopeLabel(scope) {
    return scope === 'all' ? '全部' : scope === 'recent3' ? '最近三段' : '最近一段';
  }
  function smcScopeFilter(m, scope) {
    scope = parseSmcScopePref(scope);
    var out = { events: m.events, zones: m.zones, trend: m.trend,
      swingHigh: m.swingHigh, swingLow: m.swingLow, completed: m.completed,
      lastSwingT: m.lastSwingT, scope: scope, cutoffT: null,
      totalEvents: m.events.length, totalZones: m.zones.length };
    if (scope === 'all') return out;
    var legs = scope === 'recent3' ? 3 : 1;
    if (m.events.length) {
      var anchor = m.events[Math.max(0, m.events.length - legs)];
      out.cutoffT = anchor.swingT != null ? anchor.swingT : anchor.t;
      out.events = m.events.slice(-legs);
    } else {
      out.cutoffT = m.lastSwingT != null ? m.lastSwingT : null;
    }
    if (out.cutoffT != null)
      out.zones = m.zones.filter(function (z) { return z.confirmT >= out.cutoffT; });
    return out;
  }

  /* v23 session VWAP anchored at replay day start (t=0, 08:00 Taipei).
     Decoded ticks are [tMs, price] only — no true volume — so each
     tick weights 1 (tick-count proxy volume, labelled as such in UI).
     Prefix sums built once per session load; every query is bounded by
     cursor (ticks consumed) and by time, so no look-ahead: the value
     at time t uses only ticks with time <= t already replayed. */
  var VWAP_SLOPE_MS = 30 * 60000;
  function vwapPrefix(ticks) {
    var pref = new Float64Array(ticks.length + 1);
    for (var i = 0; i < ticks.length; i++) pref[i + 1] = pref[i] + ticks[i][1];
    return pref;
  }
  // count of ticks with time <= tMs, capped at cursor (binary search)
  function vwapCountAt(ticks, cursor, tMs) {
    var lo = 0, hi = Math.min(cursor, ticks.length);
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (ticks[mid - 1][0] <= tMs) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  function vwapAt(pref, ticks, cursor, tMs) {
    if (!pref || !ticks) return null;
    var n = vwapCountAt(ticks, cursor, tMs);
    return n > 0 ? pref[n] / n : null;
  }
  /* Downsampled line points [[tMs, vwap], ...] over the visible window
     [tMin, tMax], never past nowMs/cursor (future part not drawn).
     At most maxPoints points; first point is the VWAP value carried
     into the window, last point extends flat to min(nowMs, tMax). */
  function vwapSeries(pref, ticks, cursor, nowMs, tMin, tMax, maxPoints) {
    if (!pref || !ticks || cursor <= 0) return [];
    var endT = Math.min(nowMs, tMax);
    if (endT < 0 || endT < tMin) return [];
    var nEnd = vwapCountAt(ticks, cursor, endT);
    if (nEnd <= 0) return [];
    var startT = Math.max(0, tMin);
    var nStart = vwapCountAt(ticks, cursor, startT);
    var pts = [];
    if (nStart > 0) pts.push([startT, pref[nStart] / nStart]);
    var from = Math.max(nStart, 1), span = nEnd - from;
    var step = Math.max(1, Math.ceil((span + 1) / Math.max(2, maxPoints || 400)));
    for (var n = from; n <= nEnd; n += step)
      pts.push([ticks[n - 1][0], pref[n] / n]);
    if (pts.length && pts[pts.length - 1][0] < endT)
      pts.push([endT, pref[nEnd] / nEnd]);
    else if (!pts.length) pts.push([endT, pref[nEnd] / nEnd]);
    return pts;
  }
  /* Status reading (annotation only): price side vs VWAP, distance,
     slope = VWAP now vs VWAP 30 min ago (or since start if younger);
     flat when |slope| < 0.05pt over that window. */
  function vwapStatus(pref, ticks, cursor, nowMs, lastPrice) {
    var value = vwapAt(pref, ticks, cursor, nowMs);
    if (value == null) return null;
    var pastT = Math.max(0, nowMs - VWAP_SLOPE_MS);
    var past = vwapAt(pref, ticks, cursor, pastT);
    var slope = past == null ? 0 : value - past;
    var dist = lastPrice == null ? null : lastPrice - value;
    return { value: value, slope: slope, slopeMs: nowMs - pastT,
      slopeLabel: slope > 0.05 ? '上' : slope < -0.05 ? '下' : '平',
      dist: dist,
      sideLabel: dist == null ? '' : dist > 0 ? '上' : dist < 0 ? '下' : '貼齊' };
  }
  /* v25 prior-day VWAP relation (annotation): today session VWAP vs
     the fixed prior-US-session VWAP horizontal line. */
  function vwapRelationText(cur, prior) {
    if (cur == null || prior == null || !isFinite(prior)) return '';
    var d = cur - prior;
    if (d === 0) return '今日VWAP 貼齊前日VWAP ' + prior.toFixed(2);
    return '今日VWAP 在前日VWAP ' + prior.toFixed(2) + ' ' +
      (d > 0 ? '上方 +' : '下方 ') + d.toFixed(2) + 'pt';
  }
  function vwapStatusText(st, prior) {
    if (!st) return 'VWAP 尚無 tick（按播放後開始累計）' +
      (prior != null && isFinite(prior) ? '・前日VWAP ' + prior.toFixed(2) : '');
    var mins = Math.round(st.slopeMs / 60000);
    var rel = vwapRelationText(st.value, prior);
    return 'VWAP ' + st.value.toFixed(2) +
      '・價在 VWAP ' + (st.sideLabel === '貼齊' ? '貼齊' : st.sideLabel + '方') +
      (st.dist == null ? '' : '（距 ' + Math.abs(st.dist).toFixed(2) + 'pt）') +
      '・斜率' + st.slopeLabel + '（vs ' + mins + ' 分鐘前 ' +
      (st.slope >= 0 ? '+' : '') + st.slope.toFixed(2) + 'pt）' +
      (rel ? '・' + rel : '');
  }

  /* v24 developing (today-so-far) volume profile: POC/VAH/VAL from
     replay day start t=0 (08:00 Taipei), tick-count proxy volume
     (each replayed tick weights 1, NOT CME volume). Incremental:
     devVpSync only folds in ticks between the previously applied
     cursor and the current cursor, so per-frame cost is O(new ticks)
     plus a cached value-area expansion O(bins). Only ticks already
     replayed (index < cursor) are ever counted: no look-ahead.
     Binning matches prior-day VP: bin NQ 5pt / ES 1pt / XAUUSD 1pt grid-aligned,
     POC = center of max-count bin (ties: lower bin), value area =
     70% expanded from POC toward the larger adjacent bin,
     VAH = top edge / VAL = bottom edge of included bins. */
  function devVpBin(symbol) { return symbol === 'NQ' ? 5 : 1; } // ES/XAUUSD 1pt
  function createDevVp(bin) {
    return { bin: bin > 0 ? bin : 1, counts: {}, total: 0, applied: 0,
      pocIdx: null, pocCount: 0, cacheTotal: -1, cache: null };
  }
  function devVpReset(st) {
    st.counts = {}; st.total = 0; st.applied = 0;
    st.pocIdx = null; st.pocCount = 0; st.cacheTotal = -1; st.cache = null;
    return st;
  }
  function devVpAdd(st, price) {
    if (!isFinite(price)) return st;
    var idx = Math.floor(price / st.bin);
    var c = (st.counts[idx] || 0) + 1;
    st.counts[idx] = c; st.total++;
    if (c > st.pocCount || (c === st.pocCount &&
        (st.pocIdx == null || idx < st.pocIdx))) {
      st.pocIdx = idx; st.pocCount = c;
    }
    return st;
  }
  /* Fold ticks[applied..cursor) into the profile. If cursor moved
     backwards (restart / new session) rebuild from scratch. */
  function devVpSync(st, ticks, cursor) {
    if (!st || !ticks) return st;
    var target = Math.max(0, Math.min(cursor || 0, ticks.length));
    if (target < st.applied) devVpReset(st);
    for (var i = st.applied; i < target; i++)
      if (ticks[i][0] >= 0) devVpAdd(st, ticks[i][1]);
    st.applied = target;
    return st;
  }
  function devVpValue(st) {
    if (!st || st.total <= 0 || st.pocIdx == null) return null;
    if (st.cacheTotal === st.total && st.cache) return st.cache;
    var lo = st.pocIdx, hi = st.pocIdx, acc = st.counts[st.pocIdx] || 0;
    var need = 0.70 * st.total;
    while (acc < need) {
      var below = st.counts[lo - 1] || 0, above = st.counts[hi + 1] || 0;
      if (!below && !above) break;
      if (above >= below) { hi++; acc += above; }
      else { lo--; acc += below; }
    }
    st.cache = { poc: st.pocIdx * st.bin + st.bin / 2,
      vah: (hi + 1) * st.bin, val: lo * st.bin,
      bin: st.bin, total: st.total };
    st.cacheTotal = st.total;
    return st.cache;
  }
  function devVpLines(value) {
    if (!value) return [];
    return [
      { kind: 'devvah', price: value.vah, label: '今日VAH' },
      { kind: 'devpoc', price: value.poc, label: '今日POC' },
      { kind: 'devval', price: value.val, label: '今日VAL' }];
  }
  /* Status reading (annotation only): where last price sits vs the
     developing value area, distance to nearest edge when outside. */
  function devVpStatus(st, lastPrice) {
    var v = devVpValue(st);
    if (!v) return null;
    var zone = '內', dist = 0;
    if (lastPrice != null && isFinite(lastPrice)) {
      if (lastPrice > v.vah) { zone = '上'; dist = lastPrice - v.vah; }
      else if (lastPrice < v.val) { zone = '下'; dist = v.val - lastPrice; }
    }
    return { poc: v.poc, vah: v.vah, val: v.val, total: v.total,
      zone: zone, dist: dist };
  }
  function devVpStatusText(st) {
    if (!st) return '今日VP 尚無 tick（按播放後自台北08:00累計）';
    return '今日POC ' + st.poc.toFixed(2) +
      '・VAH ' + st.vah.toFixed(2) + '・VAL ' + st.val.toFixed(2) +
      '・價在價值區' + st.zone +
      (st.zone === '內' ? '' : '（距邊緣 ' + st.dist.toFixed(2) + 'pt）') +
      '・tick數代理量 ' + st.total.toLocaleString();
  }


  return {
    Sim: Sim, SPECS: SPECS, clickOrderType: clickOrderType,
    previewBracket: previewBracket,
    MARKET_FILTERS: MARKET_FILTERS, parseMarketPref: parseMarketPref,
    marketPool: marketPool, pickSession: pickSession,
    VWAP_SLOPE_MS: VWAP_SLOPE_MS, vwapPrefix: vwapPrefix,
    vwapCountAt: vwapCountAt, vwapAt: vwapAt, vwapSeries: vwapSeries,
    vwapStatus: vwapStatus, vwapStatusText: vwapStatusText,
    vwapRelationText: vwapRelationText,
    devVpBin: devVpBin, createDevVp: createDevVp, devVpReset: devVpReset,
    devVpAdd: devVpAdd, devVpSync: devVpSync, devVpValue: devVpValue,
    devVpLines: devVpLines, devVpStatus: devVpStatus,
    devVpStatusText: devVpStatusText,
    indicatorLines: indicatorLines, parseBoolPref: parseBoolPref,
    TRADE_LINE_COLORS: TRADE_LINE_COLORS, tradeLineTone: tradeLineTone,
    tradeLineSegments: tradeLineSegments,
    classifyH1Regime: classifyH1Regime, regimeAt: regimeAt,
    regimeLabel: regimeLabel,
    DAY_RISK_DEFAULTS: DAY_RISK_DEFAULTS,
    normalizeDayRiskSettings: normalizeDayRiskSettings,
    serializeDayRiskSettings: serializeDayRiskSettings,
    parseDayRiskSettings: parseDayRiskSettings,
    dayRiskStatusText: dayRiskStatusText,
    validDayRiskAmount: validDayRiskAmount,
    decodeContext: decodeContext, aggregateCandles: aggregateCandles,
    bucketStart: bucketStart,
    makeHLine: makeHLine, makeTrend: makeTrend, trendPriceAt: trendPriceAt,
    hitDrawing: hitDrawing, moveDrawing: moveDrawing,
    moveTrendEndpoint: moveTrendEndpoint,
    pickGrabTarget: pickGrabTarget, applyDrawingDrag: applyDrawingDrag,
    drawingPixelDistance: drawingPixelDistance,
    GRAB_TOL_PX: GRAB_TOL_PX, ENDPOINT_TOL_PX: ENDPOINT_TOL_PX,
    serializeDrawings: serializeDrawings, deserializeDrawings: deserializeDrawings,
    dataToView: dataToView, viewToData: viewToData,
    defaultSpanMs: defaultSpanMs, tfSwitchView: tfSwitchView,
    priceRangeForView: priceRangeForView,
    completedCount: completedCount, superTrend: superTrend,
    squeeze: squeeze, smc: smc,
    MA_PERIODS: MA_PERIODS, maTriple: maTriple,
    maAlignment: maAlignment, maAlignmentLabel: maAlignmentLabel,
    parseSmcScopePref: parseSmcScopePref, smcScopeLabel: smcScopeLabel,
    smcScopeFilter: smcScopeFilter,
    SESSION_TYPES: SESSION_TYPES, SEGMENT_ORDER: SEGMENT_ORDER,
    sessionTypeOf: sessionTypeOf, sessionTypeLabel: sessionTypeLabel,
    segmentAt: segmentAt, segmentTypeAt: segmentTypeAt,
    chainMarkers: chainMarkers
  };
});
