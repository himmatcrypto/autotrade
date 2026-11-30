const config = require('../config');
const { fetchNifty500Symbols, fetchNseQuote } = require('../data/nse');
const { fetchYahooData } = require('../data/yahoo');
const { fetchGoogleFinanceQuote } = require('../data/google');
const { fetchLatestNews } = require('../data/news');
const { calculateTradePlan } = require('./risk');

/**
 * Scores a stock for intraday BUY or SELL momentum & breakout potential.
 * @param {object} y Yahoo Finance data
 */
function scoreTechnicals(y) {
  if (y.lastPrice > config.capitalInr) {
    return { side: 'BUY', score: -999, reasons: ['Price exceeds ₹10,000 capital'] };
  }

  let buyScore = 0;
  const buyReasons = [];
  let sellScore = 0;
  const sellReasons = [];

  // Volume surge (applies to both BUY and SELL)
  if (y.volumeRatio >= 2.0) {
    buyScore += 30;
    sellScore += 30;
    buyReasons.push(`High volume surge (${y.volumeRatio}x avg)`);
    sellReasons.push(`High volume surge (${y.volumeRatio}x avg)`);
  } else if (y.volumeRatio >= 1.3) {
    buyScore += 15;
    sellScore += 15;
    buyReasons.push(`Above-avg volume (${y.volumeRatio}x)`);
    sellReasons.push(`Above-avg volume (${y.volumeRatio}x)`);
  }

  // EMA 9 vs EMA 21
  if (y.ema9 && y.ema21) {
    if (y.ema9 > y.ema21 && y.lastPrice > y.ema9) {
      buyScore += 25;
      buyReasons.push('Bullish EMA9 > EMA21 & price above EMA9');
    } else if (y.ema9 < y.ema21 && y.lastPrice < y.ema9) {
      sellScore += 25;
      sellReasons.push('Bearish EMA9 < EMA21 & price below EMA9');
    }
  }

  // RSI sweet spot
  if (y.rsi14 !== null) {
    if (y.rsi14 >= 55 && y.rsi14 <= 72) {
      buyScore += 20;
      buyReasons.push(`Strong RSI(14): ${y.rsi14}`);
    } else if (y.rsi14 >= 28 && y.rsi14 <= 45) {
      sellScore += 20;
      sellReasons.push(`Bearish RSI(14): ${y.rsi14}`);
    }
  }

  // Intraday price momentum
  if (y.changePct >= 1.0 && y.changePct <= 5.0) {
    buyScore += 20;
    buyReasons.push(`Positive momentum (+${y.changePct}%)`);
  } else if (y.changePct <= -1.0 && y.changePct >= -5.0) {
    sellScore += 20;
    sellReasons.push(`Negative momentum (${y.changePct}%)`);
  }

  if (sellScore > buyScore) {
    return { side: 'SELL', score: sellScore, reasons: sellReasons };
  }
  return { side: 'BUY', score: buyScore, reasons: buyReasons };
}

/**
 * Runs a batched scan across Nifty 500 stocks, then enriches top candidates
 * with NSE India, Google Finance, and Latest News sentiment.
 * @param {function} [onProgress]
 */
async function scanNseTop500(onProgress) {
  const symbols = await fetchNifty500Symbols(config.maxScanStocks);
  const results = [];
  const batchSize = config.scanConcurrency;

  for (let i = 0; i < symbols.length; i += batchSize) {
    const batch = symbols.slice(i, i + batchSize);
    const batchData = await Promise.all(batch.map((sym) => fetchYahooData(sym)));

    for (const y of batchData) {
      if (!y) continue;
      const { side, score, reasons } = scoreTechnicals(y);
      if (score > 20) {
        results.push({ ...y, side, score, reasons });
      }
    }

    if (onProgress && (i + batchSize) % 100 === 0) {
      onProgress(Math.min(i + batchSize, symbols.length), symbols.length);
    }
  }

  // Sort by technical score descending and take top candidates
  results.sort((a, b) => b.score - a.score);
  const topCandidates = results.slice(0, config.topPicksCount);

  // Enrich top candidates with NSE India, Google Finance, and Latest News
  const enriched = await Promise.all(
    topCandidates.map(async (item) => {
      const [nse, google, news] = await Promise.all([
        fetchNseQuote(item.symbol),
        fetchGoogleFinanceQuote(item.symbol),
        fetchLatestNews(item.symbol, 3),
      ]);

      const ltp = nse?.lastPrice || google?.lastPrice || item.lastPrice;
      const vwap = nse?.vwap || null;

      // Optimal Limit Entry Price (0.05 NSE tick) for highest profit probability
      const supportRef = vwap || item.ema9 || ltp;
      let entryPrice = ltp;
      if (item.side === 'BUY') {
        const pullback = Math.max(ltp * 0.996, Math.min(ltp, supportRef));
        entryPrice = Math.round(pullback * 20) / 20;
      } else {
        const bounce = Math.min(ltp * 1.004, Math.max(ltp, supportRef));
        entryPrice = Math.round(bounce * 20) / 20;
      }

      // Institutional VWAP & Cross-Source Confirmation
      let instScore = 0;
      const instReasons = [...item.reasons, `Optimal Limit: ₹${entryPrice} (LTP ₹${ltp})`];
      if (vwap) {
        if (item.side === 'BUY' && ltp > vwap) {
          instScore += 20;
          instReasons.push(`Above NSE VWAP (₹${vwap})`);
        } else if (item.side === 'SELL' && ltp < vwap) {
          instScore += 20;
          instReasons.push(`Below NSE VWAP (₹${vwap})`);
        }
      }
      if (nse && google) {
        instScore += 10;
        instReasons.push('NSE + Google Finance verified');
      }

      const plan = calculateTradePlan(entryPrice, item.side);
      const newsBoost = item.side === 'BUY' ? news.sentimentScore * 5 : -news.sentimentScore * 5;

      return {
        symbol: item.symbol,
        side: item.side,
        score: item.score + instScore + newsBoost,
        reasons: instReasons,
        yahoo: item,
        nse,
        google,
        news,
        plan,
      };
    })
  );

  enriched.sort((a, b) => b.score - a.score);
  return {
    scannedCount: symbols.length,
    picks: enriched,
  };
}

/**
 * Deep-dive analysis for a single NSE symbol.
 * @param {string} symbol
 */
async function analyzeSingleStock(symbol) {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9&-]/g, '');
  const [yahoo, nse, google, news] = await Promise.all([
    fetchYahooData(cleanSym),
    fetchNseQuote(cleanSym),
    fetchGoogleFinanceQuote(cleanSym),
    fetchLatestNews(cleanSym, 4),
  ]);

  if (!yahoo && !nse && !google) {
    return null;
  }

  const entryPrice = nse?.lastPrice || google?.lastPrice || yahoo?.lastPrice;
  const tech = yahoo ? scoreTechnicals(yahoo) : { side: 'BUY', score: 0, reasons: [] };
  const plan = calculateTradePlan(entryPrice, tech.side);

  return {
    symbol: cleanSym,
    yahoo,
    nse,
    google,
    news,
    plan,
    reasons: tech.reasons,
  };
}

module.exports = {
  scanNseTop500,
  analyzeSingleStock,
};
