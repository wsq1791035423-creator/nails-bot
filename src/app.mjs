// HTTP 路由处理：本地由 src/server.mjs 调用，云端由 api/index.js 调用。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chat, setStylePrices } from "./llm.mjs";
import { parseQuickOrder } from "./quick-order.mjs";
import { hitChat, hitRequest } from "./ratelimit.mjs";
import { isAdminKey } from "./auth.mjs";
import { notifyNewOrder } from "./notify.mjs";
import { sendAppointmentReminders } from "./reminders.mjs";
import { readStylePrices, writeStylePrices, setStylePrice, loadAll } from "./store.mjs";
import { readSchedule, saveDay, saveWeekly, saveRules, cancelOrder, createOrder, requestOrder, approveRequest, rejectRequest, upcomingDays, purgeCancelled } from "./schedule-admin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || "{}");
}

function json(res, data, code = 200) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

// 写入接口统一校验；客人只能读，不能新建/取消/改时间
function adminDenied(res, body) {
  if (isAdminKey(body?.adminKey)) return false;
  json(res, { error: "只有店主可以修改预约" }, 401);
  return true;
}

// 客人查看用的订单：不暴露联系方式和备注
function publicOrder(o) {
  const { contact, note, publicKey, ...rest } = o;
  return rest;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

export async function handle(req, res) {
  const parsed = new URL(req.url ?? "/", "http://localhost");
  // Vercel 的 rewrite 会把 URL 换成目标路径，原路径我们放在 __path 里带过来
  const rewrote = parsed.searchParams.get("__path");
  const urlPath = rewrote
    ? "/api/" + rewrote
    : decodeURIComponent(parsed.pathname);

  // 腾讯云版：跨域由网关自己处理（预检它答、正常响应它回显 Origin），函数里不要设 CORS 头
  // 设了会被网关拼成 "origin,*" 这种非法值，浏览器直接拒绝

  // ---- 对话接口 ----
  if (req.method === "POST" && urlPath === "/api/chat") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      body = {};
    }

    // 店主快捷指令：「预约：名字，款式，时间，地点」直接记单
    // 不走 AI、不占每日额度；这个格式不出现在任何页面上，顾客看不到
    const lastMsg = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
    const quick = parseQuickOrder(lastMsg?.content);
    if (quick) {
      if (!isAdminKey(body.adminKey)) {
        json(res, { reply: "快捷记单只有店主能用。客人想约，请联系店主本人确认。" });
        return;
      }
      try {
        const result = await createOrder(quick.order);
        if (result.error) {
          json(res, { reply: "没记上：" + result.error });
        } else {
          const w = result.warnings?.length ? "\n\n提醒：" + result.warnings.join("；") : "";
          // 通知失败不影响已经保存的预约
          notifyNewOrder(quick.order).catch((e) => console.warn("微信通知失败:", e.message));
          json(res, {
            reply: `已记上 ✅\n\n${quick.order.name} · ${quick.order.style || "款式待定"}\n${result.summary.replace("已记录：", "")}${w}\n\n要取消的话在档期页点这条就行。`,
          });
        }
      } catch (e) {
        json(res, { reply: "没记上：" + String(e.message || e) });
      }
      return;
    }
    if (quick === null && lastMsg && /^预约[：:]/.test(String(lastMsg.content).trim())) {
      json(res, {
        reply:
          "这个格式我没看懂。用「预约：名字，款式，时间，地点」这种写法，时间比如「12-10 18:00」或「12月10日18点」。",
      });
      return;
    }

    // 每天每人限制轮次。优先用浏览器给的访客 id（云端拿不到真实 IP 时也不会把所有人算成一个人）
    const visitorId = String(body.visitorId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    const ip = visitorId
      ? "v:" + visitorId
      : (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
        (req.headers["x-real-ip"] || "") ||
        req.socket?.remoteAddress ||
        "unknown";

    try {
      // 店主登录后不限对话次数；客人仍按每日额度计数
      const rl = isAdminKey(body.adminKey)
        ? { allowed: true, used: 0, limit: Infinity }
        : await hitChat(ip);
      if (!rl.allowed) {
        res.writeHead(429, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            error: "今日次数已耗尽",
            limited: true,
            used: rl.used,
            limit: rl.limit,
            message: `今天已经聊满 ${rl.limit} 轮了，明天再来吧～想约时间可以直接加微信找店主。`,
          })
        );
        return;
      }
    } catch (e) {
      // 计数失败不要挡住正常对话，放行但记一笔日志
      console.warn("限流计数失败:", e.message);
    }

    try {
      try {
        setStylePrices(await readStylePrices());
      } catch {
        // 读不到就按自动算价，不影响对话
      }
      const result = await chat(body.messages ?? [], body.image);
      const safeResult = result && typeof result === "object" ? result : {};
      if (typeof safeResult.reply !== "string" || !safeResult.reply.trim()) {
        safeResult.reply = "刚才有点慢，没回完整。你再发一次就好，一般马上能接上～";
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(safeResult));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  // 客人查询自己的预约：需要订单号 + 私密查询码，不暴露联系方式和备注
  if (req.method === "GET" && urlPath === "/api/booking") {
    try {
      const id = parsed.searchParams.get("id") || "";
      const key = parsed.searchParams.get("key") || "";
      const d = await loadAll();
      const o = (d.orders || []).find((x) => x.id === id && x.publicKey === key);
      if (!o) {
        json(res, { error: "没找到这条预约，检查链接是否完整" }, 404);
        return;
      }
      json(res, {
        id: o.id,
        date: o.date,
        start: o.start,
        end: o.end,
        name: o.name,
        style: o.style,
        location: o.location,
        status: o.status,
        statusText: {
          request: "待店主确认",
          pending: "待确认",
          confirmed: "预约已确认",
          rescheduled: "改约已确认",
          cancelled: "已取消",
          rejected: "这次未能约上",
          done: "已完成",
        }[o.status] || o.status,
      });
    } catch (e) {
      json(res, { error: String(e.message || e) }, 500);
    }
    return;
  }

  // 店主登录校验（不改任何数据）
  if (req.method === "POST" && urlPath === "/api/admin/check") {
    try {
      const body = await readBody(req);
      json(res, { ok: isAdminKey(body.adminKey) });
    } catch {
      json(res, { ok: false });
    }
    return;
  }

  // 店主完整档期：含联系方式、备注；必须密码
  if (req.method === "POST" && urlPath === "/api/schedule/admin") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      const cfg = await readSchedule();
      json(res, { ...cfg, days: await upcomingDays(21) });
    } catch (e) {
      json(res, { error: String(e.message || e) }, 500);
    }
    return;
  }

  // ---- 档期管理接口 ----
  if (req.method === "GET" && urlPath === "/api/schedule") {
    try {
      const cfg = await readSchedule();
      json(res, {
        ...cfg,
        orders: (cfg.orders || []).filter((o) => ["request", "pending", "confirmed", "rescheduled"].includes(o.status)).map(publicOrder),
        days: await upcomingDays(21),
      });
    } catch (e) {
      json(res, { error: String(e.message || e) }, 500);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/schedule/day") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await saveDay(body));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/schedule/rules") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await saveRules(body));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/schedule/weekly") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await saveWeekly(body));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  // ---- 款式参考价（店主确认）----
  if (urlPath === "/api/styles/prices") {
    if (req.method === "GET") {
      try {
        json(res, { prices: await readStylePrices() });
      } catch (e) {
        json(res, { error: String(e.message || e) }, 500);
      }
      return;
    }
    if (req.method === "POST") {
      try {
        const body = await readBody(req);
        if (Array.isArray(body.items)) {
          // 批量保存
          let map = await readStylePrices();
          for (const it of body.items) {
            if (!it?.id) continue;
            if (it.price === null || it.price === "" || it.price === undefined) delete map[it.id];
            else map[it.id] = Math.round(Number(it.price) * 100) / 100;
          }
          await writeStylePrices(map);
          json(res, { ok: true, prices: map });
          return;
        }
        const map = await setStylePrice(body.id, body.price);
        json(res, { ok: true, prices: map });
      } catch (e) {
        json(res, { error: String(e.message || e) }, 400);
      }
      return;
    }
  }

  // 前一天预约提醒：由 GitHub Actions 定时调用
  // 不返回订单详情；同一预约同一时间只提醒一次，重复调用不会刷屏
  if (req.method === "POST" && urlPath === "/api/reminders/run") {
    try {
      await sendAppointmentReminders();
      json(res, { ok: true });
    } catch (e) {
      json(res, { error: String(e.message || e) }, 500);
    }
    return;
  }

  // 客人提交预约申请：不占档期，等待店主确认
  if (req.method === "POST" && urlPath === "/api/requests/create") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      const visitorId = String(body.visitorId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      const identity = visitorId ? "v:" + visitorId : (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
      const rl = await hitRequest(identity);
      if (!rl.allowed) {
        json(res, { error: "今天提交的申请有点多，请直接联系店主确认" }, 429);
        return;
      }
      const result = await requestOrder(body);
      if (result?.ok && !result.already) {
        notifyNewOrder({ ...body, status: "request" }).catch((e) => console.warn("微信申请通知失败:", e.message));
      }
      json(res, result);
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/requests/approve") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await approveRequest(body.id));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/requests/reject") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await rejectRequest(body.id));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/orders/cancel") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await cancelOrder(body.id));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/orders/create") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      const result = await createOrder(body);
      if (result?.ok) {
        // 通知失败不影响已经保存的预约
        notifyNewOrder(body).catch((e) => console.warn("微信通知失败:", e.message));
      }
      json(res, result);
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/orders/purge-cancelled") {
    try {
      const body = await readBody(req);
      if (adminDenied(res, body)) return;
      json(res, await purgeCancelled());
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  // ---- 效果图任务查询（已停用：云端不跑生图）----
  const looksMatch = urlPath.match(/^\/api\/looks\/([A-Za-z0-9]+)$/);
  if (req.method === "GET" && looksMatch) {
    json(res, { status: "disabled", note: "生图功能已关闭" });
    return;
  }

  // 路径映射：根、/chat.html 都指向 web/ 下的页面；其余照旧
  const ALIAS = {
    "/": "/web/chat.html",
    "/chat.html": "/web/chat.html",
    "/schedule.html": "/web/schedule.html",
    "/recommend.html": "/web/recommend.html",
    "/gallery.html": "/web/gallery.html",
    "/quote.html": "/web/index.html",
  };
  let rel = ALIAS[urlPath] || urlPath;

  // 只允许页面需要的两个共享模块，其余 src/ 一律不给（别把源码暴露出去）
  if (rel.startsWith("/src/")) {
    const allowed = new Set(["/src/pricing-core.mjs", "/src/recommend-core.mjs"]);
    if (!allowed.has(rel.split("?")[0])) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("404");
      return;
    }
  }

  let file = path.resolve(ROOT, "." + rel);

  // 再退一步：public/ 里如果有，就用 public/ 的
  if (!fs.existsSync(file)) {
    const pubFile = path.resolve(ROOT, "./public" + rel);
    if (pubFile.startsWith(path.join(ROOT, "public")) && fs.existsSync(pubFile)) {
      file = pubFile;
    }
  }

  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    file = path.join(file, "index.html");
  }
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404 " + urlPath);
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "cache-control": process.env.VERCEL ? "public, max-age=300" : "no-store",
  });
  fs.createReadStream(file).pipe(res);
}
export default handle;


