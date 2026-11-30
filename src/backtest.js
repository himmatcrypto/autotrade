const axios = require('axios');
const { FALLBACK_NIFTY_SYMBOLS } = require('./data/nse');
const { calculateTradePlan, computeTrailingStop } = require('./engine/risk');

const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

function calcEMAArray(values, period) {
  const result = new Array(values.length).fill(null);
  if (values.length < period) return result;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = ema;
  }
  return result;
}

function calcRSIArray(closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

async function fetchHistory(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol + '.NS')}?range=6mo&interval=1d`;
    const res = await axios.get(url, { headers: YAHOO_HEADERS, timeout: 6000 });
    const result = res.data?.chart?.result?.[0];
    if (!result) return null;

    const timestamps = result.timestamp || [];
    const q = result.indicators?.quote?.[0];
    if (!q || !q.close) return null;

    const bars = [];
    for (let i = 0; i < timestamps.length; i++) {
      if (q.open[i] != null && q.high[i] != null && q.low[i] != null && q.close[i] != null && q.volume[i] != null) {
        bars.push({
          date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
          open: q.open[i],
          high: q.high[i],
          low: q.low[i],
          close: q.close[i],
          volume: q.volume[i],
        });
      }
    }
    if (bars.length < 30) return null;

    const closes = bars.map((b) => b.close);
    const ema9 = calcEMAArray(closes, 9);
    const ema21 = calcEMAArray(closes, 21);
    const rsi14 = calcRSIArray(closes, 14);

    return { symbol, bars, ema9, ema21, rsi14 };
  } catch {
    return null;
  }
}

function simulateDayTrade(bar, side = 'BUY') {
  const entry = bar.open;
  if (entry > 50000) return null;

  const qty = Math.floor(50000 / entry); // 5x MIS on ₹10,000 cash
  if (qty <= 0) return null;

  const isBuy = side === 'BUY';
  let sl = Number((isBuy ? entry * 0.98 : entry * 1.02).toFixed(2));
  const target = Number((isBuy ? entry * 1.10 : entry * 0.90).toFixed(2));

  if (isBuy ? bar.low <= sl : bar.high >= sl) {
    const pnl = (isBuy ? sl - entry : entry - sl) * qty;
    return { side, entry, exit: sl, qty, pnl, reason: 'SL Hit (-2%)' };
  }
  if (isBuy ? bar.high >= target : bar.low <= target) {
    const pnl = (isBuy ? target - entry : entry - target) * qty;
    return { side, entry, exit: target, qty, pnl, reason: 'Target Hit (+10%)' };
  }

  const peak = isBuy ? bar.high : bar.low;
  const trailedSl = computeTrailingStop(entry, sl, peak, side);
  const trailedHit = isBuy ? (trailedSl > sl && bar.close <= trailedSl) : (trailedSl < sl && bar.close >= trailedSl);
  if (trailedHit) {
    const pnl = (isBuy ? trailedSl - entry : entry - trailedSl) * qty;
    return { side, entry, exit: trailedSl, qty, pnl, reason: 'Trailing SL' };
  }

  const pnl = (isBuy ? bar.close - entry : entry - bar.close) * qty;
  return { side, entry, exit: bar.close, qty, pnl, reason: 'EOD Close' };
}

async function runBacktest() {
  const universe = FALLBACK_NIFTY_SYMBOLS.slice(0, 50);
  console.log(`Fetching 3-month daily data for ${universe.length} liquid NSE stocks...`);

  const histories = (await Promise.all(universe.map(fetchHistory))).filter(Boolean);
  if (histories.length === 0) {
    console.error('Failed to fetch historical data.');
    process.exit(1);
  }

  // Collect all unique dates from the last ~80 trading days (4 months)
  const allDates = [...new Set(histories.flatMap((h) => h.bars.map((b) => b.date)))].sort();
  const testDates = allDates.slice(-80);

  let totalPnl = 0;
  let wins = 0;
  let trades = 0;

  console.log('\n=== DAILY BACKTEST RESULTS (₹10,000 Capital | 2% SL | 7% Target | Trailing SL) ===');
  console.log('Date       | Symbol     | Entry    | Exit     | Qty | P&L (₹)  | Reason');
  console.log('-----------|------------|----------|----------|-----|----------|------------------');

  for (const date of testDates) {
    const candidates = [];

    for (const h of histories) {
      const idx = h.bars.findIndex((b) => b.date === date);
      if (idx < 21) continue;

      const prevIdx = idx - 1;
      const prevBar = h.bars[prevIdx];
      const ema9 = h.ema9[prevIdx];
      const ema21 = h.ema21[prevIdx];
      const rsi = h.rsi14[prevIdx];
      if (!ema9 || !ema21 || !rsi) continue;

      const avgVol =
        h.bars.slice(prevIdx - 20, prevIdx).reduce((s, b) => s + b.volume, 0) / 20;
      const volRatio = avgVol > 0 ? prevBar.volume / avgVol : 1;

      let buyScore = 0;
      let sellScore = 0;
      if (volRatio >= 1.3) { buyScore += 15; sellScore += 15; }
      if (volRatio >= 2.0) { buyScore += 15; sellScore += 15; }
      if (ema9 > ema21 && prevBar.close > ema9) buyScore += 25;
      else if (ema9 < ema21 && prevBar.close < ema9) sellScore += 25;
      if (rsi >= 55 && rsi <= 72) buyScore += 20;
      else if (rsi >= 28 && rsi <= 45) sellScore += 20;

      const side = sellScore > buyScore ? 'SELL' : 'BUY';
      const score = Math.max(buyScore, sellScore);

      if (score >= 40) {
        candidates.push({ symbol: h.symbol, side, score, bar: h.bars[idx] });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const dayPicks = candidates.slice(0, 5); // Max 5 trades per day

    if (dayPicks.length === 0) {
      console.log(`${date} | NO TRADE   | -        | -        | -   |     0.00 | No setup`);
      continue;
    }

    let dayGrossPnl = 0;
    for (const pick of dayPicks) {
      const res = simulateDayTrade(pick.bar, pick.side);
      if (!res) continue;

      trades++;
      dayGrossPnl += res.pnl;
      totalPnl += res.pnl;
      if (res.pnl > 0) wins++;

      const symPad = `${pick.symbol}(${res.side[0]})`.padEnd(12, ' ');
      const entPad = res.entry.toFixed(2).padStart(8, ' ');
      const extPad = res.exit.toFixed(2).padStart(8, ' ');
      const qtyPad = String(res.qty).padStart(3, ' ');
      const pnlPad = res.pnl.toFixed(2).padStart(8, ' ');
      console.log(`${date} | ${symPad} | ${entPad} | ${extPad} | ${qtyPad} | ${pnlPad} | ${res.reason}`);
    }
    // Deduct ₹80 daily brokerage/charges
    totalPnl -= 80;
    console.log(`${date} | CHARGES    | -        | -        | -   |   -80.00 | Daily Charges (Net: ₹${(dayGrossPnl - 80).toFixed(2)})`);
  }

  const winRate = trades > 0 ? ((wins / trades) * 100).toFixed(1) : '0.0';
  console.log('----------------------------------------------------------------------------------');
  console.log(`Total Trades: ${trades} | Wins: ${wins} (${winRate}%) | Total P&L: ₹${totalPnl.toFixed(2)} | Return on ₹10,000: ${((totalPnl / 10000) * 100).toFixed(2)}%`);
}

runBacktest().catch((err) => {
  console.error(err);
  process.exit(1);
});
