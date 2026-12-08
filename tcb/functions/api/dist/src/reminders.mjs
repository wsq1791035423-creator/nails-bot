// 每天由腾讯云定时触发：提醒店主「明天」的美甲预约
import { loadAll, saveAll } from "./store.mjs";
import { notifyReminder } from "./notify.mjs";

function tomorrowCN() {
  const now = Date.now();
  const cn = new Date(now + 8 * 3600e3);
  const tomorrow = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() + 1);
  return new Date(tomorrow).toISOString().slice(0, 10);
}

export async function sendAppointmentReminders() {
  const d = await loadAll();
  const date = tomorrowCN();
  const list = (d.orders || []).filter((o) =>
    o.date === date && ["confirmed", "rescheduled"].includes(o.status)
  );
  const sent = [];
  const failed = [];

  for (const o of list) {
    const marker = `${o.date} ${o.start}`;
    if (o.reminderFor === marker) continue; // 同一天同时间只提醒一次
    try {
      await notifyReminder(o);
      o.reminderFor = marker;
      sent.push(o.id);
    } catch (e) {
      failed.push({ id: o.id, error: String(e.message || e) });
    }
  }
  if (sent.length) await saveAll(d);
  return { ok: true, date, total: list.length, sent, failed };
}
