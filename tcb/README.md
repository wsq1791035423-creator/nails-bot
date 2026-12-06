# 国内版部署（腾讯云开发 CloudBase）

> **国内地址：https://nails-d8gwb3c4fc9154678-1551602965.tcloudbaseapp.com**
> 接口走函数域名 `https://nails-d8gwb3c4fc9154678.service.tcloudbase.com`，数据存 Upstash（和 Vercel 版共用，订单互通）。

## 环境

- 环境 ID：`nails-d8gwb3c4fc9154678`（上海，体验版免费，2027-06-06 到期）

## 部署（代码改动后）

```bash
node scripts/build-public.mjs                          # 静态页
tcb hosting deploy public                              # 发托管
node scripts/build-tcb-function.mjs                    # 组装函数包
tcb fn deploy api --dir tcb/functions/api/dist --force # 发函数
```

## 踩过的坑（别再踩）

- 函数只能用 **Nodejs24.11**，内存只能 1024/2048/3072/4096
- Web 函数的 `scf_bootstrap` 里 node 直接写 `node`，**别写 `/var/lang/node24/bin/node`**（不存在）
- `--httpFn --path /` 触发器挂根路径，路径不剥
- **跨域别自己设 CORS 头**——网关会回显 Origin，你设 `*` 会被拼成非法的 `origin,*`
- 环境变量（DASHSCOPE、KV 四个）写在云函数配置里，不入库

## 两边域名

- 国内（发给客人）：https://nails-d8gwb3c4fc9154678-1551602965.tcloudbaseapp.com
- 备用（需代理）：https://nails-bot-nine.vercel.app
