const config = require('../config');

/**
 * Calculates ₹10,000 intraday position sizing, 2% Stop Loss, 7% Target,
 * and Trailing Stop Loss schedule.
 * @param {number} entryPrice
 * @param {'BUY'|'SELL'} side
 */
function calculateTradePlan(entryPrice, side = 'BUY') {
  const capital = config.capitalInr;
  const slPct = config.stopLossPct / 100;
  const targetPct = config.targetPct / 100;

  const qty = Math.floor(capital / entryPrice);
  const deployedCapital = Number((qty * entryPrice).toFixed(2));

  const isBuy = side === 'BUY';
  const stopLoss = Number((isBuy ? entryPrice * (1 - slPct) : entryPrice * (1 + slPct)).toFixed(2));
  const target = Number((isBuy ? entryPrice * (1 + targetPct) : entryPrice * (1 - targetPct)).toFixed(2));

  const maxLossInr = Number((qty * Math.abs(entryPrice - stopLoss)).toFixed(2));
  const maxProfitInr = Number((qty * Math.abs(target - entryPrice)).toFixed(2));

  // Trailing Stop Loss milestones (5-minute candle basis for 4% intraday target)
  const trailingRules = [
    { triggerPct: 1.0, newSlPct: 0.0, label: 'At +1.0% move -> Trail SL to Breakeven (0%)' },
    { triggerPct: 2.0, newSlPct: 1.0, label: 'At +2.0% move -> Trail SL to +1.0%' },
    { triggerPct: 3.0, newSlPct: 2.0, label: 'At +3.0% move -> Trail SL to +2.0%' },
  ];

  return {
    side,
    entryPrice,
    qty,
    deployedCapital,
    stopLoss,
    target,
    maxLossInr,
    maxProfitInr,
    trailingRules,
  };
}

/**
 * Computes updated Trailing Stop Loss given current price, entry, and highest/lowest seen.
 */
function computeTrailingStop(entryPrice, currentStopLoss, peakPrice, side = 'BUY') {
  const isBuy = side === 'BUY';
  const movePct = isBuy
    ? ((peakPrice - entryPrice) / entryPrice) * 100
    : ((entryPrice - peakPrice) / entryPrice) * 100;

  let newSlPct = -config.stopLossPct; // default -2%
  if (movePct >= 3.0) newSlPct = 2.0;
  else if (movePct >= 2.0) newSlPct = 1.0;
  else if (movePct >= 1.0) newSlPct = 0.0;

  const candidateSl = Number(
    (isBuy ? entryPrice * (1 + newSlPct / 100) : entryPrice * (1 - newSlPct / 100)).toFixed(2)
  );

  // Only tighten SL, never widen it
  if (isBuy) {
    return Math.max(currentStopLoss, candidateSl);
  }
  return Math.min(currentStopLoss, candidateSl);
}

module.exports = {
  calculateTradePlan,
  computeTrailingStop,
};
