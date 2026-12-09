# 美甲预约 Bot

个人美甲师的 AI 接待助手：客人发图问价、说需求推荐、查档期；店主用同一套规则报价和记单。

**线上 Demo**：[CloudBase 站点](https://nails-d8gwb3c4fc9154678-1551602965.tcloudbaseapp.com) · **演示脚本**：[DEMO.md](./DEMO.md)

纯 Node.js 原生实现，**零第三方 npm 依赖**（运行时不需要 `npm install`）。

---

## 为什么做（产品一句话）

把「刷到款式 → 私信问价 → 对档期」这条链路里最耗人力的三步，交给 24 小时在线的 AI 前台；**价格不编、款式不编、预约权限分清**。

| 用户 | 痛点 | Bot 怎么接 |
| --- | --- | --- |
| 客人 | 不敢问价 / 选不出款 / 约时间来回扯 | 发图出明细价、图库推 3 款、看空档后微信找店主 |
| 店主（我） | 重复答价、漏单、改价要改话术 | 价目表配置驱动；记单与通知；自己也用报价器 |

---

## 核心设计：感知与计价分离

这是投 AI 产品实习时最重要的技术决策：

```
客人发图
   ↓
视觉模型（VL）→ 结构化属性（颜色 / 做法 / 指次 / 置信度）
   ↓
价目表引擎（pricing.json + pricing-core）→ 明细 + 合计
   ↓
对话模型 → 口语确认 + 纠错 + 往「看档期」收口
   ↓
前端「识图估价卡」→ 标签 / 置信度 / 明细可解释展示
```

- **模型不许直接报金额**：金额只来自引擎。
- **宁可少算**：例如猫眼+渐变同时出现时降级为猫眼，避免客人拿截图对多算。
- **可纠正**：客人说「还有雕花」→ `quote_custom` 把识别结果与补充合并重算。

---

## 快速开始

```bash
cd nails-bot
node src/server.mjs
```

打开 <http://127.0.0.1:8787/web/chat.html>

复制 `.env.example` 为 `.env`，填入阿里云百炼 OpenAI 兼容接口：

```ini
DASHSCOPE_BASE_URL=https://你的端点/compatible-mode/v1
DASHSCOPE_API_KEY=sk-xxx
```

| 用途 | 模型（在 `src/env.mjs` / `imagegen.mjs` 改） |
| --- | --- |
| 对话 | `qwen3.8-max` |
| 识图 | `qwen3-vl-plus` |
| 生图 | `qwen-image-3.0`（可关） |

---

## 页面

| 页面 | 地址 | 给谁 |
| --- | --- | --- |
| AI 对话 | `/web/chat.html`（站点根路径同此） | 客人 |
| 款式图库 | `/web/styles.html` | 客人 / 店主核对 |
| 报价器 | `/web/` | 店主自助算价（与 Bot 同引擎） |
| 档期管理 | `/web/schedule.html` | 店主记单；客人只读空档 |

---

## 改价格 / 加款式 / 改档期

- **价格**：只改 `knowledge/pricing.json`，重启服务。
- **款式**：图放 `data/styles/` → `python scripts/make-sheet-docx.py` 标注 → `import-from-docx.py` 导入生成 `03_styles.jsonl`。
- **档期**：营业规则在 `knowledge/schedule.json`；订单在 `data/orders.json`（不进 git）。

加价写法、词表、备份订单等细节见下方「运维细节」。

---

## 架构速览

```
nails-bot/
├── src/
│   ├── server.mjs / app.mjs   HTTP 路由
│   ├── llm.mjs                工具循环（报价 / 搜款 / 查档）
│   ├── vision.mjs             识图 → 属性（含 few-shot）
│   ├── pricing-core.mjs       报价引擎（前后端共用）
│   ├── recommend-core.mjs     推荐打分
│   ├── prompts.mjs            人设 + 价目注入
│   └── schedule*.mjs          档期与订单状态机
├── knowledge/                 价目、图库、FAQ、营业规则
├── web/                       静态页（改完跑 build-public）
├── public/                    构建产物（CDN / 静态托管）
└── tcb/functions/             腾讯云函数部署包
```

本地无 KV 时写文件；CloudBase / Vercel 可用 Redis/KV。详见 [DEPLOY.md](./DEPLOY.md)。

发布静态资源前：

```bash
node scripts/build-public.mjs
```

---

## 已知限制

| 限制 | 处理 |
| --- | --- |
| 甲型识别不准 | 不断言甲型，改问客人 |
| 醋酸可能过判 | few-shot + 「本人确认」兜底 |
| 手绘/雕花看不全 | 估价卡标注 + 纠正重算 |
| 客人不能自助占档 | 只看空档，店主确认后占档（减少空单） |

---

## 运维细节

### 加价项写法（`pricing.json`）

```json
{ "id": "S5", "per_finger_min": 5, "per_finger_max": 10 }
{ "id": "S7", "per_finger": 2, "full_hand": 10 }
{ "id": "S8", "per_finger": 10, "tiers": [{ "fingers": 4, "price": 36 }], "max_fingers": 4, "only_base": ["B1", "B4"] }
```

写死规则示例：法式猫眼按猫眼算（`vision.mjs`）；醋酸最多 4 指且只能配本甲/浅贴；迟到规则在 `rules.late`。

### 词表

`scripts/style_map.py` 的 `TAXONOMY` 与 `STYLE_TO_SKU`；新增做法两处都要加。

### 订单备份

```bash
node scripts/backup-orders.mjs
```

快照含客人信息，仓库需 Private。

---

## 仓库

https://github.com/wsq1791035423-creator/nails-bot

`.env` 已 gitignore。面试演示步骤见 [DEMO.md](./DEMO.md)。
