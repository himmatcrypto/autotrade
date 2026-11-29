const axios = require('axios');

// Fallback list of top liquid NSE stocks in case NSE India blocks direct CSV/API access
const FALLBACK_NIFTY_SYMBOLS = [
  'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'INFY', 'HINDUNILVR', 'ITC', 'SBIN',
  'BHARTIARTL', 'KOTAKBANK', 'LT', 'AXISBANK', 'ASIANPAINT', 'MARUTI', 'SUNPHARMA',
  'TITAN', 'BAJFINANCE', 'ULTRACEMCO', 'WIPRO', 'NESTLEIND', 'HCLTECH', 'M&M',
  'NTPC', 'POWERGRID', 'TATAMOTORS', 'TATASTEEL', 'ONGC', 'JSWSTEEL', 'ADANIENT',
  'ADANIPORTS', 'COALINDIA', 'BAJAJFINSV', 'GRASIM', 'TECHM', 'HINDALCO', 'INDUSINDBK',
  'DRREDDY', 'CIPLA', 'DIVISLAB', 'APOLLOHOSP', 'EICHERMOT', 'BPCL', 'HEROMOTOCO',
  'BRITANNIA', 'SBILIFE', 'HDFCLIFE', 'TATACONSUM', 'UPL', 'LTIM', 'BAJAJ-AUTO',
  'TRENT', 'BEL', 'HAL', 'VBL', 'ZOMATO', 'DLF', 'SIEMENS', 'ABB', 'PIDILITIND',
  'GODREJCP', 'DABUR', 'HAVELLS', 'AMBUJACEM', 'INDIGO', 'GAIL', 'IOC', 'VEDL',
  'BANKBARODA', 'PNB', 'CANBK', 'UNIONBANK', 'RECLTD', 'PFC', 'IRCTC', 'IRFC',
  'RVNL', 'MAZDOCK', 'COCHINSHIP', 'BHEL', 'TATAPOWER', 'NHPC', 'SJVN', 'SUZLON',
  'YESBANK', 'IDEA', 'IDFCFIRSTB', 'FEDERALBNK', 'AUBANK', 'BANDHANBNK', 'CHOLAFIN',
  'MUTHOOTFIN', 'MANAPPURAM', 'PERSISTENT', 'COFORGE', 'MPHASIS', 'KPITTECH', 'TATAELXSI',
  'DIXON', 'POLYCAB', 'KEI', 'ASTRAL', 'SUPREMEIND', 'CUMMINSIND', 'THERMAX', 'CGPOWER',
  'TVSMOTOR', 'ASHOKLEY', 'MOTHERSON', 'BHARATFORG', 'BALKRISIND', 'MRF', 'APOLLOTYRE',
  'LUPIN', 'AUROPHARMA', 'BIOCON', 'TORNTPHARM', 'ALKEM', 'GLENMARK', 'LAURUSLABS',
  'MAXHEALTH', 'FORTIS', 'SYNGENE', 'DMART', 'NYKAA', 'PAYTM', 'POLICYBZR', 'DELHIVERY'
];

const NSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Referer': 'https://www.nseindia.com/',
};

let nseCookies = '';
let cookieTimestamp = 0;

/**
 * Obtains fresh session cookies from NSE India homepage.
 */
async function getNseCookies() {
  const now = Date.now();
  if (nseCookies && now - cookieTimestamp < 5 * 60 * 1000) {
    return nseCookies;
  }
  try {
    const res = await axios.get('https://www.nseindia.com', {
      headers: NSE_HEADERS,
      timeout: 8000,
    });
    const setCookie = res.headers['set-cookie'];
    if (Array.isArray(setCookie)) {
      nseCookies = setCookie.map((c) => c.split(';')[0]).join('; ');
      cookieTimestamp = now;
    }
  } catch {
    // Ignore cookie fetch errors; fallback will handle it
  }
  return nseCookies;
}

/**
 * Fetches Nifty 500 stock symbols from NSE India's official CSV or API.
 * Falls back to a curated liquid NSE list if NSE blocks the request.
 * @param {number} limit
 * @returns {Promise<string[]>}
 */
async function fetchNifty500Symbols(limit = 500) {
  try {
    const res = await axios.get(
      'https://archives.nseindia.com/content/indices/ind_nifty500list.csv',
      {
        headers: { 'User-Agent': NSE_HEADERS['User-Agent'] },
        timeout: 10000,
      }
    );
    const lines = String(res.data).split(/\r?\n/).slice(1);
    const symbols = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      // CSV columns: Company Name, Industry, Symbol, Series, ISIN Code
      const cols = line.split(',');
      if (cols.length >= 3) {
        const sym = cols[2].trim().replace(/"/g, '');
        if (sym && sym !== 'Symbol') {
          symbols.push(sym);
        }
      }
    }
    if (symbols.length > 50) {
      return symbols.slice(0, limit);
    }
  } catch {
    // Fallback below
  }

  return FALLBACK_NIFTY_SYMBOLS.slice(0, limit);
}

/**
 * Fetches live quote metadata from NSE India for a single symbol.
 * @param {string} symbol
 */
async function fetchNseQuote(symbol) {
  try {
    const cookies = await getNseCookies();
    const res = await axios.get(
      `https://www.nseindia.com/api/quote-equity?symbol=${encodeURIComponent(symbol)}`,
      {
        headers: { ...NSE_HEADERS, Cookie: cookies },
        timeout: 6000,
      }
    );
    const priceInfo = res.data?.priceInfo;
    if (!priceInfo) return null;
    return {
      source: 'NSE India',
      lastPrice: Number(priceInfo.lastPrice),
      changePct: Number(priceInfo.pChange),
      vwap: Number(priceInfo.vwap) || null,
      dayHigh: Number(priceInfo.intraDayHighLow?.max) || null,
      dayLow: Number(priceInfo.intraDayHighLow?.min) || null,
    };
  } catch {
    return null;
  }
}

module.exports = {
  fetchNifty500Symbols,
  fetchNseQuote,
  FALLBACK_NIFTY_SYMBOLS,
};
