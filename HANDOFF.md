# 美甲预约 Bot — Cursor 接手说明

更新时间：2026-12-09

## 1. 当前业务状态

这是一个个人美甲师网站，包含首页 / AI 对话、款式库、报价器、档期管理。

**当前预约链路（以此为准）：**

- 客人只能查看档期，不在网站上提交预约。
- 客人看好时间后，通过微信把时间、款式、参考图发给店主。
- 店主在档期页登录店主模式，手动记单、改时间、取消预约。
- 店主记单后，Server酱向店主个人微信推送「预约成功」。
- 每个预约前一天 20:00（中国时间），GitHub Actions 调用提醒接口，Server酱再提醒店主第二天的客人、时间、款式、地点。
- AI 只查档期，不替客人下单、改约或取消。
- 客人侧曾经的「预约申请 / 我的预约」实验入口已隐藏，不要再开放，除非店主明确改变流程。

## 2. 线上地址

- 国内主站（腾讯云 CloudBase 静态托管）：
  https://nails-d8gwb3c4fc9154678-1551602965.tcloudbaseapp.com
- 云函数 API：
  https://nails-d8gwb3c4fc9154678.service.tcloudbase.com
- Vercel 备用站：
  https://nails-bot-nine.vercel.app

主要页面：

- `/web/chat.html` 首页 + AI 对话
- `/web/styles.html` 款式库
- `/web/` 报价器
- `/web/schedule.html` 档期管理
- `/web/booking.html` 已做过客人预约状态页，但当前没有入口，可忽略

## 3. 技术结构

零 npm 依赖，Node.js 原生 HTTP + ES Modules，页面是原生 HTML/CSS/JS。

- `src/app.mjs`：HTTP 路由、权限、限流、聊天入口
- `src/llm.mjs`：模型工具循环、报价/推荐/档期工具
- `src/prompts.mjs`：AI 接待规则
- `src/vision.mjs`：美甲图片识别
- `src/pricing-core.mjs`：报价计算
- `src/recommend-core.mjs`：款式推荐与款式报价
- `src/schedule-admin.mjs`：订单和档期读写
- `src/store.mjs`：Upstash Redis / 本地文件存储
- `src/auth.mjs`：店主密码校验
- `src/notify.mjs`：Server酱微信通知
- `src/reminders.mjs`：前一天提醒，幂等
- `web/ui.css`：全站公共视觉系统和动画
- `knowledge/03_styles.jsonl`：款式库，目前 41 款
- `knowledge/pricing.json`：价格表
- `knowledge/schedule.json`：本地默认档期；云端以 KV 覆盖为准

## 4. 权限与限流

- 店主密码从环境变量 `ADMIN_PASSWORD` 读取，不写仓库。
- 档期页登录后，密码存当前浏览器 `localStorage.nailAdminKey`。
- 所有预约/规则写入接口都必须校验 `adminKey`，不能只隐藏按钮。
- 店主登录后 AI 对话不限次数；客人每天 6 轮。
- 客人身份用 `visitorId`（localStorage.nailVisitorId），避免共享 IP 共用额度。
- `max_per_day = 0` 表示不限单数；是否约满只看时间段空档。
- `request` 状态目前在 ACTIVE 里，会占档；但客人申请入口已关闭，`/api/requests/create` 也需要店主密码。

## 5. 微信通知与前一天提醒

- Server酱 SendKey 从环境变量 `SERVER_CHAN_KEY` 读取，不写仓库。
- `notifyNewOrder()` 用于店主记单后的「预约成功」通知。
- `notifyReminder()` 用于前一天提醒。
- 云上的 Web 函数不支持定时触发器，所以实际定时任务使用：
  `.github/workflows/appointment-reminder.yml`
- GitHub Actions 每天 UTC 12:00（中国 20:00）POST：
  `/api/reminders/run`
- 该接口幂等：同一预约同一时间只提醒一次，不返回订单详情。
- `reminderFor` 字段用于防重复提醒。
- Vercel 的 ADMIN_PASSWORD 已同步过；若要在 Vercel 上使用 Server酱通知，还需单独配置 SERVER_CHAN_KEY。

## 6. 首页交互与动画

- 视觉方向：轻奢工作室雾紫（深葡萄紫主色、Noto Serif SC 品牌字、无阴影细线面板）。样式优先改 `web/ui.css`。
- 首屏：标题 +「发图估价 · 按价目表计价 · 查空档约时间」+ 链路提示（发图识别 → 价目表算价 → 确认档期）+「上滑查看服务」。
- 四张服务入口（发图估价 / 看看图库 / 哪天能约 / 自己看价格），初始 `opacity:0 / translateY(30px) / pointer-events:none`，保留占位。
- 点击引导或滚动后展开，永久保持，不收回；展开后平滑滚到卡片，输入框随后显示。
- 「看看图库」「自己看价格」「哪天能约」直接跳页，不耗 AI 次数。
- 使用 View Transitions + 轻量淡出降级；动画只用 transform/opacity，支持 prefers-reduced-motion。

## 7. 款式与图片识别

- Word 源文档：
  `C:\Users\17910\Desktop\AI产品实习\美甲款式分析.docx`
- 导入命令：
  `python scripts/import-from-docx.py "<docx路径>"`
- 导入会重建款式 JSONL 和图片，所以先备份并对比旧款是否被改动。
- 新款目前到 ST041：磨砂猫眼、深蓝猫眼蕾丝、蓝白手绘花。
- 识图参考样本在 `data/reference/`，必须打包进云函数。
- **感知与计价分离**：VL 只输出属性/置信度，金额由 `pricing-core` + `pricing.json` 计算；前端「识图估价卡」展示标签、置信度、明细、合计；无推荐卡时补相近款。
- 法式识别已收紧：自然白边、透明甲缘、猫眼反光、亮片高光不算法式；猫眼+渐变同时出现时按猫眼计价。
- 客人补充做法后用 `quote_custom` 重算；按指收的做法优先按实际手指数，不默认整手。
- 当前识图/对话都可能需要十几秒，页面已有提示。

## 8. 部署命令

在项目根目录：

```bash
node scripts/build-public.mjs
tcb hosting deploy public
node scripts/deploy-tcb-function.mjs
```

说明：

- `scripts/deploy-tcb-function.mjs` 会把 `cloudbaserc.secrets.json` 注入云函数配置，部署后自动清空 `cloudbaserc.json` 里的密钥。
- 不要直接用空环境变量部署，否则线上会丢失模型/KV配置。
- `scripts/deploy-tcb-reminder.mjs` 是独立事件函数 reminder 的部署脚本；实际定时调度已经走 GitHub Actions。
- 公共 CSS 有版本号参数，改样式后记得递增，避免手机缓存。
- 云函数超时：`api` 90 秒、`reminder` 60 秒（发图估价 + 冷启动需要更宽窗口，避免早上「没接上」）。

## 9. 测试与注意事项

- 本地：`node src/server.mjs`，默认 `8787`。
- 可用 ego-browser 做真实浏览器测试；也可用 headless Chrome CDP。
- 当前模型不能直接 `read_image`；需要读截图时，可通过项目的百炼视觉模型识别截图。
- 测试预约必须用明显测试名，结束后取消并 purge；绝不能删真实预约。
- 真机微信/Safari 的滚动、键盘、安全区仍建议人工复核。
- 不要擅自改变价格、预约权限、每日聊天轮次或部署路径。

## 10. 与 Cursor 协作原则

- 先读相关文件再改，不要大面积重写。
- 保留现有路由、接口字段、报价公式和 KV 数据结构。
- 视觉修改优先集中到 `web/ui.css`，不要每个页面重复写死颜色。
- 每次改动后做移动端 375/390/414 检查，再部署和提交。
- 任何密钥只能放 `.env`、云函数环境变量或对应的 secrets 文件，不进 Git。
