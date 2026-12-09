// Server酱：预约申请、正式预约和前一天提醒，推送到店主个人微信
// SendKey 只从环境变量读取，不写入仓库
import { ENV } from "./env.mjs";

async function sendServerChan(title, lines) {
  const key = ENV.SERVER_CHAN_KEY || "";
  if (!key) return { ok: false, skipped: true };
  const body = new URLSearchParams({ title, desp: lines.filter(Boolean).join("\n\n") });
  const r = await fetch(`https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  const ok = r.ok && (data.code === 0 || data.code === 200 || data.errno === 0);
  if (!ok) throw new Error(`Server酱推送失败：${text.slice(0, 180)}`);
  return { ok: true };
}

export async function notifyNewOrder(order = {}) {
  const isRequest = order.status === "request";
  const title = `${isRequest ? "新预约申请" : "预约成功"}：${order.name || "客人"} ${order.date || ""} ${order.start || ""}`.trim();
  return sendServerChan(title, [
    `客人：${order.name || "未留名"}`,
    `时间：${order.date || "待定"} ${order.start || ""}${order.end ? "–" + order.end : ""}`,
    `款式：${order.style || "款式待定"}`,
    order.hours ? `时长：${order.hours} 小时` : "",
    order.contact ? `联系方式：${order.contact}` : "",
    order.location ? `地点：${order.location}` : "",
    order.price ? `价格：¥${order.price}` : "",
    order.note ? `备注：${order.note}` : "",
    "",
    isRequest ? "请到档期管理页确认或婉拒。" : "请到档期管理页查看。",
  ]);
}

export async function notifyReminder(order = {}) {
  const title = `明天美甲：${order.name || "客人"} ${order.start || ""}`;
  return sendServerChan(title, [
    `明天 ${order.date || ""} ${order.start || ""}${order.end ? "–" + order.end : ""}`,
    `客人：${order.name || "未留名"}`,
    `款式：${order.style || "款式待定"}`,
    order.contact ? `联系方式：${order.contact}` : "",
    order.location ? `地点：${order.location}` : "",
    order.note ? `备注：${order.note}` : "",
    "",
    "记得提前安排时间。",
  ]);
}
