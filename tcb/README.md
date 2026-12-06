# 国内版部署（腾讯云开发 CloudBase）

> 国内域名：`nails-d8gwb3c4fc9154678` 环境下的托管地址，国内直接打开。
> 数据照旧存 Upstash（和 Vercel 版共用同一份数据，两边订单互通）。

## 环境

- 环境 ID：`nails-d8gwb3c4fc9154678`
- 地域：上海
- 套餐：体验版（免费，2027-06-06 到期）

## 结构

```
cloudbaserc.json            部署配置（环境 ID、函数、托管）
tcb/functions/api/
  index.mjs                 云函数入口（event → app.mjs 的 req/res 适配）
  dist/                     构建产物（别改，build 生成）
scripts/build-tcb-function.mjs   组装函数包
```

## 部署

```bash
npm i -g @cloudbase/cli     # 一次
tcb login                   # 浏览器授权（微信扫码）

# 每次发版：
node scripts/build-public.mjs          # 先构建静态页
node scripts/build-tcb-function.mjs    # 再组装函数包
tcb fn deploy api --dir tcb/functions/api/dist   # 发函数
tcb hosting deploy public -e nails-d8gwb3c4fc9154678   # 发静态
```

## 函数环境变量

在云函数 `api` 的配置里设置（控制台 → 云函数 → api → 环境变量）：

| 变量 | 说明 |
| --- | --- |
| `DASHSCOPE_BASE_URL` / `DASHSCOPE_API_KEY` | 模型接口 |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | Upstash 存储 |

## 和 Vercel 版的关系

两边读同一个 Upstash，订单、定价、排班完全同步。页面内容一样，只是域名不同。

- 国外/备用：https://nails-bot-nine.vercel.app
- 国内：腾讯云托管域名（部署后把地址补在这里）
