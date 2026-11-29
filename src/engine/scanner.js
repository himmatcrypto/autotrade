const config = require('../config');
const { fetchNifty500Symbols, fetchNseQuote } = require('../data/nse');
const { fetchYahooData } = require('../data/yahoo');
const { fetchGoogleFinanceQuote } = require('../data/google');
const { fetchLatestNews } = require('../data/news');
const { calculateTradePlan } = require('./risk');

/**
 * Scores a stock for intraday momentum & breakout potential.
 * @param {object} y Yahoo Finance data
 */
function scoreTechnicals(y) {
  let score = 0;
  const reasons = [];

  if (y.lastPrice > config.capitalInr) {
    return { score: -999, reasons: ['Price exceeds ₹10,000 capital'] };
  }

  // Volume surge
  if (y.volumeRatio >= 2.0) {
    score += 30;
    reasons.push(`High volume surge (${y.volumeRatio}x avg)`);
  } else if (y.volumeRatio >= 1.3) {
    score += 15;
    reasons.push(`Above-avg volume (${y.volumeRatio}x)`);
  }

  // EMA 9 > EMA 21 bullish crossover / trend
  if (y.ema9 && y.ema21) {
    if (y.ema9 > y.ema21 && y.lastPrice > y.ema9) {
      score += 25;
      reasons.push('Bullish EMA9 > EMA21 & price above EMA9');
    } else if (y.ema9 < y.ema21 && y.lastPrice < y.ema9) {
      score -= 10;
    }
  }

  // RSI sweet spot for intraday momentum (55-72)
  if (y.rsi14 !== null) {
    if (y.rsi14 >= 55 && y.rsi14 <= 72) {
      score += 20;
      reasons.push(`Strong RSI(14): ${y.rsi14}`);
    } else if (y.rsi14 > 75) {
      score -= 10;
      reasons.push(`Overbought RSI(14): ${y.rsi14}`);
    }
  }

  // Intraday price momentum
  if (y.changePct >= 1.0 && y.changePct <= 5.0) {
    score += 20;
    reasons.push(`Positive momentum (+${y.changePct}%)`);
  }

  return { score, reasons };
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
      const { score, reasons } = scoreTechnicals(y);
      if (score > 20) {
        results.push({ ...y, score, reasons });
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

      const entryPrice = nse?.lastPrice || google?.lastPrice || item.lastPrice;
      const plan = calculateTradePlan(entryPrice, 'BUY');

      return {
        symbol: item.symbol,
        score: item.score + news.sentimentScore * 5,
        reasons: item.reasons,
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
  const plan = calculateTradePlan(entryPrice, 'BUY');
  const tech = yahoo ? scoreTechnicals(yahoo) : { score: 0, reasons: [] };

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
