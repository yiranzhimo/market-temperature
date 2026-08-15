# Market Weather · 美股市场温度

一个可直接部署到 GitHub Pages 的美股市场环境仪表盘。它把公开市场数据压缩成一页：市场敞口、标普 500 广度、VIX、四大指数趋势，以及 61 项指数、板块、行业、主题 ETF、宏观和商品明细。点击任一明细可查看多周期图表、行情指标、简介与 ETF 前十大持仓。

## 为什么这样做

MarketGrep 的启发不只是一个“温度数字”，而是把复杂市场拆成可以逐层核对的信号：广度、动量、波动率和趋势。这个版本采用原创界面，并直接标明每个读数的含义和数据出处。

## 架构

```text
MarketGrep 公开 API
        │
        ▼
scripts/update-data.mjs ──► data/market.json
                                  │
                                  ▼
                         HTML + CSS + JavaScript
                                  │
                                  ▼
                            GitHub Pages
```

- 前端：零依赖的 HTML / CSS / JavaScript，无需打包。
- 数据：`https://lite.marketgrep.com/api/market-overview`。
- 自动化：GitHub Actions 每周二至周六 02:15 UTC 拉取收盘数据与 61 个标的的压缩详情快照。
- 部署：同一工作流发布 GitHub Pages，并将每日快照提交回仓库。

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
4. 运行一次 **Refresh data and deploy Pages** 工作流，或等待首次 `push` 自动运行。

## 数据与方法边界

- **事实**：MarketGrep 页面公开说明其前端为客户端 JavaScript 应用、后端提供公开 JSON API；API 响应包含 `exposure_score`、市场广度、VIX 和指数趋势等字段。
- **来源报告**：其方法文档称市场脉动综合观察广度、动量、波动率体制与情绪，并强调不是可交易信号。
- **未知**：`exposure_score` 的精确权重和校准公式未公开。因此本站只展示该字段，不把它包装成自行验证过的预测模型。
- **许可**：页面的 Dataset JSON-LD 将公开数据集标为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。本站保留来源链接与署名。
- **风险提示**：本站是描述性信息面板，不构成投资建议；数据可能延迟、缺失或被上游修订。

## 下一步可演进

- 用自有行情源重算 20 / 50 / 200 日市场广度，去掉上游 API 依赖。
- 增加历史快照与“指数上涨但广度下降”的背离提示。
- 加入全球市场、MOVE 债券波动率及跨资产相关性，但应继续分开展示，避免黑箱总分。
