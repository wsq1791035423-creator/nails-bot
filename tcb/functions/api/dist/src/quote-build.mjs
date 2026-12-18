// 做法名 → 报价行：雕花/拼钻等同 SKU 不去重，finger_counts 优先按中文名。
import { quote } from "./pricing-core.mjs";
import { STYLE_TO_SKU } from "./style-map.mjs";

export const PER_FINGER_SKUS = new Set(["S4", "S5", "S6", "S6C", "S8"]);

/**
 * @param {string[]} techniques  做法中文名，可重复语义（雕花+拼钻都要保留）
 * @param {Record<string, number>} fingerCounts  键为做法名或 SKU
 */
export function buildStyleRows(techniques = [], fingerCounts = {}) {
  const counts = fingerCounts && typeof fingerCounts === "object" ? fingerCounts : {};
  const fingerOf = (styleName, skuId) => {
    const raw = counts[styleName] ?? counts[skuId];
    if (raw != null && Number(raw) > 0) return Math.min(10, Math.round(Number(raw)));
    return PER_FINGER_SKUS.has(skuId) ? 2 : 10;
  };

  const rows = [];
  const missed = [];
  for (const raw of techniques) {
    const styleName = String(raw || "").trim();
    if (!styleName) continue;
    const skus = STYLE_TO_SKU[styleName];
    if (!skus) {
      missed.push(styleName);
      continue;
    }
    if (!skus.length) continue; // 纯色/猫眼等已含在基础价
    for (const id of skus) {
      rows.push({ id, fingers: fingerOf(styleName, id), label: styleName });
    }
  }
  return { rows, missed };
}

export function quoteFromTechniques(pricing, { techniques, fingerCounts, baseId = "B1", extensionId = "B2", returning = false } = {}) {
  const { rows, missed } = buildStyleRows(techniques, fingerCounts);
  const id = ["B1", "B2", "B3", "B4", "MIX"].includes(baseId) ? baseId : "B1";
  const extension = ["B2", "B3", "B4"].includes(extensionId) ? extensionId : "B2";
  const result = quote(pricing, { baseId: id, extensionId: extension, styles: rows, returning: !!returning });
  const used = {};
  for (const row of rows) {
    if (PER_FINGER_SKUS.has(row.id) && row.label) used[row.label] = row.fingers;
  }
  return {
    ...result,
    totalText: result.cancelled ? "订单取消" : `¥${result.totalMin}`,
    linesText: result.lines.map((l) => `${l.label}：${l.amount}${l.note ? `（${l.note}）` : ""}`),
    finger_counts_used: used,
    missed,
    baseId: id,
    extensionId: id === "MIX" ? extension : null,
  };
}
