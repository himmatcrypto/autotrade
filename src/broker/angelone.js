const axios = require('axios');
const { generateSync } = require('otplib');
const config = require('../config');

const BASE_URL = 'https://apiconnect.angelone.in';
const SCRIP_MASTER_URL = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

let jwtToken = null;
let tokenFetchedAt = 0;
let scripMasterCache = null;

function isConfigured() {
  const { apiKey, clientCode, pin, totpSecret } = config.angel;
  return Boolean(apiKey && clientCode && pin && totpSecret);
}

function getHeaders(token = jwtToken) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1',
    'X-ClientPublicIP': '127.0.0.1',
    'X-MACAddress': '00:00:00:00:00:00',
    'X-PrivateKey': config.angel.apiKey,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/**
 * Logs into Angel One SmartAPI using Client Code, MPIN, and TOTP.
 */
async function loginAngelOne() {
  if (!isConfigured()) {
    throw new Error('Angel One API credentials are not configured in .env');
  }
  const now = Date.now();
  if (jwtToken && now - tokenFetchedAt < 4 * 60 * 60 * 1000) {
    return jwtToken;
  }

  const totp = generateSync({ secret: config.angel.totpSecret });
  const res = await axios.post(
    `${BASE_URL}/rest/auth/angelbroking/user/v1/loginByPassword`,
    {
      clientcode: config.angel.clientCode,
      password: config.angel.pin,
      totp,
    },
    { headers: getHeaders(null), timeout: 10000 }
  );

  if (!res.data?.status || !res.data?.data?.jwtToken) {
    throw new Error(res.data?.message || 'Angel One login failed');
  }

  jwtToken = res.data.data.jwtToken;
  tokenFetchedAt = now;
  return jwtToken;
}

/**
 * Looks up NSE Equity symboltoken from Angel One Scrip Master.
 * @param {string} symbol e.g. 'RELIANCE'
 */
async function lookupSymbolToken(symbol) {
  if (!scripMasterCache) {
    const res = await axios.get(SCRIP_MASTER_URL, { timeout: 20000 });
    scripMasterCache = Array.isArray(res.data) ? res.data : [];
  }
  const target = `${symbol.toUpperCase()}-EQ`;
  const match = scripMasterCache.find(
    (s) => s.exch_seg === 'NSE' && s.symbol === target
  );
  if (!match) {
    throw new Error(`Symbol ${target} not found in Angel One Scrip Master`);
  }
  return {
    tradingsymbol: match.symbol,
    symboltoken: match.token,
  };
}

/**
 * Places an intraday (MIS) LIMIT order on Angel One.
 */
async function placeIntradayOrder({ symbol, side = 'BUY', qty, price }) {
  const token = await loginAngelOne();
  const { tradingsymbol, symboltoken } = await lookupSymbolToken(symbol);
  const limitPrice = Number(price);
  if (!limitPrice || Number.isNaN(limitPrice)) {
    throw new Error('Valid limit price is required for LIMIT order');
  }

  const payload = {
    variety: 'NORMAL',
    tradingsymbol,
    symboltoken,
    transactiontype: side,
    exchange: 'NSE',
    ordertype: 'LIMIT',
    producttype: 'INTRADAY',
    duration: 'DAY',
    price: String(limitPrice),
    squareoff: '0',
    stoploss: '0',
    quantity: String(qty),
  };

  const res = await axios.post(
    `${BASE_URL}/rest/secure/angelbroking/order/v1/placeOrder`,
    payload,
    { headers: getHeaders(token), timeout: 10000 }
  );

  if (!res.data?.status || !res.data?.data?.orderid) {
    throw new Error(res.data?.message || 'Order placement failed');
  }

  return {
    orderId: res.data.data.orderid,
    tradingsymbol,
    qty,
    side,
  };
}

/**
 * Cancels an open order on Angel One.
 * @param {string} orderId
 */
async function cancelOrder(orderId) {
  const token = await loginAngelOne();
  const res = await axios.post(
    `${BASE_URL}/rest/secure/angelbroking/order/v1/cancelOrder`,
    {
      variety: 'NORMAL',
      orderid: String(orderId),
    },
    { headers: getHeaders(token), timeout: 10000 }
  );

  if (!res.data?.status) {
    throw new Error(res.data?.message || 'Order cancellation failed');
  }

  return { orderId, status: 'CANCELLED' };
}

/**
 * Squares off an open intraday (MIS) position at market price.
 */
async function squareOffIntradayOrder({ symbol, side, qty }) {
  const exitSide = side === 'SELL' ? 'BUY' : 'SELL';
  const token = await loginAngelOne();
  const { tradingsymbol, symboltoken } = await lookupSymbolToken(symbol);

  const res = await axios.post(
    `${BASE_URL}/rest/secure/angelbroking/order/v1/placeOrder`,
    {
      variety: 'NORMAL',
      tradingsymbol,
      symboltoken,
      transactiontype: exitSide,
      exchange: 'NSE',
      ordertype: 'MARKET',
      producttype: 'INTRADAY',
      duration: 'DAY',
      price: '0',
      squareoff: '0',
      stoploss: '0',
      quantity: String(qty),
    },
    { headers: getHeaders(token), timeout: 10000 }
  );

  if (!res.data?.status || !res.data?.data?.orderid) {
    throw new Error(res.data?.message || 'Square-off order failed');
  }
  return { orderId: res.data.data.orderid, exitSide };
}

module.exports = {
  isConfigured,
  loginAngelOne,
  placeIntradayOrder,
  cancelOrder,
  squareOffIntradayOrder,
};
