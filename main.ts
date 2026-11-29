// agent-fun/bars-replay/v1: runBars reads hello and applies each batch's
// bars, fills and account before returning orders in one reply per batch.
// Signals use this bar's close; orders execute at the next bar's open.
import { BPS, runBars, type Bar, type OrderInput } from './vendor/makefun-bars.ts';

interface Ema {
  span: number;
  count: number;
  sum: number;
  value: number | null;
}

interface Series {
  ema20: Ema;
  ema50: Ema;
  previousClose: number | null;
  trCount: number;
  trSum: number;
  atr: number | null;
  rsiCount: number;
  gain: number;
  loss: number;
  rsi: number | null;
  priceUnits: bigint;
  previousQty: bigint;
  previousCost: bigint;
  firstBuyPx: bigint | null;
  lastBuyPx: bigint | null;
  buyCount: number;
}

const series = new Map<string, Series>();
const MAX_SLIPPAGE_BPS = 50;
let peakEquity = 0n;

function stepEma(ema: Ema, close: number): void {
  // Seed with the span's mean, then use the standard EMA recurrence.
  if (ema.value !== null) {
    ema.value += (2 / (ema.span + 1)) * (close - ema.value);
  } else {
    ema.sum += close;
    ema.count++;
    if (ema.count === ema.span) ema.value = ema.sum / ema.span;
  }
}

function pushBar(s: Series, bar: Bar): void {
  const close = Number(bar.c);
  const high = Number(bar.h);
  const low = Number(bar.l);
  stepEma(s.ema20, close);
  stepEma(s.ema50, close);

  const trueRange = s.previousClose === null ? high - low
    : Math.max(high - low, Math.abs(high - s.previousClose), Math.abs(low - s.previousClose));
  // ATR(14) uses the first 14 true ranges, then Wilder smoothing.
  if (s.atr === null) {
    s.trSum += trueRange;
    s.trCount++;
    if (s.trCount === 14) s.atr = s.trSum / 14;
  } else {
    s.atr = (13 * s.atr + trueRange) / 14;
  }

  // RSI(2) seeds from two close changes, then uses Wilder gain/loss means.
  if (s.previousClose !== null) {
    const change = close - s.previousClose;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    if (s.rsiCount < 2) {
      s.gain += gain;
      s.loss += loss;
      s.rsiCount++;
      if (s.rsiCount === 2) {
        s.gain /= 2;
        s.loss /= 2;
      }
    } else {
      s.gain = (s.gain + gain) / 2;
      s.loss = (s.loss + loss) / 2;
    }
    if (s.rsiCount === 2) {
      s.rsi = s.loss === 0 ? (s.gain === 0 ? 50 : 100)
        : 100 - 100 / (1 + s.gain / s.loss);
    }
  }
  s.previousClose = close;
}

await runBars({
  onHello(state) {
    peakEquity = state.equity;
    for (const info of state.hello.symbols) {
      series.set(info.symbol, {
        ema20: { span: 20, count: 0, sum: 0, value: null },
        ema50: { span: 50, count: 0, sum: 0, value: null },
        previousClose: null,
        trCount: 0,
        trSum: 0,
        atr: null,
        rsiCount: 0,
        gain: 0,
        loss: 0,
        rsi: null,
        priceUnits: 10n ** BigInt(info.qty_scale + info.price_scale),
        previousQty: 0n,
        previousCost: 0n,
        firstBuyPx: null,
        lastBuyPx: null,
        buyCount: 0,
      });
    }
  },
  onBatch(state, batch) {
    const { caps, fees, capital } = state.hello;
    const quoteUnit = 10n ** BigInt(capital.quote_scale);
    const lot = 100n * quoteUnit;
    if (state.equity > peakEquity) peakEquity = state.equity;

    for (const { symbol } of state.hello.symbols) {
      const s = series.get(symbol)!;
      const held = state.positions.get(symbol);
      if (held === undefined || held.qty === 0n) {
        // A complete exit resets the grid; partial sells preserve its history.
        s.firstBuyPx = s.lastBuyPx = null;
        s.buyCount = 0;
      } else {
        let filledBuys = 0;
        for (const fill of batch.fills) {
          if (fill.symbol !== symbol || fill.side !== 'buy'
            || fill.status !== 'filled' || BigInt(fill.qty) === 0n) continue;
          const price = BigInt(fill.price);
          if (price <= 0n) continue;
          s.firstBuyPx ??= price;
          s.lastBuyPx = price;
          s.buyCount++;
          filledBuys++;
        }
        // Account-cost fallback when a quantity increase has no usable fill.
        if (filledBuys === 0 && held.qty > s.previousQty) {
          const addedCost = held.cost - s.previousCost;
          const addedQty = held.qty - s.previousQty;
          const price = addedCost > 0n
            ? (addedCost * s.priceUnits) / (addedQty * quoteUnit)
            : (held.cost * s.priceUnits) / (held.qty * quoteUnit);
          s.firstBuyPx ??= price;
          s.lastBuyPx = price;
          s.buyCount++;
        }
      }
      s.previousQty = held?.qty ?? 0n;
      s.previousCost = held?.cost ?? 0n;
    }

    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      const s = series.get(bar.symbol);
      if (s === undefined) continue;
      pushBar(s, bar);
      fresh.add(bar.symbol);
    }
    // Warm-up bars seed indicators but never produce orders.
    if (state.warmingUp) return [];

    const stops: OrderInput[] = [];
    const profits: OrderInput[] = [];
    const exiting = new Set<string>();
    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const s = series.get(symbol)!;
      const held = state.positions.get(symbol);
      if (held === undefined || held.qty === 0n) continue;
      const close = state.close(symbol)!;
      if (s.firstBuyPx !== null && close * BPS <= s.firstBuyPx * (BPS - 300n)) {
        stops.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        exiting.add(symbol);
      } else if (close > 0n
        // Compare close >= (cost/qty) * 1.003 with exact scale conversion.
        && close * held.qty * quoteUnit * BPS >= held.cost * s.priceUnits * (BPS + 30n)) {
        // Sell $120 chunks: a chunk worth exactly the $100 minimum notional
        // at decision time can fill just under it at the next open and be
        // rejected (below_min_notional), so keep a margin above the floor.
        const sellLot = 120n * quoteUnit;
        let qty = (sellLot * s.priceUnits) / (close * quoteUnit);
        if (qty > held.qty) qty = held.qty;
        // Liquidate a remainder worth less than the chunk instead of leaving dust.
        if (state.value(symbol, held.qty - qty, close) < sellLot) qty = held.qty;
        if (qty > 0n) {
          profits.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          exiting.add(symbol);
        }
      }
    }

    // Hard stops precede profit-taking; both precede buys under the order cap.
    const orders = [...stops, ...profits].slice(0, caps.max_orders_per_bar);
    if (state.equity * 10n < peakEquity * 9n || lot < BigInt(fees.min_notional_quote_units)) return orders;

    let slots = caps.max_open_positions;
    for (const held of state.positions.values()) if (held.qty > 0n) slots--;
    let cash = state.cash;
    for (const { symbol } of state.hello.symbols) {
      if (orders.length >= caps.max_orders_per_bar) break;
      if (!fresh.has(symbol) || exiting.has(symbol)) continue;
      const s = series.get(symbol)!;
      const held = state.positions.get(symbol);
      const holding = held !== undefined && held.qty > 0n;
      const close = state.close(symbol)!;
      if (close <= 0n) continue;
      let buy = false;
      if (holding) {
        buy = s.buyCount < 8 && s.lastBuyPx !== null
          && close * BPS <= s.lastBuyPx * (BPS - 20n);
      } else if (slots > 0 && s.ema20.value !== null && s.ema50.value !== null
        && s.atr !== null && s.rsi !== null) {
        const price = Number(close);
        buy = price > s.ema50.value
          && (price < s.ema20.value - 0.7 * s.atr || s.rsi < 25);
      }
      // Every buy is exactly $100; same-reply sells free no cash or slots.
      if (!buy || cash < lot || state.weightRoom(symbol) < lot) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: lot, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= lot;
      if (!holding) slots--;
    }
    return orders;
  },
});
