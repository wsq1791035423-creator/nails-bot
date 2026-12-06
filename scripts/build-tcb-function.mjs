// 组装 CloudBase 云函数的部署包：tcb/functions/api/dist/
// 内容 = 入口 + src/ + knowledge/ + data/reference/
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FN = path.join(ROOT, "tcb", "functions", "api");
const DIST = path.join(FN, "dist");

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

fs.copyFileSync(path.join(FN, "index.mjs"), path.join(DIST, "index.mjs"));

// Web 函数启动脚本：node 在 PATH 里，不能写死 /var/lang 路径
fs.writeFileSync(
  path.join(DIST, "scf_bootstrap"),
  '#!/bin/bash\nexport PORT=9000\ncd "$(dirname "$0")"\nnode src/server.mjs\n'
);
copyDir(path.join(ROOT, "src"), path.join(DIST, "src"));
copyDir(path.join(ROOT, "knowledge"), path.join(DIST, "knowledge"));
copyDir(path.join(ROOT, "data", "reference"), path.join(DIST, "data", "reference"));
// 款式图太大，不进函数包（页面从静态托管读，函数里只有 vision 用 reference）
// 若识图要本地参考图，保留 data/reference；不需要再删

fs.writeFileSync(path.join(DIST, "package.json"), JSON.stringify({ type: "module" }, null, 2));

let n = 0;
(function count(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) count(path.join(d, e.name));
    else n++;
  }
})(DIST);
console.log("函数包就绪，共 " + n + " 个文件 → " + path.relative(ROOT, DIST));