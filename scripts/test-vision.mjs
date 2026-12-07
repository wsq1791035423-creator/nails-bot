// 本地直接测识图（项目内运行）
import fs from "node:fs";
import path from "node:path";
import { analyzeImage } from "../src/vision.mjs";

const file = process.argv[2] || path.resolve("data/reference/acetate", fs.readdirSync(path.resolve("data/reference/acetate"))[0]);
const img = path.basename(file);
const b64 = fs.readFileSync(file).toString("base64");
const mime = file.endsWith(".png") ? "image/png" : "image/jpeg";

console.log("用图:", img, "base64 长度:", b64.length);
try {
  const r = await analyzeImage(b64, mime);
  console.log("ok:", r.ok);
  if (!r.ok) console.log("error:", r.error, "| raw:", (r.raw || "").slice(0, 200));
  else console.log("is_nail:", r.analysis?.is_nail, "| styles:", (r.analysis?.styles || []).join("+"));
} catch (e) {
  console.log("抛出:", String(e.message || e).slice(0, 300));
}