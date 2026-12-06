// 部署腾讯云函数：把 gitignore 的密钥合进 cloudbaserc.json，部署完抹掉
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const CFG = path.join(ROOT, "cloudbaserc.json");
const SECRETS = path.join(ROOT, "cloudbaserc.secrets.json");

const cfg = JSON.parse(fs.readFileSync(CFG, "utf8"));
const secrets = fs.existsSync(SECRETS) ? JSON.parse(fs.readFileSync(SECRETS, "utf8")) : null;

if (!secrets || !secrets.DASHSCOPE_API_KEY || !secrets.KV_REST_API_TOKEN) {
  console.error("缺 cloudbaserc.secrets.json（模型 key + 数据库密钥），找我拿");
  process.exit(1);
}

cfg.functions[0].envVariables = secrets;
fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + "\n", "utf8");

try {
  execFileSync("node", ["scripts/build-tcb-function.mjs"], { cwd: ROOT, stdio: "inherit" });
  execFileSync("tcb", ["fn", "deploy", "api", "--dir", "tcb/functions/api/dist", "--force"], { cwd: ROOT, stdio: "inherit", shell: true });
} finally {
  // 不管部署成没成，密钥都抹掉，防止误提交
  cfg.functions[0].envVariables = { DASHSCOPE_BASE_URL: "", DASHSCOPE_API_KEY: "", KV_REST_API_URL: "", KV_REST_API_TOKEN: "" };
  fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}
console.log("部署完成，cloudbaserc.json 里的密钥已抹掉");