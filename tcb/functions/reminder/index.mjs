// 独立的定时事件函数：Web 函数不支持定时器，所以提醒单独部署
import { sendAppointmentReminders } from "./src/reminders.mjs";

export async function main() {
  return await sendAppointmentReminders();
}
