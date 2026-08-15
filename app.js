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
  renderIndices(data.tickers);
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
