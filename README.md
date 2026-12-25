# Martin Luk Daily Candlestick Screener

Interactive multi-chart candlestick screener built around **Martin Luk's 2026 Pullback & Short Strategy** (9 / 21 / 50 / 150 EMA, Weekly 9/21 EMA, Anchored VWAP, ADR%, Dollar Volume Tiers, RS Rank, and 50/150 EMA Watchlist Grading).

## Features
- **Multi-Chart Candlestick Grid (2 / 3 / 4 columns)** with Daily & Weekly toggle
- **6 Strategy Presets:** 9/21 EMA Pullback (80% core), EMA Cluster, Daily Potent Scan, Parabolic Climax Short Watch (>15–17% above Weekly 9 EMA), Pullback Short Resistance Watch, and Custom Focus List
- **Market Pulse & Breadth Dashboard:** QQQ / SPY / IWM / SOXX / GLD / SLV + Leading / Mediocre / Lagging grading
- **Dual-Timeframe Modal + 0.3% Risk Position Size Calculator**
- **Automatic Daily Cloud Update:** GitHub Actions updates `data.js` automatically every **Tue–Sat at 07:30 HKT** (23:30 UTC Mon–Fri) after US market close.

## Customizing Tickers
Edit `custom_tickers.txt` or `universe.json` directly on GitHub, then trigger **Actions → Daily Martin Luk Screener Update → Run workflow** to refresh immediately.
