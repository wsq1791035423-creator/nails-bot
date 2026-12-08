// CloudBase 云函数入口：把 HTTP 触发器的 event 适配成 app.mjs 的 req/res
// 这个文件会被构建脚本复制到部署包里，包里同级有 src/ knowledge/ data/
import handle from "./src/app.mjs";
import { sendAppointmentReminders } from "./src/reminders.mjs";

function toReq(event) {
  const headers = {};
  for (const [k, v] of Object.entries(event.headers || {})) headers[k.toLowerCase()] = v;

  let bodyText = event.body || "";
  if (event.isBase64Encoded && bodyText) {
    bodyText = Buffer.from(bodyText, "base64").toString("utf8");
  }
  const bodyBuf = Buffer.from(bodyText, "utf8");

  // queryString → url 查询串
  const qs = new URLSearchParams();
  const query = event.queryStringParameters || event.queryString || {};
  for (const [k, v] of Object.entries(query)) qs.set(k, v);
  let path = event.path || "/";
  // CloudBase HTTP 触发器会把触发路径剥掉（/api/schedule 进来只剩 /schedule），补回来
  if (!path.startsWith("/api")) path = "/api" + (path.startsWith("/") ? path : "/" + path);
  const qstr = qs.toString();
  if (qstr) path += "?" + qstr;

  return {
    method: (event.httpMethod || event.requestContext?.http?.method || "GET").toUpperCase(),
    url: path,
    headers,
    socket: { remoteAddress: headers["x-forwarded-for"] || "" },
    async *[Symbol.asyncIterator]() {
      if (bodyBuf.length) yield bodyBuf;
    },
  };
}

function toRes() {
  return {
    statusCode: 200,
    headers: {},
    _body: "",
    writeHead(code, headers = {}) {
      this.statusCode = code;
      Object.assign(this.headers, headers);
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
    },
    end(body) {
      if (body != null) this._body += Buffer.isBuffer(body) ? body.toString("utf8") : String(body);
    },
    write(chunk) {
      this._body += chunk;
    },
  };
}

export async function main(event, context) {
  // 定时触发器直接跑预约提醒，不走 HTTP 路由
  if (event?.triggerName || event?.TriggerName || event?.Type === "Timer" || event?.type === "Timer") {
    return await sendAppointmentReminders();
  }
  const req = toReq(event);
  const res = toRes();
  try {
    await handle(req, res);
  } catch (e) {
    return {
      statusCode: 500,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ error: String(e.message || e) }),
    };
  }
  return {
    statusCode: res.statusCode,
    headers: res.headers,
    body: res._body,
    isBase64Encoded: false,
  };
}