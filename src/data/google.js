const axios = require('axios');
const cheerio = require('cheerio');

/**
 * Scrapes Google Finance quote page for an NSE stock to cross-verify price and change.
 * @param {string} symbol
 */
async function fetchGoogleFinanceQuote(symbol) {
  try {
    const url = `https://www.google.com/finance/quote/${encodeURIComponent(symbol)}:NSE`;
    const res = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 6000,
    });

    const $ = cheerio.load(res.data);
    const priceText = $('.YMlKec.fxKbKc').first().text().replace(/[₹,\s]/g, '');
    const price = parseFloat(priceText);

    if (Number.isNaN(price)) return null;

    return {
      source: 'Google Finance',
      symbol,
      lastPrice: price,
      url,
    };
  } catch {
    return null;
  }
}

module.exports = {
  fetchGoogleFinanceQuote,
};
