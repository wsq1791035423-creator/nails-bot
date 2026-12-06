// 本地直接测识图（项目内运行）
import fs from "node:fs";
import path from "node:path";
import { analyzeImage } from "../src/vision.mjs";

const dir = path.resolve("data/reference/acetate");
const img = fs.readdirSync(dir)[0];
const b64 = fs.readFileSync(path.join(dir, img)).toString("base64");

console.log("用图:", img, "base64 长度:", b64.length);
try {
  const r = await analyzeImage(b64, "image/png");
  console.log("ok:", r.ok);
  if (!r.ok) console.log("error:", r.error, "| raw:", (r.raw || "").slice(0, 200));
  else console.log("is_nail:", r.analysis?.is_nail, "| styles:", (r.analysis?.styles || []).join("+"));
} catch (e) {
  console.log("抛出:", String(e.message || e).slice(0, 300));
}