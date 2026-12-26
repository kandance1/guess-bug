/* 猜bug — AI 試用：前幾位病患由站長的金鑰付費，額度由伺服器管（functions/api/trial.js）
 *
 * Trial.load()                         問伺服器有沒有開試用、還剩幾位；沒有後端（自己電腦上跑）就當作沒開
 * Trial.covers("sw:3")                 這位病患現在能不能用試用
 * Trial.after("sw:3")                  看完這位之後還剩幾位
 * Trial.ask({ dept, no, msgs, text })  → { reply, verdict }；不行的話丟出 Error，code 見後端說明
 */
(function (root) {
  "use strict";
  const s = { on: false, max: 0, left: 0, used: [], full: new Set(), shut: false };
  function keep(d) {
    if (Array.isArray(d.used)) s.used = d.used;
    if (Number.isFinite(d.max)) s.max = d.max;
    s.left = Math.max(0, s.max - s.used.length);
  }
  root.Trial = {
    get on() { return s.on; },
    get max() { return s.max; },
    get spent() { return s.on && s.left === 0; },
    async load() {
      try {
        const res = await fetch("api/trial", { headers: { Accept: "application/json" } });
        const d = res.ok ? await res.json() : {};
        s.on = d.on === true;
        if (s.on) keep(d);
      } catch (e) { s.on = false; }
      return s.on;
    },
    covers(kase) { return s.on && !s.shut && !s.full.has(kase) && (s.used.includes(kase) || s.left > 0); },
    after(kase) { return s.left - (s.used.includes(kase) ? 0 : 1); },
    async ask({ dept, no, msgs, text }) {
      let d = { code: "fail" };
      try {
        const res = await fetch("api/trial", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(90000),
          body: JSON.stringify({ dept, no, text, msgs: msgs.filter(m => m.r !== "n").slice(-40).map(m => ({ r: m.r, t: m.t, v: m.v })) }),
        });
        d = await res.json();
        if (res.ok) { keep(d); return { reply: String(d.reply), verdict: d.verdict }; }
      } catch (e) { d = { code: "fail" }; }
      keep(d);
      if (d.code === "full") s.full.add(`${dept}:${no}`);
      else if (d.code === "busy" || d.code === "off") s.shut = true;      // 重新整理之前都不用再問了
      const err = new Error(d.code || "fail");
      err.code = d.code || "fail";
      throw err;
    },
  };
})(window);
