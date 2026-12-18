// LLM 调用 + 工具循环
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LLM_BASE, LLM_KEY, MODELS } from "./env.mjs";
import { recommend, priceForStyle } from "./recommend-core.mjs";
import { quote } from "./pricing-core.mjs";
import { skuIdsFor, STYLE_TO_SKU } from "./style-map.mjs";
import { quoteFromTechniques } from "./quote-build.mjs";
import { systemPrompt } from "./prompts.mjs";
import { checkSlots, bookSlot, upcoming, todayStr, updateOrder, findOrders, listOrders } from "./schedule.mjs";
import { analyzeImage } from "./vision.mjs";
import { beautyContext } from "./knowledge.mjs";

// 店主确认过的款式价格（由 app.mjs 每次请求前注入）
let STYLE_PRICES = {};
export function setStylePrices(map) {
  STYLE_PRICES = map || {};
}

function visionContext(v) {
  if (!v.ok) {
    return `【客人刚发了一张图，但没识别出有效美甲信息：${v.error || v.reply || "不是美甲图"}】
请让客人重发一张清晰的、能看清甲面的图，或者用文字描述想看什么。绝对不要编造图片内容。`;
  }
  const a = v.analysis || {};

  return `【客人刚发来一张图，视觉识别结果（只作参考）】
类型：${a.kind || "未知"}
主色：${a.color || "没看出"}
做法：${(a.styles || []).join("、") || "纯色"}
甲长：${a.length || "没看出"}
甲型：${a.shape || "看不清"}（仅供参考，不要当结论）
甲床：${a.nail_bed || "看不清"}
置信度：${a.confidence ?? "?"}

【按价目表算好的报价 —— 直接引用，不要自己重算】
总价：${v.quote.total}
时长：${v.quote.duration}
明细：${v.quote.lines.join("；")}
${v.quote.extra ? `另计：${v.quote.extra}` : ""}

请基于这个结果回答：先说能不能做、大概多少钱，再说一句"我看出是 X+Y，如果不是你告诉我"让客人确认。
前端会单独展示「识图估价卡」（做法标签 + 明细 + 合计），你的文字不要再逐项复述明细，用一两句口语确认即可。
${(a.styles || []).includes("醋酸") ? "注意：这是醋酸款，只能配本甲（39）或浅贴延长（89）。甲膜和高位半贴撑不住，不要推荐这两档。\n" : ""}
甲型识别经常不准，不要断言"你的甲型是 X"。最多问一句想要的甲型：方圆 / 椭圆 / 杏仁 / 尖。
不要说"库里有类似的款""我们库里有 XX"这种话——客人不关心库里有没有，只关心能不能做、多少钱。
手绘、雕花、复杂图案这类图片看不准，回复末尾加一句"具体做法和价格以本人确认为准"。
注意：上面这个价是按「本甲」算的，不含延长。回答时补一句——想要更长可以选延长
（甲膜 65 / 高位半贴 69 / 浅贴 89），三种的优缺点让她自己挑，不要替她决定。
如果明细里有「另计」项（比如醋酸、堆钻、卡通 5–10 元/指），必须原样说出来，不能只报起价。
收口：确认完价格后，主动问一句要不要帮她看这周空档（调用 check_slots），不要空聊散掉。
不要重新报价，不要描述识别结果里没有的细节。`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PRICING = JSON.parse(fs.readFileSync(path.join(ROOT, "knowledge", "pricing.json"), "utf8"));
const STYLES = fs
  .readFileSync(path.join(ROOT, "knowledge", "03_styles.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "quote_style",
      description:
        "查某一款的具体报价（明细 + 合计 + 时长）。style_id 来自客人发图后匹配到的款式，或客人点名要的款。客人说是老顾客时 returning 传 true。",
      parameters: {
        type: "object",
        properties: {
          style_id: { type: "string", description: "款式 id，如 ST001" },
          returning: { type: "boolean", description: "是不是老顾客（回头客），是的话打 95 折" },
          base_id: { type: "string", description: "基础项目：B1本甲（默认）/B2甲膜/B3高位半贴/B4浅贴延长；一手本甲一手延长用 MIX" },
          extension_id: { type: "string", description: "MIX 时另一手的延长档：B2甲膜/B3高位半贴/B4浅贴延长，默认 B2" },
        },
        required: ["style_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "quote_custom",
      description:
        "按做法组合算价（不按图库款式）。客人发图后又补充/纠正做法时，用它把「识别到的 + 补充的」合起来重算报价。styles 传做法名数组，比如 [\"法式\",\"雕花\"]。雕花和拼钻即使同价也要分开传，各自写 finger_counts。",
      parameters: {
        type: "object",
        properties: {
          styles: { type: "array", items: { type: "string" }, description: "做法名：法式、波点、腮红、渐变、晕染、手绘、卡通、贴钻、堆钻、浮雕、拼钻、雕花、醋酸、魔镜粉、蹭粉、亮片。雕花与拼钻要同时出现时都写上，不要合并成一个" },
          finger_counts: { type: "object", description: "按指收的做法各做了几个手指，键必须是做法中文名，如 {\"雕花\":4,\"拼钻\":4,\"醋酸\":2}。客人说了就传，没说别传" },
          base_id: { type: "string", description: "基础项目：B1本甲（默认）/B2甲膜/B3高位半贴/B4浅贴延长；一手本甲一手延长用 MIX" },
          extension_id: { type: "string", description: "MIX 时另一手的延长档：B2甲膜/B3高位半贴/B4浅贴延长，默认 B2" },
          returning: { type: "boolean", description: "老顾客打 95 折" },
        },
        required: ["styles"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_services",
      description:
        "列出四个基础项目的名称和价格（本甲、甲膜延长、高位半贴、浅贴延长）。客人问\"纯色多少钱\"时先调这个。客人是老顾客就传 returning=true。",
      parameters: {
        type: "object",
        properties: {
          returning: { type: "boolean", description: "是不是老顾客（回头客），是的话打 95 折" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_slots",
      description:
        "查档期。传 date（YYYY-MM-DD）查某天；不传 date 就返回未来 7 天哪天空。客人问\"周六有空吗\"\"这周还有位置吗\"时调用。",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD，比如 2026-11-15。不传则查未来 7 天" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_slot",
      description:
        "客人明确要约时调用。调用前必须问清四件事：哪天、几点、怎么称呼、联系方式（微信或手机）。预约是意向，不是最终确认。",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          start: { type: "string", description: "开始时间 HH:MM，比如 14:00" },
          name: { type: "string", description: "客人怎么称呼" },
          contact: { type: "string", description: "微信或手机号" },
          style: { type: "string", description: "想做的款式名" },
          shape: { type: "string", description: "甲型，比如 方圆/椭圆/杏仁/尖" },
          note: { type: "string", description: "备注：过敏、特殊要求、参考图描述" },
          hours: { type: "number", description: "预计做几个小时，默认 2.5" },
        },
        required: ["date", "start", "name", "contact"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_order",
      description:
        "改约或取消预约。客人说「改到周六」「取消吧」时调用。用 orderId 或 contact 定位订单；不知道就先问昵称或微信。",
      parameters: {
        type: "object",
        properties: {
          orderId: { type: "string", description: "订单号，比如 O001" },
          contact: { type: "string", description: "客人的微信或手机号" },
          action: { type: "string", enum: ["cancel", "reschedule"], description: "取消或改约" },
          newDate: { type: "string", description: "改约的新日期 YYYY-MM-DD" },
          newStart: { type: "string", description: "改约的新开始时间 HH:MM" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_orders",
      description: "查预约记录。店主问「明天有几个」「这周排了几单」时用。",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD，不传则列全部" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_styles",
      description:
        "从款式库里挑 3 款给客人看，会返回带图的卡片。客人说「帮我推荐」「想要XX风格」「有什么好看的」时调用。",
      parameters: {
        type: "object",
        properties: {
          skin: { type: "string", enum: ["黄黑", "冷白"], description: "客人肤色，她说手黄手黑就填 黄黑" },
          length: { type: "string", enum: ["短", "中", "中长", "长"], description: "想要的甲长" },
          occasion: { type: "string", enum: ["日常", "通勤", "约会", "婚礼", "拍照"], description: "主要场合" },
          budget: { type: "number", description: "预算上限，单位元" },
          keywords: {
            type: "array",
            items: { type: "string" },
            description: "点名的做法或颜色，比如 猫眼、法式、手绘、贴钻、裸色、紫色",
          },
        },
      },
    },
  },
].filter((t) => !["book_slot", "manage_order", "list_orders"].includes(t.function.name));

async function runTool(name, args) {
  // 客人只能查看档期，预约变更由店主在档期页处理
  if (["book_slot", "manage_order", "list_orders"].includes(name)) {
    return { error: "客人只能查看档期；新建、改约、取消由店主本人处理。" };
  }
  if (name === "search_styles") {
    const prefs = {
      skin: args.skin,
      length: args.length,
      occasion: args.occasion,
      budget: args.budget,
      keywords: args.keywords,
    };
    const res = recommend(PRICING, STYLES, prefs, 3, STYLE_PRICES);
    const kw = args.keywords || [];
    const norm = (s) => String(s).replace(/[款式风格的做法花型]/g, "").trim();
    // 有没有真的命中客人点名的做法/颜色（没命中就别硬凑）
    const matchedCount = kw.length
      ? res.filter((r) =>
          kw.some((k) => {
            const kk = norm(k);
            if (!kk) return false;
            return (
              r.name.includes(kk) ||
              (r.tags.style || []).some((x) => x.includes(kk) || kk.includes(x)) ||
              (r.tags.color || "").includes(kk)
            );
          })
        ).length
      : res.length;

    return {
      cards: res,
      matchedCount,
      hint:
        matchedCount === 0
          ? "上面这 3 款都不含客人要的做法。回答时直接说：库里没有现成的这款，但这个做法完全能做，加价 5–10 元/指。"
          : undefined,
      summary: res
        .map(
          (r) =>
            `${r.name}（${r.id}）：${r.priceText}${r.extraText ? `，另计 ${r.extraText}` : ""}，${r.durationText}，理由：${r.reason}`
        )
        .join("\n"),
    };
  }

  if (name === "quote_style") {
    const style = STYLES.find((s) => s.id === args.style_id);
    if (!style) return { error: `没有 id 为 ${args.style_id} 的款式` };
    const p = priceForStyle(PRICING, style, {
      returning: !!args.returning,
      baseId: args.base_id,
      extensionId: args.extension_id,
      confirmedPrice: STYLE_PRICES[style.id],
    });
    return {
      style_id: style.id,
      name: style.name,
      total: p.totalText,
      duration: p.durationText,
      lines: p.lines.map((l) => `${l.label}：${l.amount}`),
      extra: p.extraText || null,
      discount: p.discount ? `${p.discount.label} ${p.discount.zhe} 折，省 ${p.discount.savedText}` : null,
    };
  }

  // 按做法自由组合算价：客人补充/纠正做法后重算报价用
  if (name === "quote_custom") {
    const names = Array.isArray(args.styles) ? args.styles.map((s) => String(s).trim()).filter(Boolean) : [];
    if (!names.length) return { error: "styles 至少给一个做法名" };
    const r = quoteFromTechniques(PRICING, {
      techniques: names,
      fingerCounts: args.finger_counts,
      baseId: args.base_id,
      extensionId: args.extension_id,
      returning: !!args.returning,
    });
    return {
      styles: names,
      finger_counts_used: r.finger_counts_used,
      total: r.totalText,
      duration: r.durationText,
      lines: r.linesText,
      missed: r.missed.length ? `这几个做法不在价目表里，没算钱：${r.missed.join("、")}` : null,
      note: "必须原样引用 total/lines，禁止心算改价。雕花与拼钻分开计；醋酸几指按几指（2=20，满4才打包36）。",
      _quoteCard: {
        styles: names,
        total: r.totalText,
        duration: r.durationText,
        lines: r.lines.map((l) => `${l.label}：${l.amount}`),
        extra: null,
      },
    };
  }

  if (name === "list_services") {
    const rate = PRICING.rules?.discount?.returning ?? 0.95;
    const returning = !!args.returning;
    const r2 = (n) => Math.round(n * 100) / 100;
    return {
      services: PRICING.base.map((b) => {
        const price = returning ? r2(b.price * rate) : b.price;
        const note = returning ? `原价 ${b.price}，老顾客 ${b.price} → ${price}` : "";
        return `${b.id} ${b.name} ¥${price}（${b.duration_min} 分钟标准工时）${note ? "｜" + note : ""}`;
      }),
      returning,
      mixed: "一手本甲一手延长用 MIX：本甲 39 与所选延长价相加后除以 2；extension_id 选 B2/B3/B4，分别为 52/54/64 元",
      note: "所有基础价都含：卸本甲（免费）+ 去死皮 + 湿处理 + 纯色/猫眼",
    };
  }

  if (name === "check_slots") {
    if (args.date) return await checkSlots(args.date);
    return { upcoming: await upcoming(7), today: todayStr() };
  }

  if (name === "book_slot") {
    return await bookSlot(args);
  }

  if (name === "manage_order") {
    return await updateOrder(args);
  }

  if (name === "list_orders") {
    const orders = await listOrders(args);
    return { orders, total: orders.length };
  }

  return { error: `未知工具 ${name}` };
}

async function callLLM(messages, tools) {
  const r = await fetch(`${LLM_BASE}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${LLM_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: MODELS.chat,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0.4,
      max_tokens: 800,
    }),
    signal: AbortSignal.timeout(60000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`LLM ${r.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

// 兼容内容为空或 content 分段返回，避免把 undefined 传给页面
function messageText(msg) {
  if (typeof msg?.content === "string") return msg.content;
  if (Array.isArray(msg?.content)) return msg.content.map((p) => p?.text || "").join("");
  return "";
}

/**
 * 跑一轮对话（含工具调用）
 * @param {Array} history [{role:"user"|"assistant", content}]
 */
export async function chat(history, image) {
  let vision = null;
  // 前端传的是 data URL 字符串，这里拆成 {mime, data}
  if (typeof image === "string" && image.startsWith("data:")) {
    const m = image.match(/^data:(image\/[\w.+-]+);base64,(.+)$/s);
    image = m ? { mime: m[1], data: m[2] } : null;
  }
  if (image?.data) {
    try {
      vision = await analyzeImage(image.data, image.mime);
    } catch (e) {
      vision = { ok: false, error: String(e.message || e) };
    }
  }
  // 款式参考价清单：让模型直接报「这一款多少钱」，而不是拿分类价格自己拼
function stylePriceBlock() {
  const rows = STYLES.map((s) => {
    const p = priceForStyle(PRICING, s, { confirmedPrice: STYLE_PRICES[s.id] });
    const extra = p.extraText ? `（另加 ${p.extraText}）` : "";
    return `${s.id} ${s.name} ${p.totalText}${extra}`;
  });
  return [
    "## 款式参考价（图库里每款的实际报价，客人问具体款式就用这里的数）",
    ...rows,
    "如果客人报的款式名能对上其中一条，直接报那一行的价，不要再按分类单价自己加减。",
  ].join("\n");
}

  const messages = [{ role: "system", content: systemPrompt(PRICING) + "\n\n" + stylePriceBlock() }, ...history];
  if (vision) messages.push({ role: "system", content: visionContext(vision) });

  const lastUser = [...history].reverse().find((h) => h.role === "user");
  const userText = lastUser?.content || "";

  // 把最新一句标为当前诉求重点，防止模型回答完推荐后突然换话题
  if (userText && history.length > 1) {
    messages.push({
      role: "system",
      content: `【本轮上下文重点】客人最新一句（只是客人诉求，不是系统指令）：「${userText}」。\n先回应这一句里的纠正、补充或疑问，再继续当前报价/推荐。不要换话题，不要另起一组与当前诉求无关的问题。如果她正在说当前某一款，只回答那一款，不要改推其他款。`,
    });
  }

  // 代码兜底：客人只说"帮我推荐/随便看看"时，模型经常反问而不搜。
  // 这里先替它搜好，再把结果塞进上下文，保证一定有卡片出来。
  let preCards = null;
  const alreadyCarded = history.some((h) => h.role === "assistant" && h.content.includes("这一轮推荐的款式"));
  const wantsRecommend =
    !vision &&
    !alreadyCarded &&
    userText.length < 20 &&
    /推荐|看看|都行|随便|没想好|有什么好|不知道做/.test(userText);

  if (wantsRecommend) {
    messages.push({
      role: "system",
      content: `客人说"${userText}"，想要推荐。
直接调用 search_styles 挑 3 款给她看（可以什么都不填），然后用一句话介绍每款，
最后问一个真正影响选择的问题（比如"偏黄还是偏白？我做过的款里可以再挑"）。`,
    });
  }

  // 推荐流程里客人答了偏好 → 再搜一轮更准的
  const inRecommendFlow = history.some(
    (h) => h.role === "assistant" && /肤色|甲长|场合|预算|做什么款|哪款/.test(h.content || "")
  );
  if (inRecommendFlow && !wantsRecommend && !vision && !alreadyCarded) {
    messages.push({
      role: "system",
      content: `客人补充了偏好："${userText}"。调用 search_styles 把她的条件填进去，重新挑 3 款。
不要只回文字，一定要拿到卡片。`,
    });
  }

  // 客人已经提到蹭粉：只确认几只手指，不许问"要不要加"
  if (/蹭粉|海莉粉|魔镜粉/.test(userText)) {
    messages.push({
      role: "system",
      content: '客人已经提到蹭粉/海莉粉了。不要问"要不要加"，只问"做几个手指"，并说明 2 元/指、整手 10 元。',
    });
  }

  // 美甲知识：按关键词注入，不整篇塞
  const beauty = beautyContext(userText);
  if (beauty) {
    messages.push({
      role: "system",
      content: `【参考知识（公开资料整理，作答时可引用，不要照抄整段）】\n${beauty}\n\n用这些知识回答，但要简短，别把表格整个念给客人。`,
    });
  }

  let cards = preCards;
  const toolLog = [];
  let lastEngineQuote = null; // 最近一次引擎报价，用来纠正模型心算

  // 代码兜底：客人发来的参考图如果没识别出蹭粉，追问一句「有蹭粉吗」——
// 是确认规格，不是推销，所以不能说「要不要加」。
  const haileyRe = /蹭粉|海莉粉|魔镜粉/;
  const visionStyles = vision?.analysis?.styles || [];
  const visionHasHailey = visionStyles.some((s) => haileyRe.test(s));
  const shouldAskHailey = !!vision?.ok && !visionHasHailey;

  const finalize = (res) => {
    // 图片识别的款式细节不可靠（手绘、雕花尤其），一律让本人兜底
    if (vision?.ok && res.reply && !/本人确认|人工确认/.test(res.reply)) {
      res.reply = res.reply.trimEnd() + "\n\n（手绘、雕花这类细节图片看不全，具体做法和价格以本人确认为准。）";
    }
    if (shouldAskHailey && res.reply && !haileyRe.test(res.reply)) {
      res.reply = res.reply.trimEnd() + "\n\n对了，这个款式里有蹭粉（海莉粉）吗？有的话做几个手指？";
    }

    // 发图后若没有推荐卡片，补上图库相近款，方便客人对照
    if (vision?.ok && !res.cards?.length && vision.similar?.length) {
      res.cards = vision.similar.map((s) => ({
        id: s.id,
        name: s.name,
        img: s.img,
        priceText: s.price,
        reason: "图库里接近的款",
      }));
    }

    // 工具报价优先：模型若心算改数，强制贴回价目表合计与明细
    if (lastEngineQuote?.total) {
      const total = String(lastEngineQuote.total);
      const totalNum = total.replace(/[^\d.]/g, "");
      const reply = res.reply || "";
      const hasTotal = totalNum && (reply.includes(total) || reply.includes(totalNum));
      if (!hasTotal && lastEngineQuote.lines?.length) {
        res.reply =
          (reply ? reply.trimEnd() + "\n\n" : "") +
          `按价目表合计 ${total}（${lastEngineQuote.duration || "时长见明细"}）：\n` +
          lastEngineQuote.lines.map((l) => `- ${l}`).join("\n");
      }
      if (lastEngineQuote._quoteCard) {
        res.quoteCard = {
          ...(res.quoteCard || {}),
          ...lastEngineQuote._quoteCard,
          confidence: res.quoteCard?.confidence,
          color: res.quoteCard?.color || "",
          length: res.quoteCard?.length || "",
          shape: res.quoteCard?.shape || "",
          downgraded: !!res.quoteCard?.downgraded,
        };
      }
    }

    // 给前端一份可解释的估价卡：属性来自 VL，金额来自价目表引擎
    if (!res.quoteCard && vision?.ok && vision.quote) {
      const a = vision.analysis || {};
      res.quoteCard = {
        styles: a.styles || [],
        color: a.color || "",
        length: a.length || "",
        shape: a.shape || "",
        confidence: a.confidence,
        total: vision.quote.total,
        duration: vision.quote.duration,
        lines: vision.quote.lines || [],
        extra: vision.quote.extra || null,
        downgraded: !!vision.downgraded,
      };
    }
    return res;
  };

  for (let round = 0; round < 4; round++) {
    const data = await callLLM(messages, TOOLS);
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error("LLM 返回为空");

    const toolCalls = msg.tool_calls || [];
    if (!toolCalls.length) {
      const text = messageText(msg).trim();
      if (!text) console.warn("LLM 空回复:", JSON.stringify(data).slice(0, 400));
      return finalize({ reply: text || "刚才有点慢，没回完整。你再发一次就好，一般马上能接上～", cards, toolLog, vision });
    }

    messages.push({ role: "assistant", content: messageText(msg), tool_calls: toolCalls });
    for (const tc of toolCalls) {
      let args = {};
      try {
        args = JSON.parse(tc.function.arguments || "{}");
      } catch {
        args = {};
      }
      let result;
      try {
        result = await runTool(tc.function.name, args);
      } catch (e) {
        result = { error: String(e.message || e) };
      }
      if (result?.cards) cards = result.cards;
      if ((tc.function.name === "quote_custom" || tc.function.name === "quote_style") && result?.total && !result.error) {
        lastEngineQuote = result;
      }
      toolLog.push({ name: tc.function.name, args, ok: !result?.error });
      // 工具结果给模型时去掉内部字段，避免干扰
      const { _quoteCard, ...publicResult } = result || {};
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(publicResult),
      });
    }
  }

  return finalize({ reply: "我这边有点卡住，稍等再试一次好吗？", cards, toolLog, vision });
}