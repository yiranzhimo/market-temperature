# Market Weather · 美股市场温度

一个可直接部署到 GitHub Pages 的美股市场环境仪表盘。它把公开市场数据压缩成一页：市场敞口、标普 500 广度、VIX、基于标普 500 成分股的 GICS 板块成交资金压力，以及 66 项指数、板块、行业、主题 ETF、宏观和商品明细。点击任一明细可查看多周期图表、行情指标、简介与 ETF 前十大持仓。

## 为什么这样做

MarketGrep 的启发不只是一个“温度数字”，而是把复杂市场拆成可以逐层核对的信号：广度、动量、波动率和趋势。这个版本采用原创界面、Yahoo Finance 优先的数据管线，并直接标明每个读数的含义、公式和数据出处。

## 架构

```text
Yahoo Finance ──────────────┐
FRED DGS2（2年美债）────────┼─► scripts/update_yahoo.py
Wikipedia（标普成分名单）───┘              │
                                          ├─► data/market.json
                                          └─► data/details/*.json
                                                       │
                                                       ▼
                                             GitHub Pages 静态前端
```

- 前端：零依赖的 HTML / CSS / JavaScript，无需打包。
- 行情：[Yahoo Finance](https://finance.yahoo.com/)，通过 [`yfinance`](https://ericpien.github.io/yfinance/) 下载价格、波动率指数、估值、简介和 ETF 持仓。
- 广度与板块压力：从 [Wikipedia 的标普 500 成分表](https://en.wikipedia.org/wiki/List_of_S%26P_500_companies)获取当前成分名单和 GICS 分类，但计算所用价格与成交量全部来自 Yahoo Finance。标普 500 作为主样本，覆盖美国可投资市值约 80%；它适合观察大盘板块，不代表全市场小盘股。
- 例外：Yahoo 没有可靠的 2 年期美债收益率序列，因此使用美联储 FRED [`DGS2`](https://fred.stlouisfed.org/series/DGS2)。
- 自动化：GitHub Actions 每周二至周六 02:15 UTC（美股前一交易日收盘后）重新计算并发布。
- 部署：定时任务直接把新快照放入 Pages artifact，不进行每日 3 MB 的详情文件提交，避免 Git 历史膨胀。

## 市场温度公式

温度分数完全由本站计算，不再使用第三方黑箱分数：

```text
温度 = 50% × 广度 + 30% × 动量 + 20% × 逆向 VIX
```

- 广度：标普 500 成分股高于 20、50、200 日均线的比例，分别按 25%、35%、40% 汇总。
- 动量：SPY、QQQ、DIA、IWM 的 20/50/200 日趋势状态与一个月平均收益。
- 逆向 VIX：VIX ≤ 12 计为 100 分，VIX ≥ 35 计为 0 分，中间线性插值。

## 股票成交资金压力

```text
个股收盘位置 = (2 × 收盘价 − 最高价 − 最低价) ÷ (最高价 − 最低价)
个股压力额   = 个股收盘位置 × 收盘价 × 成交量
板块压力比   = 板块内压力额之和 ÷ 板块内成交额之和
```

页面按 1 日压力排序，并同时展示 5/20 日压力、当日成交活跃度、成分股中位涨跌、涨跌家数和主要贡献个股。邮件列出压力最靠前与最靠后的板块。这是由日线 OHLCV 推导的透明估算，不是交易所披露的逐笔主动买卖或真实机构资金净流入。

## 本地预览

浏览器的 `fetch` 通常不能从 `file://` 读取 JSON，因此请启动一个静态服务器：

```bash
python3 -m http.server 8080
```

打开 `http://localhost:8080`。

## 发布到 GitHub Pages

1. 新建 GitHub 仓库并把本目录推送到 `main`。
2. 打开仓库的 **Settings → Pages**。
3. 在 **Build and deployment** 中把 Source 设为 **GitHub Actions**。
4. 首次 `push` 会发布仓库内快照；手动运行一次工作流可立即抓取 Yahoo 最新数据。以后每个美股交易日自动更新。

## 每日邮件

定时任务和手动运行可在数据更新后发送一封收盘摘要。邮件包含市场广度、主要指数、股票成交资金压力、风格轮动、波动率、板块与行业领涨领跌，以及数据时效警告；普通 `push` 不发送邮件。

在仓库 **Settings → Secrets and variables → Actions** 中配置：

- Repository secrets：`SMTP_HOST`、`SMTP_PORT`、`SMTP_USERNAME`、`SMTP_PASSWORD`、`EMAIL_FROM`、`EMAIL_TO`
- Repository variables：`EMAIL_ENABLED=true`、`SITE_URL=https://yiranzhimo.github.io/market-temperature/`

端口 `465` 使用 SMTP over SSL；其他端口（通常为 `587`）使用 STARTTLS。可在本地运行 `python scripts/send_daily_email.py --preview` 预览正文，预览模式不需要邮箱密码，也不会发送邮件。

## 数据与方法边界

- **事实**：本站直接通过 `yfinance` 读取 Yahoo Finance；MarketGrep 不再参与每日数据生成。
- **事实**：2 年期美债使用美联储 H.15 经 FRED 发布的日频 `DGS2`，单位为百分比。
- **方法**：温度公式和各项权重已在上文公开，但这些阈值是本站的解释框架，不是经验证的预测模型。
- **方法**：成交资金压力由成分股 OHLCV 估算，用于横向比较板块，不等于真实资金净流向。
- **限制**：`yfinance` 是非官方 Yahoo 客户端，Yahoo 可能限流、修改接口或延迟数据；项目与 Yahoo 无隶属关系，使用时应遵守 Yahoo 条款。
- **风险提示**：本站是描述性信息面板，不构成投资建议；数据可能延迟、缺失或被上游修订。

## 下一步可演进

- 增加历史快照与“指数上涨但广度下降”的背离提示。
- 为 Yahoo 限流准备第二行情源，但只在 Yahoo 失败时启用并明确标记。
