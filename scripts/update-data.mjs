import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API_URL = "https://lite.marketgrep.com/api/market-overview";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "data/market.json");

const response = await fetch(API_URL, {
  headers: { "User-Agent": "market-weather-github-pages/1.0" },
  signal: AbortSignal.timeout(30_000),
});

if (!response.ok) {
  throw new Error(`Market data request failed: ${response.status} ${response.statusText}`);
}

const source = await response.json();
const wanted = new Set(["SPY", "QQQ", "DIA", "IWM"]);
const snapshot = {
  source: "MarketGrep public API",
  source_url: API_URL,
  license: "CC BY 4.0",
  fetched_at: new Date().toISOString(),
  updated_at: source.updated_at,
  prices_refreshed_at: source.prices_refreshed_at,
  market_state: source.market_state,
  data_quality: source.data_quality,
  exposure_score: source.exposure_score,
  exposure_level: source.exposure_level,
  vix: source.vix,
  dspx: source.dspx,
  cor1m: source.cor1m,
  move: source.move,
  pct_from_52w_high_spy: source.pct_from_52w_high_spy,
  performance_avg: source.performance_avg,
  insight: source.insight,
  broad_market: source.broad_market,
  tickers: source.tickers
    .filter((item) => wanted.has(item.ticker))
    .map(({ ticker, name, name_cn, price, change_1d, change_1w, change_1m, change_ytd, pct_from_52w_high, trend_30d, sma }) => ({
      ticker, name, name_cn, price, change_1d, change_1w, change_1m, change_ytd, pct_from_52w_high, trend_30d, sma,
    })),
};

if (snapshot.tickers.length !== wanted.size || !Number.isFinite(snapshot.exposure_score)) {
  throw new Error("API payload is incomplete; keeping the previous snapshot.");
}

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
console.log(`Updated ${output} from ${API_URL}`);
