#!/usr/bin/env python3
"""Send the refreshed market snapshot as a compact daily SMTP email."""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import smtplib
import ssl
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple


ROOT = Path(__file__).resolve().parent.parent
MARKET_PATH = ROOT / "data" / "market.json"
DEFAULT_SITE_URL = "https://yiranzhimo.github.io/market-temperature/"
KEY_INDICES = ("SPY", "QQQ", "DIA", "IWM", "VTI", "RSP", "SOX")

LEVEL_ZH = {
    "bearish": "偏冷",
    "cautious": "谨慎",
    "neutral": "中性",
    "positive": "偏暖",
    "bullish": "活跃",
}


def load_market() -> Dict[str, Any]:
    return json.loads(MARKET_PATH.read_text(encoding="utf-8"))


def finite(value: Any) -> Optional[float]:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed == parsed and abs(parsed) != float("inf") else None


def number(value: Any, digits: int = 2) -> str:
    parsed = finite(value)
    return "—" if parsed is None else f"{parsed:,.{digits}f}"


def signed(value: Any, digits: int = 2, suffix: str = "%") -> str:
    parsed = finite(value)
    if parsed is None:
        return "—"
    return f"{parsed:+.{digits}f}{suffix}"


def ticker_map(market: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {item["ticker"]: item for item in market.get("tickers", [])}


def latest_quote_date(market: Dict[str, Any]) -> str:
    dates = [item.get("as_of") for item in market.get("tickers", []) if item.get("as_of")]
    return max(dates) if dates else str(market.get("updated_at", ""))[:10]


def relative_strength(
    tickers: Dict[str, Dict[str, Any]],
    left: str,
    right: str,
) -> Optional[float]:
    left_value = finite(tickers.get(left, {}).get("change_1d"))
    right_value = finite(tickers.get(right, {}).get("change_1d"))
    if left_value is None or right_value is None:
        return None
    return left_value - right_value


def top_movers(
    market: Dict[str, Any],
    category: str,
    count: int = 3,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    rows = [
        item
        for item in market.get("tickers", [])
        if item.get("category") == category and finite(item.get("change_1d")) is not None
    ]
    gainers = sorted(rows, key=lambda item: float(item["change_1d"]), reverse=True)[:count]
    losers = sorted(rows, key=lambda item: float(item["change_1d"]))[:count]
    return gainers, losers


def movement_summary(market: Dict[str, Any]) -> Tuple[str, str]:
    tickers = ticker_map(market)
    small_spread = relative_strength(tickers, "IWM", "SPY")
    if small_spread is not None and small_spread >= 0.4:
        style = "小盘相对走强"
    elif small_spread is not None and small_spread <= -0.4:
        style = "大盘相对走强"
    else:
        style = "大小盘表现接近"

    breadth_rows = market.get("broad_market", {}).get("sp500_breadth", [])
    short_change = finite(breadth_rows[0].get("change")) if breadth_rows else None
    if short_change is not None and short_change >= 0.5:
        breadth = "20日广度扩张"
    elif short_change is not None and short_change <= -0.5:
        breadth = "20日广度回落"
    else:
        breadth = "20日广度平稳"
    return style, breadth


def build_subject(market: Dict[str, Any]) -> str:
    style, breadth = movement_summary(market)
    stale = market.get("data_quality", {}).get("stale_series") or []
    warning = f"｜⚠ {','.join(stale)}滞后" if stale else ""
    return (
        f"[美股收盘] {latest_quote_date(market)}｜{style}｜{breadth}"
        f"｜VIX {number(market.get('vix'))}{warning}"
    )


def mover_text(rows: Iterable[Dict[str, Any]]) -> str:
    return "、".join(f"{item['ticker']} {signed(item.get('change_1d'))}" for item in rows) or "无"


def primary_flow(market: Dict[str, Any]) -> Dict[str, Any]:
    flow = market.get("stock_flow") or {}
    return flow.get("primary") or flow


def flow_leaders(market: Dict[str, Any], count: int = 4) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    rows = [row for row in primary_flow(market).get("sectors", []) if finite(row.get("pressure_ratio_1d")) is not None]
    ordered = sorted(rows, key=lambda row: float(row["pressure_ratio_1d"]), reverse=True)
    return ordered[:count], list(reversed(ordered[-count:]))


def flow_line(row: Dict[str, Any]) -> str:
    return (
        f"{row.get('sector', '—')}：1日 {signed(row.get('pressure_ratio_1d'))} · "
        f"5日 {signed(row.get('pressure_ratio_5d'))} · 活跃度 {number(row.get('activity_vs_20d'))}x · "
        f"上涨/下跌 {row.get('advancers', '—')}/{row.get('decliners', '—')}"
    )


def build_text(market: Dict[str, Any], site_url: str) -> str:
    tickers = ticker_map(market)
    components = market.get("score_components", {})
    quality = market.get("data_quality", {})
    breadth_rows = market.get("broad_market", {}).get("sp500_breadth", [])
    sector_up, sector_down = top_movers(market, "Sectors")
    industry_up, industry_down = top_movers(market, "Industries")
    level = LEVEL_ZH.get(market.get("exposure_level"), market.get("exposure_level", "—"))

    lines = [
        build_subject(market),
        "",
        f"行情日期：{latest_quote_date(market)}",
        f"数据状态：{str(quality.get('source_status', 'unknown')).upper()}",
    ]
    stale = quality.get("stale_series") or []
    if stale:
        lines.append(f"时效提示：{', '.join(stale)} 使用较早的上游观测。")

    lines.extend(
        [
            "",
            "【实验性市场温度】",
            f"{number(market.get('exposure_score'), 1)}/100 · {level}",
            (
                f"广度 {number(components.get('breadth_score'), 1)} · "
                f"动量 {number(components.get('momentum_score'), 1)} · "
                f"逆向VIX {number(components.get('volatility_score'), 1)}"
            ),
            "权重为本站启发式设定，未经回测验证。",
            "",
            "【市场广度】",
        ]
    )
    for row in breadth_rows:
        lines.append(
            f"{row.get('label', '—')}: {number(row.get('value'))}% "
            f"({signed(row.get('change'), suffix='个百分点')}) · 样本 {row.get('sample_size', '—')}"
        )

    lines.extend(["", "【主要指数】"])
    for symbol in KEY_INDICES:
        item = tickers.get(symbol)
        if not item:
            continue
        lines.append(
            f"{symbol:<4} {signed(item.get('change_1d')):>8} · "
            f"1周 {signed(item.get('change_1w'))} · 1月 {signed(item.get('change_1m'))} · "
            f"距52周高点 {signed(item.get('pct_from_52w_high'))}"
        )

    rotations = (
        ("等权相对大盘 RSP-SPY", relative_strength(tickers, "RSP", "SPY")),
        ("小盘相对大盘 IWM-SPY", relative_strength(tickers, "IWM", "SPY")),
        ("小盘成长相对价值 IWO-IWN", relative_strength(tickers, "IWO", "IWN")),
        ("半导体相对纳指 SOX-QQQ", relative_strength(tickers, "SOX", "QQQ")),
    )
    lines.extend(["", "【风格轮动 · 当日相对表现】"])
    lines.extend(f"{label}: {signed(value, suffix='个百分点')}" for label, value in rotations)

    flow_up, flow_down = flow_leaders(market)
    flow = primary_flow(market)
    lines.extend(["", f"【股票成交资金压力 · {flow.get('universe', 'S&P 500')}】", "压力靠前："])
    lines.extend(flow_line(row) for row in flow_up)
    lines.append("压力靠后：")
    lines.extend(flow_line(row) for row in flow_down)
    lines.append("口径：收盘位置值 × 价格 × 成交量；这是成交压力估算，不是真实资金净流入。")

    lines.extend(
        [
            "",
            "【波动率】",
            f"VIX {number(market.get('vix'))} · DSPX {number(market.get('dspx'))} · "
            f"COR1M {number(market.get('cor1m'))} · MOVE {number(market.get('move'))}",
            "",
            "【领涨 / 领跌】",
            f"板块领涨：{mover_text(sector_up)}",
            f"板块领跌：{mover_text(sector_down)}",
            f"行业领涨：{mover_text(industry_up)}",
            f"行业领跌：{mover_text(industry_down)}",
            "",
            f"完整市场明细：{site_url}",
            "",
            "本邮件仅描述市场环境，不构成投资建议。数据可能延迟、缺失或被上游修订。",
        ]
    )
    return "\n".join(lines)


def html_movers(rows: Iterable[Dict[str, Any]]) -> str:
    cells = []
    for item in rows:
        change = finite(item.get("change_1d"))
        color = "#1f6a4d" if change is not None and change >= 0 else "#b64634"
        cells.append(
            f"<span style=\"display:inline-block;margin:0 10px 6px 0\"><b>{html.escape(item['ticker'])}</b> "
            f"<span style=\"color:{color}\">{html.escape(signed(change))}</span></span>"
        )
    return "".join(cells) or "无"


def html_flow_rows(rows: Iterable[Dict[str, Any]]) -> str:
    result = []
    for row in rows:
        value = finite(row.get("pressure_ratio_1d"))
        color = "#1f6a4d" if value is not None and value >= 0 else "#b64634"
        result.append(
            "<tr>"
            f"<td><b>{html.escape(str(row.get('sector', '—')))}</b></td>"
            f"<td style=\"color:{color}\"><b>{signed(value)}</b></td>"
            f"<td>{signed(row.get('pressure_ratio_5d'))}</td>"
            f"<td>{number(row.get('activity_vs_20d'))}x</td>"
            f"<td>{row.get('advancers', '—')}/{row.get('decliners', '—')}</td>"
            "</tr>"
        )
    return "".join(result)


def build_html(market: Dict[str, Any], site_url: str) -> str:
    tickers = ticker_map(market)
    components = market.get("score_components", {})
    quality = market.get("data_quality", {})
    breadth_rows = market.get("broad_market", {}).get("sp500_breadth", [])
    sector_up, sector_down = top_movers(market, "Sectors")
    industry_up, industry_down = top_movers(market, "Industries")
    level = LEVEL_ZH.get(market.get("exposure_level"), market.get("exposure_level", "—"))
    stale = quality.get("stale_series") or []
    flow_up, flow_down = flow_leaders(market)
    flow = primary_flow(market)

    breadth_html = "".join(
        "<tr>"
        f"<td>{html.escape(str(row.get('label', '—')))}</td>"
        f"<td><b>{number(row.get('value'))}%</b></td>"
        f"<td>{signed(row.get('change'), suffix='个百分点')}</td>"
        f"<td>{row.get('sample_size', '—')}</td>"
        "</tr>"
        for row in breadth_rows
    )
    index_html = "".join(
        "<tr>"
        f"<td><b>{symbol}</b><br><small>{html.escape(str(item.get('name_cn') or item.get('name') or ''))}</small></td>"
        f"<td>{signed(item.get('change_1d'))}</td>"
        f"<td>{signed(item.get('change_1w'))}</td>"
        f"<td>{signed(item.get('change_1m'))}</td>"
        f"<td>{signed(item.get('pct_from_52w_high'))}</td>"
        "</tr>"
        for symbol in KEY_INDICES
        if (item := tickers.get(symbol))
    )
    warning = ""
    if stale:
        warning = (
            "<div style=\"margin:16px 0;padding:12px 14px;background:#fff3cd;border:1px solid #ead28a\">"
            f"⚠ 数据时效提示：{html.escape(', '.join(stale))} 使用较早的上游观测。</div>"
        )

    return f"""<!doctype html>
<html lang="zh-CN"><body style="margin:0;background:#f3f0e8;color:#191b1a;font-family:Arial,'Noto Sans SC',sans-serif">
<div style="max-width:760px;margin:auto;padding:28px 18px">
  <div style="padding:24px;background:#fff;border:1px solid #d7d3c7">
    <p style="margin:0 0 8px;color:#73766f;font-size:12px;letter-spacing:.08em">MARKET WEATHER · {latest_quote_date(market)}</p>
    <h1 style="margin:0;font-size:30px">美股收盘摘要</h1>
    {warning}
    <div style="margin:20px 0;padding:18px;background:#f7f6f1;border-left:4px solid #d45f42">
      <div style="font-size:12px;color:#73766f">本站实验性市场温度</div>
      <div style="font-size:34px;font-weight:700">{number(market.get('exposure_score'), 1)} <small style="font-size:15px">/100 · {html.escape(str(level))}</small></div>
      <div style="margin-top:7px;font-size:13px;color:#555">广度 {number(components.get('breadth_score'), 1)} · 动量 {number(components.get('momentum_score'), 1)} · 逆向VIX {number(components.get('volatility_score'), 1)}</div>
      <div style="margin-top:7px;font-size:11px;color:#777">权重为本站启发式设定，未经回测验证。</div>
    </div>

    <h2 style="margin-top:28px;font-size:17px">市场广度</h2>
    <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="text-align:left;color:#777"><th>周期</th><th>比例</th><th>当日变化</th><th>样本</th></tr></thead><tbody>{breadth_html}</tbody></table>

    <h2 style="margin-top:28px;font-size:17px">主要指数</h2>
    <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="text-align:left;color:#777"><th>指数</th><th>1日</th><th>1周</th><th>1月</th><th>距52周高</th></tr></thead><tbody>{index_html}</tbody></table>

    <h2 style="margin-top:28px;font-size:17px">股票成交资金压力</h2>
    <p style="color:#777;font-size:12px">{html.escape(str(flow.get('universe', 'S&P 500')))}；以下分别列出压力靠前与靠后的板块。</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="text-align:left;color:#777"><th>板块</th><th>1日</th><th>5日</th><th>活跃度</th><th>涨/跌</th></tr></thead><tbody>{html_flow_rows(flow_up)}{html_flow_rows(flow_down)}</tbody></table>
    <p style="color:#777;font-size:11px">收盘位置值 × 价格 × 成交量；属于成交压力估算，不是真实资金净流入。</p>

    <h2 style="margin-top:28px;font-size:17px">波动率</h2>
    <p>VIX <b>{number(market.get('vix'))}</b> · DSPX <b>{number(market.get('dspx'))}</b> · COR1M <b>{number(market.get('cor1m'))}</b> · MOVE <b>{number(market.get('move'))}</b></p>

    <h2 style="margin-top:28px;font-size:17px">领涨 / 领跌</h2>
    <p style="margin-bottom:5px"><b>板块领涨：</b>{html_movers(sector_up)}</p>
    <p style="margin-top:0"><b>板块领跌：</b>{html_movers(sector_down)}</p>
    <p style="margin-bottom:5px"><b>行业领涨：</b>{html_movers(industry_up)}</p>
    <p style="margin-top:0"><b>行业领跌：</b>{html_movers(industry_down)}</p>

    <p style="margin:28px 0 8px"><a href="{html.escape(site_url, quote=True)}" style="display:inline-block;padding:11px 16px;background:#191b1a;color:#fff;text-decoration:none">查看完整市场明细</a></p>
    <p style="margin:20px 0 0;color:#777;font-size:11px;line-height:1.6">本邮件仅描述市场环境，不构成投资建议。数据可能延迟、缺失或被上游修订。</p>
  </div>
</div></body></html>"""


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def recipients(value: str) -> List[str]:
    parsed = [item.strip() for item in re.split(r"[;,]", value) if item.strip()]
    if not parsed:
        raise RuntimeError("EMAIL_TO does not contain a recipient")
    return parsed


def send_email(market: Dict[str, Any]) -> None:
    host = required_env("SMTP_HOST")
    port = int(required_env("SMTP_PORT"))
    username = required_env("SMTP_USERNAME")
    password = required_env("SMTP_PASSWORD")
    sender = required_env("EMAIL_FROM")
    to = recipients(required_env("EMAIL_TO"))
    site_url = os.environ.get("SITE_URL", DEFAULT_SITE_URL).strip() or DEFAULT_SITE_URL

    message = EmailMessage()
    message["Subject"] = build_subject(market)
    message["From"] = sender
    message["To"] = ", ".join(to)
    message.set_content(build_text(market, site_url))
    message.add_alternative(build_html(market, site_url), subtype="html")

    context = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, context=context, timeout=30) as smtp:
            smtp.login(username, password)
            smtp.send_message(message, to_addrs=to)
    else:
        with smtplib.SMTP(host, port, timeout=30) as smtp:
            smtp.ehlo()
            smtp.starttls(context=context)
            smtp.ehlo()
            smtp.login(username, password)
            smtp.send_message(message, to_addrs=to)
    print(f"Daily market email sent to {len(to)} recipient(s).")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true", help="Print the text email without sending")
    args = parser.parse_args()
    market = load_market()
    if args.preview:
        print(build_text(market, os.environ.get("SITE_URL", DEFAULT_SITE_URL)))
        return
    send_email(market)


if __name__ == "__main__":
    main()
