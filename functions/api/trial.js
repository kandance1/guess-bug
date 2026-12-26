/* 猜bug — AI 試用（Cloudflare Pages Function ＋ D1）
 *
 * 沒有自己金鑰的訪客，前幾位病患由站長的金鑰付費、AI 扮演；用完就回到內建劇本。
 *
 *   GET  /api/trial   → { on, max, left, used: ["sw:1", …] }；沒開的時候是 { on: false, why }，why 是缺了哪一項設定
 *   POST /api/trial   { dept, no, msgs, text }  → { reply, verdict, left, used }
 *                     不給用的時候回 { code }：off 沒開、used 位數用完、full 這位問太多次、busy 今天名額滿了、fail 模型沒回應（upstream 是服務商回的狀態碼）
 *
 * 網頁只能指定「哪一位病患、問了什麼」，提示詞由這裡組，所以這個網址不能拿來當一般的 AI 用。
 * 上限寫在 wrangler.toml 的 [vars]。訪客用隨機編號的 cookie 認；IP 只存加鹽雜湊，隔天就刪。
 */
import Engine from "../../js/engine.js";
import SW from "../../js/puzzles-sw.js";
import HW from "../../js/puzzles-hw.js";
import { modelConfig, chat } from "../_lib/model.js";

const BANK = { sw: SW, hw: HW };
const COOKIE = "caibug_trial";
const DAY = 86400000;
const MAX_BYTES = 80 * 1024;
const num = (v, d) => (Number.isFinite(Number(v)) && String(v || "").trim() !== "" ? Math.max(0, Math.floor(Number(v))) : d);

function json(status, data, headers) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}
function visitor(request) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{32})(?:;|$)`));
  return m ? m[1] : "";
}
const casesOf = async (db, vid) => (vid ? (await db.prepare("SELECT kase FROM trial_case WHERE vid = ?").bind(vid).all()).results.map(r => r.kase) : []);

// 計數器加一；已經到上限就不加，回 false。一句 SQL 做完，同時來很多個也不會超過
async function take(db, k, max, exp) {
  if (max <= 0) return false;
  const r = await db.prepare("INSERT INTO trial_count (k, n, exp) VALUES (?1, 1, ?3) ON CONFLICT (k) DO UPDATE SET n = n + 1 WHERE n < ?2").bind(k, max, exp).run();
  return r.meta.changes > 0;
}
const giveBack = (db, k) => db.prepare("UPDATE trial_count SET n = n - 1 WHERE k = ? AND n > 0").bind(k).run();

async function ipHash(secret, ip, day) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const buf = await crypto.subtle.sign("HMAC", key, enc.encode(`${day}|${ip}`));
  return Array.from(new Uint8Array(buf).slice(0, 16), b => b.toString(16).padStart(2, "0")).join("");
}

function cleanMsgs(list) {
  return (Array.isArray(list) ? list : []).slice(-40)
    .filter(m => m && (m.r === "u" || m.r === "p") && typeof m.t === "string")
    .map(m => ({ r: m.r, t: m.t.slice(0, m.r === "u" ? 300 : 1200), v: ["correct", "close"].includes(m.v) ? m.v : "none" }));
}

export async function onRequest({ request, env, waitUntil }) {
  const db = env.TRIAL, model = modelConfig(env);
  const max = num(env.TRIAL_CASES, 3);
  const off = !db ? "db" : !max ? "cases" : model.why || "";
  const vid = visitor(request);

  if (request.method === "GET") {
    if (off) return json(200, { on: false, why: off });
    const used = await casesOf(db, vid);
    return json(200, { on: true, max, left: Math.max(0, max - used.length), used });
  }
  if (request.method !== "POST") return json(405, { code: "method" });

  // 只收自己網頁送來的
  const self = new URL(request.url).origin;
  if (request.headers.get("Origin") !== self) return json(403, { code: "origin" });
  if (off) return json(503, { code: "off" });

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json(413, { code: "bad" });
  let body;
  try { body = JSON.parse(raw); } catch (e) { return json(400, { code: "bad" }); }
  const bank = body && Object.hasOwn(BANK, body.dept) ? BANK[body.dept] : null;
  const p = bank && Number.isInteger(body.no) ? Engine.puzzleFor(body.no, bank) : null;
  const text = typeof (body && body.text) === "string" ? body.text.trim().slice(0, 300) : "";
  if (!p || !text) return json(400, { code: "bad" });

  const now = Date.now(), today = Math.floor(now / DAY), exp = (today + 2) * DAY;
  const id = vid || crypto.randomUUID().replace(/-/g, "");
  const kase = `${body.dept}:${body.no}`;
  const dayKey = `day:${today}`, ipKey = `ip:${await ipHash(env.TRIAL_API_KEY, request.headers.get("CF-Connecting-IP") || "local", today)}`;
  const headers = vid ? {} : { "Set-Cookie": `${COOKIE}=${id}; Path=/api; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict` };
  const deny = async code => json(429, { code, max, used: await casesOf(db, vid) });

  if (Math.random() < .02) waitUntil(db.prepare("DELETE FROM trial_count WHERE exp < ?").bind(now).run());

  // 1. 今天全站的總量
  if (!await take(db, dayKey, num(env.TRIAL_DAILY_ASKS, 500), exp)) return deny("busy");
  // 2. 新的病患：同一個 IP 今天的量、這位訪客的位數
  const known = await db.prepare("SELECT 1 FROM trial_case WHERE vid = ? AND kase = ?").bind(id, kase).first();
  if (!known) {
    if (!await take(db, ipKey, num(env.TRIAL_IP_CASES, 15), exp)) { await giveBack(db, dayKey); return deny("busy"); }
    const add = await db.prepare(
      "INSERT INTO trial_case (vid, kase, asks, at) SELECT ?1, ?2, 0, ?3 WHERE (SELECT COUNT(*) FROM trial_case WHERE vid = ?1) < ?4 ON CONFLICT DO NOTHING"
    ).bind(id, kase, now, max).run();
    if (!add.meta.changes) {
      await giveBack(db, ipKey);
      if (!(await casesOf(db, id)).includes(kase)) { await giveBack(db, dayKey); return deny("used"); }
    }
  }
  // 3. 這一位病患問了幾次
  const ask = await db.prepare("UPDATE trial_case SET asks = asks + 1 WHERE vid = ? AND kase = ? AND asks < ?").bind(id, kase, num(env.TRIAL_CASE_ASKS, 40)).run();
  if (!ask.meta.changes) { await giveBack(db, dayKey); return deny("full"); }

  let out;
  try {
    const msgs = cleanMsgs(body.msgs);
    out = await Engine.consult(p, { msgs: [...msgs, { r: "u", t: text }], text, asks: msgs.filter(m => m.r === "u").length + 1 }, req => chat(model, req));
  } catch (e) {
    console.error("試用呼叫失敗", kase, String(e && e.message));
    // 沒問成就不算：次數還回去，一句都沒成功的病患也不占名額
    await db.batch([
      db.prepare("UPDATE trial_case SET asks = asks - 1 WHERE vid = ? AND kase = ? AND asks > 0").bind(id, kase),
      db.prepare("DELETE FROM trial_case WHERE vid = ? AND kase = ? AND asks = 0").bind(id, kase),
    ]);
    if (!known) await giveBack(db, ipKey);
    return json(502, { code: "fail", upstream: (e && e.status) || 0 }, headers);      // 只給狀態碼，細節看 Cloudflare 紀錄
  }
  const used = await casesOf(db, id);
  return json(200, { reply: out.reply.slice(0, 1500), verdict: out.verdict, max, left: Math.max(0, max - used.length), used }, headers);
}
