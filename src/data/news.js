const axios = require('axios');
const { XMLParser } = require('fast-xml-parser');

const parser = new XMLParser({ ignoreAttributes: false });

const BULLISH_WORDS = [
  'surge', 'surges', 'rally', 'rallies', 'jump', 'jumps', 'gain', 'gains',
  'profit', 'growth', 'beat', 'beats', 'upgrade', 'upgraded', 'buy', 'bullish',
  'order win', 'contract', 'expansion', 'record', 'high', 'strong', 'outperform',
  'dividend', 'acquisition', 'partnership', 'approval'
];

const BEARISH_WORDS = [
  'fall', 'falls', 'drop', 'drops', 'plunge', 'plunges', 'loss', 'losses',
  'miss', 'misses', 'downgrade', 'downgraded', 'sell', 'bearish', 'weak',
  'decline', 'slump', 'crash', 'probe', 'penalty', 'fine', 'lawsuit', 'debt',
  'warning', 'cut', 'cuts', 'low'
];

/**
 * Scores a headline for bullish/bearish sentiment.
 * @param {string} text
 * @returns {number} positive for bullish, negative for bearish
 */
function scoreHeadline(text) {
  const lower = (text || '').toLowerCase();
  let score = 0;
  for (const w of BULLISH_WORDS) {
    if (lower.includes(w)) score += 1;
  }
  for (const w of BEARISH_WORDS) {
    if (lower.includes(w)) score -= 1;
  }
  return score;
}

/**
 * Fetches latest Indian market or stock-specific news via Google News RSS.
 * @param {string} [symbol] Optional NSE symbol (e.g., 'RELIANCE')
 * @param {number} [limit=5]
 */
async function fetchLatestNews(symbol = '', limit = 5) {
  try {
    const query = symbol
      ? `${symbol} NSE stock India`
      : 'NSE Nifty Sensex Indian stock market today';
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;

    const res = await axios.get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 7000,
    });

    const parsed = parser.parse(res.data);
    const items = parsed?.rss?.channel?.item;
    if (!items) return { articles: [], sentimentScore: 0, sentimentLabel: 'Neutral' };

    const list = Array.isArray(items) ? items : [items];
    let totalScore = 0;
    const articles = list.slice(0, limit).map((item) => {
      const title = item.title || '';
      const s = scoreHeadline(title);
      totalScore += s;
      return {
        title,
        link: item.link || '',
        pubDate: item.pubDate || '',
        sentiment: s > 0 ? 'Bullish' : s < 0 ? 'Bearish' : 'Neutral',
      };
    });

    const sentimentLabel =
      totalScore > 0 ? 'Bullish' : totalScore < 0 ? 'Bearish' : 'Neutral';

    return {
      articles,
      sentimentScore: totalScore,
      sentimentLabel,
    };
  } catch {
    return { articles: [], sentimentScore: 0, sentimentLabel: 'Neutral' };
  }
}

module.exports = {
  fetchLatestNews,
};
