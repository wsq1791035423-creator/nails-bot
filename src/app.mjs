// HTTP 路由处理：本地由 src/server.mjs 调用，云端由 api/index.js 调用。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chat, setStylePrices } from "./llm.mjs";
import { hitChat } from "./ratelimit.mjs";
import { readStylePrices, writeStylePrices, setStylePrice } from "./store.mjs";
import { readSchedule, saveDay, saveWeekly, cancelOrder, createOrder, upcomingDays, purgeCancelled } from "./schedule-admin.mjs";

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

  // ---- 对话接口 ----
  if (req.method === "POST" && urlPath === "/api/chat") {
    // 每天每 IP 限制轮次
    const ip =
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      (req.headers["x-real-ip"] || "") ||
      req.socket?.remoteAddress ||
      "unknown";

    try {
      const rl = await hitChat(ip);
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

    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const body = JSON.parse(raw || "{}");
      try {
        setStylePrices(await readStylePrices());
      } catch {
        // 读不到就按自动算价，不影响对话
      }
      const result = await chat(body.messages ?? [], body.image);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  // ---- 档期管理接口 ----
  if (req.method === "GET" && urlPath === "/api/schedule") {
    try {
      const cfg = await readSchedule();
      json(res, { ...cfg, days: await upcomingDays(21) });
    } catch (e) {
      json(res, { error: String(e.message || e) }, 500);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/schedule/day") {
    try {
      const body = await readBody(req);
      json(res, await saveDay(body));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/schedule/weekly") {
    try {
      const body = await readBody(req);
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

  if (req.method === "POST" && urlPath === "/api/orders/cancel") {
    try {
      const body = await readBody(req);
      json(res, await cancelOrder(body.id));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/orders/create") {
    try {
      const body = await readBody(req);
      json(res, await createOrder(body));
    } catch (e) {
      json(res, { error: String(e.message || e) }, 400);
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/orders/purge-cancelled") {
    try {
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


