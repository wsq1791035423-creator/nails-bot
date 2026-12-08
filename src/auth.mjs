// 店主权限：只有知道 ADMIN_PASSWORD 的人才能修改预约
// 密码只放环境变量，不写进仓库
import crypto from "node:crypto";
import { ENV } from "./env.mjs";

export function isAdminKey(key) {
  const expected = ENV.ADMIN_PASSWORD || "";
  if (!expected) return false;
  const a = Buffer.from(String(key || ""));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
