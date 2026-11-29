const axios = require('axios');

const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

/**
 * Calculates Exponential Moving Average (EMA) for an array of numbers.
 */
function calcEMA(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

/**
 * Calculates RSI(14) from closing prices.
 */
function calcRSI(closes, period = 14) {
  if (closes.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Fetches 1-month daily OHLCV from Yahoo Finance for an NSE symbol and computes technicals.
 * @param {string} symbol
 */
async function fetchYahooData(symbol) {
  try {
    const ticker = `${symbol}.NS`;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1mo&interval=1d`;
    const res = await axios.get(url, { headers: YAHOO_HEADERS, timeout: 6000 });
    const result = res.data?.chart?.result?.[0];
    if (!result) return null;

    const meta = result.meta || {};
    const quote = result.indicators?.quote?.[0];
    if (!quote || !quote.close) return null;

    const closes = [];
    const volumes = [];
    const highs = [];
    const lows = [];

    for (let i = 0; i < quote.close.length; i++) {
      if (quote.close[i] != null && quote.volume[i] != null) {
        closes.push(quote.close[i]);
        volumes.push(quote.volume[i]);
        highs.push(quote.high[i] ?? quote.close[i]);
        lows.push(quote.low[i] ?? quote.close[i]);
      }
    }

    if (closes.length < 15) return null;

    const lastPrice = meta.regularMarketPrice || closes[closes.length - 1];
    const prevClose = meta.chartPreviousClose || closes[closes.length - 2];
    const changePct = prevClose ? ((lastPrice - prevClose) / prevClose) * 100 : 0;

    const latestVol = volumes[volumes.length - 1] || 0;
    const avgVol20 =
      volumes.slice(-21, -1).reduce((a, b) => a + b, 0) /
      Math.max(1, volumes.slice(-21, -1).length);
    const volumeRatio = avgVol20 > 0 ? latestVol / avgVol20 : 1;

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const rsi14 = calcRSI(closes, 14);

    return {
      source: 'Yahoo Finance',
      symbol,
      lastPrice: Number(lastPrice.toFixed(2)),
      prevClose: Number(prevClose.toFixed(2)),
      changePct: Number(changePct.toFixed(2)),
      volume: latestVol,
      avgVol20: Math.round(avgVol20),
      volumeRatio: Number(volumeRatio.toFixed(2)),
      ema9: ema9 ? Number(ema9.toFixed(2)) : null,
      ema21: ema21 ? Number(ema21.toFixed(2)) : null,
      rsi14: rsi14 ? Number(rsi14.toFixed(2)) : null,
      dayHigh: highs[highs.length - 1] ? Number(highs[highs.length - 1].toFixed(2)) : null,
      dayLow: lows[lows.length - 1] ? Number(lows[lows.length - 1].toFixed(2)) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches 5-minute intraday candles from Yahoo Finance for an NSE symbol.
 * @param {string} symbol
 * @param {string} [range='5d']
 */
async function fetchYahoo5mCandles(symbol, range = '5d') {
  try {
    const ticker = `${symbol}.NS`;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=5m`;
    const res = await axios.get(url, { headers: YAHOO_HEADERS, timeout: 6000 });
    const result = res.data?.chart?.result?.[0];
    if (!result) return [];

    const timestamps = result.timestamp || [];
    const q = result.indicators?.quote?.[0];
    if (!q || !q.close) return [];

    const candles = [];
    for (let i = 0; i < timestamps.length; i++) {
      if (q.open[i] != null && q.high[i] != null && q.low[i] != null && q.close[i] != null) {
        candles.push({
          date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
          time: timestamps[i],
          open: q.open[i],
          high: q.high[i],
          low: q.low[i],
          close: q.close[i],
        });
      }
    }
    return candles;
  } catch {
    return [];
  }
}

module.exports = {
  fetchYahooData,
  fetchYahoo5mCandles,
};
