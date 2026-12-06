// 店主快捷预约指令解析：「预约：名字，款式，时间，地点」
// 不依赖 AI，纯文本解析。只有这个固定格式才会触发，顾客正常说话不会撞上。

/** 解析「预约：…」，成功返回 { order }，失败返回 null */
export function parseQuickOrder(content) {
  const text = String(content || "").trim();
  const m = text.match(/^预约[：:]\s*(.+)$/s);
  if (!m) return null;

  const parts = m[1]
    .split(/[，,、;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length < 3) return null;

  const [name, style, timeRaw, ...placeParts] = parts;
  const place = placeParts.join("，");

  const parsed = parseTime(timeRaw);
  if (!parsed) return null;

  return {
    order: {
      date: parsed.date,
      start: parsed.start,
      name,
      style,
      note: place ? `地点：${place}` : "",
    },
  };
}

/** 支持：12-10 18:00 / 12/10 18:00 / 12月10日18点 / 12月10号18点半 / 明天18点 / 后天下午3点 */
function parseTime(raw) {
  const s = String(raw).trim();
  const now = new Date(Date.now() + 8 * 3600e3); // 东八区
  const year = now.getUTCFullYear();

  let month = null,
    day = null,
    hour = null,
    minute = 0;

  // 日期部分
  let datePart = s;
  if (/^明天/.test(s)) {
    const d = new Date(now.getTime() + 86400e3);
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
    datePart = s.replace(/^明天/, "");
  } else if (/^后天/.test(s)) {
    const d = new Date(now.getTime() + 2 * 86400e3);
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
    datePart = s.replace(/^后天/, "");
  } else {
    const dm = s.match(/(\d{1,2})\s*(?:月|[-\/])\s*(\d{1,2})\s*(?:日|号)?/);
    if (dm) {
      month = Number(dm[1]);
      day = Number(dm[2]);
      datePart = s.slice(dm.index + dm[0].length);
    }
  }
  if (!month || !day) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  // 时间部分
  const tm = datePart.match(/(上午|下午|晚上|中午|早)?\s*(\d{1,2})(?:[:：点时](\d{1,2})?|点半)?/);
  if (!tm) return null;
  hour = Number(tm[2]);
  if (tm[3] != null && tm[3] !== "") minute = Number(tm[3]);
  if (/点半/.test(datePart)) minute = 30;
  const period = tm[1] || "";
  if ((period === "下午" || period === "晚上") && hour < 12) hour += 12;
  if (period === "中午" && hour < 11) hour += 12;
  if (hour > 23 || minute > 59) return null;

  let y = year;
  // 跨年时：写的日期比今天早很多（比如 12 月写 1 月），算明年
  const todayStr = now.toISOString().slice(0, 10);
  const date = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (date < todayStr) {
    const diffDays = (new Date(todayStr) - new Date(date)) / 86400e3;
    if (diffDays > 60) {
      y += 1;
    }
  }

  return {
    date: `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    start: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}