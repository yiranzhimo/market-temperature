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
  "Managed ETFs": "主题 ETF",
  Macro: "宏观",
  Others: "商品与加密",
};

const categoryOrder = ["Market", "Sectors", "Industries", "Managed ETFs", "Macro", "Others"];
const periodOptions = [
  ["change_1d", "1D"],
  ["change_1w", "1W"],
  ["change_1m", "1M"],
  ["change_qtd", "QTD"],
  ["change_ytd", "YTD"],
  ["change_1y", "1Y"],
];
let detailTickers = [];
let detailPeriod = "change_1m";
let detailCategory = "all";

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

function detailSpark(values) {
  if (!Array.isArray(values) || values.length < 2) return "";
  const width = 108;
  const height = 30;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  return values.map((value, index) => {
    const x = (index / (values.length - 1)) * width;
    const y = 2 + ((max - value) / spread) * (height - 4);
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

function heatStyle(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "";
  const alpha = Math.min(0.2, 0.055 + Math.abs(parsed) / 55);
  return `background-color: ${parsed >= 0 ? `rgba(31,106,77,${alpha})` : `rgba(182,70,52,${alpha})`}`;
}

function makeButton(label, pressed, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "control-button";
  button.textContent = label;
  button.setAttribute("aria-pressed", String(pressed));
  button.addEventListener("click", onClick);
  return button;
}

function renderDetailControls() {
  const categories = $("#category-controls");
  categories.replaceChildren(
    makeButton("全部", detailCategory === "all", () => { detailCategory = "all"; renderMarketDetail(); }),
    ...categoryOrder.map((key) => makeButton(categoryLabels[key], detailCategory === key, () => {
      detailCategory = key;
      renderMarketDetail();
    })),
  );

  const periods = $("#period-controls");
  periods.replaceChildren(...periodOptions.map(([key, label]) => makeButton(label, detailPeriod === key, () => {
    detailPeriod = key;
    renderMarketDetail();
  })));
}

function createDetailRow(ticker) {
  const row = document.createElement("tr");
  const values = [ticker.change_1d, ticker[detailPeriod], ticker.pct_from_52w_high];
  const cells = Array.from({ length: 7 }, () => document.createElement("td"));

  const asset = document.createElement("div");
  asset.className = "asset-cell";
  const symbol = document.createElement("span");
  symbol.className = "asset-ticker";
  symbol.textContent = ticker.ticker;
  const names = document.createElement("span");
  const cn = document.createElement("span");
  cn.className = "asset-name";
  cn.textContent = ticker.name_cn || ticker.name || ticker.ticker;
  const en = document.createElement("span");
  en.className = "asset-name-en";
  en.textContent = ticker.name || "";
  names.append(cn, en);
  asset.append(symbol, names);
  cells[0].append(asset);
  cells[1].textContent = number(ticker.price, 2);

  values.forEach((value, index) => {
    const badge = document.createElement("span");
    badge.className = `heat-value ${trendClass(value)}`;
    badge.textContent = signed(value);
    badge.style.cssText = heatStyle(value);
    cells[index + 2].append(badge);
  });

  const spark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  spark.setAttribute("class", "detail-spark");
  spark.setAttribute("viewBox", "0 0 108 30");
  spark.setAttribute("aria-label", `${ticker.ticker} 30日趋势`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", detailSpark(ticker.trend_30d));
  spark.append(path);
  cells[5].append(spark);

  const smaList = document.createElement("div");
  smaList.className = "sma-list";
  for (const days of [10, 20, 50, 200]) {
    const state = ticker.sma?.[`sma_${days}`];
    const item = document.createElement("span");
    item.className = `sma-dot ${state === "bullish" ? "is-bullish" : ""}`;
    item.textContent = days;
    item.title = `价格${state === "bullish" ? "高于" : "低于"}${days}日均线`;
    smaList.append(item);
  }
  cells[6].append(smaList);
  row.append(...cells);
  return row;
}

function renderMarketDetail() {
  renderDetailControls();
  const root = $("#detail-groups");
  root.replaceChildren();
  const periodLabel = periodOptions.find(([key]) => key === detailPeriod)?.[1] || "周期";
  const visibleCategories = detailCategory === "all" ? categoryOrder : [detailCategory];

  for (const category of visibleCategories) {
    const items = detailTickers.filter((item) => item.category === category);
    if (!items.length) continue;
    const section = document.createElement("section");
    section.className = "detail-group";
    const header = document.createElement("div");
    header.className = "detail-group-header";
    const title = document.createElement("h3");
    title.textContent = categoryLabels[category] || category;
    const count = document.createElement("span");
    count.textContent = `${items.length} ASSETS`;
    header.append(title, count);

    const wrap = document.createElement("div");
    wrap.className = "detail-table-wrap";
    const table = document.createElement("table");
    table.className = "detail-table";
    table.innerHTML = `<thead><tr><th>资产</th><th>收盘</th><th>1D</th><th>${periodLabel}</th><th>距52周高点</th><th>30日趋势</th><th>均线 10 / 20 / 50 / 200</th></tr></thead>`;
    const body = document.createElement("tbody");
    body.append(...items.map(createDetailRow));
    table.append(body);
    wrap.append(table);
    section.append(header, wrap);
    root.append(section);
  }

  if (!root.children.length) {
    const empty = document.createElement("p");
    empty.className = "detail-empty";
    empty.textContent = "当前分类暂无数据。";
    root.append(empty);
  }
}

function renderRiskStrip(data) {
  const readings = [
    ["VIX", data.vix, "指数隐含波动", "未来30天"],
    ["DSPX", data.dspx, "个股离散度", "未来30天"],
    ["COR1M", data.cor1m, "成分股同步性", "未来1个月"],
    ["MOVE", data.move, "债券波动率", "未来30天"],
  ];
  $("#risk-strip").replaceChildren(...readings.map(([label, value, description, horizon]) => {
    const cell = document.createElement("article");
    cell.className = "risk-cell";
    cell.innerHTML = `<div class="risk-cell-label"><span>${label}</span><span>${horizon}</span></div><strong>${number(value, 2)}</strong><p>${description}</p>`;
    return cell;
  }));
}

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
  $("#detail-count").textContent = detailTickers.length;
  renderRiskStrip(data);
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
