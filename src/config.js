require('dotenv').config();

module.exports = {
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  capitalInr: Number(process.env.CAPITAL_INR) || 250000,
  maxDailyExposureInr: Number(process.env.MAX_DAILY_EXPOSURE_INR) || 1250000,
  stopLossPct: Number(process.env.STOP_LOSS_PCT) || 2,
  targetPct: Number(process.env.TARGET_PCT) || 10,
  trailingStepPct: Number(process.env.TRAILING_STEP_PCT) || 1.0,
  maxScanStocks: Number(process.env.MAX_SCAN_STOCKS) || 500,
  scanConcurrency: Number(process.env.SCAN_CONCURRENCY) || 10,
  topPicksCount: Number(process.env.TOP_PICKS_COUNT) || 5,
  maxTradesPerDay: Number(process.env.MAX_TRADES_PER_DAY) || 5,
  angel: {
    apiKey: process.env.ANGEL_API_KEY || '',
    clientCode: process.env.ANGEL_CLIENT_CODE || '',
    pin: process.env.ANGEL_PIN || '',
    totpSecret: process.env.ANGEL_TOTP_SECRET || '',
  },
};
