import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API_URL = "https://lite.marketgrep.com/api/market-overview";
const DETAIL_API_BASE = "https://lite.marketgrep.com/api/ticker-detail";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "data/market.json");
const detailsDirectory = resolve(root, "data/details");

const response = await fetch(API_URL, {
  headers: { "User-Agent": "market-weather-github-pages/1.0" },
  signal: AbortSignal.timeout(30_000),
});

if (!response.ok) {
  throw new Error(`Market data request failed: ${response.status} ${response.statusText}`);
}

const source = await response.json();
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
    .map(({ ticker, name, name_cn, category, price, change_1d, change_1w, change_1m, change_qtd, change_ytd, change_1y, pct_from_52w_high, trend_30d, sma, is_carried }) => ({
      ticker, name, name_cn, category, price, change_1d, change_1w, change_1m, change_qtd, change_ytd, change_1y,
      pct_from_52w_high, trend_30d, sma, is_carried,
    })),
};

if (snapshot.tickers.length < 40 || !Number.isFinite(snapshot.exposure_score)) {
  throw new Error("API payload is incomplete; keeping the previous snapshot.");
}

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
console.log(`Updated ${output} from ${API_URL}`);

function downsample(points, maximum) {
  if (!Array.isArray(points)) return [];
  if (points.length <= maximum) return points;
  const sampled = [];
  for (let index = 0; index < maximum; index += 1) {
    sampled.push(points[Math.round((index / (maximum - 1)) * (points.length - 1))]);
  }
  return sampled;
}

function compactDetail(detail) {
  const limits = { "1W": 10, "30D": 40, MTD: 40, YTD: 180, "1Y": 260, "5Y": 300 };
  const chart = Object.fromEntries(Object.entries(detail.chart ?? {}).map(([period, points]) => [
    period,
    downsample(points, limits[period] ?? 120).map(({ ts, close }) => ({ ts, close })),
  ]));
  return {
    ticker: detail.ticker,
    name: detail.name,
    name_cn: detail.name_cn,
    category: detail.category,
    updated_at: detail.updated_at,
    is_stale: detail.is_stale,
    fallback_reason: detail.fallback_reason,
    chart,
    metrics: detail.metrics,
    profile: detail.profile,
    holdings_status: detail.holdings_status,
    holdings_top10: detail.holdings_top10,
  };
}

async function updateDetail(ticker) {
  const detailUrl = `${DETAIL_API_BASE}/${encodeURIComponent(ticker)}`;
  const detailResponse = await fetch(detailUrl, {
    headers: { "User-Agent": "market-weather-github-pages/1.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!detailResponse.ok) throw new Error(`${ticker}: HTTP ${detailResponse.status}`);
  const detail = compactDetail(await detailResponse.json());
  if (!detail.chart?.["30D"]?.length) throw new Error(`${ticker}: incomplete detail payload`);
  const filename = `${encodeURIComponent(ticker).replaceAll("%", "_")}.json`;
  await writeFile(resolve(detailsDirectory, filename), `${JSON.stringify(detail, null, 2)}\n`, "utf8");
}

await mkdir(detailsDirectory, { recursive: true });
const queue = snapshot.tickers.map(({ ticker }) => ticker);
const failures = [];
const workerCount = 8;
await Promise.all(Array.from({ length: workerCount }, async () => {
  while (queue.length) {
    const ticker = queue.shift();
    try {
      await updateDetail(ticker);
      console.log(`Updated detail: ${ticker}`);
    } catch (error) {
      failures.push(error.message);
      console.warn(`Detail refresh failed: ${error.message}`);
    }
  }
}));

if (failures.length) {
  console.warn(`${failures.length} detail snapshots failed; existing files were preserved when present.`);
}
