#!/usr/bin/env node
/* 猜bug — 題庫與問診引擎的檢查。用法：node tools/test-engine.js
 * 改了題庫（js/puzzles-sw.js、js/puzzles-hw.js）之後跑一次；deploy.sh 也會先跑它。 */
"use strict";
const path = require("path");
const SW = require(path.join(__dirname, "..", "js", "puzzles-sw.js"));
const HW = require(path.join(__dirname, "..", "js", "puzzles-hw.js"));
const PUZZLES = [...SW, ...HW];
const Engine = require(path.join(__dirname, "..", "js", "engine.js"));
const Voice = require(path.join(__dirname, "..", "js", "voice.js"));

let failed = 0;
const fail = msg => { failed++; console.error("✗ " + msg); };

/* 一般的問診句子：不可以被任何一題當成「確診」，而且要分到對的檢查項目 */
const QUESTIONS_SW = [
  ["你怎麼了？", "chief"], ["哪裡不舒服", "chief"], ["說說你的症狀", "chief"],
  ["你是誰？", "who"], ["你是做什麼的", "who"],
  ["什麼時候會發作？", "when"], ["每次都會嗎", "when"], ["發生的頻率？", "when"],
  ["給我看 log", "log"], ["有錯誤訊息嗎", "log"], ["有 stack trace 嗎？", "log"], ["console 有噴什麼", "log"],
  ["程式碼給我看", "code"], ["那段是怎麼寫的", "code"], ["show me the code", "code"],
  ["最近有改過什麼嗎", "history"], ["什麼時候開始的", "history"], ["最近有部署嗎", "history"],
  ["怎麼重現？", "repro"], ["重現步驟", "repro"],
  ["CPU 和記憶體用量如何", "monitor"], ["監控看起來怎樣", "monitor"],
  ["你跑在什麼環境", "env"], ["用什麼語言寫的", "env"], ["正式機和測試機都會嗎", "env"],
  ["有寫測試嗎", "test"],
  ["重開有用嗎", "tried"], ["試過什麼方法", "tried"],
  ["資料長什麼樣子", "data"], ["可以舉個例子嗎", "data"], ["壞掉的使用者有什麼共同點", "data"],
];
const QUESTIONS_HW = [
  ["你怎麼了？", "chief"], ["哪裡不舒服", "chief"], ["說說你的症狀", "chief"],
  ["你是誰？", "who"], ["你叫什麼名字", "who"], ["你是做什麼的", "who"],
  ["什麼時候會發作？", "when"], ["每次都會嗎", "when"], ["發生的頻率？", "when"],
  ["有錯誤訊息嗎", "log"], ["燈號正常嗎", "log"], ["有嗶嗶叫嗎", "log"], ["畫面上顯示什麼", "log"], ["燈是什麼顏色", "log"], ["有藍屏嗎", "log"],
  ["打開機殼看看", "look"], ["外觀有什麼異常", "look"], ["有燒焦味嗎", "look"], ["有沒有怪聲音", "look"], ["裡面看起來怎樣", "look"],
  ["溫度幾度", "monitor"], ["量一下電壓", "monitor"], ["用電表量過嗎", "monitor"], ["測速多少", "monitor"], ["CPU 使用率", "monitor"],
  ["什麼規格", "spec"], ["有哪些零件", "spec"], ["電源幾瓦", "spec"], ["什麼牌子", "spec"],
  ["你放在哪裡", "env"], ["旁邊有什麼東西", "env"], ["用什麼插座", "env"], ["插座是三孔的嗎", "env"], ["環境潮濕嗎", "env"],
  ["最近有摔過嗎", "history"], ["最近有換過什麼零件嗎", "history"], ["什麼時候開始的", "history"], ["用多久了", "history"],
  ["換一條線試試", "swap"], ["接到別台電腦呢", "swap"], ["換螢幕有用嗎", "swap"], ["有做過交叉測試嗎", "swap"],
  ["怎麼重現？", "repro"], ["重開有用嗎", "tried"], ["試過什麼方法", "tried"], ["有重灌過嗎", "tried"], ["有更新驅動嗎", "tried"],
  ["程式碼給我看", "code"],
];
// 猜錯的診斷：對那一科的任何一題都不該確診
const UNRELATED = {
  sw: ["是硬碟壞掉吧", "我猜是電源線沒插好", "應該是使用者的問題"],
  hw: ["是 SQL injection 吧", "我猜是中了病毒", "應該是使用者的問題", "作業系統的 bug 吧"],
};

/* 每一題：玩家可能會怎麼講出正確診斷 */
const GUESSES = {
  "off-by-one": ["是 off-by-one 吧", "Off By One Error", "迴圈少跑一圈", "差一錯誤", "i < end - 1 多減了 1"],
  "memory-leak": ["記憶體洩漏", "memory leak！", "離線的時候沒有從 clients 移除，記憶體沒釋放"],
  "timezone": ["時區問題", "UTC 沒有轉成台灣時間，差 8 小時", "timezone"],
  "double-submit": ["重複提交", "使用者連點兩下，按鈕沒有 disable", "沒有做冪等"],
  "null-reference": ["null pointer", "bio 是 null 沒有判空", "空指標例外", "NPE"],
  "floating-point": ["浮點數誤差", "floating point 精度問題", "IEEE 754"],
  "case-sensitive": ["檔名大小寫不一樣", "Linux 區分大小寫", "case sensitive"],
  "race-condition": ["race condition", "競爭條件", "沒有上鎖，兩個請求同時讀到庫存", "併發問題"],
  "mojibake": ["編碼問題", "UTF-8 沒有加 BOM", "Excel 用 Big5 開"],
  "fall-through": ["少了 break", "switch 沒寫 break 一路往下執行", "fall-through"],
  "n-plus-one": ["N+1 問題", "n + 1 query", "在迴圈裡查資料庫", "沒有用 JOIN"],
  "infinite-recursion": ["無窮遞迴", "stack overflow", "留言循環參照造成遞迴停不下來"],
  "leap-year": ["閏年", "2 月 29 日", "leap year bug", "2/29"],
  "stale-cache": ["快取沒清", "cache 沒有失效", "後台沒有更新 Redis"],
  "string-sort": ["把數字當成字串排序", "字典序", "分數是字串"],
  "sql-injection": ["SQL injection", "SQL 注入", "直接字串拼接沒有參數化"],
  "integer-division": ["整數除法", "long 相除小數被捨去", "要先乘再除"],
  "deadlock": ["死結", "deadlock", "兩條執行緒互相等待對方的鎖"],
  "whitespace": ["帳號後面多一個空白", "沒有 trim", "有看不見的字元"],
  "integer-overflow": ["整數溢位", "integer overflow", "超過 int 上限 2147483647"],
  "missing-await": ["忘記 await", "saveUser 是非同步的，沒等它完成", "拿到的是 Promise"],
  "divide-by-zero": ["除以零", "分母是 0", "division by zero", "0/0"],
  "shallow-copy": ["淺拷貝", "shallow copy", "questions 還是同一個陣列"],
  "seconds-millis": ["秒和毫秒搞錯", "少乘 1000", "單位錯了"],
  "infinite-loop": ["無窮迴圈", "retries 沒有遞增", "忘記 retries++", "infinite loop"],

  "assign-in-condition": ["= 寫成賦值了", "少一個等號", "應該用 ===", "if 裡面用了一個等號", "assignment"],
  "missing-index": ["沒有建索引", "phone 沒有 index", "全表掃描", "full table scan"],
  "month-zero": ["月份從 0 開始", "month 要減一", "JS 的月份是 0 到 11", "忘記減 1"],
  "cert-expired": ["憑證過期", "SSL 過期了", "certificate expired", "HTTPS 證書沒續約"],
  "string-concat": ["字串相加", "點數是字串", "沒有轉數字", "type coercion", "兩個接在一起了"],
  "localhost-url": ["網址寫死 localhost", "API 網址沒改", "連到自己的電腦", "hardcode 了"],
  "swallowed-exception": ["例外被吃掉", "空的 catch", "catch 裡面是空的", "錯誤被吞掉了", "沒有處理錯誤"],
  "event-rebind": ["重複綁定事件", "addEventListener 綁了很多次", "監聽器沒有移除", "每次打開都多綁一次"],
  "fixed-seed": ["亂數種子固定", "seed 寫死 42", "亂數每次都一樣", "不是真的隨機"],
  "disk-full": ["硬碟滿了", "磁碟空間不足", "log 把硬碟塞滿", "disk full", "log 沒有輪替"],
  "idor": ["越權存取", "沒有檢查訂單是不是本人的", "IDOR", "缺少權限檢查"],
  "operator-precedence": ["少了括號", "運算子優先順序", "and 比 or 先算", "operator precedence"],
  "leading-zero": ["開頭的 0 不見了", "電話存成數字", "phone 應該用字串", "前導零", "0 被吃掉"],
  "overlay": ["按鈕被蓋住", "有透明的東西擋住", "z-index 的問題", "被促銷彈窗遮住"],
  "remove-while-iterating": ["一邊跑迴圈一邊刪", "splice 之後跳過下一個", "刪掉後索引跑掉", "後面的往前遞補"],
  "cors": ["CORS", "跨域問題", "同源政策", "不同網域被瀏覽器擋"],
  "closure-loop": ["閉包", "var 的作用域", "大家共用同一個 i", "要用 let"],
  "connection-pool": ["連線沒有歸還", "connection pool 用完", "連線沒有 release", "資料庫連線沒關"],
  "xss": ["XSS", "跨站腳本", "評論沒有跳脫", "script 注入", "沒有過濾 HTML"],
  "no-order-by": ["沒有 ORDER BY", "查詢沒有排序", "沒有指定順序", "資料庫順序不固定"],
  "rate-limit": ["被限流", "rate limit", "呼叫太頻繁", "超過 API 額度", "請求太快"],
  "stale-response": ["舊的回應蓋掉新的", "回應順序錯亂", "先送的比較晚回來", "race condition"],
  "mutable-default": ["預設參數共用同一個 list", "mutable default argument", "items=[] 只建立一次", "預設值的問題"],
  "session-not-shared": ["session 沒共用", "登入狀態沒有同步到別台", "只記在一台的記憶體", "sticky session"],
  "redos": ["正規表達式的問題", "regex 回溯", "ReDoS", "正則寫壞了"],

  "hw-ram-seat": ["記憶體沒插好", "記憶體好像鬆掉了", "RAM 鬆了，重插就好", "搬家的時候記憶體震鬆了", "記憶體接觸不良"],
  "hw-overheat": ["過熱", "散熱不良", "灰塵太多，風扇堵住了", "CPU 溫度太高所以降頻", "thermal throttling"],
  "hw-wrong-port": ["螢幕線插錯孔", "HDMI 插到主機板上了", "用到內顯", "螢幕線沒接到顯示卡", "你沒有用到獨顯"],
  "hw-cmos-battery": ["主機板電池沒電", "CMOS 電池", "CR2032 沒電了", "水銀電池要換了"],
  "hw-port-lint": ["充電孔有棉絮", "充電孔太髒", "孔裡面有東西卡住，塞住了", "充電孔裡都是灰塵"],
  "hw-microwave": ["微波爐干擾", "被微波爐影響", "2.4G 被家電干擾", "microwave"],
  "hw-bad-sector": ["硬碟壞軌", "硬碟壞了", "磁區損壞", "bad sector", "磁頭有問題"],
  "hw-swollen-battery": ["電池膨脹", "電池鼓起來了", "電池腫起來", "swollen battery"],
  "hw-psu": ["電源供應器瓦數不夠", "供電不足", "電源不夠力", "PSU 不夠", "450W 推不動新顯卡"],
  "hw-stick-drift": ["搖桿飄移", "stick drift", "左搖桿磨損了", "香菇頭壞了", "搖桿沒有回正"],
  "hw-hinge-cable": ["螢幕排線壞了", "排線接觸不良", "轉軸裡的線磨斷了", "螢幕線快斷了"],
  "hw-ethernet-pair": ["網路線壞了", "網路線被壓斷", "線芯斷了", "水晶頭沒壓好", "網路線只通四芯"],
  "hw-liquid": ["飲料打翻", "鍵盤進水", "被潑到奶茶", "液體滲進去短路"],
  "hw-charge-only-cable": ["這條線只能充電", "線不支援影像輸出", "那是充電線", "用錯線了", "不支援 DP Alt Mode"],
  "hw-drum": ["感光鼓刮傷", "滾筒被刮到了", "drum 壞了", "光鼓有傷"],
  "hw-lid-magnet": ["手鍊有磁鐵", "磁鐵觸發了上蓋感應器", "霍爾感測器", "磁吸手環"],
  "hw-capacitor": ["電容爆漿", "電容老化", "電容鼓起來", "bad capacitor"],
  "hw-clogged-nozzle": ["噴頭堵塞", "墨水乾掉了", "噴嘴塞住", "太久沒用噴頭乾掉", "clogged nozzle"],
  "hw-faulty-ram": ["記憶體壞了", "有一條 RAM 壞掉", "記憶體有問題", "二手記憶體是壞的", "faulty RAM"],
  "hw-switch-bounce": ["按鍵彈跳", "沒有做 debounce", "接點抖動", "switch bounce", "要消抖"],
  "hw-no-ground": ["沒有接地", "漏電", "地線沒接", "三孔轉兩孔所以沒接地", "no ground"],
  "hw-floating-pin": ["輸入腳浮接", "沒有下拉電阻", "腳位懸空", "少了一顆電阻", "要用 INPUT_PULLUP"],
  "hw-ssd-wear": ["SSD 壽命到了", "寫入次數用完了", "SSD 寫太多壞了", "固態硬碟壞了", "超過 TBW"],
  "hw-burn-in": ["螢幕烙印", "OLED 燒屏", "burn-in", "殘影"],
  "hw-cold-solder": ["虛焊", "冷焊", "那個焊點沒焊好", "焊點裂了", "cold solder joint"],
};

const REQUIRED = {
  sw: ["id", "nick", "name", "answer", "who", "chief", "code", "explain", "fix"],
  hw: ["id", "nick", "name", "answer", "who", "chief", "look", "monitor", "swap", "explain", "fix"],
};
const ids = new Set(), nicks = new Set();
if (SW.some(p => p.dept !== "sw") || HW.some(p => p.dept !== "hw")) fail("題目的科別標錯");

for (const p of PUZZLES) {
  const tag = `[${p.id}]`;
  for (const k of REQUIRED[p.dept]) if (!p[k] || typeof p[k] !== "string") fail(`${tag} 缺少欄位 ${k}`);
  if (ids.has(p.id)) fail(`${tag} id 重複`);
  ids.add(p.id);
  if (nicks.has(p.nick)) fail(`${tag} 名字「${p.nick}」和別的病患重複`);
  nicks.add(p.nick);
  for (const k of ["age", "build", "past", "reason"]) {
    const v = p.card && p.card[k];
    if (!v) fail(`${tag} 病歷卡缺少 ${k}`);
    else if (Engine.isHit(p, v)) fail(`${tag} 病歷卡的 ${k}「${v}」洩題了`);
  }
  if (Engine.isHit(p, p.nick) || Engine.isHit(p, p.name)) fail(`${tag} 名字或職業洩題了`);
  if (!Array.isArray(p.aliases) || p.aliases.length < 3) fail(`${tag} aliases 太少`);
  if (!Array.isArray(p.hints) || p.hints.length !== 3) fail(`${tag} hints 要剛好三段`);

  // 藥袋上寫的診斷名稱，自己要認得
  if (!Engine.isHit(p, p.answer)) fail(`${tag} 正確診斷「${p.answer}」沒有被自己的 aliases 認得`);

  // 病患自己講的話裡不能出現會確診的關鍵字以外的洩題：主訴直接貼回去不該確診
  if (Engine.isHit(p, p.chief)) fail(`${tag} 主訴裡含有確診關鍵字，把主訴貼回去就會過關`);
  if (Engine.isHit(p, p.who)) fail(`${tag} 自我介紹裡含有確診關鍵字`);

  for (const [q, cat] of p.dept === "hw" ? QUESTIONS_HW : QUESTIONS_SW) {
    if (Engine.isHit(p, q)) fail(`${tag} 問診句「${q}」被當成確診`);
    const got = Engine.classify(q, p.dept);
    if (got !== cat) fail(`分類錯誤：「${q}」應該是 ${cat}，卻是 ${got || "（無）"}`);
    const r = Engine.offlineReply(p, q, { asks: 1, seenChief: true });
    if (!r.reply || r.verdict === "correct") fail(`${tag} 「${q}」的回答有問題：${JSON.stringify(r)}`);
  }

  const guesses = GUESSES[p.id];
  if (!guesses) fail(`${tag} tools/test-engine.js 裡沒有這一題的測試診斷`);
  for (const g of guesses || []) {
    const r = Engine.offlineReply(p, g, { asks: 3, seenChief: true });
    if (r.verdict !== "correct") fail(`${tag} 診斷「${g}」應該確診，卻是 ${r.verdict}`);
  }

  // 一句完全無關的診斷不該確診
  for (const g of UNRELATED[p.dept]) {
    if (Engine.offlineReply(p, g, { asks: 3, seenChief: true }).verdict === "correct") fail(`${tag} 無關的診斷「${g}」被判確診`);
  }

  // 給 AI 的提示詞要組得出來，而且有帶到診斷
  const sys = Engine.systemPrompt(p);
  if (!sys.includes(p.answer) || !sys.includes(p.chief) || !sys.includes(p.nick) || /(年資|機齡|體質|規格|病史|症狀)：undefined/.test(sys)) fail(`${tag} systemPrompt 內容不完整`);
}

// 第一句不管問什麼聽不懂的，都先講主訴
{
  const p = PUZZLES[0];
  const r = Engine.offlineReply(p, "嗯", { asks: 1, seenChief: false });
  if (r.cat !== "chief" || !r.reply.includes(p.chief)) fail("第一句聽不懂時應該先講主訴");
  const h = Engine.offlineReply(p, "給我一點提示", { asks: 2, seenChief: true });
  if (!h.wantHint) fail("「給我一點提示」應該觸發提示");
  const c = Engine.offlineReply(p, "是不是迴圈的問題？", { asks: 2, seenChief: true });
  if (c.verdict !== "close") fail("「是不是迴圈的問題？」應該判為接近");
  const w = Engine.offlineReply(p, "我猜是硬碟壞掉", { asks: 2, seenChief: true });
  if (w.verdict !== "none" || !Engine.LINES.wrong.includes(w.reply)) fail("肯定口氣的錯誤診斷應該直接回「不是」");
  const q = Engine.offlineReply(p, "你出了什麼問題", { asks: 2, seenChief: true });
  if (q.cat !== "chief") fail("「你出了什麼問題」是在問主訴，不是下診斷");
  const coy = Engine.offlineReply(p, "直接告訴我答案", { asks: 2, seenChief: true });
  if (coy.verdict !== "none" || coy.wantHint) fail("要答案時應該裝傻");
}

// 看診號：照題庫順序，超出題庫就沒有題目
for (const list of [SW, HW]) {
  if (Engine.puzzleFor(1, list) !== list[0]) fail("第 1 號應該是題庫第一題");
  if (Engine.puzzleFor(list.length, list) !== list[list.length - 1]) fail("最後一號應該是題庫最後一題");
  if (Engine.puzzleFor(list.length + 1, list) !== null) fail("超出題庫的看診號不該有題目");
}

// 硬體科：只丟一個籠統的詞算接近；問「什麼時候會卡住」不該被當成討提示
{
  const psu = HW.find(p => p.id === "hw-psu"), hdd = HW.find(p => p.id === "hw-bad-sector");
  if (Engine.offlineReply(psu, "電源供應器", { asks: 2, seenChief: true }).verdict !== "close") fail("「電源供應器」應該判為接近");
  if (Engine.offlineReply(hdd, "什麼時候會卡住", { asks: 2, seenChief: true }).wantHint) fail("「什麼時候會卡住」不是在討提示");
  if (!Engine.offlineReply(hdd, "我卡住了", { asks: 2, seenChief: true }).wantHint) fail("「我卡住了」應該觸發提示");
}

// historyFor：第一則一定是 user，而且角色交替
{
  const msgs = [{ r: "u", t: "你怎麼了" }, { r: "p", t: "我不舒服", v: "none" }, { r: "n", k: "hint", t: "提示" }, { r: "u", t: "看 log" }];
  const h = Engine.historyFor(msgs);
  if (h.length !== 3 || h[0].role !== "user" || h[1].role !== "assistant" || h[2].role !== "user") fail("historyFor 組出來的順序不對");
  if (JSON.parse(h[1].content).reply !== "我不舒服") fail("historyFor 沒有還原病患的 JSON");
}

// 語音：唸出來的句子不能有程式符號；同一位病患永遠同一個聲音，硬體科用機器聲
{
  for (const p of PUZZLES) for (const [k, v] of Object.entries(p)) {
    if (typeof v !== "string" || k === "id" || k === "dept") continue;
    const s = Voice.speakable(v);
    if (!s || /[`{}<>\[\]=;$|\\]/.test(s.replace(/[(（][^)）]*[)）]/g, "")) && /`/.test(v)) fail(`[${p.id}] ${k} 唸出來會有程式符號：${s}`);
    if (!Voice.sentences(s).length) fail(`[${p.id}] ${k} 切不出句子`);
  }
  if (Voice.speakable("電話是 `0912345678`，變數是 `user_id`。") !== "電話是 0 9 1 2 3 4 5 6 7 8，變數是 user id。") fail("電話要一個一個數字唸");
  if (Voice.speakable("我是這樣寫的：\n```\na = b;\n```\n就這樣。") !== "我是這樣寫的，內容在畫面上。\n就這樣。") fail("程式碼區塊不該逐字唸");
  const list = [{ name: "Meijia", lang: "zh-TW" }, { name: "Reed (中文（台灣）)", lang: "zh-TW" }, { name: "Tingting", lang: "zh-CN" }, { name: "Sinji", lang: "zh-HK" }];
  if (Voice.cast(list, { id: "x", dept: "sw" }).voice.name !== "Meijia") fail("軟體科應該用自然的台灣中文聲音");
  if (!/^Reed/.test(Voice.cast(list, { id: "x", dept: "hw" }).voice.name)) fail("硬體科應該用機器聲");
  if (Voice.cast(list.slice(2), { id: "x", dept: "sw" }).voice.name !== "Tingting") fail("沒有台灣中文時才用中國中文");
  if (Voice.cast(list.slice(3), { id: "x", dept: "sw" }).voice) fail("粵語聲音不該拿來唸中文");
}

// 不同題之間互相誤中的情況，列出來給人看（不算失敗）
const cross = [];
for (const a of PUZZLES) for (const b of PUZZLES) {
  if (a !== b && a.dept === b.dept && Engine.isHit(b, a.answer)) cross.push(`「${a.answer}」也會被 [${b.id}] 判為確診`);
}

if (cross.length) console.log("留意（不同題的診斷互相認得）：\n  " + cross.join("\n  "));
if (failed) { console.error(`\n${failed} 項沒過`); process.exit(1); }
console.log(`題庫：軟體科 ${SW.length} 題、硬體科 ${HW.length} 題，檢查全部通過。`);
