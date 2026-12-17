// 档期管理：店主自己设置营业时间、休息日、取消预约
import { loadAll, saveAll } from "./store.mjs";
import crypto from "node:crypto";

const WEEK_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const TZ = "+08:00";
// 申请提交后先占住时段，确认后正式生效；婉拒/取消会释放
const ACTIVE = new Set(["request", "pending", "confirmed", "rescheduled"]);

async function load() {
  const d = await loadAll();
  if (!d.exceptions) d.exceptions = {};
  return d;
}
async function save(d) {
  await saveAll(d);
}
function todayStr() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00${TZ}`);
  d.setDate(d.getDate() + n);
  return new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}
function weekdayOf(dateStr) {
  return new Date(`${dateStr}T12:00:00${TZ}`).getDay();
}
function validRange(r) {
  return Array.isArray(r) && r.length === 2 && /^\d{2}:\d{2}$/.test(r[0]) && /^\d{2}:\d{2}$/.test(r[1]) && r[0] < r[1];
}

/** 读完整档期 */
export async function readSchedule() {
  const d = await load();
  return {
    weekly: d.weekly,
    exceptions: d.exceptions,
    rules: d.rules,
    orders: (d.orders || []).map((o) => ({
      id: o.id,
      date: o.date,
      start: o.start,
      end: o.end,
      name: o.name,
      contact: o.contact,
      style: o.style,
      price: o.price,
      shape: o.shape,
      note: o.note,
      location: o.location,
      img: o.img,
      status: o.status,
      source: o.source,
      statusText: {
        pending: "待确认",
        request: "待店主确认",
        confirmed: "已确认",
        rescheduled: "改约",
        cancelled: "已取消",
        rejected: "已婉拒",
        done: "已完成",
      }[o.status] || o.status,
    })),
  };
}

/** 某天实际生效的时间段（考虑例外） */
function effectiveRanges(d, dateStr) {
  const ex = d.exceptions[dateStr];
  if (ex?.closed) return { closed: true, ranges: [], note: ex.note || "" };
  if (ex?.ranges?.length) return { closed: false, ranges: ex.ranges, note: ex.note || "" };
  const wd = String(weekdayOf(dateStr));
  return { closed: false, ranges: d.weekly[wd] ?? [], note: "" };
}

function toMin(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}
function fmtMin(m) {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** 从营业时段里扣掉已约的段，算出空闲和占用 */
function splitDay(ranges, orders) {
  const free = [];
  const taken = [];
  for (const [start, end] of ranges) {
    let segs = [[toMin(start), toMin(end)]];
    for (const o of orders) {
      const bs = toMin(o.start);
      const be = toMin(o.end);
      if (be <= toMin(start) || bs >= toMin(end)) continue;
      taken.push({ start: o.start, end: o.end, name: o.name, style: o.style, id: o.id });
      const next = [];
      for (const [s, e] of segs) {
        if (be <= s || bs >= e) next.push([s, e]);
        else {
          if (s < bs) next.push([s, bs]);
          if (be < e) next.push([be, e]);
        }
      }
      segs = next;
    }
    for (const [s, e] of segs) {
      // 不足 2 小时的空档不展示、不允许预约
      if (e - s >= 120) free.push([fmtMin(s), fmtMin(e)]);
    }
  }
  taken.sort((a, b) => a.start.localeCompare(b.start));
  return { free, taken };
}

/** 未来 n 天，带实际档期、已约时段、剩余空闲 */
export async function upcomingDays(n = 21) {
  const d = await load();
  const today = todayStr();
  const noticeH = d.rules.min_notice_hours ?? 24;
  const earliest = new Date(Date.now() + noticeH * 3600 * 1000);
  const out = [];
  const cutoff = d.rules.accept_until || null; // 这之后永久不约（固定日期，不滑动）
  for (let i = 0; i < n; i++) {
    const date = addDays(today, i);
    const pastCutoff = cutoff && date > cutoff;
    const eff = effectiveRanges(d, date);
    const orders = (d.orders || []).filter((o) => o.date === date && ACTIVE.has(o.status));
    const { free, taken } = splitDay(eff.ranges, orders);

    // 不够提前量的时段不能约，剔除掉（和 bot 的判断保持一致）
    const bookable = pastCutoff
      ? []
      : free.filter(
          ([s]) => new Date(`${date}T${s}:00${TZ}`) >= earliest
        );
    const tooSoon = free.length > 0 && bookable.length === 0;

    const maxPerDay = d.rules.max_per_day ?? 0;
    out.push({
      date,
      weekday: WEEK_CN[weekdayOf(date)],
      isToday: i === 0,
      closed: pastCutoff || eff.closed || eff.ranges.length === 0,
      ranges: pastCutoff ? [] : eff.ranges,
      note: pastCutoff ? "这天起暂不约" : eff.note,
      overridden: !!d.exceptions[date],
      orders: orders.map((o) => ({
        id: o.id, start: o.start, end: o.end, name: o.name, style: o.style, status: o.status,
      })),
      orderCount: orders.length,
      freeSegments: bookable,
      takenSegments: taken,
      tooSoon,
      noticeHours: noticeH,
      maxPerDay,
      // 只按时间段是否还有空档判断是否已约满，不看当天单数
      full: eff.ranges.length > 0 && bookable.length === 0,
    });
  }
  return out;
}

/** 保存某一天的档期（写进 exceptions） */
export async function saveDay({ date, closed, ranges, note }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return { error: "日期格式不对" };
  const d = await load();

  if (closed) {
    // 这天已有订单时提醒
    const busy = (d.orders || []).filter((o) => o.date === date && ACTIVE.has(o.status));
    d.exceptions[date] = { closed: true, note: note || "休息" };
    await save(d);
    return {
      ok: true,
      warning: busy.length ? `注意：这天还有 ${busy.length} 个未完成的预约，记得通知客人改期` : null,
    };
  }

  const clean = (ranges || []).filter(validRange);
  if (!clean.length) return { error: "至少要留一个有效的时间段（开始 < 结束）" };
  d.exceptions[date] = { ranges: clean, note: note || "" };
  await save(d);
  return { ok: true };
}

/** 设置每周固定营业时间 */
export async function saveWeekly({ weekday, ranges }) {
  const wd = String(weekday);
  if (!/^[0-6]$/.test(wd)) return { error: "weekday 要是 0–6" };
  const clean = (ranges || []).filter(validRange);
  const d = await load();
  d.weekly[wd] = clean;
  await save(d);
  return { ok: true, weekday: wd, ranges: clean };
}

/** 改预约规则（只更新传进来的字段，其余不动） */
export async function saveRules(patch = {}) {
  const d = await load();
  const rules = { ...d.rules };
  for (const key of ["min_notice_hours", "max_days_ahead", "max_per_day", "slot_hours"]) {
    if (patch[key] === undefined) continue;
    const n = Number(patch[key]);
    if (!Number.isFinite(n) || n < 0) return { error: `${key} 要是非负数字` };
    rules[key] = n;
  }
  // 截止日期是字符串，格式 YYYY-MM-DD，传空串清除
  if (patch.accept_until !== undefined) {
    if (patch.accept_until === "" || patch.accept_until === null) {
      delete rules.accept_until;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(patch.accept_until)) {
      rules.accept_until = patch.accept_until;
    } else {
      return { error: "accept_until 要 YYYY-MM-DD 这种日期格式" };
    }
  }
  d.rules = rules;
  await save(d);
  return { ok: true, rules };
}

/** 取消预约 */
/** 清掉已取消的订单（只删状态为 cancelled 的） */
export async function purgeCancelled() {
  const d = await load();
  const before = (d.orders || []).length;
  d.orders = (d.orders || []).filter((o) => o.status !== "cancelled");
  await save(d);
  return { ok: true, removed: before - d.orders.length, left: d.orders.length };
}

export async function cancelOrder(id) {
  const d = await load();
  const o = (d.orders || []).find((x) => x.id === id);
  if (!o) return { error: "没找到这个预约" };
  o.status = "cancelled";
  o.cancelledAt = new Date().toISOString();
  await save(d);
  return { ok: true, summary: `已取消 ${o.id}（${o.date} ${o.start} ${o.name}）` };
}

function nextOrderId(d) {
  const nums = (d.orders || [])
    .map((o) => Number(String(o.id).replace(/\D/g, "")))
    .filter((n) => !Number.isNaN(n));
  const n = (nums.length ? Math.max(...nums) : 0) + 1;
  return "O" + String(n).padStart(3, "0");
}

/** 店主手动补录一单（客人是微信/当面约的） */
async function saveOrder({ date, start, hours, name, contact, style, price, note, img, location }, asRequest = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return { error: "日期格式不对" };
  if (!/^\d{2}:\d{2}$/.test(start || "")) return { error: "时间格式不对，要 14:30 这种" };
  if (!name || !String(name).trim()) return { error: "客人的称呼填一下吧" };

  const d = await load();
  const dur = Number(hours) || d.rules.slot_hours || 2.5;
  const [h, m] = start.split(":").map(Number);
  const endMin = h * 60 + m + Math.round(dur * 60);
  const end = fmtMin(endMin);
  if (endMin > 24 * 60) return { error: "结束时间超过 24 点了，时长或开始时间改一下" };

  const warnings = [];

  // 撞单检查
  const clash = (d.orders || []).find(
    (o) => o.date === date && ACTIVE.has(o.status) && toMin(start) < toMin(o.end) && toMin(o.start) < endMin
  );
  if (clash) {
    return {
      error: `${date} ${clash.start}–${clash.end} 已经排了${clash.name}（${clash.style || "款式待定"}），时间重叠了`,
    };
  }

  // 当天没排班时提醒，但不拦着
  const eff = effectiveRanges(d, date);
  if (eff.closed || eff.ranges.length === 0) {
    warnings.push("这天你原本设的是休息，记得在档期里把它改成营业");
  } else {
    const inside = eff.ranges.some(([s, e]) => toMin(start) >= toMin(s) && endMin <= toMin(e));
    if (!inside) warnings.push(`这单 ${start}–${end} 不在你设的营业时间内（${eff.ranges.map((r) => r[0] + "–" + r[1]).join("、")}）`);
  }

  const maxPerDay = d.rules.max_per_day ?? 0;
  const sameDay = (d.orders || []).filter((o) => o.date === date && ACTIVE.has(o.status)).length;
  if (maxPerDay > 0 && sameDay >= maxPerDay) warnings.push(`这天已经有 ${sameDay} 单，超过你设的每天 ${maxPerDay} 单上限了`);

  const entry = {
    id: nextOrderId(d),
    date,
    start,
    end,
    name: String(name).trim(),
    contact: (contact || "").trim(),
    style: (style || "").trim(),
    price: price === "" || price == null ? null : Number(price),
    shape: "",
    hours: dur,
    note: (note || "").trim(),
    location: String(location || "").trim(),
    publicKey: crypto.randomBytes(8).toString("hex"),
    img: typeof img === "string" && img.startsWith("data:image/") ? img : "",
    status: asRequest ? "request" : "confirmed", // 客人申请不占档，店主确认后才占
    source: asRequest ? "guest" : "manual",
    createdAt: new Date().toISOString(),
  };
  d.orders.push(entry);
  await save(d);

  return {
    ok: true,
    orderId: entry.id,
    publicKey: entry.publicKey,
    summary: asRequest
      ? `申请已提交：${date} ${start}–${end}，${entry.name}，${entry.style || "款式待定"}，等店主确认`
      : `已记录：${date} ${start}–${end}，${entry.name}，${entry.style || "款式待定"}`,
    warning: warnings.length ? warnings.join("；") : null,
  };
}

/** 店主手动补录：直接成为正式预约 */
export async function createOrder(input) {
  return saveOrder(input, false);
}

/** 客人提交预约申请：不占档期 */
export async function requestOrder(input) {
  const d = await load();
  const dup = (d.orders || []).find((o) =>
    o.status === "request" && o.date === input.date && o.start === input.start &&
    o.name === String(input.name || "").trim() && o.contact === String(input.contact || "").trim()
  );
  if (dup) return { ok: true, already: true, orderId: dup.id, summary: "这条申请已经提交过了，等店主确认" };
  return saveOrder(input, true);
}

/** 店主确认申请：确认时才检查撞单并占档 */
export async function approveRequest(id) {
  const d = await load();
  const o = (d.orders || []).find((x) => x.id === id);
  if (!o || o.status !== "request") return { error: "没找到这条待确认申请" };
  const clash = (d.orders || []).find((x) =>
    x.id !== id && x.date === o.date && ACTIVE.has(x.status) &&
    toMin(o.start) < toMin(x.end) && toMin(x.start) < toMin(o.end)
  );
  if (clash) return { error: `这个时段已经和 ${clash.name} 的正式预约重叠，请先改时间` };
  o.status = "confirmed";
  o.confirmedAt = new Date().toISOString();
  await save(d);
  return { ok: true, summary: `已确认 ${o.date} ${o.start}–${o.end} ${o.name}` };
}

/** 店主婉拒申请 */
export async function rejectRequest(id) {
  const d = await load();
  const o = (d.orders || []).find((x) => x.id === id);
  if (!o || o.status !== "request") return { error: "没找到这条待确认申请" };
  o.status = "rejected";
  o.rejectedAt = new Date().toISOString();
  await save(d);
  return { ok: true, summary: "已婉拒这条申请" };
}