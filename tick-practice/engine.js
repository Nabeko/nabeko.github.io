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

  Sim.prototype.modifyOrderPrice = function (id, price) {
    for (var i = 0; i < this.orders.length; i++)
      if (this.orders[i].id === id) { this.orders[i].price = price; return true; }
    return false;
  };
  Sim.prototype.modifyBracket = function (kind, price) {
    if (this.position) { this.position[kind] = price; return true; }
    if (this.orders.length) { this.orders[0][kind] = price; return true; }
    return false;
  };

  return { Sim: Sim, SPECS: SPECS };
});
