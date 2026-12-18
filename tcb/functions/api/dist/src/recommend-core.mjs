// 推荐核心：纯函数，Node 和浏览器共用。
// 输入：价位表 + 款式库 + 用户偏好 → 输出 3 款（含真实报价和理由）

import { quote } from "./pricing-core.mjs";

// 报价基准一律用「本甲」。延长（甲膜/高位半贴/浅贴）不自动选，
// 由客人自己挑，价格在 extendOptions 里另列。
const DEFAULT_BASE = "B1";

export function baseForStyle() {
  return DEFAULT_BASE;
}

/** 四种做法的对比，给客人自己选 */
export function extendOptions(pricing) {
  return pricing.base.map((b) => ({
    id: b.id,
    name: b.name,
    price: b.price,
    suitable: b.suitable,
    pros: b.pros,
    cons: b.cons,
  }));
}

// 店主定过的规则：
//  - 默认按本甲（B1）报；延长由客人自己选，不自动加
//  - 只有名字/备注/文档里明确写了「甲膜」「高位半贴」的，才按那档算
//  - 所有做法都按整手算进总价，不再挂「另加」
//  - 拼钻、雕花 5 元/指；名字写「全手拼钻 / 复杂拼钻」按 10 元/指
const PER_FINGER_SKUS = new Set(["S4", "S5", "S6"]);

export function priceForStyle(pricing, style, opts = {}) {
  const tags = style?.tags || {};
  const name = style?.name || "";
  const note = `${tags.note || ""} ${style?.note || ""} ${tags.extend || ""}`;

  // 甲膜 / 高位半贴 写了就按那档，其余一律本甲（延长让客人自己选）
  let baseId = opts.baseId || null;
  if (!baseId) {
    if (/甲膜/.test(name + note)) baseId = "B2";
    else if (/高位半贴/.test(name + note)) baseId = "B3";
    else baseId = "B1";
  }

  // 复杂拼钻：全手拼钻 / 复杂拼钻 → 10 元一指
  const complexBead = /全手拼钻|复杂拼钻/.test(name);
  let ids = [...(style.style_ids || [])];
  if (complexBead) ids = ids.map((id) => (id === "S6" ? "S6C" : id));

  const fingers = 10;
  // 按指计的做法：优先用识图/传入的手指数；没有就按 2 指（点缀），不按整手
  const fc = style.finger_counts || opts.fingerCounts || {};
  const fingerOf = (id) => {
    if (fc[id] != null && Number(fc[id]) > 0) return Math.min(10, Math.round(Number(fc[id])));
    // 按指收的：默认 2 指点缀，禁止默默按整手把醋酸顶到 4 指打包价
    if (id === "S8" || id === "S4" || id === "S5" || id === "S6" || id === "S6C") {
      if (id === "S6" || id === "S6C") return complexBead ? 10 : 2;
      if (id === "S5") return /全手|整手/.test(style.name || "") ? 10 : 2;
      return 2;
    }
    return fingers;
  };

  // 有 style_labels 时按做法名拆行，避免雕花/拼钻被同一个 S6 吃掉
  let styleRows;
  if (style.style_labels && typeof style.style_labels === "object") {
    styleRows = [];
    for (const [skuId, labels] of Object.entries(style.style_labels)) {
      const list = Array.isArray(labels) && labels.length ? labels : [skuId];
      for (const lab of list) {
        const byName = fc[lab];
        const n =
          byName != null && Number(byName) > 0
            ? Math.min(10, Math.round(Number(byName)))
            : fingerOf(skuId);
        styleRows.push({ id: skuId, fingers: n, label: lab });
      }
    }
  } else {
    styleRows = ids.map((id) => ({ id, fingers: fingerOf(id) }));
  }

  const result = quote(pricing, {
    baseId,
    extensionId: opts.extensionId || "B2",
    styles: styleRows,
    returning: !!opts.returning,
  });

  // 明细里用「实际做法」代替打包类名
  if (result.lines && style.style_labels) {
    for (const line of result.lines) {
      if (!line.skuIds?.length) continue;
      const labels = [...new Set(line.skuIds.flatMap((id) => style.style_labels[id] || []))];
      if (labels.length) line.label = labels.join("/");
    }
  }

  // 店主已经定过价的款式，直接用确认价
  const confirmed = opts.confirmedPrice != null ? Number(opts.confirmedPrice) : null;
  if (confirmed != null && Number.isFinite(confirmed) && confirmed >= 0) {
    return {
      ...result,
      lines:
        confirmed === result.totalMin
          ? result.lines
          : [{ label: "款式定价", note: "店主已确认", amount: `¥${confirmed}` }],
      totalMin: confirmed,
      totalMax: confirmed,
      totalText: `¥${confirmed}`,
      baseId,
      perFinger: [],
      extraText: "",
      isFrom: false,
      extendOptions: extendOptions(pricing),
      confirmedPrice: confirmed,
    };
  }

  return {
    ...result,
    totalMax: result.totalMin,
    totalText: result.cancelled ? "订单取消" : `¥${result.totalMin}`,
    baseId,
    perFinger: [],
    extraText: "",
    isFrom: false,
    extendOptions: extendOptions(pricing),
    confirmedPrice: null,
  };
}

function scoreOf(pricing, style, price, prefs) {
  const t = style.tags || {};
  let s = 0;
  const reasons = [];

  // 肤色
  if (prefs.skin === "黄黑") {
    if (t.skin_effect === "显白") { s += 5; reasons.push("显白"); }
    else if (t.skin_effect === "挑肤色") { s -= 4; }
  } else if (prefs.skin === "冷白") {
    if (t.skin_effect !== "挑肤色") { s += 2; }
  }

  // 甲长
  if (prefs.length) {
    if (t.length === prefs.length) { s += 4; reasons.push(`${prefs.length}甲`); }
    else if (t.length === "延长" && prefs.length === "短") { s -= 3; }
  }

  // 场合
  if (prefs.occasion && (t.occasion || []).includes(prefs.occasion)) {
    s += 3; reasons.push(prefs.occasion);
  }

  // 风格关键词（用户明确说出口的，权重最高）
  if (prefs.keywords?.length) {
    const norm = (s) => String(s).replace(/[款式风格的做法花型们]/g, "").trim();
    const hit = prefs.keywords.filter((raw) => {
      const k = norm(raw);
      if (!k) return false;
      return (
        (t.style || []).some((x) => x.includes(k) || k.includes(x)) ||
        (t.color || "").includes(k) ||
        (style.name || "").includes(k)
      );
    });
    if (hit.length) { s += hit.length * 8; reasons.push(hit.join("、")); }
    else { s -= 6; }
  }

  // 想不想延长
  if (prefs.wantExtend === false && t.extend !== "不需要") s -= 3;
  if (prefs.wantExtend === true && t.extend !== "不需要") { s += 2; }

  // 预算：只惩罚超支，不奖励「便宜」
  if (prefs.budget) {
    if (price.totalMin > prefs.budget * 1.4) s -= 6;
    else if (price.totalMin > prefs.budget) s -= 2;
  }

  // 极轻微的性价比倾向（同分时优先便宜一点，不影响意图判断）
  s += Math.max(0, Math.min(0.5, (120 - (price.totalMin ?? 120)) / 140));

  return { s, reasons };
}

function reasonText(style, reasons, prefs) {
  const t = style.tags || {};
  const bits = [...new Set(reasons)];
  if (!bits.length) {
    bits.push(t.skin_effect === "显白" ? "稳妥不出错" : "百搭");
  }
  const tail = t.extend && t.extend !== "不需要" ? "，这款通常要做延长" : "";
  return bits.join(" · ") + tail;
}

export function recommend(pricing, styles, prefs, n = 3, priceMap = {}) {
  const scored = styles
    .map((st) => {
      const price = priceForStyle(pricing, st, { confirmedPrice: priceMap[st.id] });
      const { s, reasons } = scoreOf(pricing, st, price, prefs);
      return { style: st, price, score: s, reasons };
    })
    .sort((a, b) => b.score - a.score);

  // 简单去重：同色系 + 同主风格各最多一款，避免三张图看着一样
  const picked = [];
  for (const c of scored) {
    if (picked.length >= n) break;
    const dup = picked.some((p) => {
      const a = p.style.tags || {};
      const b = c.style.tags || {};
      const overlapStyles = (a.style || []).filter((x) => (b.style || []).includes(x)).length;
      return overlapStyles >= 2 && a.color === b.color;
    });
    if (dup) continue;
    picked.push(c);
  }
  // 不够就按分数补
  for (const c of scored) {
    if (picked.length >= n) break;
    if (!picked.includes(c)) picked.push(c);
  }

  // 用户点名要的风格，必须至少出现一款
  const hitsKeyword = (c) =>
    prefs.keywords?.length &&
    prefs.keywords.some(
      (k) => (c.style.tags.style || []).some((x) => x.includes(k)) || (c.style.tags.color || "").includes(k)
    );
  if (prefs.keywords?.length && picked.length && !picked.some(hitsKeyword)) {
    const best = scored.find(hitsKeyword);
    if (best) picked[picked.length - 1] = best;
  }

  return picked.map((c) => ({
    id: c.style.id,
    name: c.style.name,
    img: c.style.img,
    tags: c.style.tags,
    priceText: c.price.totalText + (c.price.isFrom ? " 起" : ""),
    extraText: c.price.extraText,
    isFrom: c.price.isFrom,
    priceMin: c.price.totalMin,
    priceMax: c.price.totalMax,
    overBudget: prefs.budget ? c.price.totalMin > prefs.budget : false,
    durationText: c.price.durationText,
    baseId: c.price.baseId,
    lines: c.price.lines,
    priceConfirm: !!c.style.price_confirm,
    score: Math.round(c.score * 10) / 10,
    reason: reasonText(c.style, c.reasons, prefs),
  }));
}