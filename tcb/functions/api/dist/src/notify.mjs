// Server酱：新预约时向店主个人微信推送通知
// SendKey 只从环境变量读取，不写入仓库
import { ENV } from "./env.mjs";

export async function notifyNewOrder(order = {}) {
  const key = ENV.SERVER_CHAN_KEY || "";
  if (!key) return { ok: false, skipped: true };

  const title = `新预约：${order.name || "客人"} ${order.date || ""} ${order.start || ""}`.trim();
  const lines = [
    `客人：${order.name || "未留名"}`,
    `时间：${order.date || "待定"} ${order.start || ""}`,
    `款式：${order.style || "款式待定"}`,
    order.hours ? `时长：${order.hours} 小时` : "",
    order.contact ? `联系方式：${order.contact}` : "",
    order.price ? `价格：¥${order.price}` : "",
    order.note ? `备注：${order.note}` : "",
    "",
    "请到档期管理页查看。",
  ].filter(Boolean);

  const body = new URLSearchParams({ title, desp: lines.join("\n\n") });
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
