const DATA_URL = "./data/market.json";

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

function sparkPaths(values) {
  if (!Array.isArray(values) || values.length < 2) return { line: "", area: "" };
  const width = 320;
  const height = 86;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = 7 + ((max - value) / spread) * (height - 14);
    return [x, y];
  });
  const line = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return { line, area: `${line} L${width},94 L0,94 Z` };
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

function renderIndices(tickers) {
  const root = $("#index-grid");
  const template = $("#index-card-template");
  root.replaceChildren();

  for (const ticker of tickers ?? []) {
    const fragment = template.content.cloneNode(true);
    const card = $(".index-card", fragment);
    $(".ticker", card).textContent = ticker.ticker;
    $("h3", card).textContent = ticker.name_cn || ticker.name;
    $(".index-price", card).textContent = number(ticker.price);

    const day = $(".day-change", card);
    day.textContent = signed(ticker.change_1d);
    day.classList.add(trendClass(ticker.change_1d));

    const paths = sparkPaths(ticker.trend_30d);
    $(".sparkline-line", card).setAttribute("d", paths.line);
    $(".sparkline-area", card).setAttribute("d", paths.area);

    const stats = [
      ["week", ticker.change_1w],
      ["month", ticker.change_1m],
      ["ytd", ticker.change_ytd],
    ];
    for (const [period, value] of stats) {
      const target = $(`[data-period="${period}"]`, card);
      target.textContent = signed(value);
      target.classList.add(trendClass(value));
    }
    root.append(fragment);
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

function render(data) {
  const score = Math.max(0, Math.min(100, Number(data.exposure_score) || 0));
  const level = zhLevel[data.exposure_level] || data.exposure_level || "未知";
  const regime = data.insight?.regime || "neutral";
  const quality = data.data_quality?.source_status || "unknown";

  $("#market-state").textContent = data.market_state === "open" ? "市场交易中" : "最近收盘快照";
  $("#updated-at").textContent = dateTime(data.prices_refreshed_at || data.updated_at);
  $("#fetched-at").textContent = `SNAPSHOT ${dateTime(data.fetched_at)}`;
  $("#quality-badge").textContent = quality.toUpperCase();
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
  renderIndices(data.tickers?.filter((item) => ["SPY", "QQQ", "DIA", "IWM"].includes(item.ticker)));
  detailTickers = data.tickers ?? [];
  renderMarketDetail();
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
