const DATA_URL = "./data/market.json";
const YAHOO_QUOTE_BASE = "https://finance.yahoo.com/quote";
const DETAIL_DATA_BASE = "./data/details";

const zhLevel = {
  bearish: "偏冷",
  cautious: "谨慎",
  neutral: "中性",
  positive: "偏暖",
  bullish: "活跃",
};

const zhHeadline = {
  risk_on: "风险偏好占上风，市场参与度较广。",
  neutral: "市场信号分化，环境接近中性。",
  risk_off: "防御情绪上升，风险资产承压。",
};

const categoryLabels = {
  Market: "主要指数",
  Sectors: "板块",
  Industries: "行业",
  "Managed ETFs": "主题ETF",
  Macro: "宏观",
  Others: "商品与加密",
};

const categoryOrder = ["Market", "Sectors", "Industries", "Managed ETFs", "Others", "Macro"];
const performanceColumns = [
  ["change_1d", "1D"],
  ["change_ytd", "YTD"],
  ["change_qtd", "QTD"],
  ["change_1w", "1周"],
  ["change_1m", "1月"],
  ["change_1y", "1年"],
];
const maColumns = [
  ["sma_10", "10"],
  ["sma_20", "20"],
  ["sma_50", "50"],
  ["sma_200", "200"],
  ["sma_20_above_50", "20>50"],
  ["sma_50_above_200", "50>200"],
];
let detailTickers = [];
let detailView = "table";
const collapsedCategories = new Set();
const tickerDetailCache = new Map();
let activeDetailTicker = null;
let detailController = null;
let modalPeriod = "30D";
let initialDetailHandled = false;

const $ = (selector, root = document) => root.querySelector(selector);

function signed(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${number > 0 ? "+" : ""}${number.toFixed(digits)}%`;
}

function number(value, digits = 2) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString("zh-CN", { maximumFractionDigits: digits }) : "—";
}

function dateTime(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Hong_Kong",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function trendClass(value) {
  return Number(value) >= 0 ? "positive" : "negative";
}

function vixReading(vix) {
  if (vix < 15) return ["低波动", "市场对近期波动的定价较低。平静不等于没有风险。"];
  if (vix < 20) return ["常态", "隐含波动处于常见区间，风险定价相对平稳。"];
  if (vix < 30) return ["升温", "波动预期抬升，市场对不确定性的定价增加。"];
  return ["压力", "隐含波动进入压力区间，价格波动可能显著放大。"];
}

function renderBreadth(breadth) {
  const root = $("#breadth-bars");
  root.replaceChildren();
  for (const item of breadth?.sp500_breadth ?? []) {
    const row = document.createElement("div");
    row.className = "breadth-row";
    row.innerHTML = `
      <span>${item.label}</span>
      <div class="breadth-track"><div class="breadth-fill"></div></div>
      <strong>${number(item.value, 1)}%</strong>
    `;
    root.append(row);
    requestAnimationFrame(() => { $(".breadth-fill", row).style.width = `${Math.max(0, Math.min(100, item.value))}%`; });
  }
}

const sectorLabels = {
  "Communication Services": "通信服务",
  "Consumer Discretionary": "可选消费",
  "Consumer Staples": "日常消费",
  Energy: "能源",
  Financials: "金融",
  "Health Care": "医疗保健",
  Industrials: "工业",
  "Information Technology": "信息技术",
  Materials: "原材料",
  "Real Estate": "房地产",
  Utilities: "公用事业",
};

function compactMoney(value, currency = "USD") {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "—";
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(parsed);
}

function flowContributors(row) {
  const positive = (row.top_positive ?? []).slice(0, 2).map((item) => item.symbol).join("、");
  const negative = (row.top_negative ?? []).slice(0, 2).map((item) => item.symbol).join("、");
  return `${positive || "—"} / ${negative || "—"}`;
}

function renderFlowBoard(root, snapshot) {
  root.replaceChildren();
  const rows = snapshot?.sectors ?? [];
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "flow-empty";
    empty.textContent = "当前快照尚无可用的股票成交压力数据。";
    root.append(empty);
    return;
  }
  const table = document.createElement("table");
  table.className = "flow-table";
  table.innerHTML = `<thead><tr><th>板块</th><th>1日压力</th><th>5日压力</th><th>20日压力</th><th>成交活跃度</th><th>中位涨跌</th><th>上涨 / 下跌</th><th>估算成交额</th><th>正向 / 负向贡献</th></tr></thead>`;
  const body = document.createElement("tbody");
  rows.forEach((row, index) => {
    const signal = Number(row.pressure_ratio_1d);
    const activity = Number(row.activity_vs_20d);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><div class="flow-sector"><span class="flow-rank">${String(index + 1).padStart(2, "0")}</span><strong>${sectorLabels[row.sector] || row.sector}</strong><span class="flow-count">${number(row.constituents, 0)}只</span></div></td>
      <td><span class="flow-signal ${trendClass(signal)}">${signed(signal)}</span></td>
      <td class="${trendClass(row.pressure_ratio_5d)}">${signed(row.pressure_ratio_5d)}</td>
      <td class="${trendClass(row.pressure_ratio_20d)}">${signed(row.pressure_ratio_20d)}</td>
      <td>${Number.isFinite(activity) ? `${activity.toFixed(2)}×` : "—"}</td>
      <td class="${trendClass(row.median_return_1d)}">${signed(row.median_return_1d)}</td>
      <td>${number(row.advancers, 0)} / ${number(row.decliners, 0)}</td>
      <td>${compactMoney(row.turnover_1d, snapshot.currency)}</td>
      <td class="flow-contributors" title="正向 / 负向贡献个股">${flowContributors(row)}</td>`;
    body.append(tr);
  });
  table.append(body);
  root.append(table);
}

function renderStockFlow(stockFlow) {
  const primary = stockFlow?.primary ?? stockFlow;
  const secondary = stockFlow?.secondary;
  $("#flow-universe").textContent = primary?.universe || "股票样本";
  $("#flow-date").textContent = primary?.as_of ? `行情 ${primary.as_of}` : "—";
  $("#flow-method").textContent = primary
    ? `分类：${primary.classification}。公式：收盘位置值 × 价格 × 成交量；表中压力为压力额占成交额的比例。`
    : "当前快照尚未包含股票成交压力。";
  renderFlowBoard($("#flow-primary"), primary);
  const secondaryWrap = $("#flow-secondary-wrap");
  secondaryWrap.hidden = !secondary;
  if (secondary) {
    $("#flow-secondary-title").textContent = `${secondary.universe} · 小盘补充`;
    renderFlowBoard($("#flow-secondary"), secondary);
  }
}

function detailSpark(values, width = 88, height = 31) {
  if (!Array.isArray(values) || values.length < 2) return { line: "", area: "", rising: true };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  const line = values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = 2 + ((max - value) / spread) * (height - 4);
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return { line, area: `${line} L${width},${height} L0,${height} Z`, rising: values.at(-1) >= values[0] };
}

function performanceState(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || Math.abs(parsed) < 0.005) return "is-flat";
  return parsed > 0 ? "is-positive" : "is-negative";
}

function svgSpark(ticker, className = "market-spark", width = 88, height = 31) {
  const paths = detailSpark(ticker.trend_30d, width, height);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("aria-label", `${ticker.ticker} 30日趋势`);
  const area = document.createElementNS("http://www.w3.org/2000/svg", "path");
  area.setAttribute("d", paths.area);
  area.setAttribute("class", paths.rising ? "spark-area-up" : "spark-area-down");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", paths.line);
  line.setAttribute("class", paths.rising ? "spark-line-up" : "spark-line-down");
  svg.append(area, line);
  return { svg, rising: paths.rising };
}

function toggleCategory(category) {
  if (collapsedCategories.has(category)) collapsedCategories.delete(category);
  else collapsedCategories.add(category);
  renderMarketDetail();
}

function createMarketRow(ticker) {
  const row = document.createElement("tr");
  row.className = "detail-row-enabled";
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-label", `查看 ${ticker.name_cn || ticker.name || ticker.ticker} 详情`);
  row.addEventListener("click", () => openTickerDetail(ticker));
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openTickerDetail(ticker);
    }
  });
  const asset = document.createElement("td");
  asset.className = "market-asset";
  const name = document.createElement("span");
  name.className = "market-name";
  name.textContent = ticker.name_cn || ticker.name || ticker.ticker;
  const symbol = document.createElement("span");
  symbol.className = "market-symbol";
  symbol.textContent = ticker.ticker;
  asset.append(name, symbol);

  const trend = document.createElement("td");
  trend.className = "market-mini-chart";
  trend.append(svgSpark(ticker).svg);
  const close = document.createElement("td");
  close.className = "market-close";
  close.textContent = number(ticker.price, 2);
  row.append(asset, trend, close);

  for (const [key] of performanceColumns) {
    const cell = document.createElement("td");
    const box = document.createElement("span");
    box.className = `perf-box ${performanceState(ticker[key])}`;
    box.textContent = signed(ticker[key]);
    cell.append(box);
    row.append(cell);
  }

  const high = document.createElement("td");
  const highCell = document.createElement("div");
  highCell.className = "high-cell";
  const track = document.createElement("span");
  track.className = "high-track";
  const fill = document.createElement("span");
  const distance = Number(ticker.pct_from_52w_high);
  fill.className = `high-fill ${distance <= -20 ? "is-far" : distance <= -8 ? "is-mid" : ""}`;
  fill.style.width = `${Math.max(4, Math.min(100, 100 + (Number.isFinite(distance) ? distance : -100)))}%`;
  track.append(fill);
  const label = document.createElement("span");
  label.className = "high-label";
  label.textContent = signed(ticker.pct_from_52w_high, 1);
  highCell.append(track, label);
  high.append(highCell);
  row.append(high);

  for (const [key] of maColumns) {
    const cell = document.createElement("td");
    const bullish = ticker.sma?.[key] === "bullish";
    cell.className = `ma-state ${bullish ? "is-up" : "is-down"}`;
    cell.textContent = bullish ? "▲" : "▼";
    cell.title = `${key.replaceAll("_", " ")}：${bullish ? "多头" : "空头"}`;
    row.append(cell);
  }
  return row;
}

function tableGroupRow(category) {
  const row = document.createElement("tr");
  row.className = "market-group-row";
  const cell = document.createElement("td");
  cell.colSpan = 16;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "market-group-button";
  button.setAttribute("aria-expanded", String(!collapsedCategories.has(category)));
  button.innerHTML = `<span>${collapsedCategories.has(category) ? "▶" : "▼"}</span>${categoryLabels[category] || category}`;
  button.addEventListener("click", () => toggleCategory(category));
  cell.append(button);
  row.append(cell);
  return row;
}

function renderTableView(root) {
  const table = document.createElement("table");
  table.className = "market-table";
  table.innerHTML = `
    <colgroup>
      <col class="asset"><col class="trend"><col class="close">
      ${performanceColumns.map(() => '<col class="performance">').join("")}
      <col class="high">
      ${maColumns.map(([, label]) => `<col class="${label.includes(">") ? "ma-cross" : "ma"}">`).join("")}
    </colgroup>
    <thead>
      <tr class="super-head"><th colspan="3">市场</th><th colspan="6">表现</th><th>高点</th><th colspan="6">均线</th></tr>
      <tr class="column-head"><th>名称 / 代码</th><th>⌁ 30日</th><th>收盘 ↕</th>${performanceColumns.map(([, label]) => `<th>${label} ↕</th>`).join("")}<th>52周高</th>${maColumns.map(([, label]) => `<th>${label}</th>`).join("")}</tr>
    </thead>`;
  const body = document.createElement("tbody");
  for (const category of categoryOrder) {
    const items = detailTickers.filter((item) => item.category === category);
    if (!items.length) continue;
    body.append(tableGroupRow(category));
    if (!collapsedCategories.has(category)) body.append(...items.map(createMarketRow));
  }
  table.append(body);
  root.append(table);
}

function tickerCard(ticker) {
  const card = document.createElement("article");
  const { svg, rising } = svgSpark(ticker, "market-spark", 240, 57);
  card.className = "ticker-card-compact";
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `查看 ${ticker.name_cn || ticker.name || ticker.ticker} 详情`);
  card.addEventListener("click", () => openTickerDetail(ticker));
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openTickerDetail(ticker);
    }
  });
  card.style.setProperty("--card-accent", rising ? "#438bc0" : "#c45550");
  const kicker = document.createElement("span");
  kicker.className = "ticker-card-kicker";
  kicker.textContent = ticker.ticker;
  const top = document.createElement("div");
  top.className = "ticker-card-top";
  const title = document.createElement("strong");
  title.textContent = ticker.name_cn || ticker.name || ticker.ticker;
  const change = document.createElement("span");
  change.className = `ticker-card-change ${trendClass(ticker.change_1d)}`;
  change.textContent = signed(ticker.change_1d);
  top.append(title, change);
  const chart = document.createElement("div");
  chart.className = "ticker-card-chart";
  chart.append(svg);
  const foot = document.createElement("div");
  foot.className = "ticker-card-foot";
  const price = document.createElement("span");
  price.className = "ticker-card-price";
  price.textContent = number(ticker.price, 2);
  const period = document.createElement("small");
  period.textContent = `30日 ${signed(ticker.change_1m)}`;
  foot.append(price, period);
  card.append(kicker, top, chart, foot);
  return card;
}

function renderCardView(root) {
  const shell = document.createElement("div");
  shell.className = "ticker-cards-shell";
  for (const category of categoryOrder) {
    const items = detailTickers.filter((item) => item.category === category);
    if (!items.length) continue;
    const section = document.createElement("section");
    section.className = "ticker-cards-section";
    const divider = document.createElement("button");
    divider.type = "button";
    divider.className = "ticker-card-divider";
    divider.innerHTML = `<span>${collapsedCategories.has(category) ? "▶" : "▼"}</span>${categoryLabels[category] || category}`;
    divider.addEventListener("click", () => toggleCategory(category));
    section.append(divider);
    if (!collapsedCategories.has(category)) {
      const grid = document.createElement("div");
      grid.className = "ticker-cards-grid";
      grid.append(...items.map(tickerCard));
      section.append(grid);
    }
    shell.append(section);
  }
  root.append(shell);
}

function renderMarketDetail() {
  const root = $("#detail-groups");
  root.replaceChildren();
  $("#view-table").setAttribute("aria-pressed", String(detailView === "table"));
  $("#view-cards").setAttribute("aria-pressed", String(detailView === "cards"));
  if (!detailTickers.length) {
    const empty = document.createElement("p");
    empty.className = "detail-empty";
    empty.textContent = "暂无数据。";
    root.append(empty);
    return;
  }
  if (detailView === "cards") renderCardView(root);
  else renderTableView(root);
}

$("#view-table").addEventListener("click", () => {
  detailView = "table";
  renderMarketDetail();
});

$("#view-cards").addEventListener("click", () => {
  detailView = "cards";
  renderMarketDetail();
});

function compactNumber(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "—";
  return new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 2 }).format(parsed);
}

function modalFallback(ticker, reason) {
  const values = ticker.trend_30d ?? [];
  return {
    ticker: ticker.ticker,
    name: ticker.name,
    name_cn: ticker.name_cn,
    category: ticker.category,
    updated_at: null,
    chart: { "30D": values.map((close, index) => ({ ts: String(index + 1), close })) },
    metrics: {
      current_price: ticker.price,
      drawdown_52w_pct: ticker.pct_from_52w_high,
    },
    profile: null,
    holdings_top10: [],
    holdings_status: "unavailable",
    fallback_reason: reason,
  };
}

function chartPath(points, width = 960, height = 310) {
  const plot = { left: 36, right: width - 18, top: 22, bottom: height - 32 };
  const closes = points.map((point) => Number(point.close)).filter(Number.isFinite);
  if (closes.length < 2) return null;
  let min = Math.min(...closes);
  let max = Math.max(...closes);
  const padding = (max - min || Math.max(1, max * .02)) * .12;
  min -= padding;
  max += padding;
  const coords = closes.map((close, index) => {
    const x = plot.left + (index / (closes.length - 1)) * (plot.right - plot.left);
    const y = plot.top + ((max - close) / (max - min || 1)) * (plot.bottom - plot.top);
    return [x, y];
  });
  const line = coords.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return {
    line,
    area: `${line} L${coords.at(-1)[0].toFixed(1)},${plot.bottom} L${coords[0][0].toFixed(1)},${plot.bottom} Z`,
    min,
    max,
    plot,
    rising: closes.at(-1) >= closes[0],
    change: ((closes.at(-1) / closes[0]) - 1) * 100,
  };
}

function renderLargeChart(data, period) {
  const points = data.chart?.[period] ?? [];
  const shape = chartPath(points);
  const wrap = document.createElement("div");
  if (!shape) {
    wrap.className = "ticker-modal-error";
    wrap.textContent = "当前周期没有足够的价格数据。";
    return { node: wrap, change: null };
  }

  const width = 960;
  const height = 310;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "detail-main-chart");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${data.ticker} ${period} 价格走势`);

  for (let index = 0; index < 4; index += 1) {
    const ratio = index / 3;
    const y = shape.plot.top + ratio * (shape.plot.bottom - shape.plot.top);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("class", "detail-chart-grid");
    line.setAttribute("x1", String(shape.plot.left));
    line.setAttribute("x2", String(shape.plot.right));
    line.setAttribute("y1", String(y));
    line.setAttribute("y2", String(y));
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("class", "detail-chart-axis");
    label.setAttribute("x", "2");
    label.setAttribute("y", String(y + 3));
    label.textContent = number(shape.max - ratio * (shape.max - shape.min), 2);
    svg.append(line, label);
  }

  const area = document.createElementNS("http://www.w3.org/2000/svg", "path");
  area.setAttribute("d", shape.area);
  area.setAttribute("class", shape.rising ? "detail-chart-area-up" : "detail-chart-area-down");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", shape.line);
  line.setAttribute("class", shape.rising ? "detail-chart-line-up" : "detail-chart-line-down");
  svg.append(area, line);

  const dateIndexes = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  dateIndexes.forEach((pointIndex, labelIndex) => {
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("class", "detail-chart-axis");
    label.setAttribute("x", String(shape.plot.left + (labelIndex / 2) * (shape.plot.right - shape.plot.left)));
    label.setAttribute("y", String(height - 7));
    label.setAttribute("text-anchor", labelIndex === 0 ? "start" : labelIndex === 2 ? "end" : "middle");
    label.textContent = points[pointIndex]?.ts ?? "";
    svg.append(label);
  });
  wrap.append(svg);
  return { node: wrap, change: shape.change };
}

function renderChartShell(data) {
  const shell = document.createElement("section");
  shell.className = "detail-chart-shell";
  const periods = ["1W", "30D", "MTD", "YTD", "1Y", "5Y"].filter((period) => data.chart?.[period]?.length > 1);
  if (!periods.includes(modalPeriod)) modalPeriod = periods.includes("30D") ? "30D" : periods[0];
  const chart = renderLargeChart(data, modalPeriod);

  const row = document.createElement("div");
  row.className = "detail-period-row";
  const label = document.createElement("span");
  label.className = "detail-period-label";
  label.textContent = "价格走势";
  const right = document.createElement("div");
  right.className = "detail-period-right";
  const change = document.createElement("strong");
  change.className = `detail-period-change ${trendClass(chart.change)}`;
  change.textContent = chart.change == null ? "—" : signed(chart.change);
  const tabs = document.createElement("div");
  tabs.className = "detail-period-tabs";
  for (const period of periods) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = period;
    button.setAttribute("aria-pressed", String(period === modalPeriod));
    button.addEventListener("click", () => {
      modalPeriod = period;
      renderTickerDetail(data, activeDetailTicker);
    });
    tabs.append(button);
  }
  right.append(change, tabs);
  row.append(label, right);
  shell.append(row, chart.node);
  return shell;
}

function metric(label, value) {
  const item = document.createElement("div");
  item.className = "detail-metric";
  const name = document.createElement("span");
  name.textContent = label;
  const content = document.createElement("strong");
  content.textContent = value;
  item.append(name, content);
  return item;
}

function renderSnapshotPanel(data, ticker) {
  const metrics = data.metrics ?? {};
  const panel = document.createElement("section");
  panel.className = "detail-panel";
  panel.innerHTML = '<h3 class="detail-panel-title">行情快照</h3>';
  const grid = document.createElement("div");
  grid.className = "detail-metric-grid";
  const dayRange = Number.isFinite(Number(metrics.day_low)) && Number.isFinite(Number(metrics.day_high))
    ? `${number(metrics.day_low)} – ${number(metrics.day_high)}` : "—";
  const highRange = Number.isFinite(Number(metrics.low_52w)) && Number.isFinite(Number(metrics.high_52w))
    ? `${number(metrics.low_52w)} – ${number(metrics.high_52w)}` : "—";
  grid.append(
    metric("现价", number(metrics.current_price ?? ticker.price)),
    metric("前收", number(metrics.previous_close)),
    metric("开盘", number(metrics.open_price)),
    metric("日内区间", dayRange),
    metric("52周区间", highRange),
    metric("平均成交量", compactNumber(metrics.avg_volume)),
    metric("市盈率", number(metrics.trailing_pe)),
    metric("年初至今", signed(metrics.ytd_daily_total_return_pct ?? ticker.change_ytd)),
    metric("距52周高点", signed(metrics.drawdown_52w_pct ?? ticker.pct_from_52w_high)),
  );
  panel.append(grid);
  return panel;
}

function renderTrendPanel(ticker, profile) {
  const panel = document.createElement("section");
  panel.className = "detail-panel";
  panel.innerHTML = '<h3 class="detail-panel-title">趋势与简介</h3>';
  const grid = document.createElement("div");
  grid.className = "detail-metric-grid";
  grid.append(
    metric("1日", signed(ticker.change_1d)),
    metric("1周", signed(ticker.change_1w)),
    metric("1月", signed(ticker.change_1m)),
    metric("季度", signed(ticker.change_qtd)),
    metric("今年", signed(ticker.change_ytd)),
    metric("1年", signed(ticker.change_1y)),
  );
  panel.append(grid);
  if (profile?.description) {
    const description = document.createElement("p");
    description.className = "detail-profile";
    description.style.marginTop = "14px";
    description.textContent = profile.description;
    panel.append(description);
  }
  return panel;
}

function renderHoldings(data) {
  if (!Array.isArray(data.holdings_top10) || !data.holdings_top10.length) return null;
  const section = document.createElement("section");
  section.className = "detail-holdings";
  section.innerHTML = '<h3 class="detail-panel-title">前十大持仓</h3>';
  const wrap = document.createElement("div");
  wrap.className = "detail-holdings-table-wrap";
  const table = document.createElement("table");
  table.className = "detail-holdings-table";
  table.innerHTML = "<thead><tr><th>代码</th><th>名称</th><th>英文名称</th><th>权重</th></tr></thead>";
  const body = document.createElement("tbody");
  for (const holding of data.holdings_top10) {
    const row = document.createElement("tr");
    [holding.symbol, holding.name_cn || holding.name, holding.name, `${number(holding.weight_pct)}%`].forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value ?? "—";
      row.append(cell);
    });
    body.append(row);
  }
  table.append(body);
  wrap.append(table);
  section.append(wrap);
  return section;
}

function renderTickerDetail(data, ticker) {
  if (!ticker || activeDetailTicker?.ticker !== ticker.ticker) return;
  $("#ticker-modal-symbol").textContent = data.ticker || ticker.ticker;
  $("#ticker-modal-category").textContent = categoryLabels[data.category || ticker.category] || data.category || ticker.category;
  $("#ticker-modal-title").textContent = data.name_cn || ticker.name_cn || data.name || ticker.name || ticker.ticker;
  $("#ticker-modal-subtitle").textContent = `${data.name || ticker.name || ""}${data.updated_at ? ` · 更新 ${dateTime(data.updated_at)}` : " · 本地收盘快照"}`;

  const body = $("#ticker-modal-body");
  body.replaceChildren();
  if (data.fallback_reason) {
    const notice = document.createElement("p");
    notice.className = "ticker-modal-error";
    notice.textContent = data.is_stale
      ? `数据时效提示：${data.fallback_reason}`
      : "实时详情暂不可用，以下显示本地收盘快照。";
    body.append(notice);
  }
  body.append(renderChartShell(data));
  const panels = document.createElement("div");
  panels.className = "detail-panels";
  panels.append(renderSnapshotPanel(data, ticker), renderTrendPanel(ticker, data.profile));
  body.append(panels);
  const holdings = renderHoldings(data);
  if (holdings) body.append(holdings);
  const source = document.createElement("div");
  source.className = "detail-source-line";
  const sourceUrl = ticker.ticker === "US2Y"
    ? "https://fred.stlouisfed.org/series/DGS2"
    : `${YAHOO_QUOTE_BASE}/${encodeURIComponent(ticker.source_symbol || ticker.ticker)}`;
  const sourceName = ticker.ticker === "US2Y" ? "FRED DGS2" : "Yahoo Finance";
  source.innerHTML = `<span>数据可能延迟，仅描述市场环境，不构成投资建议。</span><a href="${sourceUrl}" target="_blank" rel="noreferrer">${sourceName} ↗</a>`;
  body.append(source);
}

async function openTickerDetail(ticker) {
  activeDetailTicker = ticker;
  modalPeriod = "30D";
  const modal = $("#ticker-modal");
  modal.hidden = false;
  document.body.classList.add("modal-open");
  $("#ticker-modal-symbol").textContent = ticker.ticker;
  $("#ticker-modal-category").textContent = categoryLabels[ticker.category] || ticker.category;
  $("#ticker-modal-title").textContent = ticker.name_cn || ticker.name || ticker.ticker;
  $("#ticker-modal-subtitle").textContent = ticker.name || "正在读取详情…";
  $("#ticker-modal-body").innerHTML = '<div class="ticker-modal-loading"><div><span></span>正在读取多周期行情与指标…</div></div>';
  $("#ticker-modal-close").focus();

  if (tickerDetailCache.has(ticker.ticker)) {
    renderTickerDetail(tickerDetailCache.get(ticker.ticker), ticker);
    return;
  }

  detailController?.abort();
  detailController = new AbortController();
  try {
    const detailFile = encodeURIComponent(ticker.ticker).replaceAll("%", "_");
    const response = await fetch(`${DETAIL_DATA_BASE}/${detailFile}.json`, {
      signal: detailController.signal,
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    tickerDetailCache.set(ticker.ticker, data);
    renderTickerDetail(data, ticker);
  } catch (error) {
    if (error.name === "AbortError") return;
    renderTickerDetail(modalFallback(ticker, error.message), ticker);
  }
}

function closeTickerDetail() {
  detailController?.abort();
  $("#ticker-modal").hidden = true;
  document.body.classList.remove("modal-open");
  activeDetailTicker = null;
}

$("#ticker-modal-close").addEventListener("click", closeTickerDetail);
$("#ticker-modal").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeTickerDetail();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#ticker-modal").hidden) closeTickerDetail();
});

function render(data) {
  const score = Math.max(0, Math.min(100, Number(data.exposure_score) || 0));
  const level = zhLevel[data.exposure_level] || data.exposure_level || "未知";
  const regime = data.insight?.regime || "neutral";
  const quality = data.data_quality?.source_status || "unknown";

  $("#market-state").textContent = data.market_state === "open" ? "市场交易中" : "最近收盘快照";
  $("#updated-at").textContent = dateTime(data.prices_refreshed_at || data.updated_at);
  $("#fetched-at").textContent = `SNAPSHOT ${dateTime(data.fetched_at)}`;
  const qualityBadge = $("#quality-badge");
  qualityBadge.textContent = quality.toUpperCase();
  const staleSeries = data.data_quality?.stale_series || [];
  qualityBadge.title = staleSeries.length ? `上游数据滞后：${staleSeries.join("、")}` : "所有主要序列均为最新可用值";
  $("#temperature-score").textContent = number(score, 1);
  $("#temperature-level").textContent = level;
  $("#temperature-word").textContent = level;
  $("#market-summary").textContent = zhHeadline[regime] || data.insight?.headline || zhHeadline.neutral;
  $("#gauge-value").style.strokeDashoffset = String(377 * (1 - score / 100));

  const drivers = [
    `1周平均 ${signed(data.performance_avg?.avg_1w)}`,
    `1月平均 ${signed(data.performance_avg?.avg_1m)}`,
    `距52周高点 ${signed(data.pct_from_52w_high_spy)}`,
  ];
  const driverRoot = $("#driver-list");
  driverRoot.replaceChildren(...drivers.map((text) => {
    const chip = document.createElement("span");
    chip.className = "driver-chip";
    chip.textContent = text;
    return chip;
  }));

  const [vixRegime, vixDescription] = vixReading(Number(data.vix));
  $("#vix-value").textContent = number(data.vix, 2);
  $("#vix-regime").textContent = vixRegime;
  $("#vix-description").textContent = vixDescription;
  $("#long-breadth").textContent = number(data.broad_market?.long_term, 1);

  renderBreadth(data.broad_market);
  renderStockFlow(data.stock_flow);
  detailTickers = data.tickers ?? [];
  renderMarketDetail();
  if (!initialDetailHandled) {
    initialDetailHandled = true;
    const requestedTicker = new URLSearchParams(window.location.search).get("ticker")?.toUpperCase();
    const requested = detailTickers.find((item) => item.ticker.toUpperCase() === requestedTicker);
    if (requested) openTickerDetail(requested);
  }
}

async function load() {
  try {
    const response = await fetch(`${DATA_URL}?v=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    render(await response.json());
  } catch (error) {
    console.error(error);
    $("#market-state").textContent = "数据暂不可用";
    $("#market-summary").textContent = "未能读取每日快照，请稍后刷新。页面不会用旧数据伪装成实时行情。";
    $("#quality-badge").textContent = "OFFLINE";
  }
}

load();
