#!/usr/bin/env python3
"""Build the static market dashboard from Yahoo Finance-first sources.

Direct sources:
- Yahoo Finance via yfinance: prices, volatility indices, fundamentals, ETF holdings.
- Federal Reserve FRED DGS2: 2-year Treasury constant-maturity yield.
- Wikipedia: S&P 500 membership only; all constituent prices still come from Yahoo.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import quote

import numpy as np
import pandas as pd
import requests
import yfinance as yf


ROOT = Path(__file__).resolve().parent.parent
MARKET_PATH = ROOT / "data" / "market.json"
DETAILS_DIR = ROOT / "data" / "details"
CONSTITUENTS_PATH = ROOT / "data" / "sp500_constituents.json"

WIKIPEDIA_SP500 = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
FRED_DGS2 = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2"

YAHOO_OVERRIDES = {
    "VIX": "^VIX",
    "DSPX": "^DSPX",
    "COR1M": "^COR1M",
    "MOVE": "^MOVE",
    "SOX": "^SOX",
    "US10Y": "^TNX",
}

ADDITIONAL_MARKET_ASSETS = [
    {"ticker": "VTI", "name": "US Total Market", "name_cn": "美国全市场", "category": "Market"},
    {"ticker": "IJR", "name": "S&P SmallCap 600", "name_cn": "标普小盘600", "category": "Market"},
    {"ticker": "IWO", "name": "Russell 2000 Growth", "name_cn": "罗素2000成长", "category": "Market"},
    {"ticker": "IWN", "name": "Russell 2000 Value", "name_cn": "罗素2000价值", "category": "Market"},
    {"ticker": "SOX", "name": "PHLX Semiconductor", "name_cn": "费城半导体指数", "category": "Market"},
]

def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def finite(value: Any) -> Optional[float]:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def rounded(value: Any, digits: int = 2) -> Optional[float]:
    parsed = finite(value)
    return round(parsed, digits) if parsed is not None else None


def clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, value))


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def yahoo_symbol(display_ticker: str) -> Optional[str]:
    if display_ticker == "US2Y":
        return None
    return YAHOO_OVERRIDES.get(display_ticker, display_ticker)


def detail_filename(display_ticker: str) -> str:
    return quote(display_ticker, safe="").replace("%", "_") + ".json"


def extract_symbol_frame(batch: pd.DataFrame, symbol: str) -> pd.DataFrame:
    if batch.empty:
        return pd.DataFrame()
    if not isinstance(batch.columns, pd.MultiIndex):
        return batch.copy()
    first = batch.columns.get_level_values(0)
    second = batch.columns.get_level_values(1)
    if symbol in first:
        return batch[symbol].copy()
    if symbol in second:
        return batch.xs(symbol, axis=1, level=1).copy()
    return pd.DataFrame()


def clean_history(frame: pd.DataFrame) -> pd.DataFrame:
    if frame.empty or "Close" not in frame:
        return pd.DataFrame()
    result = frame.copy()
    result = result.loc[result["Close"].notna()]
    result = result[~result.index.duplicated(keep="last")].sort_index()
    for column in ("Open", "High", "Low", "Close", "Volume"):
        if column in result:
            result[column] = pd.to_numeric(result[column], errors="coerce")
    return result


def download_yahoo_histories(symbols: Iterable[str]) -> Dict[str, pd.DataFrame]:
    unique = list(dict.fromkeys(symbols))
    print(f"Downloading 5Y Yahoo history for {len(unique)} dashboard symbols…")
    batch = yf.download(
        tickers=unique,
        period="5y",
        interval="1d",
        group_by="ticker",
        auto_adjust=False,
        actions=False,
        threads=True,
        progress=False,
        timeout=40,
    )
    return {symbol: clean_history(extract_symbol_frame(batch, symbol)) for symbol in unique}


def fetch_fred_dgs2() -> pd.DataFrame:
    errors: List[str] = []
    text: Optional[str] = None
    try:
        result = subprocess.run(
            [
                "curl",
                "-L",
                "--fail",
                "--silent",
                "--show-error",
                "--max-time",
                "30",
                "--retry",
                "2",
                "--retry-delay",
                "2",
                FRED_DGS2,
            ],
            capture_output=True,
            check=True,
            text=True,
            timeout=45,
        )
        text = result.stdout
    except (OSError, subprocess.SubprocessError) as exc:
        errors.append(f"curl: {exc}")

    if not text:
        try:
            response = requests.get(
                FRED_DGS2,
                headers={"User-Agent": "market-weather/1.0 (daily public-data dashboard)"},
                timeout=30,
            )
            response.raise_for_status()
            text = response.text
        except requests.RequestException as exc:
            errors.append(f"requests: {exc}")

    if not text:
        raise RuntimeError("FRED DGS2 unavailable; " + "; ".join(errors))

    frame = pd.read_csv(StringIO(text), parse_dates=[0])
    frame.columns = ["Date", "Close"]
    frame["Close"] = pd.to_numeric(frame["Close"], errors="coerce")
    frame = frame.dropna(subset=["Close"]).set_index("Date")
    for column in ("Open", "High", "Low"):
        frame[column] = frame["Close"]
    frame["Volume"] = np.nan
    return frame[["Open", "High", "Low", "Close", "Volume"]].tail(1300)


def cached_detail_history(display_ticker: str) -> pd.DataFrame:
    path = DETAILS_DIR / detail_filename(display_ticker)
    if not path.exists():
        return pd.DataFrame()
    detail = read_json(path)
    points = detail.get("chart", {}).get("5Y") or detail.get("chart", {}).get("1Y") or []
    if len(points) < 2:
        return pd.DataFrame()
    frame = pd.DataFrame(points)
    frame["ts"] = pd.to_datetime(frame["ts"], errors="coerce")
    frame["Close"] = pd.to_numeric(frame["close"], errors="coerce")
    frame = frame.dropna(subset=["ts", "Close"]).set_index("ts")
    for column in ("Open", "High", "Low"):
        frame[column] = frame["Close"]
    frame["Volume"] = np.nan
    return frame[["Open", "High", "Low", "Close", "Volume"]]


def fetch_sp500_constituents() -> Dict[str, Dict[str, str]]:
    try:
        response = requests.get(
            WIKIPEDIA_SP500,
            headers={"User-Agent": "market-weather/1.0 (daily public-data dashboard)"},
            timeout=30,
        )
        response.raise_for_status()
        table = pd.read_html(StringIO(response.text), match="Symbol")[0]
        members = {
            str(row["Symbol"]).strip().replace(".", "-"): {
                "sector": str(row["GICS Sector"]).strip(),
                "sub_industry": str(row["GICS Sub-Industry"]).strip(),
            }
            for _, row in table.iterrows()
        }
        symbols = list(members)
        if len(symbols) < 480:
            raise RuntimeError(f"unexpected S&P 500 membership count: {len(symbols)}")
        write_json(
            CONSTITUENTS_PATH,
            {
                "source": WIKIPEDIA_SP500,
                "updated_at": utc_now().isoformat(),
                "symbols": symbols,
                "members": [
                    {"symbol": symbol, **classification}
                    for symbol, classification in members.items()
                ],
            },
        )
        return members
    except Exception as exc:
        if CONSTITUENTS_PATH.exists():
            print(f"Membership refresh failed; using cached list: {exc}", file=sys.stderr)
            cached = read_json(CONSTITUENTS_PATH)
            if cached.get("members"):
                return {
                    item["symbol"]: {
                        "sector": item.get("sector", "Unknown"),
                        "sub_industry": item.get("sub_industry", "Unknown"),
                    }
                    for item in cached["members"]
                }
            return {symbol: {"sector": "Unknown", "sub_industry": "Unknown"} for symbol in cached["symbols"]}
        raise


def download_constituent_histories(symbols: List[str]) -> Dict[str, pd.DataFrame]:
    histories: Dict[str, pd.DataFrame] = {}
    failures: List[str] = []
    chunk_size = 100
    for start in range(0, len(symbols), chunk_size):
        chunk = symbols[start : start + chunk_size]
        print(f"Downloading Yahoo breadth batch {start + 1}–{min(start + chunk_size, len(symbols))}…")
        batch = yf.download(
            tickers=chunk,
            period="2y",
            interval="1d",
            group_by="ticker",
            auto_adjust=True,
            actions=False,
            threads=True,
            progress=False,
            timeout=40,
        )
        for symbol in chunk:
            frame = clean_history(extract_symbol_frame(batch, symbol))
            if frame.empty:
                failures.append(symbol)
                continue
            histories[symbol] = frame
    if len(histories) < 400:
        raise RuntimeError(f"Yahoo constituent coverage too low: {len(histories)}/{len(symbols)}")
    print(f"Yahoo constituent coverage: {len(histories)}/{len(symbols)} ({len(failures)} unavailable)")
    return histories


def constituent_closes(histories: Dict[str, pd.DataFrame]) -> pd.DataFrame:
    return pd.concat(
        [frame["Close"].rename(symbol) for symbol, frame in histories.items()],
        axis=1,
    ).sort_index()


def sector_pressure_snapshot(
    histories: Dict[str, pd.DataFrame],
    membership: Dict[str, Dict[str, str]],
) -> Dict[str, Any]:
    grouped: Dict[str, List[Tuple[str, pd.Series, pd.Series, float]]] = {}
    latest_dates: List[pd.Timestamp] = []
    for symbol, history in histories.items():
        if history.empty or len(history) < 22:
            continue
        required = history[["High", "Low", "Close", "Volume"]].dropna()
        if len(required) < 22:
            continue
        price_range = required["High"] - required["Low"]
        close_location = ((2 * required["Close"] - required["High"] - required["Low"]) / price_range.replace(0, np.nan)).fillna(0).clip(-1, 1)
        turnover = (required["Close"] * required["Volume"]).rename(symbol)
        pressure = (close_location * turnover).rename(symbol)
        daily_return = required["Close"].pct_change().iloc[-1] * 100
        sector = membership.get(symbol, {}).get("sector") or "Unknown"
        grouped.setdefault(sector, []).append((symbol, pressure, turnover, float(daily_return)))
        latest_dates.append(pd.Timestamp(required.index[-1]))

    rows: List[Dict[str, Any]] = []
    for sector, items in grouped.items():
        if sector == "Unknown" or len(items) < 2:
            continue
        pressures = pd.concat([item[1] for item in items], axis=1).sum(axis=1, min_count=1).dropna()
        turnovers = pd.concat([item[2] for item in items], axis=1).sum(axis=1, min_count=1).dropna()
        common = pressures.index.intersection(turnovers.index)
        pressures, turnovers = pressures.loc[common], turnovers.loc[common]
        if len(common) < 20:
            continue

        def ratio(window: int) -> Optional[float]:
            denominator = float(turnovers.tail(window).sum())
            return float(pressures.tail(window).sum()) / denominator * 100 if denominator else None

        returns = [item[3] for item in items if math.isfinite(item[3])]
        today_turnover = float(turnovers.iloc[-1])
        baseline = float(turnovers.iloc[-21:-1].mean()) if len(turnovers) > 20 else None
        contributors = sorted(
            (
                {"symbol": symbol, "pressure": rounded(pressure.iloc[-1], 0)}
                for symbol, pressure, _, _ in items
                if not pressure.empty
            ),
            key=lambda item: float(item["pressure"] or 0),
        )
        rows.append(
            {
                "sector": sector,
                "constituents": len(items),
                "advancers": sum(value > 0 for value in returns),
                "decliners": sum(value < 0 for value in returns),
                "median_return_1d": rounded(np.median(returns) if returns else None),
                "turnover_1d": rounded(today_turnover, 0),
                "activity_vs_20d": rounded(today_turnover / baseline if baseline else None),
                "pressure_amount_1d": rounded(pressures.iloc[-1], 0),
                "pressure_ratio_1d": rounded(ratio(1)),
                "pressure_ratio_5d": rounded(ratio(5)),
                "pressure_ratio_20d": rounded(ratio(20)),
                "top_positive": list(reversed(contributors[-3:])),
                "top_negative": contributors[:3],
            }
        )
    rows.sort(key=lambda item: float(item.get("pressure_ratio_1d") or 0), reverse=True)
    return {
        "universe": "S&P 500 constituents",
        "classification": "GICS sectors",
        "currency": "USD",
        "as_of": max(latest_dates).date().isoformat() if latest_dates else None,
        "method": "Close-location value × price × volume; a transparent trading-pressure estimate, not actual net capital flow.",
        "sectors": rows,
    }


def breadth_snapshot(closes: pd.DataFrame) -> Dict[str, Any]:
    filled = closes.ffill(limit=3)
    rows = []
    values: Dict[int, float] = {}
    for window, symbol in ((20, "S5TW"), (50, "S5FI"), (200, "S5TH")):
        moving = filled.rolling(window, min_periods=window).mean()
        above = filled > moving
        valid = filled.notna() & moving.notna()
        daily = above.sum(axis=1) / valid.sum(axis=1).replace(0, np.nan) * 100
        daily = daily.dropna()
        current = float(daily.iloc[-1])
        previous = float(daily.iloc[-2]) if len(daily) > 1 else current
        values[window] = current
        rows.append(
            {
                "symbol": symbol,
                "label": f">{window}D",
                "value": round(current, 2),
                "change": round(current - previous, 2),
                "sample_size": int(valid.iloc[-1].sum()),
            }
        )
    return {
        "short_term": round(values[20], 2),
        "short_term_mid": round((values[20] + values[50]) / 2, 2),
        "mid_term": round(values[50], 2),
        "long_term_short": round(values[20], 2),
        "long_term_mid": round(values[50], 2),
        "long_term": round(values[200], 2),
        "sp500_breadth": rows,
    }


def return_over_sessions(close: pd.Series, sessions: int) -> Optional[float]:
    clean = close.dropna()
    if len(clean) <= sessions:
        return None
    return (float(clean.iloc[-1]) / float(clean.iloc[-sessions - 1]) - 1) * 100


def return_since(close: pd.Series, start: pd.Timestamp) -> Optional[float]:
    clean = close.dropna()
    before = clean.loc[clean.index < start]
    after = clean.loc[clean.index >= start]
    if after.empty:
        return None
    base = float(before.iloc[-1]) if not before.empty else float(after.iloc[0])
    return (float(clean.iloc[-1]) / base - 1) * 100 if base else None


def build_ticker_snapshot(meta: Dict[str, Any], history: pd.DataFrame) -> Dict[str, Any]:
    close = history["Close"].dropna()
    latest = float(close.iloc[-1])
    last_date = pd.Timestamp(close.index[-1])
    quarter_month = ((last_date.month - 1) // 3) * 3 + 1
    quarter_start = pd.Timestamp(year=last_date.year, month=quarter_month, day=1, tz=last_date.tz)
    year_start = pd.Timestamp(year=last_date.year, month=1, day=1, tz=last_date.tz)
    one_year = close.tail(252)
    high_52w = float(one_year.max())
    sma = {window: float(close.tail(window).mean()) if len(close) >= window else None for window in (10, 20, 50, 200)}
    snapshot = {
        "ticker": meta["ticker"],
        "name": meta.get("name"),
        "name_cn": meta.get("name_cn"),
        "category": meta.get("category"),
        "source_symbol": yahoo_symbol(meta["ticker"]) or "FRED:DGS2",
        "data_source": "FRED" if meta["ticker"] == "US2Y" else "Yahoo Finance",
        "as_of": last_date.date().isoformat(),
        "price": round(latest, 4),
        "change_1d": rounded(return_over_sessions(close, 1)),
        "change_1w": rounded(return_over_sessions(close, 5)),
        "change_1m": rounded(return_over_sessions(close, 21)),
        "change_qtd": rounded(return_since(close, quarter_start)),
        "change_ytd": rounded(return_since(close, year_start)),
        "change_1y": rounded(return_over_sessions(close, min(252, len(close) - 1))),
        "pct_from_52w_high": rounded((latest / high_52w - 1) * 100 if high_52w else None),
        "trend_30d": [round(float(value), 4) for value in close.tail(30)],
        "sma": {
            "sma_10": "bullish" if sma[10] is not None and latest > sma[10] else "bearish",
            "sma_20": "bullish" if sma[20] is not None and latest > sma[20] else "bearish",
            "sma_50": "bullish" if sma[50] is not None and latest > sma[50] else "bearish",
            "sma_200": "bullish" if sma[200] is not None and latest > sma[200] else "bearish",
            "sma_20_above_50": "bullish" if sma[20] is not None and sma[50] is not None and sma[20] > sma[50] else "bearish",
            "sma_50_above_200": "bullish" if sma[50] is not None and sma[200] is not None and sma[50] > sma[200] else "bearish",
        },
        "is_carried": False,
        "is_stale": False,
    }
    return snapshot


def safe_info(symbol: str) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    info: Dict[str, Any] = {}
    holdings: List[Dict[str, Any]] = []
    ticker = yf.Ticker(symbol)
    try:
        info = ticker.info or {}
    except Exception as exc:
        print(f"Yahoo info unavailable for {symbol}: {exc}", file=sys.stderr)
    try:
        top = ticker.funds_data.top_holdings
        if top is not None and not top.empty:
            for holding_symbol, row in top.head(10).iterrows():
                weight = finite(row.get("Holding Percent"))
                holdings.append(
                    {
                        "symbol": str(holding_symbol),
                        "name": row.get("Name"),
                        "name_cn": None,
                        "weight_pct": round(weight * 100, 4) if weight is not None else None,
                    }
                )
    except Exception:
        pass
    return info, holdings


def downsample(frame: pd.DataFrame, maximum: int) -> pd.DataFrame:
    if len(frame) <= maximum:
        return frame
    positions = np.linspace(0, len(frame) - 1, maximum).round().astype(int)
    return frame.iloc[np.unique(positions)]


def chart_points(frame: pd.DataFrame, maximum: int) -> List[Dict[str, Any]]:
    sampled = downsample(frame.loc[frame["Close"].notna()], maximum)
    return [
        {"ts": pd.Timestamp(index).date().isoformat(), "close": round(float(row["Close"]), 4)}
        for index, row in sampled.iterrows()
    ]


def build_charts(history: pd.DataFrame) -> Dict[str, List[Dict[str, Any]]]:
    latest = pd.Timestamp(history.index[-1])
    month_start = pd.Timestamp(year=latest.year, month=latest.month, day=1, tz=latest.tz)
    year_start = pd.Timestamp(year=latest.year, month=1, day=1, tz=latest.tz)
    return {
        "1W": chart_points(history.tail(5), 10),
        "30D": chart_points(history.loc[history.index >= latest - pd.Timedelta(days=30)], 40),
        "MTD": chart_points(history.loc[history.index >= month_start], 40),
        "YTD": chart_points(history.loc[history.index >= year_start], 180),
        "1Y": chart_points(history.loc[history.index >= latest - pd.Timedelta(days=365)], 260),
        "5Y": chart_points(history, 300),
    }


def build_detail(
    meta: Dict[str, Any],
    ticker_snapshot: Dict[str, Any],
    history: pd.DataFrame,
    info: Dict[str, Any],
    holdings: List[Dict[str, Any]],
) -> Dict[str, Any]:
    latest = history.iloc[-1]
    previous = history.iloc[-2] if len(history) > 1 else latest
    one_year = history.tail(252)
    close = history["Close"].dropna()
    average_volume = history["Volume"].dropna().tail(63).mean() if "Volume" in history else None
    yield_value = finite(info.get("yield"))
    expense = finite(info.get("annualReportExpenseRatio") or info.get("expenseRatio"))
    return {
        "ticker": meta["ticker"],
        "name": info.get("longName") or info.get("shortName") or meta.get("name"),
        "name_cn": meta.get("name_cn"),
        "category": meta.get("category"),
        "updated_at": utc_now().isoformat(),
        "is_stale": bool(ticker_snapshot.get("is_stale")),
        "fallback_reason": None,
        "data_source": "FRED DGS2" if meta["ticker"] == "US2Y" else "Yahoo Finance via yfinance",
        "chart": build_charts(history),
        "metrics": {
            "trailing_pe": rounded(info.get("trailingPE")),
            "forward_pe": rounded(info.get("forwardPE")),
            "high_52w": rounded(one_year["High"].max() if "High" in one_year else close.tail(252).max()),
            "low_52w": rounded(one_year["Low"].min() if "Low" in one_year else close.tail(252).min()),
            "current_price": rounded(latest.get("Close"), 4),
            "drawdown_52w_pct": ticker_snapshot.get("pct_from_52w_high"),
            "avg_volume": rounded(average_volume, 0),
            "previous_close": rounded(previous.get("Close"), 4),
            "open_price": rounded(latest.get("Open"), 4),
            "day_low": rounded(latest.get("Low"), 4),
            "day_high": rounded(latest.get("High"), 4),
            "volume": rounded(latest.get("Volume"), 0),
            "net_assets": rounded(info.get("totalAssets"), 0),
            "nav": rounded(info.get("navPrice"), 4),
            "ytd_daily_total_return_pct": ticker_snapshot.get("change_ytd"),
            "beta_5y_monthly": rounded(info.get("beta")),
            "expense_ratio_net_pct": rounded(expense * 100 if expense is not None and expense < 1 else expense),
            "yield_pct": rounded(yield_value * 100 if yield_value is not None and yield_value < 1 else yield_value),
        },
        "profile": {
            "description": info.get("longBusinessSummary"),
            "sector": info.get("sector"),
            "industry": info.get("industry"),
            "country": info.get("country"),
            "website": info.get("website"),
            "employees": info.get("fullTimeEmployees"),
            "market_cap": info.get("marketCap"),
            "quote_type": info.get("quoteType"),
        },
        "holdings_status": "available" if holdings else "unavailable",
        "holdings_top10": holdings,
    }


def score_market(breadth: Dict[str, Any], major: List[Dict[str, Any]], vix: Optional[float]) -> Dict[str, Any]:
    b20 = float(breadth["short_term"])
    b50 = float(breadth["mid_term"])
    b200 = float(breadth["long_term"])
    breadth_score = 0.25 * b20 + 0.35 * b50 + 0.40 * b200

    sma_states = [
        item["sma"][key] == "bullish"
        for item in major
        for key in ("sma_20", "sma_50", "sma_200")
    ]
    trend_score = (sum(sma_states) / len(sma_states) * 100) if sma_states else 50
    month_returns = [item["change_1m"] for item in major if item.get("change_1m") is not None]
    average_month = float(np.mean(month_returns)) if month_returns else 0
    return_score = clamp(50 + 2.5 * average_month)
    momentum_score = 0.5 * trend_score + 0.5 * return_score

    vix_value = vix if vix is not None else 20.0
    volatility_score = clamp((35 - vix_value) / (35 - 12) * 100)
    exposure = round(0.50 * breadth_score + 0.30 * momentum_score + 0.20 * volatility_score, 1)
    if exposure >= 75:
        level = "bullish"
    elif exposure >= 60:
        level = "positive"
    elif exposure >= 40:
        level = "neutral"
    elif exposure >= 25:
        level = "cautious"
    else:
        level = "bearish"
    regime = "risk_on" if exposure >= 60 and vix_value < 25 else "risk_off" if exposure < 40 or vix_value >= 30 else "neutral"
    return {
        "score": exposure,
        "level": level,
        "regime": regime,
        "components": {
            "breadth_score": round(breadth_score, 1),
            "momentum_score": round(momentum_score, 1),
            "volatility_score": round(volatility_score, 1),
            "formula": "50% breadth + 30% momentum + 20% inverse-VIX",
        },
    }


def main() -> None:
    previous = read_json(MARKET_PATH)
    universe = [
        {key: item.get(key) for key in ("ticker", "name", "name_cn", "category")}
        for item in previous["tickers"]
    ]
    existing_tickers = {item["ticker"] for item in universe}
    additions = [item for item in ADDITIONAL_MARKET_ASSETS if item["ticker"] not in existing_tickers]
    if additions:
        market_positions = [index for index, item in enumerate(universe) if item["category"] == "Market"]
        insert_at = market_positions[-1] + 1 if market_positions else 0
        universe[insert_at:insert_at] = additions
    yahoo_symbols = [symbol for item in universe if (symbol := yahoo_symbol(item["ticker"]))]
    auxiliary_symbols = ["^COR1M"]
    histories = download_yahoo_histories(yahoo_symbols + auxiliary_symbols)
    fred_was_cached = False
    try:
        histories["FRED:DGS2"] = fetch_fred_dgs2()
    except Exception as exc:
        cached_us2y = cached_detail_history("US2Y")
        if cached_us2y.empty:
            raise
        print(f"FRED unavailable; carrying cached US2Y history: {exc}", file=sys.stderr)
        histories["FRED:DGS2"] = cached_us2y
        fred_was_cached = True

    membership = fetch_sp500_constituents()
    members = list(membership)
    breadth_was_cached = False
    stock_flow_was_cached = False
    try:
        constituent_histories = download_constituent_histories(members)
        breadth = breadth_snapshot(constituent_closes(constituent_histories))
        stock_flow = sector_pressure_snapshot(constituent_histories, membership)
    except Exception as exc:
        print(f"Constituent analytics refresh failed; carrying previous snapshot: {exc}", file=sys.stderr)
        breadth = previous["broad_market"]
        stock_flow = previous.get("stock_flow")
        breadth_was_cached = True
        stock_flow_was_cached = True

    snapshots: List[Dict[str, Any]] = []
    failures: List[str] = ["S&P 500 breadth/sector pressure"] if breadth_was_cached or stock_flow_was_cached else []
    previous_by_ticker = {item["ticker"]: item for item in previous["tickers"]}
    for meta in universe:
        display = meta["ticker"]
        source_key = "FRED:DGS2" if display == "US2Y" else yahoo_symbol(display)
        history = histories.get(source_key, pd.DataFrame())
        if history.empty:
            carried = dict(previous_by_ticker[display])
            carried["is_carried"] = True
            carried["data_source"] = "previous snapshot"
            snapshots.append(carried)
            failures.append(display)
            continue
        snapshot = build_ticker_snapshot(meta, history)
        if display == "US2Y" and fred_was_cached:
            snapshot["is_carried"] = True
            snapshot["data_source"] = "FRED cached snapshot"
            failures.append(display)
        snapshots.append(snapshot)

    snapshot_by_ticker = {item["ticker"]: item for item in snapshots}
    available_dates = [
        pd.Timestamp(item["as_of"])
        for item in snapshots
        if not item.get("is_carried") and item.get("as_of")
    ]
    reference_date = max(available_dates) if available_dates else pd.Timestamp(utc_now().date())
    stale_series: List[str] = []
    for snapshot in snapshots:
        as_of = snapshot.get("as_of")
        if not as_of or snapshot.get("is_carried"):
            continue
        days_behind = (reference_date - pd.Timestamp(as_of)).days
        if days_behind > 7:
            snapshot["is_stale"] = True
            snapshot["stale_days"] = days_behind
            stale_series.append(snapshot["ticker"])

    info_results: Dict[str, Tuple[Dict[str, Any], List[Dict[str, Any]]]] = {}
    print(f"Downloading Yahoo metadata for {len(yahoo_symbols)} symbols…")
    with ThreadPoolExecutor(max_workers=6) as pool:
        future_map = {pool.submit(safe_info, symbol): symbol for symbol in yahoo_symbols}
        for future in as_completed(future_map):
            symbol = future_map[future]
            try:
                info_results[symbol] = future.result()
            except Exception as exc:
                print(f"Yahoo metadata failed for {symbol}: {exc}", file=sys.stderr)
                info_results[symbol] = ({}, [])

    DETAILS_DIR.mkdir(parents=True, exist_ok=True)
    for meta in universe:
        display = meta["ticker"]
        source_key = "FRED:DGS2" if display == "US2Y" else yahoo_symbol(display)
        history = histories.get(source_key, pd.DataFrame())
        if history.empty:
            continue
        info, holdings = info_results.get(source_key, ({}, []))
        detail = build_detail(meta, snapshot_by_ticker[display], history, info, holdings)
        if snapshot_by_ticker[display].get("is_stale"):
            detail["fallback_reason"] = (
                f"最新上游观测比仪表盘最新行情滞后 {snapshot_by_ticker[display]['stale_days']} 天。"
            )
        if display == "US2Y" and fred_was_cached:
            detail["is_stale"] = True
            detail["fallback_reason"] = "FRED DGS2 暂不可用，当前保留上一版历史数据。"
            detail["data_source"] = "FRED DGS2 cached snapshot"
        write_json(DETAILS_DIR / detail_filename(display), detail)

    major_symbols = ("SPY", "QQQ", "DIA", "IWM")
    major = [snapshot_by_ticker[symbol] for symbol in major_symbols if symbol in snapshot_by_ticker]
    vix = snapshot_by_ticker.get("VIX", {}).get("price")
    cor1m_history = histories.get("^COR1M", pd.DataFrame())
    cor1m_close = cor1m_history.get("Close", pd.Series(dtype=float)).dropna()
    if cor1m_close.empty:
        cor1m = previous.get("cor1m")
        failures.append("COR1M")
    else:
        cor1m = rounded(cor1m_close.iloc[-1])
    score = score_market(breadth, major, vix)
    performance_avg = {
        "avg_ytd": rounded(np.mean([item["change_ytd"] for item in major if item.get("change_ytd") is not None])),
        "avg_1w": rounded(np.mean([item["change_1w"] for item in major if item.get("change_1w") is not None])),
        "avg_1m": rounded(np.mean([item["change_1m"] for item in major if item.get("change_1m") is not None])),
        "avg_1y": rounded(np.mean([item["change_1y"] for item in major if item.get("change_1y") is not None])),
    }
    updated = utc_now().isoformat()
    output = {
        "source": "Yahoo Finance via yfinance",
        "source_url": "https://finance.yahoo.com/",
        "source_details": {
            "prices_fundamentals_holdings": "Yahoo Finance via yfinance",
            "us_2y_yield": "Federal Reserve FRED DGS2",
            "sp500_membership": "Wikipedia; constituent prices from Yahoo Finance",
        },
        "fetched_at": updated,
        "updated_at": updated,
        "prices_refreshed_at": updated,
        "market_state": "closed",
        "data_quality": {
            "source_status": "live" if not failures and not stale_series else "degraded",
            "failed_tickers": failures,
            "stale_series": stale_series,
            "stale_reason": (
                None
                if not failures and not stale_series
                else "One or more series were carried forward or lag the newest dashboard observation."
            ),
        },
        "exposure_score": score["score"],
        "exposure_level": score["level"],
        "score_components": score["components"],
        "vix": snapshot_by_ticker.get("VIX", {}).get("price"),
        "dspx": snapshot_by_ticker.get("DSPX", {}).get("price"),
        "cor1m": cor1m,
        "move": snapshot_by_ticker.get("MOVE", {}).get("price"),
        "pct_from_52w_high_spy": snapshot_by_ticker.get("SPY", {}).get("pct_from_52w_high"),
        "performance_avg": performance_avg,
        "insight": {
            "regime": score["regime"],
            "headline": "Transparent Yahoo-based market environment model.",
            "drivers": [
                f"Breadth component {score['components']['breadth_score']:.1f}.",
                f"Momentum component {score['components']['momentum_score']:.1f}.",
                f"Inverse-VIX component {score['components']['volatility_score']:.1f}.",
            ],
        },
        "broad_market": breadth,
        "stock_flow": stock_flow,
        "tickers": snapshots,
    }
    write_json(MARKET_PATH, output)
    print(
        f"Wrote {MARKET_PATH}: {len(snapshots)} assets, "
        f"score {score['score']}, failures {len(failures)}"
    )


if __name__ == "__main__":
    main()
