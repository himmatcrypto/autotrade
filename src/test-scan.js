const { analyzeSingleStock } = require('./engine/scanner');
const { fetchNifty500Symbols } = require('./data/nse');
const { computeTrailingStop } = require('./engine/risk');

async function runDryTest() {
  console.log('1. Testing Nifty 500 symbol fetch...');
  const symbols = await fetchNifty500Symbols(500);
  console.log(`   Fetched ${symbols.length} symbols (sample: ${symbols.slice(0, 5).join(', ')})`);

  console.log('2. Testing single stock analysis (RELIANCE) across Yahoo, NSE, Google, News...');
  const analysis = await analyzeSingleStock('RELIANCE');
  if (analysis) {
    console.log(`   Symbol: ${analysis.symbol}`);
    console.log(`   Entry: ₹${analysis.plan.entryPrice}, Qty: ${analysis.plan.qty}, SL: ₹${analysis.plan.stopLoss}, Target: ₹${analysis.plan.target}`);
    console.log(`   News Sentiment: ${analysis.news.sentimentLabel} (${analysis.news.articles.length} articles)`);
  } else {
    console.log('   No data returned for RELIANCE');
  }

  console.log('3. Testing Trailing Stop Loss logic...');
  const entry = 1000;
  let sl = 980; // -2%
  sl = computeTrailingStop(entry, sl, 1025, 'BUY'); // +2.5% -> breakeven (1000)
  console.log(`   At +2.5% move, SL trailed to: ₹${sl}`);
  sl = computeTrailingStop(entry, sl, 1055, 'BUY'); // +5.5% -> +3.5% (1035)
  console.log(`   At +5.5% move, SL trailed to: ₹${sl}`);
}

runDryTest().catch((err) => {
  console.error(err);
  process.exit(1);
});
