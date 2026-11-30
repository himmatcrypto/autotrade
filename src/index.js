const TelegramBot = require('node-telegram-bot-api');
const config = require('./config');
const { scanNseTop500, analyzeSingleStock } = require('./engine/scanner');
const { calculateTradePlan, computeTrailingStop } = require('./engine/risk');
const { fetchLatestNews } = require('./data/news');
const { fetchYahooData } = require('./data/yahoo');
const angelone = require('./broker/angelone');

if (!config.telegramToken) {
  console.error('ERROR: TELEGRAM_BOT_TOKEN is missing in .env file.');
  process.exit(1);
}

const bot = new TelegramBot(config.telegramToken, { polling: true });

// Active tracked trades: Map<chatId, Map<symbol, tradeState>>
const trackedTrades = new Map();
// Daily trade counter: Map<chatId, { date: string, count: number }>
const dailyTradeCount = new Map();

function getTodayStr() {
  return new Date().toISOString().slice(0, 10);
}

function formatPickMessage(pick, index) {
  const { symbol, plan, yahoo, nse, google, news, reasons } = pick;
  const sources = [];
  if (yahoo) sources.push(`Yahoo: ₹${yahoo.lastPrice}`);
  if (nse) sources.push(`NSE: ₹${nse.lastPrice}`);
  if (google) sources.push(`Google: ₹${google.lastPrice}`);

  const lines = [
    `*#${index + 1} ${symbol}* (Score: ${pick.score})`,
    `• *Optimal LIMIT ${plan.side}:* ₹${plan.entryPrice} (5x MIS)`,
    `• *Qty (5x MIS ₹${config.capitalInr} exposure):* ${plan.qty} shares (₹${plan.deployedCapital})`,
    `• *Stop Loss (-${config.stopLossPct}%):* ₹${plan.stopLoss} (Max Loss: ₹${plan.maxLossInr})`,
    `• *Target (+${config.targetPct}%):* ₹${plan.target} (Max Profit: ₹${plan.maxProfitInr})`,
    `• *Sources:* ${sources.join(' | ')}`,
    `• *News Sentiment:* ${news.sentimentLabel} (${news.articles.length} articles)`,
    `• *Signals:* ${reasons.slice(0, 3).join(', ') || 'Momentum'}`,
    `👉 Track live: \`/track ${symbol} ${plan.entryPrice}\``,
  ];
  return lines.join('\n');
}

bot.onText(/\/start|\/help/, (msg) => {
  const helpText = [
    `📈 *NSE Top 500 Intraday Bot*`,
    `Capital: *₹${config.capitalInr}* | SL: *${config.stopLossPct}%* | Target: *${config.targetPct}%* | *Trailing SL*`,
    ``,
    `*Commands:*`,
    `/scan — Scan NSE Top 500 (Yahoo + Google + NSE + News) for top intraday setups`,
    `/analyze <SYMBOL> — Deep-dive on a stock (e.g. \`/analyze RELIANCE\`)`,
    `/news [SYMBOL] — Latest market or stock news with sentiment`,
    `/track <SYMBOL> <ENTRY> — Track a ₹${config.capitalInr} trade with live Trailing SL alerts`,
    `/positions — View active tracked trades & live P&L`,
    `/stoptrack <SYMBOL> — Stop tracking a trade`,
  ].join('\n');
  bot.sendMessage(msg.chat.id, helpText, { parse_mode: 'Markdown' });
});

bot.onText(/\/scan/, async (msg) => {
  const chatId = msg.chat.id;
  const statusMsg = await bot.sendMessage(
    chatId,
    `🔍 Scanning NSE Top ${config.maxScanStocks} stocks across Yahoo Finance, NSE India, Google Finance & News...\nThis may take 20-40 seconds.`
  );

  try {
    const { scannedCount, picks } = await scanNseTop500((done, total) => {
      bot.editMessageText(
        `🔍 Scanning NSE Top ${total} stocks... (${done}/${total} checked)`,
        { chat_id: chatId, message_id: statusMsg.message_id }
      ).catch(() => {});
    });

    if (picks.length === 0) {
      return bot.sendMessage(chatId, `Scanned ${scannedCount} stocks. No strong intraday setups found right now.`);
    }

    const header = `✅ *Scanned ${scannedCount} NSE Stocks — Top ${picks.length} Intraday Setups (₹${config.capitalInr} Capital)*\n\n`;
    const body = picks.map((p, i) => formatPickMessage(p, i)).join('\n\n');
    const footer = `\n\n_Trailing SL: +1% -> Breakeven | +2% -> +1% | +3% -> +2%_`;

    const inlineKeyboard = picks.map((p) => {
      const icon = p.plan.side === 'SELL' ? '🔴' : '🟢';
      return [
        { text: `${icon} LIMIT ${p.plan.side} ${p.symbol} @ ₹${p.plan.entryPrice} (${p.plan.qty} qty)`, callback_data: `${p.plan.side}|${p.symbol}|${p.plan.qty}|${p.plan.entryPrice}` },
        { text: `🎯 Track ${p.symbol}`, callback_data: `TRACK|${p.symbol}|${p.plan.entryPrice}|${p.plan.side}` },
      ];
    });

    await bot.sendMessage(chatId, header + body + footer, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: inlineKeyboard },
    });
  } catch (err) {
    bot.sendMessage(chatId, `❌ Scan failed: ${err.message}`);
  }
});

bot.onText(/\/analyze\s+([A-Za-z0-9&-]+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1].toUpperCase();
  await bot.sendMessage(chatId, `🔎 Analyzing *${symbol}* across Yahoo, NSE, Google & News...`, { parse_mode: 'Markdown' });

  const data = await analyzeSingleStock(symbol);
  if (!data) {
    return bot.sendMessage(chatId, `❌ Could not find data for *${symbol}*. Check the NSE symbol.`, { parse_mode: 'Markdown' });
  }

  const fakePick = { ...data, score: data.reasons.length * 20 + data.news.sentimentScore * 5 };
  const text = formatPickMessage(fakePick, 0);
  const icon = data.plan.side === 'SELL' ? '🔴' : '🟢';
  bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[
        { text: `${icon} One-Click ${data.plan.side} ${data.symbol} (${data.plan.qty} qty)`, callback_data: `${data.plan.side}|${data.symbol}|${data.plan.qty}|${data.plan.entryPrice}` },
        { text: `🎯 Track Only`, callback_data: `TRACK|${data.symbol}|${data.plan.entryPrice}|${data.plan.side}` },
      ]],
    },
  });
});

bot.onText(/\/cancel\s+([A-Za-z0-9_-]+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const orderId = match[1];
  try {
    await angelone.cancelOrder(orderId);
    bot.sendMessage(chatId, `✅ Order *${orderId}* cancelled on Angel One.`, { parse_mode: 'Markdown' });
  } catch (err) {
    bot.sendMessage(chatId, `❌ Cancel failed: ${err.message}`);
  }
});

// Handle One-Click BUY, SELL, Track, and Cancel inline buttons
bot.on('callback_query', async (query) => {
  const chatId = query.message?.chat?.id;
  if (!chatId) return;

  const parts = (query.data || '').split('|');
  const action = parts[0];

  await bot.answerCallbackQuery(query.id).catch(() => {});

  try {
    if (action === 'BUY' || action === 'SELL') {
      const [, symbol, qtyStr, entryStr] = parts;
      const qty = Number(qtyStr);
      const entryPrice = Number(entryStr);
      const side = action;

      const today = getTodayStr();
      const counter = dailyTradeCount.get(chatId) || { date: today, count: 0, exposure: 0 };
      if (counter.date !== today) {
        counter.date = today;
        counter.count = 0;
        counter.exposure = 0;
      }
      if (counter.count >= config.maxTradesPerDay) {
        return bot.sendMessage(chatId, `⚠️ Daily limit reached: Max ${config.maxTradesPerDay} trades/day.`);
      }
      const orderExposure = qty * entryPrice;
      if ((counter.exposure || 0) + orderExposure > config.maxDailyExposureInr) {
        return bot.sendMessage(chatId, `⚠️ Daily exposure limit reached: Max ₹${config.maxDailyExposureInr} total exposure/day.`);
      }

      await bot.sendMessage(chatId, `⏳ Placing LIMIT MIS ${side} order for ${symbol} (${qty} qty @ ₹${entryPrice} | ₹${orderExposure.toFixed(0)} exposure) on Angel One...`);

      const order = await angelone.placeIntradayOrder({ symbol, side, qty, price: entryPrice });
      counter.count += 1;
      counter.exposure = (counter.exposure || 0) + orderExposure;
      dailyTradeCount.set(chatId, counter);

      const plan = calculateTradePlan(entryPrice, side);
      if (!trackedTrades.has(chatId)) trackedTrades.set(chatId, new Map());
      trackedTrades.get(chatId).set(symbol, {
        symbol,
        orderId: order.orderId,
        entryPrice,
        qty: plan.qty,
        stopLoss: plan.stopLoss,
        target: plan.target,
        peakPrice: entryPrice,
        side,
      });

      return bot.sendMessage(
        chatId,
        `✅ Angel One ${side} Order Placed!\n• Symbol: ${order.tradingsymbol} | Qty: ${order.qty}\n• Order ID: ${order.orderId}\n• SL: ₹${plan.stopLoss} | Target: ₹${plan.target}\n• Trailing SL is now ACTIVE.`,
        {
          reply_markup: {
            inline_keyboard: [[
              { text: `❌ Cancel Order (${order.orderId})`, callback_data: `CANCEL|${order.orderId}` },
            ]],
          },
        }
      );
    }

    if (action === 'CANCEL') {
      const orderId = parts[1];
      await angelone.cancelOrder(orderId);
      return bot.sendMessage(chatId, `✅ Order ${orderId} cancelled on Angel One.`);
    }

    if (action === 'TRAIL') {
      const symbol = parts[1];
      const userTrades = trackedTrades.get(chatId);
      const trade = userTrades?.get(symbol);
      if (!trade) {
        return bot.sendMessage(chatId, `ℹ️ ${symbol} is not in active orders.`);
      }
      const y = await fetchYahooData(symbol);
      const ltp = y ? y.lastPrice : trade.entryPrice;
      const isBuy = trade.side !== 'SELL';
      const newPeak = isBuy ? Math.max(trade.peakPrice, ltp) : Math.min(trade.peakPrice, ltp);
      trade.peakPrice = newPeak;
      const newSl = computeTrailingStop(trade.entryPrice, trade.stopLoss, newPeak, trade.side);
      const tightened = isBuy ? newSl > trade.stopLoss : newSl < trade.stopLoss;
      if (tightened) {
        trade.stopLoss = newSl;
        return bot.sendMessage(chatId, `🔄 Trailing SL tightened for ${symbol} (${trade.side})!\nLTP: ₹${ltp} | New SL: ₹${newSl}`);
      }
      return bot.sendMessage(chatId, `ℹ️ ${symbol} LTP ₹${ltp} has not crossed the next Trailing SL milestone yet. Current SL: ₹${trade.stopLoss}`);
    }

    if (action === 'ANALYZE') {
      const symbol = parts[1];
      const data = await analyzeSingleStock(symbol);
      if (!data) {
        return bot.sendMessage(chatId, `❌ Could not fetch live analysis for ${symbol}.`);
      }
      const fakePick = { ...data, score: data.reasons.length * 20 + data.news.sentimentScore * 5 };
      return bot.sendMessage(chatId, formatPickMessage(fakePick, 0), { parse_mode: 'Markdown' });
    }

    if (action === 'TRACK') {
      const [, symbol, entryStr, side = 'BUY'] = parts;
      const entryPrice = Number(entryStr);
      const plan = calculateTradePlan(entryPrice, side);
      if (!trackedTrades.has(chatId)) trackedTrades.set(chatId, new Map());
      trackedTrades.get(chatId).set(symbol, {
        symbol,
        entryPrice,
        qty: plan.qty,
        stopLoss: plan.stopLoss,
        target: plan.target,
        peakPrice: entryPrice,
        side,
      });
      return bot.sendMessage(
        chatId,
        `🎯 Tracking ${symbol} (${side}) | Entry: ₹${entryPrice} | SL: ₹${plan.stopLoss} | Target: ₹${plan.target}`
      );
    }
  } catch (err) {
    console.error('Callback error:', err);
    return bot.sendMessage(chatId, `❌ Action failed: ${err.message}`);
  }
});

bot.onText(/\/news(?:\s+([A-Za-z0-9&-]+))?/, async (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1] ? match[1].toUpperCase() : '';
  const { articles, sentimentLabel } = await fetchLatestNews(symbol, 5);

  if (articles.length === 0) {
    return bot.sendMessage(chatId, `No recent news found${symbol ? ` for ${symbol}` : ''}.`);
  }

  const lines = [
    `📰 *Latest News${symbol ? ` — ${symbol}` : ' — Indian Market'}* (Sentiment: *${sentimentLabel}*)`,
    '',
    ...articles.map((a, i) => `${i + 1}. [${a.sentiment}] ${a.title}`),
  ];
  bot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'Markdown' });
});

bot.onText(/\/track\s+([A-Za-z0-9&-]+)\s+([0-9]+(?:\.[0-9]+)?)/, (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1].toUpperCase();
  const entryPrice = parseFloat(match[2]);

  if (Number.isNaN(entryPrice) || entryPrice <= 0) {
    return bot.sendMessage(chatId, '❌ Invalid entry price.');
  }

  const today = getTodayStr();
  const counter = dailyTradeCount.get(chatId) || { date: today, count: 0 };
  if (counter.date !== today) {
    counter.date = today;
    counter.count = 0;
  }
  if (counter.count >= config.maxTradesPerDay) {
    return bot.sendMessage(
      chatId,
      `⚠️ Daily limit reached: Maximum *${config.maxTradesPerDay} trades per day* allowed.`,
      { parse_mode: 'Markdown' }
    );
  }
  counter.count += 1;
  dailyTradeCount.set(chatId, counter);

  const plan = calculateTradePlan(entryPrice, 'BUY');
  if (!trackedTrades.has(chatId)) trackedTrades.set(chatId, new Map());

  trackedTrades.get(chatId).set(symbol, {
    symbol,
    entryPrice,
    qty: plan.qty,
    stopLoss: plan.stopLoss,
    target: plan.target,
    peakPrice: entryPrice,
    side: 'BUY',
  });

  bot.sendMessage(
    chatId,
    `🎯 *Tracking ${symbol}*\n• Entry: ₹${entryPrice} | Qty: ${plan.qty} (₹${plan.deployedCapital})\n• Initial SL (-${config.stopLossPct}%): ₹${plan.stopLoss}\n• Target (+${config.targetPct}%): ₹${plan.target}\n• Trailing SL is *ACTIVE* (checking every 30s).`,
    { parse_mode: 'Markdown' }
  );
});

bot.onText(/\/positions|\/orders/, async (msg) => {
  const chatId = msg.chat.id;
  const userTrades = trackedTrades.get(chatId);
  if (!userTrades || userTrades.size === 0) {
    return bot.sendMessage(chatId, '📭 No active orders. Use `/scan` or `/track SYMBOL ENTRY` to start.', { parse_mode: 'Markdown' });
  }

  let totalExposure = 0;
  let totalPnl = 0;
  const lines = [`📊 *Total Active Orders: ${userTrades.size}*`, ''];
  const inlineKeyboard = [];

  for (const trade of userTrades.values()) {
    const y = await fetchYahooData(trade.symbol);
    const ltp = y ? y.lastPrice : trade.entryPrice;
    const isBuy = trade.side !== 'SELL';
    const pnl = (isBuy ? ltp - trade.entryPrice : trade.entryPrice - ltp) * trade.qty;
    const pnlPct = ((isBuy ? ltp - trade.entryPrice : trade.entryPrice - ltp) / trade.entryPrice) * 100;
    totalExposure += trade.entryPrice * trade.qty;
    totalPnl += pnl;

    lines.push(
      `• *${trade.symbol}* (${trade.side}) | Qty: ${trade.qty} | LTP: ₹${ltp} (${pnlPct.toFixed(2)}%) | P&L: ₹${pnl.toFixed(2)} | SL: ₹${trade.stopLoss} | TP: ₹${trade.target}`
    );

    const row = [
      { text: `🔎 Analyze (${trade.symbol})`, callback_data: `ANALYZE|${trade.symbol}` },
      { text: `🔄 Trail SL (${trade.symbol})`, callback_data: `TRAIL|${trade.symbol}` },
    ];
    if (trade.orderId) {
      row.push({ text: `❌ Cancel (${trade.symbol})`, callback_data: `CANCEL|${trade.orderId}` });
    }
    inlineKeyboard.push(row);
  }

  lines.push('', `💰 *Total Exposure:* ₹${totalExposure.toFixed(0)} | *Total P&L:* ₹${totalPnl.toFixed(2)}`);

  bot.sendMessage(chatId, lines.join('\n'), {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: inlineKeyboard },
  });
});

bot.onText(/\/stoptrack\s+([A-Za-z0-9&-]+)/, (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1].toUpperCase();
  const userTrades = trackedTrades.get(chatId);
  if (userTrades && userTrades.delete(symbol)) {
    return bot.sendMessage(chatId, `🛑 Stopped tracking *${symbol}*.`, { parse_mode: 'Markdown' });
  }
  bot.sendMessage(chatId, `ℹ️ *${symbol}* was not being tracked.`, { parse_mode: 'Markdown' });
});

// Background Trailing Stop Loss & Target Monitor (every 30 seconds)
setInterval(async () => {
  for (const [chatId, userTrades] of trackedTrades.entries()) {
    for (const [symbol, trade] of userTrades.entries()) {
      const y = await fetchYahooData(symbol);
      if (!y) continue;
      const ltp = y.lastPrice;

      const isBuy = trade.side !== 'SELL';
      const favorableMove = isBuy ? ltp > trade.peakPrice : ltp < trade.peakPrice;

      if (favorableMove) {
        trade.peakPrice = ltp;
        const newSl = computeTrailingStop(trade.entryPrice, trade.stopLoss, trade.peakPrice, trade.side);
        const tightened = isBuy ? newSl > trade.stopLoss : newSl < trade.stopLoss;
        if (tightened) {
          trade.stopLoss = newSl;
          bot.sendMessage(
            chatId,
            `🔄 *Trailing SL Updated for ${symbol} (${trade.side})*\nLTP: ₹${ltp} | New SL: *₹${newSl}*`,
            { parse_mode: 'Markdown' }
          );
        }
      }

      const targetHit = isBuy ? ltp >= trade.target : ltp <= trade.target;
      const slHit = isBuy ? ltp <= trade.stopLoss : ltp >= trade.stopLoss;
      const pnl = ((isBuy ? ltp - trade.entryPrice : trade.entryPrice - ltp) * trade.qty).toFixed(2);

      if (targetHit || slHit) {
        const label = targetHit ? `🎉 TARGET HIT (+${config.targetPct}%)` : `🛑 STOP LOSS HIT`;
        if (trade.orderId) {
          try {
            const exit = await angelone.squareOffIntradayOrder({ symbol, side: trade.side, qty: trade.qty });
            bot.sendMessage(
              chatId,
              `${label} for ${symbol} (${trade.side})!\nLTP: ₹${ltp} | P&L: ₹${pnl}\n✅ Auto-squared off on Angel One (Order ID: ${exit.orderId})`
            );
          } catch (err) {
            bot.sendMessage(
              chatId,
              `${label} for ${symbol} (${trade.side})!\nLTP: ₹${ltp} | P&L: ₹${pnl}\n⚠️ Auto square-off failed: ${err.message}`
            );
          }
        } else {
          bot.sendMessage(
            chatId,
            `${label} for ${symbol} (${trade.side})!\nLTP: ₹${ltp} | P&L: ₹${pnl}`
          );
        }
        userTrades.delete(symbol);
      }
    }
  }
}, 30000);

// Live 1-Minute Sentiment Scanner & 3-Minute Continue/Stop Advisor
const lastAdviceSent = new Map();
setInterval(async () => {
  const now = Date.now();
  for (const [chatId, userTrades] of trackedTrades.entries()) {
    for (const [symbol, trade] of userTrades.entries()) {
      const [y, news] = await Promise.all([
        fetchYahooData(symbol),
        fetchLatestNews(symbol, 3),
      ]);
      if (!y) continue;

      const isBuy = trade.side !== 'SELL';
      const ltp = y.lastPrice;
      const sentimentAgainst = isBuy ? news.sentimentScore < 0 : news.sentimentScore > 0;
      const trendAgainst = isBuy ? ltp < trade.entryPrice * 0.99 : ltp > trade.entryPrice * 1.01;
      const shouldStop = sentimentAgainst && trendAgainst;

      const key = `${chatId}:${symbol}`;
      const lastSent = lastAdviceSent.get(key) || 0;
      if (now - lastSent >= 3 * 60 * 1000) {
        lastAdviceSent.set(key, now);
        const advice = shouldStop ? '⚠️ STOP / EXIT RECOMMENDED' : '✅ CONTINUE TRADE';
        bot.sendMessage(
          chatId,
          `📡 *3-Min Live Sentiment Update — ${symbol} (${trade.side})*\n• LTP: ₹${ltp} | News: ${news.sentimentLabel} (${news.sentimentScore})\n• Advice: *${advice}*`,
          { parse_mode: 'Markdown' }
        );
      }
    }
  }
}, 60000);

console.log('🤖 NSE Intraday Telegram Bot is running...');
