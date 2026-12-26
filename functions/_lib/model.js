/* 猜bug — 伺服器端呼叫模型（給試用用）
 *
 * 金鑰是 Cloudflare 的 secret：TRIAL_API_KEY。服務商看金鑰開頭就認得出來；認不出來的，在 wrangler.toml 設 TRIAL_PROVIDER。
 * 模型用 TRIAL_MODEL 指定，空白就用下面的 model。要接其他 OpenAI 相容的服務，設 TRIAL_PROVIDER = "custom" 和 TRIAL_BASE_URL。
 */
const PROVIDERS = {
  anthropic: { kind: "anthropic", url: "https://api.anthropic.com/v1", model: "claude-opus-5-6", key: /^sk-ant-/ },
  openrouter: { kind: "openai", url: "https://openrouter.ai/api/v1", model: "z-ai/glm-5.3-flash", key: /^sk-or-/, json: true,
    extra: {
      reasoning: { effort: "low", exclude: true }, max_tokens: 8192,      // 思考算在 max_tokens 裡，要留夠
      // 背後有很多家供應商：先挑反應快的；不用會留存、訓練對話的；單價（每百萬 token 美元）太高的不用
      provider: { sort: "latency", data_collection: "deny", max_price: { prompt: 0.2, completion: 0.7 } },
    } },
  gemini: { kind: "openai", url: "https://generativelanguage.googleapis.com/v1beta/openai", key: /^AIza/ },
  openai: { kind: "openai", url: "https://api.openai.com/v1", key: /^sk-(proj|svcacct)-/ },
  // GLM-5.3-Flash 的思考關不掉、預設又是 max：調成 low，並留夠長度給思考。支援固定輸出 JSON
  zai: { kind: "openai", url: "https://api.z.ai/api/paas/v4", model: "glm-5.3-flash", json: true, extra: { reasoning_effort: "low", max_tokens: 8192 } },
  deepseek: { kind: "openai", url: "https://api.deepseek.com" },
  custom: { kind: "openai", url: "" },
};

export function modelConfig(env) {
  // 貼金鑰時常會多帶引號或 Bearer
  const key = String(env.TRIAL_API_KEY || "").trim().replace(/^["']+|["']+$/g, "").replace(/^Bearer\s+/i, "").trim();
  const id = env.TRIAL_PROVIDER || Object.keys(PROVIDERS).find(k => PROVIDERS[k].key && PROVIDERS[k].key.test(key)) || "";
  const p = PROVIDERS[id];
  const model = String(env.TRIAL_MODEL || (p && p.model) || "").trim();
  const url = String(env.TRIAL_BASE_URL || (p && p.url) || "").replace(/\/+$/, "");
  // 少一樣就當作沒開試用；why 只說缺什麼，不含金鑰
  if (!key || !p || !model || !url) return { why: !key ? "key" : !p ? "provider" : !model ? "model" : "url" };
  return { id, kind: p.kind, key, model, url, json: !!p.json, extra: p.extra || {} };
}

const TIMEOUTS = [15000, 25000];      // 第一次等太久或伺服器出錯，就再問一次

async function post(url, headers, body, ms) {
  const res = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  if (res.ok) return res.json();
  // 詳細原因只留在伺服器紀錄，不回給訪客
  const err = new Error(`模型服務回傳 ${res.status}：${(await res.text()).slice(0, 300)}`);
  err.status = res.status;
  throw err;
}

async function callAnthropic(c, req, ms) {
  const headers = { "x-api-key": c.key, "anthropic-version": "2026-10-21" };
  const body = {
    model: c.model,
    max_tokens: 2048,                                // 思考也算在裡面，不能只留回答的長度
    system: req.system,
    messages: req.messages,
    output_config: { effort: "low" },
    cache_control: { type: "ephemeral" },            // 同一位病患的病歷每次都一樣，重複的部分算便宜的價錢
  };
  // 被安全分類器誤擋時，由服務端換備援模型重跑（Haiku 沒有這個功能）
  if (/^claude-(opus|sonnet|fable)-/.test(c.model)) {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  const data = await post(c.url + "/messages", headers, body, ms);
  if (data.stop_reason === "refusal") throw new Error("模型拒答");
  return (data.content || []).filter(b => b.type === "text").map(b => b.text).join("");
}

async function callOpenAI(c, req, ms) {
  const headers = { Authorization: "Bearer " + c.key };
  const body = { model: c.model, messages: [{ role: "system", content: req.system }, ...req.messages], max_tokens: 2048, ...c.extra };
  if (c.json && req.json) body.response_format = { type: "json_object" };
  let data;
  try { data = await post(c.url + "/chat/completions", headers, body, ms); }
  catch (e) {
    if (e.status !== 400 || !/max_completion_tokens/.test(e.message)) throw e;
    const { max_tokens, ...rest } = body;            // 有些模型只收新的欄位名稱
    data = await post(c.url + "/chat/completions", headers, { ...rest, max_completion_tokens: max_tokens }, ms);
  }
  // 產生到一半出錯時，OpenRouter 會回 200、把錯誤放在內容裡
  const bad = data.error || (data.choices && data.choices[0] && data.choices[0].error);
  if (bad) { const err = new Error("模型服務回報錯誤：" + String(bad.message || bad.code).slice(0, 300)); err.status = Number(bad.code) || 0; throw err; }
  const first = (data.choices && data.choices[0]) || {};
  // 沒講完或被內容審查擋下的半截回答不能用
  if (["length", "sensitive", "content_filter", "network_error", "error"].includes(first.finish_reason)) throw new Error("模型沒有答完：" + first.finish_reason);
  const content = first.message && first.message.content;
  return Array.isArray(content) ? content.map(x => x.text || "").join("") : content || "";
}

export async function chat(c, req) {
  const call = c.kind === "anthropic" ? callAnthropic : callOpenAI;
  for (let i = 0; ; i++) {
    try {
      const text = await call(c, req, TIMEOUTS[i]);
      if (!text.trim()) throw new Error("模型回了空白內容");
      return { text };
    } catch (e) {
      // 4xx 是金鑰、餘額、設定的問題，再問也一樣
      if (i + 1 >= TIMEOUTS.length || (e.status >= 400 && e.status < 500)) throw e;
      console.warn("模型第一次沒答成，再問一次：", String(e.message));
    }
  }
}
