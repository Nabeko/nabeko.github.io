/* Tick practice matching engine. Pure logic, no DOM. UMD for browser + node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TickEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var SPECS = {
    NQ: { micro: 'MNQ', dollarPerPt: 2, slippage: 1.0, tick: 0.25 },
    ES: { micro: 'MES', dollarPerPt: 5, slippage: 0.25, tick: 0.25 }
  };

  function Sim(symbol, opts) {
    opts = opts || {};
    this.symbol = symbol;
    this.spec = SPECS[symbol];
    this.riskBudget = opts.riskBudget != null ? opts.riskBudget : 200;
    this.dayLossLimit = opts.dayLossLimit != null ? opts.dayLossLimit : -400;
    this.dayProfitTarget = opts.dayProfitTarget != null ? opts.dayProfitTarget : 500;
    this.sessionEndMs = opts.sessionEndMs != null ? opts.sessionEndMs : 3.5 * 3600 * 1000;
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

  Sim.prototype.checkDayLock = function (tMs) {
    if (this.locked) return;
    var pnl = this.dayPnlUsd();
    var reason = null;
    if (pnl <= this.dayLossLimit) reason = '日虧損達 US$' + Math.abs(this.dayLossLimit) + '，停手';
    else if (pnl >= this.dayProfitTarget) reason = '日獲利達 US$' + this.dayProfitTarget + '，收工';
    if (reason) {
      if (this.position) this.flatten('日鎖定平倉');
      this.orders = [];
      this.locked = true; this.lockReason = reason;
      this.log(tMs, '🔒 ' + reason);
    }
  };

  /* Process one tick. tMs = ms from session start (07:30 London). */
  Sim.prototype.onTick = function (tMs, price) {
    this.lastPrice = price; this.lastTimeMs = tMs;

    // auto-flat at session end (11:00 London)
    if (tMs >= this.sessionEndMs) {
      this.ended = true;
      if (this.position) this.flatten('11:00 自動平倉');
      if (this.orders.length) { this.orders = []; this.log(tMs, '11:00 取消未成交掛單'); }
      return;
    }
    if (this.locked) return;

    // working entry orders
    if (!this.position && this.orders.length) {
      var o = this.orders[0];
      var fill = null, how = '';
      if (o.type === 'limit') {
        if ((o.side > 0 && price <= o.price) || (o.side < 0 && price >= o.price)) {
          fill = o.price; how = '限價成交';
        }
      } else if (o.type === 'stop') {
        if ((o.side > 0 && price >= o.price) || (o.side < 0 && price <= o.price)) {
          fill = price + o.side * this.spec.slippage; how = '觸價成交（含滑價）';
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
    if (this.ended) return { ok: false, error: '本場已結束（11:00）' };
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
    if (this.ended) return { canBuy: false, canSell: false, canFlatten: false, hint: '本場已結束（11:00），可重跑或開新場' };
    if (this.lastPrice == null) return { canBuy: false, canSell: false, canFlatten: false, hint: '尚無報價' };
    if (this.position) return { canBuy: false, canSell: false, canFlatten: true, hint: '持倉中：買入/賣出停用（不加碼、不反手），要離場按「全部出場」；停損/停利線可直接拖曳' };
    if (this.orders.length) return { canBuy: true, canSell: true, canFlatten: true, hint: '有掛單中：按買入/賣出會先取消掛單再市價進場；「全部出場」只取消掛單' };
    return { canBuy: true, canSell: true, canFlatten: false, hint: '買入/賣出＝立即市價進場並自動掛停損停利；或點圖表價格位置掛限價/觸價單' };
  };

  /* Tradovate-like click placement: type inferred from side vs last price.
     Buy at/below last = limit, above = stop; Sell at/above = limit, below = stop. */
  function clickOrderType(side, price, lastPrice) {
    if (side > 0) return price <= lastPrice ? 'limit' : 'stop';
    return price >= lastPrice ? 'limit' : 'stop';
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
  var SESSION_START_MIN = 450; // 07:30
  function bucketStart(tMs, tfMin) {
    var step = tfMin * 60000, off = SESSION_START_MIN * 60000;
    return Math.floor((tMs + off) / step) * step - off;
  }
  function aggregateCandles(ctxCandles, ticks, cursor, tfMin) {
    var map = new Map();
    function put(t, o, h, l, c) {
      var k = bucketStart(t, tfMin);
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

  return {
    Sim: Sim, SPECS: SPECS, clickOrderType: clickOrderType,
    decodeContext: decodeContext, aggregateCandles: aggregateCandles,
    bucketStart: bucketStart
  };
});
