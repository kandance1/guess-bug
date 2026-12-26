/* 猜bug — 畫面與流程
 *
 * 存檔在 localStorage 的 caibug-save，兩科的進度分開：
 *   { v: 2, dept: "sw" | "hw" | "", voice: 病患要不要出聲, sw: 進度, hw: 進度 }
 *   進度 = { reached: 已經掛到第幾號, at: 上次停在第幾號,
 *            days: { "<看診號>": { msgs, asks, hints, state, seenChief, skipped } } }
 *   只有軟體科的舊存檔（caibug-v1）會自動搬過來。
 *   msgs 的每一筆：{ r: "u" 玩家 | "p" 病患 | "n" 掛號台的註記, t: 文字, v?: 判定, k?: 註記種類 }
 */
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const STORE_KEY = "caibug-save";
  const OLD_KEY = "caibug-v1";
  const BANK = { sw: PUZZLES_SW, hw: PUZZLES_HW };
  const OPENING = "您好，工程師。";
  const MAX_HINTS = 3;
  const clamp = (n, lo, hi) => Math.min(Math.max(Math.floor(Number(n)) || lo, lo), hi);
  const isDone = day => Boolean(day && day.state !== "playing");

  /* ---------------- 存檔 ---------------- */
  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; }   // 存檔壞了就當作沒玩過
  }
  function tidy(raw, total) {
    const s = raw && raw.days && typeof raw.days === "object" ? raw : { days: {} };
    // 看完或跳過第 n 號，第 n+1 號就能掛號。沒有 reached 的舊存檔，從紀錄推回來
    let far = 1;
    for (let no = 1; no <= total; no++) {
      const d = s.days[no];
      if (isDone(d) || (d && d.skipped)) far = no + 1;      // 題庫加長之後，原本看到底的人才接得上新題
    }
    const reached = clamp(Math.max(Number(s.reached) || 1, far), 1, total);
    return { reached, at: clamp(s.at || reached, 1, reached), days: s.days };
  }
  function loadStore() {
    const s = readJSON(STORE_KEY);
    if (s && s.v === 2) {
      return { v: 2, dept: BANK[s.dept] ? s.dept : "", voice: Boolean(s.voice), sw: tidy(s.sw, BANK.sw.length), hw: tidy(s.hw, BANK.hw.length) };
    }
    return { v: 2, dept: "", voice: false, sw: tidy(readJSON(OLD_KEY), BANK.sw.length), hw: tidy(null, BANK.hw.length) };
  }
  const store = loadStore();
  function persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
      localStorage.removeItem(OLD_KEY);      // 已經搬進新存檔了
    } catch (e) { /* 無痕模式或空間滿了：這次不存 */ }
  }

  /* ---------------- 目前是哪一科、看哪一號 ---------------- */
  let dept = store.dept || "sw";
  let prog = store[dept];                    // 這一科的進度
  let viewNo = prog.at;
  let busy = false;
  let fresh = false;          // 剛剛才確診／轉診：蓋章要有動畫
  const armed = {};           // 需要按兩次的按鈕

  const total = () => BANK[dept].length;
  const info = () => Engine.DEPTS[dept];
  const puzzle = () => Engine.puzzleFor(viewNo, BANK[dept]);
  const peekDay = no => prog.days[no] || null;
  function dayOf(no) {
    if (!prog.days[no]) prog.days[no] = { msgs: [], asks: 0, hints: 0, state: "playing", seenChief: false };
    return prog.days[no];
  }
  function doneCount() {
    let n = 0;
    for (let no = 1; no <= total(); no++) if (isDone(peekDay(no))) n++;
    return n;
  }
  // 這一位離開診間了：如果是排在最前面的那一位，下一位就可以進來
  function advance(no) {
    if (no === prog.reached && prog.reached < total()) prog.reached = no + 1;
  }
  function finish(no, day, state) {
    day.state = state;
    fresh = true;
    advance(no);
  }
  /* 下一位是誰：先叫還沒看過的；都叫完了，再從這一號往後繞一圈，找之前跳過、還沒看完的。沒有就回 0 */
  function nextNo(no) {
    const front = peekDay(prog.reached);
    if (prog.reached !== no && !isDone(front) && !(front && front.skipped)) return prog.reached;
    for (let i = 1; i < total(); i++) {
      const k = (no - 1 + i) % total() + 1;
      if (k <= prog.reached && !isDone(peekDay(k))) return k;
    }
    return 0;
  }

  /* ---------------- 文字 → HTML（只認反引號） ---------------- */
  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function rich(text) {
    const parts = String(text == null ? "" : text).split(/```[a-zA-Z]*\n?([\s\S]*?)```/g);
    return parts.map((seg, i) => {
      if (i % 2) return `<pre><code>${escHtml(seg.replace(/^\n+|\s+$/g, ""))}</code></pre>`;
      const t = seg.trim();
      if (!t) return "";
      return "<p>" + escHtml(t).replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\n+/g, "</p><p>") + "</p>";
    }).join("");
  }

  /* ---------------- 畫面 ---------------- */
  const STATE_TEXT = { playing: "問診中", solved: "已確診", gaveup: "已轉診" };

  const SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path class="wave" d="M16 9a4.5 4.5 0 0 1 0 6"/></svg>';
  // say：這是第幾筆訊息，有給就能點圖章唸出來（-1 是開場白）
  function turnHtml(role, html, extra, say) {
    const on = say !== undefined && playing === say;
    const mark = say !== undefined && Voice.canSpeak
      ? `<button type="button" class="mark${on ? " speaking" : ""}" data-say="${say}" aria-label="${on ? "停止" : "唸出這一句"}">病${SPEAKER}</button>`
      : `<span class="mark" aria-hidden="true">${role === "u" ? "你" : "病"}</span>`;
    return `<li class="turn ${role}${extra || ""}">${mark}` +
      `<div class="say"><span class="sr">${role === "u" ? "你：" : "病患："}</span>${html}</div></li>`;
  }
  const NOTE_TAG = { hint: "提示", close: "接近了", error: "沒送出", info: "掛號台" };
  function noteHtml(m) {
    return `<li class="note ${m.k || "info"}"><span class="tag">${NOTE_TAG[m.k] || NOTE_TAG.info}</span><div class="say">${rich(m.t)}</div></li>`;
  }

  function renderChart() {
    const day = peekDay(viewNo);
    const rows = [turnHtml("p", rich(OPENING), "", -1)];
    (day ? day.msgs : []).forEach((m, i) => {
      rows.push(m.r === "n" ? noteHtml(m) : turnHtml(m.r, rich(m.t), "", m.r === "p" ? i : undefined));
    });
    if (busy) rows.push(turnHtml("p", '<p class="dots" aria-label="病患正在回想"><i></i><i></i><i></i></p>', " pending"));
    $("chart").innerHTML = rows.join("");
  }

  function renderDept() {
    $("dept-name").textContent = info().name;
    for (const b of document.querySelectorAll(".depts button")) {
      b.setAttribute("aria-pressed", String(b.dataset.dept === dept));
      b.disabled = busy;
    }
  }

  // 病歷卡：病患一進來就看得到的基本資料
  function renderCard() {
    const p = puzzle(), label = info().card;
    $("c-nick").textContent = p.nick;
    $("c-name").textContent = p.name;
    $("c-name-l").textContent = label.name;
    for (const k of ["age", "build", "past", "reason"]) {
      $(`c-${k}-l`).textContent = label[k];
      $(`c-${k}`).textContent = p.card[k];
    }
  }

  function renderTicket() {
    const day = peekDay(viewNo);
    $("t-no").textContent = viewNo;
    $("t-done").textContent = doneCount();
    $("t-total").textContent = total();
    $("t-asks").textContent = day ? day.asks : 0;
    const state = day ? day.state : "playing";
    $("t-state").textContent = STATE_TEXT[state];
    $("t-state").dataset.state = state;
    // 回頭看之前的病患時，給一條回去的路；看完的那幾位，藥袋上的「下一位病患」就會帶回去
    const front = peekDay(prog.reached);
    $("past-bar").hidden = viewNo === prog.reached || isDone(day) || isDone(front) || Boolean(front && front.skipped);
    $("btn-latest").textContent = `回到第 ${prog.reached} 號`;
    document.title = `猜bug ${info().name}第 ${viewNo} 號`;
  }

  function scoreText(day) {
    const hints = day.hints ? `，用了 ${day.hints} 個提示` : "";
    return day.state === "solved" ? `問診 ${day.asks} 次確診${hints}` : `問診 ${day.asks} 次後轉診${hints}`;
  }

  function renderRx() {
    const day = peekDay(viewNo);
    const done = isDone(day);
    const rx = $("rx");
    rx.hidden = !done;
    if (!done) return;
    const p = puzzle();
    $("rx-title").textContent = `${info().name}藥袋`;
    $("rx-name").textContent = `${p.nick}（${p.name}）`;
    $("rx-answer").textContent = p.answer;
    $("rx-explain").textContent = p.explain;
    $("rx-fix").textContent = p.fix;
    $("rx-score").textContent = scoreText(day);
    $("rx-stamp").textContent = day.state === "solved" ? "確診" : "轉診";
    rx.dataset.state = day.state;
    rx.classList.toggle("fresh", fresh);
    // 還有人在等就叫號；這一科全部看完了，改成翻病歷，並告訴他另一科還有沒有人
    const next = nextNo(viewNo);
    $("btn-next").hidden = !next;
    $("btn-next").textContent = next && peekDay(next) && peekDay(next).skipped ? `回去看第 ${next} 號` : "下一位病患";
    $("btn-archive-2").hidden = Boolean(next);
    const other = Object.keys(BANK).find(k => k !== dept);
    const otherLeft = BANK[other].some((_, i) => !isDone(store[other].days[i + 1]));
    $("rx-next").textContent = next ? ""
      : `${info().name} ${total()} 位病患都看完了，` + (otherLeft ? `可以去${Engine.DEPTS[other].name}支援。` : "可以下班了。");
    $("btn-share").textContent = "複製戰績";
    $("share-box").hidden = true;
  }

  function renderAsk() {
    const day = peekDay(viewNo);
    const playing = !day || day.state === "playing";
    $("ask").hidden = !playing;
    // 看完診輸入區會收起來，所以藥袋上另外放一顆重新問診
    $("btn-restart-2").textContent = armed.restart ? "確定清掉這次紀錄？再按一次" : "重新問診";
    if (!playing) return;
    $("ask-send").disabled = busy;
    $("ask-mic").disabled = busy;
    const who = actor(), rest = Trial.after(kase());
    $("mode").textContent = who === "own" ? `病患由 AI 扮演（${LLM.current().model}）。`
      : who === "trial" ? `這位病患由 AI 扮演，${rest > 0 ? `之後還能試用 ${rest} 位` : "是最後一位試用"}。`
      : Trial.spent ? "AI 試用看完了，病患照內建劇本回答，只聽得懂關鍵字。"
      : "病患照內建劇本回答，只聽得懂關鍵字。";
    const left = MAX_HINTS - (day ? day.hints : 0);
    $("btn-hint").textContent = left > 0 ? `要提示（剩 ${left} 個）` : "提示用完了";
    $("btn-hint").disabled = left <= 0 || busy;
    $("btn-giveup").textContent = armed.giveup ? "確定轉診？再按一次" : "轉診看答案";
    $("btn-restart").textContent = armed.restart ? "確定清掉這次紀錄？再按一次" : "重新問診";
    $("btn-restart").hidden = !day || !day.msgs.length;
    $("btn-skip").disabled = busy;
    // 只剩這一位的時候沒有人可以換；後面還有人候診，或前面有沒看完的，才給跳過
    const queueBehind = viewNo === prog.reached && prog.reached < total();
    $("btn-skip").hidden = !queueBehind && !nextNo(viewNo);
    $("btn-giveup").disabled = busy;
    $("btn-restart").disabled = busy;
  }

  function render(scroll) {
    renderDept(); renderTicket(); renderCard(); renderChart(); renderRx(); renderAsk();
    if (scroll) requestAnimationFrame(() => {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior = calm ? "auto" : "smooth";
      // 確診後把藥袋帶到眼前；問診中捲到最底（輸入區黏在底部，最新一句剛好在它上面）
      if (!$("rx").hidden) $("rx").scrollIntoView({ block: "start", behavior });
      else window.scrollTo({ top: document.documentElement.scrollHeight, behavior });
    });
  }

  /* ---------------- 語音 ---------------- */
  let playing = null;         // 正在唸第幾筆訊息；null 是沒有在唸
  let listening = false;
  function setPlaying(i) {
    playing = i;
    for (const b of $("chart").querySelectorAll("[data-say]")) {
      const on = Number(b.dataset.say) === i && i !== null;
      b.classList.toggle("speaking", on);
      b.setAttribute("aria-label", on ? "停止" : "唸出這一句");
    }
  }
  function hush() { Voice.stop && Voice.stop(); setPlaying(null); }
  function say(i) {
    const day = peekDay(viewNo), m = i < 0 ? { r: "p", t: OPENING } : day && day.msgs[i];
    if (!m || !Voice.canSpeak) return;
    // 提示是掛號台講的，不用病患的聲音
    const who = m.r === "n" ? { id: "desk", dept: "sw" } : { id: puzzle().id, dept };
    setPlaying(i);                          // 要在 speak 前面：沒東西可唸的時候，它會馬上回報結束
    Voice.speak(m.t, who, why => {
      setPlaying(null);
      if (why === "silent") voiceNote("這個瀏覽器沒有把聲音播出來。改用 Chrome、Edge 或 Safari 打開這個網址，就聽得到了。");
      else if (!why) voiceNote("");
    });
  }
  // 語音開著的時候才自動唸
  function autoSay(i) { if (store.voice) say(i); }
  function lastSaid() {
    const msgs = (peekDay(viewNo) || { msgs: [] }).msgs;
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].r === "p") return i;
    return -1;
  }
  function voiceNote(text) { $("voice-note").textContent = text; $("voice-note").hidden = !text; }
  function renderVoice() {
    $("btn-voice").hidden = !Voice.canSpeak;
    $("btn-voice").textContent = store.voice ? "語音：開" : "語音：關";
    $("btn-voice").setAttribute("aria-pressed", String(store.voice));
  }
  async function toggleVoice() {
    store.voice = !store.voice;
    voiceNote("");
    persist(); renderVoice();
    if (!store.voice) { hush(); return; }
    say(lastSaid());                        // 馬上唸一句，讓人知道開了、也確認聽得到
    if (await Voice.hasChinese()) return;
    store.voice = false;
    persist(); renderVoice(); hush();
    voiceNote("這台裝置沒有中文語音，沒辦法唸出來。可以到系統設定的「語音」下載中文聲音，再回來打開。");
  }

  function micNote(text, kind) {
    $("mic-note").textContent = text || "";
    $("mic-note").dataset.kind = kind || "";
    $("mic-note").hidden = !text;
  }
  function setListening(on) {
    listening = on;
    const b = $("ask-mic");
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "說完了" : "用說的");
    b.title = on ? "說完了" : "用說的";
    input.placeholder = on ? "正在聽，請說" : "寫下你的問題或診斷";
  }
  function dropMic() { Voice.stopListen && Voice.stopListen(true); setListening(false); micNote(""); }
  function toggleMic() {
    if (busy) return;
    if (listening) { Voice.stopListen(); return; }        // 說完了：等它把最後幾個字吐出來
    hush();                                               // 別把病患的聲音錄進去
    const before = input.value.trim();
    let heard = "";
    setListening(true); micNote("正在聽，說完會自動停。");
    Voice.listen({
      onText(t) {
        heard = t;
        input.value = (before ? before + " " : "") + t;
        input.value = input.value.slice(0, input.maxLength);
        grow();
      },
      onEnd(why) {
        setListening(false);
        // 專有名詞常常聽錯，所以不自動送出，讓人先看一眼
        if (heard) micNote("聽到這些，看一下對不對再送出。");
        else micNote(why || "沒有聽到聲音，再按一次麥克風重說。", "warn");
        if (heard && window.matchMedia("(pointer: fine)").matches) input.focus({ preventScroll: true });
      },
    });
  }

  /* ---------------- 問診 ---------------- */
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // 這一位病患由誰扮演：自己的金鑰優先，再來是試用，都沒有就照劇本
  const kase = () => `${dept}:${viewNo}`;
  const actor = () => (LLM.ready() ? "own" : Trial.covers(kase()) ? "trial" : "script");
  const TRIAL_NOTE = {
    used: () => `AI 試用的 ${Trial.max} 位看完了，接下來照內建劇本回答。想繼續跟 AI 對話，到「接上 AI」填自己的 API Key。`,
    full: () => "這位病患的 AI 試用次數用完了，接下來照內建劇本回答。",
    busy: () => "今天的 AI 試用名額滿了，先照內建劇本回答。明天再來，或到「接上 AI」填自己的 API Key。",
    fail: () => "AI 暫時沒有回應，這一句先照內建劇本回答。",
  };

  async function submit(raw) {
    const text = String(raw || "").trim().slice(0, 300);
    if (!text || busy) return;
    const no = viewNo;
    const day = dayOf(no);
    if (day.state !== "playing") return;
    const p = puzzle();
    disarm(); hush(); dropMic();

    day.msgs.push({ r: "u", t: text });
    day.asks++;
    busy = true;
    persist(); render(true);

    let res;
    let who = actor(), why = "";
    try {
      if (who === "own") res = await Engine.consult(p, { msgs: day.msgs, asks: day.asks, text }, LLM.chat);
      else if (who === "trial") {
        try { res = await Trial.ask({ dept, no, text, msgs: day.msgs.slice(0, -1) }); }
        catch (e) { who = "script"; why = (TRIAL_NOTE[e.code] || TRIAL_NOTE.fail)(); }      // 試用不行就改照劇本，不讓玩家卡住
      }
      if (who === "script") {
        await wait(why ? 0 : 380 + Math.min(500, text.length * 12));
        res = Engine.offlineReply(p, text, { asks: day.asks, seenChief: day.seenChief });
      }
    } catch (err) {
      // 沒問成功：這一句不算次數，文字放回輸入框
      day.msgs.pop(); day.asks--;
      const why = String((err && err.message) || "連線失敗").replace(/[。.\s]+$/, "");
      day.msgs.push({ r: "n", k: "error", t: `${why}。這一句不算次數，可以再送一次，或到「接上 AI」檢查設定。` });
      busy = false; persist();
      if (viewNo === no) { $("ask-input").value = text; render(true); }
      return;
    }
    busy = false;

    if (res.wantHint) {
      giveHint(day, p);
    } else {
      // 上一句若是「沒送出」的註記，問成功了就拿掉
      day.msgs = day.msgs.filter(m => !(m.r === "n" && m.k === "error"));
      if (why && !day.msgs.some(m => m.r === "n" && m.t === why)) day.msgs.push({ r: "n", k: "info", t: why });
      day.msgs.push({ r: "p", t: res.reply, v: res.verdict });
      if (res.cat === "chief") day.seenChief = true;
      if (res.verdict === "correct") finish(no, day, "solved");
      // 內建劇本的病患自己會說「有沾到邊」；AI 病患講得比較含糊，由掛號台補一句
      else if (res.verdict === "close" && who !== "script") day.msgs.push({ r: "n", k: "close", t: "診斷的方向對了，但還不夠精準。" });
    }
    persist();
    if (viewNo === no) { render(true); autoSay(res.wantHint ? day.msgs.length - 1 : lastSaid()); }
    fresh = false;
  }

  function giveHint(day, p) {
    if (day.hints >= MAX_HINTS) {
      day.msgs.push({ r: "n", k: "info", t: "提示都給完了。真的沒轍的話，可以轉診看答案。" });
      return;
    }
    day.msgs.push({ r: "n", k: "hint", t: p.hints[day.hints] });
    day.hints++;
  }

  // 跳過：不算看完，之後可以從病歷翻回來，或等其他人都看完再輪到他
  function skip() {
    if (busy) return;
    const day = dayOf(viewNo);
    if (day.state !== "playing") return;
    day.skipped = true;
    advance(viewNo);
    const next = nextNo(viewNo);
    if (next) go(next);
  }

  /* ---------------- 需要按兩次的按鈕 ---------------- */
  function disarm() { for (const k of Object.keys(armed)) { clearTimeout(armed[k]); delete armed[k]; } }
  function twoStep(key, action) {
    if (armed[key]) { disarm(); action(); return; }
    disarm();
    armed[key] = setTimeout(() => { delete armed[key]; renderAsk(); }, 4000);
    renderAsk();
  }

  /* ---------------- 戰績 ---------------- */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 換舊方法 */ }
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  // 還在自己電腦上跑的時候，網址給別人也打不開，就不放
  function publicUrl() {
    const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.)|\.local$/.test(location.hostname);
    return location.protocol.startsWith("http") && !local ? location.origin + location.pathname : "";
  }
  function shareText() {
    const day = peekDay(viewNo);
    const url = publicUrl();
    return [`猜bug ${info().name}第 ${viewNo} 號`, scoreText(day), url].filter(Boolean).join("\n");
  }

  /* ---------------- 存成圖片 ---------------- */
  let shot = null;            // 目前預覽的那一張：{ file, src }
  let shotRun = 0;            // 連按好幾下時，只認最後一次畫的
  function dropShot() {
    if (shot) URL.revokeObjectURL(shot.src);
    shot = null;
    $("img-preview").hidden = true;
    $("img-preview").removeAttribute("src");
    $("img-save").disabled = true;
    $("img-send").hidden = true;
  }
  function imgStatus(text, kind) { $("img-status").textContent = text || ""; $("img-status").dataset.kind = kind || ""; }
  async function makeShot() {
    const run = ++shotRun;
    const day = peekDay(viewNo), p = puzzle(), masked = $("img-mask").checked;
    dropShot(); imgStatus("正在畫圖…");
    try {
      const { canvas } = await ShareCard.draw({
        dept: info().name, no: viewNo, state: day.state, who: `${p.nick}（${p.name}）`, reason: p.card.reason, chief: p.chief,
        answer: p.answer, explain: p.explain, fix: p.fix, score: scoreText(day),
        url: publicUrl().replace(/^https?:\/\/|\/$/g, ""), masked,
      });
      const blob = await new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error("empty"))), "image/png"));
      if (run !== shotRun) return;
      const file = new File([blob], `猜bug-${info().name}-${viewNo}-${p.nick}${masked ? "-遮答案" : ""}.png`, { type: "image/png" });
      shot = { file, src: URL.createObjectURL(blob) };
      const img = $("img-preview");
      img.src = shot.src;
      img.alt = `${info().name}第 ${viewNo} 號 ${p.nick} 的藥袋${masked ? "，答案已遮住" : `，診斷是${p.answer}`}`;
      img.hidden = false;
      $("img-save").disabled = false;
      $("img-send").hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
      // 有些 App 內建的瀏覽器不給下載，手機上多給一條路
      imgStatus(window.matchMedia("(pointer: coarse)").matches ? "也可以長按圖片，直接存到相簿。" : "");
    } catch (e) {
      if (run === shotRun) imgStatus("圖片沒有畫成功，關掉再試一次。", "warn");
    }
  }

  /* ---------------- 病歷：掛過號的都在這裡，最新的排最上面 ---------------- */
  function renderArchive() {
    $("archive-h").textContent = `${info().name}病歷`;
    const rows = [];
    for (let no = prog.reached; no >= 1; no--) {
      const day = peekDay(no), p = Engine.puzzleFor(no, BANK[dept]);
      const asked = day && day.asks ? `已問 ${day.asks} 次` : "";
      let state = "", status = "還沒看診";
      if (isDone(day)) {
        state = day.state;
        status = `${p.answer}　${state === "solved" ? `${day.asks} 次確診` : "已轉診"}`;
      } else if (day && day.skipped) status = asked ? `跳過了，${asked}` : "跳過了";
      else if (asked) status = `問診中，${asked}`;
      rows.push(`<li><button type="button" data-no="${no}"${no === viewNo ? ' aria-current="true"' : ""}>` +
        `<span class="a-no">第 ${no} 號</span>` +
        `<span class="a-who">${escHtml(p.nick)}<small>${escHtml(p.name)}</small></span>` +
        `<span class="a-status" data-state="${state}">${escHtml(status)}</span></button></li>`);
    }
    $("archive-list").innerHTML = rows.join("");
    const waiting = total() - prog.reached;
    $("archive-more").hidden = waiting <= 0;
    $("archive-more").textContent = `後面還有 ${waiting} 位在候診，看完或跳過一位，才會叫下一位。`;
  }
  function go(no) {
    if (busy) return;
    viewNo = clamp(no, 1, prog.reached);
    prog.at = viewNo;
    disarm(); fresh = false;
    hush(); dropMic(); voiceNote("");
    $("ask-input").value = "";
    persist(); render(false);
    window.scrollTo(0, 0);
    if (!(peekDay(viewNo) || { msgs: [] }).msgs.length) autoSay(-1);      // 新病患進門，先打招呼
  }

  function setDept(id) {
    if (busy || !BANK[id]) return;
    dept = store.dept = id;
    prog = store[id];
    go(prog.at);
  }

  /* ---------------- 接上 AI ---------------- */
  let setId = LLM.config.active;
  function setStatus(text, kind) {
    const el = $("set-status");
    el.textContent = text || "";
    el.dataset.kind = kind || "";
  }
  function fillSettings() {
    const sel = $("set-provider");
    if (!sel.options.length) {
      for (const id of LLM.PROVIDER_IDS) sel.add(new Option(LLM.PROVIDERS[id].name, id));
    }
    sel.value = setId;
    const meta = LLM.PROVIDERS[setId], conf = LLM.config.providers[setId];
    $("set-key").value = LLM.keys[setId] || "";
    $("set-key").placeholder = meta.keyHint || "";
    $("set-model").value = conf.model || "";
    $("set-model").placeholder = meta.modelHint || "";
    $("set-url").value = conf.baseUrl || meta.url || "";
    $("set-url").placeholder = "https://…/v1";
    $("set-note").textContent = meta.note || "";
    $("set-remember").checked = Boolean(LLM.config.remember);
    $("set-models").innerHTML = "";
  }
  function readSettings() {
    const conf = LLM.config.providers[setId];
    conf.model = $("set-model").value.trim();
    conf.baseUrl = $("set-url").value.trim();
    LLM.setKey(setId, $("set-key").value);
    LLM.config.remember = $("set-remember").checked;
    LLM.config.active = setId;
  }
  function saveSettings() {
    readSettings();
    LLM.save();
    renderAsk();
    const why = LLM.notReadyReason();
    if (LLM.current().apiKey || LLM.current().model) setStatus(why ? `已儲存，但還不能用：${why}` : "已儲存。接下來由 AI 扮演病患。", why ? "warn" : "ok");
    else setStatus("已儲存。目前沒有金鑰，病患照內建劇本回答。", "");
    return !why;
  }

  /* ---------------- 事件 ---------------- */
  const input = $("ask-input");
  function grow() {
    input.style.height = "auto";
    input.style.overflowY = input.scrollHeight > 160 ? "auto" : "hidden";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  }
  input.addEventListener("input", () => {
    if (listening) dropMic();             // 開始打字就不聽了
    else micNote("");
    grow();
  });
  input.addEventListener("keydown", e => {
    // 注音／拼音選字中的 Enter 不送出
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $("ask").requestSubmit();
    }
  });
  $("ask").addEventListener("submit", e => {
    e.preventDefault();
    const text = input.value;
    if (!text.trim() || busy) return;
    input.value = ""; grow();
    submit(text).then(() => { grow(); if (!$("ask").hidden) input.focus({ preventScroll: true }); });
  });

  $("btn-hint").addEventListener("click", () => {
    if (busy) return;
    const day = dayOf(viewNo);
    if (day.state !== "playing") return;
    disarm();
    giveHint(day, puzzle());
    persist(); render(true);
    autoSay(day.msgs.length - 1);
  });
  $("btn-giveup").addEventListener("click", () => twoStep("giveup", () => {
    const day = dayOf(viewNo);
    if (day.state !== "playing" || busy) return;
    hush(); dropMic();
    finish(viewNo, day, "gaveup");
    persist(); render(true); fresh = false;
  }));
  const restart = () => twoStep("restart", () => {
    if (busy) return;
    delete prog.days[viewNo];
    hush(); dropMic();
    persist(); render(false);
    autoSay(-1);
    window.scrollTo(0, 0);
    input.focus();
  });
  $("btn-restart").addEventListener("click", restart);
  $("btn-restart-2").addEventListener("click", restart);

  $("btn-share").addEventListener("click", async () => {
    const text = shareText();
    const ok = await copyText(text);
    $("btn-share").textContent = ok ? "已複製" : "複製戰績";
    // 瀏覽器不讓自動複製時，把文字攤開來讓人自己複製
    const box = $("share-box");
    box.hidden = ok;
    if (!ok) { box.value = text; box.focus(); box.select(); }
  });

  $("btn-voice").addEventListener("click", toggleVoice);
  $("chart").addEventListener("click", e => {
    const b = e.target.closest("[data-say]");
    if (!b) return;
    const i = Number(b.dataset.say);
    if (playing === i) hush(); else { if (listening) dropMic(); say(i); }
  });
  $("ask-mic").hidden = !Voice.canListen;
  $("ask-mic").addEventListener("click", toggleMic);
  window.addEventListener("pagehide", () => { hush(); dropMic(); });      // 離開頁面還在講話會嚇到人
  for (const type of ["pointerdown", "keydown"]) {
    document.addEventListener(type, () => { if (store.voice) Voice.unlock(); }, { passive: true });
  }

  $("btn-image").addEventListener("click", () => {
    if (!isDone(peekDay(viewNo))) return;
    $("dlg-image").showModal();
    makeShot();
  });
  $("img-mask").addEventListener("change", makeShot);
  $("img-save").addEventListener("click", () => {
    if (!shot) return;
    const a = document.createElement("a");
    a.href = shot.src; a.download = shot.file.name;
    document.body.appendChild(a); a.click(); a.remove();
    imgStatus("已經開始下載。", "ok");
  });
  $("img-send").addEventListener("click", async () => {
    if (!shot) return;
    try { await navigator.share({ files: [shot.file], text: shareText() }); }
    catch (e) { if (e.name !== "AbortError") imgStatus("這個瀏覽器沒辦法直接分享，請改用下載。", "warn"); }
  });
  $("img-close").addEventListener("click", () => $("dlg-image").close());
  $("dlg-image").addEventListener("close", () => {
    if ($("dlg-image").open) return;      // close 事件會晚到：已經又打開了，別把正在畫的那張丟掉
    shotRun++; dropShot(); imgStatus("");
  });

  const openArchive = () => { renderArchive(); $("dlg-archive").showModal(); };
  $("btn-archive").addEventListener("click", openArchive);
  $("btn-archive-2").addEventListener("click", openArchive);
  $("archive-list").addEventListener("click", e => {
    const b = e.target.closest("button[data-no]");
    if (!b) return;
    e.preventDefault();
    $("dlg-archive").close();
    go(Number(b.dataset.no));
  });
  $("btn-latest").addEventListener("click", () => go(prog.reached));
  $("btn-next").addEventListener("click", () => {
    go(nextNo(viewNo) || viewNo);
    if (!$("ask").hidden) input.focus({ preventScroll: true });
  });
  $("btn-skip").addEventListener("click", skip);
  for (const b of document.querySelectorAll(".depts button")) {
    b.addEventListener("click", () => { if (b.dataset.dept !== dept) setDept(b.dataset.dept); });
  }

  // 玩法：還沒選過科別的人，要在這裡選一科；選過的人只是回來看說明
  function openRules() {
    $("rules-pick").hidden = Boolean(store.dept);
    $("rules-close").hidden = !store.dept;
    $("dlg-rules").showModal();
    $("dlg-rules").scrollTop = 0;      // 按鈕在最下面，開啟時的焦點會把畫面捲到底
  }
  $("btn-rules").addEventListener("click", openRules);
  for (const b of $("rules-pick").querySelectorAll("button")) b.addEventListener("click", () => setDept(b.value));
  // 沒選就關掉：先當軟體工程師，上面隨時可以換
  $("dlg-rules").addEventListener("close", () => { if (!store.dept) setDept(dept); });

  $("btn-settings").addEventListener("click", () => {
    setId = LLM.config.active;
    fillSettings(); setStatus("");
    $("dlg-settings").showModal();
  });
  $("set-provider").addEventListener("change", e => {
    // 先把剛剛填的那一家記下來，再換到新的一家
    const next = e.target.value;
    const conf = LLM.config.providers[setId];
    conf.model = $("set-model").value.trim();
    conf.baseUrl = $("set-url").value.trim();
    LLM.setKey(setId, $("set-key").value);
    setId = next;
    fillSettings(); setStatus("");
  });
  $("set-save").addEventListener("click", saveSettings);
  $("set-close").addEventListener("click", () => $("dlg-settings").close());
  $("set-clear").addEventListener("click", () => {
    $("set-key").value = "";
    saveSettings();
    setStatus("金鑰已清除。病患照內建劇本回答。", "");
  });
  $("set-load").addEventListener("click", async () => {
    readSettings();
    setStatus("載入模型清單中…", "");
    try {
      const list = await LLM.listModels();
      $("set-models").innerHTML = list.map(id => `<option value="${escHtml(id)}">`).join("");
      setStatus(`載入了 ${list.length} 個模型，在「模型」欄位打字就能選。`, "ok");
    } catch (err) { setStatus(err.message || "載入失敗。", "warn"); }
  });
  $("set-test").addEventListener("click", async () => {
    if (!saveSettings()) return;
    setStatus("測試連線中…", "");
    try {
      const out = await LLM.chat({ system: "你是連線測試。只回覆兩個字：收到", messages: [{ role: "user", content: "測試" }], maxTokens: 16 });
      setStatus(`連線成功，模型回了「${out.text.trim().slice(0, 20)}」。`, "ok");
    } catch (err) { setStatus(err.message || "連線失敗。", "warn"); }
  });

  // 點對話框外面的暗處就關掉
  for (const dlg of document.querySelectorAll("dialog")) {
    dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
  }

  renderVoice();
  render(false);
  Trial.load().then(on => {
    if (!on) return;
    $("rules-trial").hidden = false;
    $("rules-trial-n").textContent = Trial.max;
    renderAsk();
  });
  if (!store.dept) openRules();     // 第一次來：先看玩法、選科別
})();
