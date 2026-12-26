/* 猜bug — 模型接口（沿用夜汐鎮的 llm.js）
 *
 * 整個網頁只透過 LLM.chat() 跟模型說話。要換服務商、接自己的後端，
 * 只需要改這個檔案（或在「接上 AI」裡選「自訂相容 API」）。
 *
 *   const { text, usage } = await LLM.chat({
 *     system: "系統提示",
 *     messages: [{ role: "user", content: "…" }],
 *     maxTokens: 500,
 *   });
 *
 * 金鑰只存在這台裝置的瀏覽器，請求直接從瀏覽器送到服務商，不經過任何中介。
 */
(function (global) {
  "use strict";

  const PROVIDERS = {
    openrouter: {
      name: "OpenRouter", kind: "openai", url: "https://openrouter.ai/api/v1",
      defaultModel: "google/gemini-4-argon", modelHint: "例如：google/gemini-4-argon",
      keyHint: "sk-or-…",
    },
    anthropic: {
      name: "Anthropic（Claude）", kind: "anthropic", url: "https://api.anthropic.com/v1",
      defaultModel: "claude-opus-5-6", modelHint: "例如：claude-opus-5-6",
      keyHint: "sk-ant-…",
      note: "這個遊戲用小模型就夠了，想省一點可以填 claude-haiku-5-5。",
    },
    openai: {
      name: "OpenAI", kind: "openai", url: "https://api.openai.com/v1",
      defaultModel: "", modelHint: "按「載入模型清單」選擇", keyHint: "sk-…",
    },
    gemini: {
      name: "Google Gemini", kind: "openai", url: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "", modelHint: "按「載入模型清單」選擇", keyHint: "AIza…",
    },
    deepseek: {
      name: "DeepSeek", kind: "openai", url: "https://api.deepseek.com",
      defaultModel: "", modelHint: "按「載入模型清單」選擇", keyHint: "sk-…",
    },
    custom: {
      name: "自訂相容 API", kind: "openai", url: "",
      defaultModel: "", modelHint: "模型 ID", keyHint: "金鑰（本機橋接器可填 local-agent）",
      note: "任何 OpenAI 相容的 /chat/completions 都可以，例如本機 agent 橋接器 http://127.0.0.1:8805/v1。",
    },
  };
  const PROVIDER_IDS = Object.keys(PROVIDERS);

  const CFG_KEY = "caibug-llm-config";
  const KEYS_KEY = "caibug-llm-keys";

  function blankConfig() {
    const providers = {};
    for (const id of PROVIDER_IDS) {
      providers[id] = { baseUrl: PROVIDERS[id].url, model: PROVIDERS[id].defaultModel, simModel: "" };
    }
    return { v: 1, active: "openrouter", remember: false, temperature: 0.9, effort: "low", providers };
  }

  function readJSON(store, key) {
    try { return JSON.parse(store.getItem(key) || "null"); } catch (e) { return null; }
  }

  let config = blankConfig();
  let keys = {};

  function load() {
    const saved = readJSON(localStorage, CFG_KEY);
    config = blankConfig();
    if (saved && saved.providers) {
      if (PROVIDER_IDS.includes(saved.active)) config.active = saved.active;
      config.remember = Boolean(saved.remember);
      if (Number.isFinite(saved.temperature)) config.temperature = saved.temperature;
      if (["low", "medium", "high"].includes(saved.effort)) config.effort = saved.effort;
      for (const id of PROVIDER_IDS) Object.assign(config.providers[id], saved.providers[id] || {});
    }
    keys = readJSON(config.remember ? localStorage : sessionStorage, KEYS_KEY) || {};
  }

  function save() {
    localStorage.setItem(CFG_KEY, JSON.stringify(config));
    // 沒勾「記住」：金鑰只留到關閉分頁
    localStorage.removeItem(KEYS_KEY);
    sessionStorage.removeItem(KEYS_KEY);
    (config.remember ? localStorage : sessionStorage).setItem(KEYS_KEY, JSON.stringify(keys));
  }

  function current() {
    const id = config.active;
    const p = config.providers[id];
    return {
      id, meta: PROVIDERS[id],
      baseUrl: (p.baseUrl || PROVIDERS[id].url || "").trim().replace(/\/+$/, ""),
      model: (p.model || "").trim(),
      simModel: (p.simModel || "").trim(),
      apiKey: (keys[id] || "").trim(),
    };
  }

  function urlProblem(url) {
    if (!url) return "還沒填 API 網址。";
    let u;
    try { u = new URL(url); } catch (e) { return "API 網址格式不對。"; }
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
      return "API 網址要用 https（只有連回自己電腦的 http://127.0.0.1 例外）。";
    }
    return "";
  }

  function ready() {
    const c = current();
    return Boolean(c.apiKey && c.model && !urlProblem(c.baseUrl));
  }

  function notReadyReason() {
    const c = current();
    if (!c.apiKey) return "還沒填 API Key。";
    if (!c.model) return "還沒選模型。";
    return urlProblem(c.baseUrl);
  }

  /* ---------------- 用量統計 ---------------- */
  const usage = { calls: 0, input: 0, output: 0, errors: 0 };
  const listeners = new Set();
  function emit() { for (const fn of listeners) { try { fn(usage); } catch (e) { /* 顯示用，失敗不影響模擬 */ } } }

  /* ---------------- 排隊：同時最多兩個請求 ---------------- */
  const MAX_PARALLEL = 2;
  let running = 0;
  const waiting = [];
  function schedule(job, priority) {
    return new Promise((resolve, reject) => {
      const item = { job, resolve, reject };
      if (priority) waiting.unshift(item); else waiting.push(item);
      pump();
    });
  }
  function pump() {
    while (running < MAX_PARALLEL && waiting.length) {
      const item = waiting.shift();
      running++;
      item.job().then(item.resolve, item.reject).finally(() => { running--; pump(); });
    }
  }
  function pending() { return running + waiting.length; }

  /* ---------------- 錯誤訊息 ---------------- */
  class LLMError extends Error {
    constructor(message, status) { super(message); this.name = "LLMError"; this.status = status || 0; }
  }

  async function explain(res) {
    let detail = "";
    try {
      const body = await res.json();
      detail = (body.error && (body.error.message || body.error.type)) || body.message || "";
    } catch (e) { /* 回應不是 JSON */ }
    const s = res.status;
    let lead = `服務商回傳 ${s}`;
    if (s === 401 || s === 403) lead = "金鑰無效或沒有權限";
    else if (s === 402) lead = "帳戶餘額不足";
    else if (s === 404) lead = "找不到這個模型或網址";
    else if (s === 429) lead = "請求太頻繁或額度用完";
    else if (s >= 500) lead = "服務商暫時無法回應";
    return new LLMError(detail ? `${lead}：${detail}` : `${lead}。`, s);
  }

  /* ---------------- OpenAI 相容 ---------------- */
  // 有些模型不收 max_tokens（要 max_completion_tokens）或不收 temperature；
  // 被退回一次之後記住，之後就照它要的格式送。
  const quirks = new Map();
  async function callOpenAI(c, model, req) {
    const messages = [];
    if (req.system) messages.push({ role: "system", content: req.system });
    for (const m of req.messages) messages.push({ role: m.role, content: m.content });
    // 上限給寬一點：會思考的模型把思考也算在這個數字裡，太小會回空白
    const cap = Math.max(2048, (req.maxTokens || 1024) * 3);
    const key = c.id + "|" + model;
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      const q = quirks.get(key) || {};
      const body = { model, messages };
      body[q.completionTokens ? "max_completion_tokens" : "max_tokens"] = cap;
      if (!q.noTemperature && Number.isFinite(config.temperature)) body.temperature = config.temperature;
      res = await fetch(c.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.apiKey },
        body: JSON.stringify(body),
        signal: req.signal,
      });
      if (res.status !== 400) break;
      const text = await res.clone().text();
      if (!q.completionTokens && /max_tokens/.test(text) && /max_completion_tokens/.test(text)) quirks.set(key, Object.assign(q, { completionTokens: true }));
      else if (!q.noTemperature && /temperature/.test(text)) quirks.set(key, Object.assign(q, { noTemperature: true }));
      else break;
    }
    if (!res.ok) throw await explain(res);
    const data = await res.json();
    const choice = data.choices && data.choices[0];
    const content = choice && choice.message && choice.message.content;
    const text = Array.isArray(content) ? content.map(p => p.text || "").join("") : (content || "");
    if (!text.trim()) throw new LLMError("模型回了空白內容（可能被內容政策擋下，或輸出長度不夠）。");
    const u = data.usage || {};
    return { text, usage: { input: u.prompt_tokens || 0, output: u.completion_tokens || 0 } };
  }

  /* ---------------- Anthropic Messages API ----------------
   * 新一代 Claude 不接受 temperature，也不能關閉思考；用 effort 控制深度。
   * 思考的 token 也算在 max_tokens 內，所以上限要給寬一點。 */
  async function callAnthropic(c, model, req) {
    const headers = {
      "Content-Type": "application/json",
      "x-api-key": c.apiKey,
      "anthropic-version": "2026-10-21",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    const body = {
      model,
      max_tokens: Math.max(4096, (req.maxTokens || 1024) * 4),
      messages: req.messages.map(m => ({ role: m.role, content: m.content })),
      output_config: { effort: config.effort || "low" },
    };
    if (req.system) body.system = req.system;
    // 被安全分類器擋下時，由服務端自動改用備援模型重跑（Haiku 不支援）
    if (/claude-(opus|sonnet|fable|mythos)-/.test(model)) {
      headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
      body.fallbacks = "default";
    }
    const res = await fetch(c.baseUrl + "/messages", {
      method: "POST", headers, body: JSON.stringify(body), signal: req.signal,
    });
    if (!res.ok) throw await explain(res);
    const data = await res.json();
    if (data.stop_reason === "refusal") throw new LLMError("模型拒絕了這個請求（安全分類器）。換個說法，或換一個模型。");
    const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("");
    if (!text.trim()) {
      throw new LLMError(data.stop_reason === "max_tokens" ? "模型還沒寫完就到長度上限了。" : "模型回了空白內容。");
    }
    const u = data.usage || {};
    return { text, usage: { input: u.input_tokens || 0, output: u.output_tokens || 0 } };
  }

  /* ---------------- 對外：chat ---------------- */
  function chat(req) {
    const reason = notReadyReason();
    if (reason) return Promise.reject(new LLMError(reason));
    const c = current();
    const model = req.tier === "sim" && c.simModel ? c.simModel : c.model;
    const call = c.meta.kind === "anthropic" ? callAnthropic : callOpenAI;
    return schedule(async () => {
      try {
        const out = await call(c, model, req);
        usage.calls++; usage.input += out.usage.input; usage.output += out.usage.output;
        return out;
      } catch (err) {
        if (err.name !== "AbortError") usage.errors++;
        if (err instanceof TypeError) {
          throw new LLMError("連不到服務商。檢查網路、API 網址，或這個服務商是否允許瀏覽器直連。");
        }
        throw err;
      } finally { emit(); }
    }, req.tier !== "sim");
  }

  async function listModels() {
    const c = current();
    const bad = urlProblem(c.baseUrl);
    if (bad) throw new LLMError(bad);
    if (!c.apiKey && c.id !== "openrouter") throw new LLMError("先填 API Key 才能載入模型清單。");
    const headers = c.meta.kind === "anthropic"
      ? { "x-api-key": c.apiKey, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" }
      : (c.apiKey ? { Authorization: "Bearer " + c.apiKey } : {});
    let res;
    try { res = await fetch(c.baseUrl + "/models", { headers }); }
    catch (e) { throw new LLMError("連不到服務商，無法載入模型清單。"); }
    if (!res.ok) throw await explain(res);
    const data = await res.json();
    const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
    return list.map(m => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean).sort();
  }

  /* 模型有時會把 JSON 包在 ```json 或前後多說幾句；盡量把它挖出來。 */
  function parseJSON(text) {
    if (!text) return null;
    let t = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    try { return JSON.parse(t); } catch (e) { /* 往下找大括號 */ }
    const start = t.search(/[{[]/);
    if (start < 0) return null;
    const open = t[start], close = open === "{" ? "}" : "]";
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < t.length; i++) {
      const ch = t[i];
      if (inStr) {
        if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        try { return JSON.parse(t.slice(start, i + 1)); } catch (e) { return null; }
      }
    }
    return null;
  }

  load();

  global.LLM = {
    PROVIDERS, PROVIDER_IDS,
    get config() { return config; },
    get keys() { return keys; },
    current, ready, notReadyReason, urlProblem,
    save, load,
    setKey(id, value) { keys[id] = String(value || "").trim(); },
    chat, listModels, parseJSON, pending,
    usage,
    onUsage(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    LLMError,
  };
})(window);
