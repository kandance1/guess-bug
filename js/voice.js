/* 猜bug — 語音：病患開口說話、玩家用麥克風問診
 *
 * 兩邊都用瀏覽器內建的功能（Web Speech API），不用金鑰，也不經過我們的伺服器：
 *   唸出來  speechSynthesis    聲音來自裝置或瀏覽器，有哪些看使用者的系統
 *   聽寫    SpeechRecognition  Chrome、Edge、Safari 有，Firefox 沒有；錄到的聲音由瀏覽器廠商的服務辨識
 *
 * Voice.speakable(text)            把病患的話改成適合唸的樣子（程式碼不逐字唸）
 * Voice.speak(text, who, onEnd)    唸；who = { id, dept }，同一位病患永遠是同一個聲音。會先停掉正在唸的
 *                                  onEnd("") 正常唸完；onEnd("silent") 瀏覽器收下了卻沒有出聲
 * Voice.stop()                     停
 * Voice.hasChinese()               → Promise<boolean>，這台裝置有沒有中文聲音
 * Voice.unlock()                   iPhone 要在使用者點畫面的當下先出過聲，之後才准自動唸
 * Voice.listen({ onText, onEnd })  開始聽；onText(目前聽到的全文)、onEnd(錯誤說明或 "")
 * Voice.stopListen(discard)        停止聽；discard = true 時不再回報
 */
(function (root) {
  "use strict";

  /* ---------------- 把畫面上的字改成能唸的句子 ---------------- */
  function sayCode(code) {
    const c = code.trim();
    if (/^[^\w\p{L}]$/u.test(c)) return "這個符號";
    if (/^0\d+$|^\d{7,}$/.test(c)) return c.split("").join(" ");             // 電話、編號：一個一個數字唸
    // 單字、變數名、短句照唸；有運算符號、引號、網址的程式片段，唸出來沒人聽得懂
    if (c.length > 30 || !/^[\w\p{L} .,，：:%\-]+$/u.test(c)) return "畫面上那段";
    return c.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  }
  function speakable(text) {
    return String(text == null ? "" : text)
      .replace(/```[\s\S]*?```/g, "\n內容在畫面上。\n")
      .replace(/`([^`\n]+)`/g, (_, c) => sayCode(c))
      .replace(/畫面上那段(?:[、，和與\s]*畫面上那段)+/g, "畫面上那幾段")
      .replace(/ *(畫面上那幾?段|這個符號) */g, "$1")
      .replace(/`/g, "")
      .replace(/[：:]\s*\n+\s*內容在畫面上/g, "，內容在畫面上")
      .replace(/……|——|…/g, "，")
      .replace(/[「」『』《》]/g, "")
      .replace(/，{2,}/g, "，")
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }
  // 一次餵太長，有些瀏覽器會唸到一半斷掉，所以照句子切開排隊
  function sentences(text) {
    const out = [];
    for (const s of text.match(/[^。！？!?\n]+[。！？!?\n]*/g) || []) {
      const t = s.trim();
      if (!/[\p{L}\p{N}]/u.test(t)) continue;
      if (out.length && (out[out.length - 1] + t).length <= 40) out[out.length - 1] += t;
      else out.push(t);
    }
    return out;
  }

  /* ---------------- 選聲音 ---------------- */
  // macOS、iOS 內建的角色聲音，比較像機器人：給硬體科的機器用剛剛好
  const ROBOTIC = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/i;
  function hash(s) {
    let h = 2166136261;
    for (const c of String(s)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    return h;
  }
  function cast(voices, who) {
    const tw = voices.filter(v => /^(zh|cmn)[-_](Hant[-_])?TW/i.test(v.lang));
    const cn = voices.filter(v => /^(zh|cmn)([-_](Hans[-_])?CN)?$/i.test(v.lang));      // 粵語不算
    const all = tw.length ? tw : cn;
    const human = all.filter(v => !ROBOTIC.test(v.name)), robot = all.filter(v => ROBOTIC.test(v.name));
    const h = hash(who.id), hw = who.dept === "hw";
    const pool = hw ? (robot.length ? robot : human) : (human.length ? human : robot);
    const step = (h >>> 8) % 7 / 6;                      // 0 到 1，分七段：同一個聲音也分得出不同人
    return {
      voice: pool.length ? pool[h % pool.length] : null,
      pitch: who.id === "desk" ? 1 : hw ? .65 + step * .45 : .85 + step * .5,
      rate: who.id === "desk" ? 1 : .96 + (h >>> 16) % 4 * .04,
    };
  }

  const api = { speakable, sentences, cast };
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  root.Voice = api;

  /* ---------------- 唸出來 ---------------- */
  const synth = root.speechSynthesis;
  api.canSpeak = Boolean(synth && root.SpeechSynthesisUtterance);
  let run = 0, queue = [], watch = 0;      // queue 要留著參照，不然有些瀏覽器唸到一半會把它回收掉

  api.stop = function () {
    run++; queue = []; clearTimeout(watch);
    if (api.canSpeak) synth.cancel();
  };
  api.speak = function (text, who, onEnd) {
    const was = api.canSpeak && (synth.speaking || synth.pending);
    api.stop();
    const my = run;
    const done = why => { if (my !== run) return; run++; queue = []; clearTimeout(watch); if (onEnd) onEnd(why || ""); };
    const parts = api.canSpeak ? sentences(speakable(text)) : [];
    if (!parts.length) { done("empty"); return; }
    const go = () => {
      if (my !== run) return;
      const c = cast(synth.getVoices(), who);
      let started = false;
      queue = parts.map((t, i) => {
        const u = new SpeechSynthesisUtterance(t);
        u.lang = c.voice ? c.voice.lang.replace("_", "-") : "zh-TW";
        if (c.voice) u.voice = c.voice;
        u.pitch = c.pitch; u.rate = c.rate;
        u.onstart = () => { started = true; clearTimeout(watch); };
        u.onerror = e => done(/^(synthesis|audio|voice)-/.test(e.error) ? "silent" : e.error || "error");
        // App 內建的瀏覽器有時會關掉語音：沒開始就直接說唸完了
        if (i === parts.length - 1) u.onend = () => done(started ? "" : "silent");
        return u;
      });
      watch = setTimeout(() => { if (my === run) { synth.cancel(); done("silent"); } }, 5000);     // 一直沒出聲就算了，別讓畫面卡在「唸到一半」
      queue.forEach(u => synth.speak(u));
    };
    if (was) setTimeout(go, 80); else go();      // 剛喊停就接著唸，有些瀏覽器會把新的一起吃掉
  };
  api.hasChinese = async function () {
    if (!api.canSpeak) return false;
    for (let i = 0; i < 15; i++) {               // 聲音清單是慢慢載進來的
      if (cast(synth.getVoices(), { id: "desk" }).voice) return true;
      await new Promise(r => setTimeout(r, 100));
    }
    return false;
  };
  let unlocked = false;
  api.unlock = function () {
    if (unlocked || !api.canSpeak || synth.speaking) return;
    unlocked = true;
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    synth.speak(u);
  };

  /* ---------------- 聽寫 ---------------- */
  const Rec = root.SpeechRecognition || root.webkitSpeechRecognition;
  api.canListen = Boolean(Rec);
  const WHY = {
    "not-allowed": "麥克風沒有開放。到網址列旁邊的網站設定，把麥克風改成允許。",
    "service-not-allowed": "這個瀏覽器不能用語音輸入，換 Chrome、Edge 或 Safari 試試。",
    "network": "語音辨識連不上。檢查網路，或換 Chrome、Edge、Safari 試試。",
    "audio-capture": "找不到麥克風，檢查一下有沒有接好。",
    "no-speech": "沒有聽到聲音，再按一次麥克風重說。",
    "language-not-supported": "這個瀏覽器聽不懂中文，換 Chrome、Edge 或 Safari 試試。",
  };
  const DEAF = "這個瀏覽器的語音辨識沒有回應，換 Chrome、Edge 或 Safari 試試。";
  let rec = null, recWatch = 0;
  // 有些瀏覽器收下請求就沒下文了：等太久由我們自己收尾，別讓畫面一直停在「正在聽」
  function giveUpAfter(r, ms, finish) {
    clearTimeout(recWatch);
    recWatch = setTimeout(() => { if (r === rec) { try { r.abort(); } catch (e) { /* 本來就停了 */ } finish(DEAF); } }, ms);
  }
  api.listen = function ({ onText, onEnd }) {
    api.stopListen(true);
    const r = rec = new Rec();
    let why = "";
    const finish = msg => { if (r !== rec) return; rec = null; clearTimeout(recWatch); onEnd(msg); };
    r.finish = finish;
    r.lang = "zh-TW"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = e => { if (r !== rec) return; giveUpAfter(r, 15000, finish); onText(Array.from(e.results, x => x[0].transcript).join("").trim()); };
    r.onerror = e => { why = e.error === "aborted" ? "" : WHY[e.error] || "語音輸入出了問題，再試一次。"; };
    r.onend = () => finish(why);
    giveUpAfter(r, 30000, finish);         // 留時間給第一次的「要不要開放麥克風」
    r.onaudiostart = () => giveUpAfter(r, 12000, finish);
    try { r.start(); } catch (e) { finish("語音輸入沒有啟動，再按一次試試。"); }
  };
  api.stopListen = function (discard) {
    const r = rec;
    if (!r) return;
    if (discard) { rec = null; clearTimeout(recWatch); r.abort(); }
    else { giveUpAfter(r, 3000, r.finish); r.stop(); }
  };
})(typeof self !== "undefined" ? self : this);
