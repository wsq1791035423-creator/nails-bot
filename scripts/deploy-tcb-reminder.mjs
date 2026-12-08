// 构建并部署独立的定时提醒事件函数
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FN = path.join(ROOT, "tcb", "functions", "reminder");
const CFG = path.join(ROOT, "cloudbaserc.json");
const SECRETS = path.join(ROOT, "cloudbaserc.secrets.json");

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

copyDir(path.join(ROOT, "src"), path.join(FN, "src"));
copyDir(path.join(ROOT, "knowledge"), path.join(FN, "knowledge"));
fs.writeFileSync(path.join(FN, "package.json"), JSON.stringify({ type: "module" }, null, 2));

const cfg = JSON.parse(fs.readFileSync(CFG, "utf8"));
const secrets = JSON.parse(fs.readFileSync(SECRETS, "utf8"));
const fn = cfg.functions.find((f) => f.name === "reminder");
if (!fn) throw new Error("cloudbaserc.json 缺 reminder 函数配置");
fn.envVariables = secrets;
fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + "\n");

try {
  execFileSync("tcb", ["fn", "deploy", "reminder", "--dir", "tcb/functions/reminder", "--force"], {
    cwd: ROOT, stdio: "inherit", shell: true,
  });
} finally {
  fn.envVariables = {};
  fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + "\n");
}
console.log("提醒事件函数部署完成");
