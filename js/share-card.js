/* 猜bug — 把藥袋畫成一張可以分享的圖
 *
 * ShareCard.draw({ dept, no, state, who, reason, chief, answer, explain, fix, score, url, masked })
 *   → Promise<{ canvas, w, h }>
 * 寬固定 1080；高跟著內容走，介於 1080（正方形）和 1440（3:4）之間，太長就把字縮小一點。
 * masked：遮住答案的版本，診斷、病因、處方換成主訴，讓看到圖的人自己猜。
 * 顏色和字型直接讀 style.css 的變數，改版面配色時圖片會跟著變。
 */
(function (root) {
  "use strict";

  const W = 1080, MIN_H = 1080, MAX_H = 1440;
  const EDGE = 44;             // 圖的邊到藥袋
  const PAD = 48;              // 藥袋框到內容
  const X = EDGE + PAD, INNER = W - X * 2;
  const LABEL_W = 148, CELL = 30;          // 左邊欄名的寬度、格子左右的留白
  const HEAD_H = 156, BAR_H = 88, FOOT_H = 84;
  const STAMP = 172;           // 印章直徑
  const SCALES = [1, .95, .9, .85, .8];

  const NO_START = "，。、；：？！）」』》〉】…～％";     // 不能放在行首的標點
  const NO_END = "（「『《〈【";                        // 不能放在行尾的標點

  /* 斷行：中文逐字斷，英文和程式碼整串不拆，標點不落單。measure 是量寬度的函式 */
  function wrap(text, max, measure) {
    const units = [];
    for (const t of String(text).match(/[\x21-\x7e]+|\s+|[^\x21-\x7e\s]/gu) || []) {
      const prev = units[units.length - 1];
      if (prev !== undefined && prev.trim() && (NO_START.includes(t) || NO_END.includes(prev.slice(-1)))) units[units.length - 1] += t;
      else units.push(t);
    }
    const lines = [];
    let line = "";
    const flush = () => { if (line.trim()) lines.push(line.trimEnd()); line = ""; };
    for (const u of units) {
      if (!line && !u.trim()) continue;
      if (measure(line + u) <= max) { line += u; continue; }
      flush();
      if (!u.trim()) continue;
      if (measure(u) <= max) { line = u; continue; }
      for (const c of u) {                 // 一整串比一行還長：只好拆開
        if (line && measure(line + c) > max) flush();
        line += c;
      }
    }
    flush();
    return lines;
  }

  function theme() {
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    return {
      paper: v("--paper"), room: v("--room"), ink: v("--ink"), soft: v("--ink-soft"), blue: v("--blue"),
      wash: v("--blue-wash"), line: v("--line"), red: v("--red"), kai: v("--kai"), sans: v("--sans"),
    };
  }

  // 網路字型是切成很多小塊、用到哪些字才下載的；畫布不會自己觸發下載，要先把用到的字講清楚
  function loadFonts(T, d) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    const text = Object.values(d).filter(x => typeof x === "string").join("") + LABELS;
    const jobs = [`400 32px ${T.sans}`, `400 32px ${T.kai}`, `700 32px ${T.kai}`]
      .map(f => document.fonts.load(f, text).catch(() => null));
    // 沒網路或太慢就不等了，用裝置裡的字型畫
    return Promise.race([Promise.all(jobs), new Promise(r => setTimeout(r, 6000))]);
  }
  const TAGLINE = "生病的程式和機器，排隊等你來問診";
  const MASK_TEXT = "答案遮住了，你猜得出來嗎？";
  const LABELS = "猜bug第號藥袋病患症狀主訴診斷病因處方紀錄確診轉診（）0123456789" + TAGLINE + MASK_TEXT;

  function layout(ctx, T, d, s) {
    const width = INNER - LABEL_W - CELL * 2;
    const sans = { font: `400 ${Math.round(33 * s)}px ${T.sans}`, size: 33 * s, lh: 54 * s, color: T.ink };
    const kai = { font: `700 ${Math.round(45 * s)}px ${T.kai}`, size: 45 * s, lh: 64 * s, color: T.ink };
    const row = (label, text, style, cut) => {
      ctx.font = style.font;
      const lines = wrap(text, width - (cut || 0), t => ctx.measureText(t).width);
      return { label, lines, style, h: lines.length * style.lh + 44 * s };
    };
    // 印章蓋在最上面兩格的右邊，那兩格的字要讓開
    const clear = STAMP + 8;
    const rows = [row("病患", d.who, { ...kai, font: kai.font.replace(/\d+px/, `${Math.round(38 * s)}px`), size: 38 * s, lh: 56 * s }, clear), row("症狀", d.reason, sans, clear)];
    if (d.masked) {
      rows.push(row("主訴", d.chief, sans));
      rows.push({ label: "診斷", mask: true, lines: [MASK_TEXT], style: { ...kai, font: `700 ${Math.round(38 * s)}px ${T.kai}`, size: 38 * s, color: T.blue }, h: 176 * s });
    } else {
      rows.push(row("診斷", d.answer, kai), row("病因", d.explain, sans), row("處方", d.fix, sans));
    }
    rows.push(row("紀錄", d.score, sans));
    const body = rows.reduce((n, r) => n + r.h, 0);
    return { rows, s, h: EDGE * 2 + HEAD_H + BAR_H + body + FOOT_H };
  }

  // 逐字畫，字和字之間留空（藥袋表頭的寬字距）
  function spaced(ctx, text, x, y, gap) {
    for (const c of text) { ctx.fillText(c, x, y); x += ctx.measureText(c).width + gap; }
  }

  function drawStamp(ctx, T, cx, cy, text, color) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-12 * Math.PI / 180);
    ctx.globalAlpha = .9;
    ctx.strokeStyle = ctx.fillStyle = color;
    const r = STAMP / 2;
    ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(0, 0, r - 3, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, r - 14, 0, Math.PI * 2); ctx.stroke();
    ctx.font = `700 54px ${T.kai}`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, 0, 2);
    ctx.restore();
  }

  async function draw(d) {
    const T = theme();
    await loadFonts(T, d);
    const canvas = document.createElement("canvas");
    let ctx = canvas.getContext("2d");
    let L;
    for (const s of SCALES) { L = layout(ctx, T, d, s); if (L.h <= MAX_H) break; }
    const H = Math.ceil(Math.max(MIN_H, L.h));
    const extra = (H - L.h) / L.rows.length;          // 內容少的時候，多的空間平均分給每一格
    canvas.width = W; canvas.height = H;
    ctx = canvas.getContext("2d");
    ctx.textBaseline = "alphabetic";

    // 牆面、藥袋、雙框線
    ctx.fillStyle = T.room; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = T.paper; ctx.fillRect(EDGE, EDGE, W - EDGE * 2, H - EDGE * 2);
    ctx.strokeStyle = T.blue;
    ctx.lineWidth = 5; ctx.strokeRect(EDGE, EDGE, W - EDGE * 2, H - EDGE * 2);
    ctx.lineWidth = 2; ctx.strokeRect(EDGE + 13, EDGE + 13, W - EDGE * 2 - 26, H - EDGE * 2 - 26);

    // 表頭
    let y = EDGE + HEAD_H;
    ctx.fillStyle = T.blue;
    ctx.font = `700 88px ${T.kai}`;
    spaced(ctx, "猜bug", X - 2, y - 36, 4);
    ctx.font = `400 42px ${T.kai}`;
    ctx.textAlign = "right"; ctx.fillText(`第 ${d.no} 號`, W - X, y - 38); ctx.textAlign = "left";

    // 藍底標題
    const tableTop = y;
    ctx.fillRect(X, y, INNER, BAR_H);
    ctx.fillStyle = "#fff";
    ctx.font = `700 44px ${T.kai}`;
    spaced(ctx, `${d.dept}藥袋`, X + CELL, y + 60, 9);
    y += BAR_H;

    // 表格
    let stampY = 0;
    L.rows.forEach((r, i) => {
      const h = r.h + extra, mid = y + h / 2;
      if (i > 0) { ctx.fillStyle = T.line; ctx.fillRect(X, y - 1, INNER, 2); }
      if (i === 1) stampY = y;
      ctx.fillStyle = T.blue;
      ctx.font = `400 ${Math.round(34 * L.s)}px ${T.kai}`;
      const top = r.mask ? mid - r.style.size * .5 : y + (h - r.lines.length * r.style.lh) / 2;
      const base = r.mask ? mid + r.style.size * .36 : top + r.style.lh / 2 + r.style.size * .36;
      ctx.fillText(r.label, X + CELL, base);
      if (r.mask) {
        const bx = X + LABEL_W + CELL, bw = INNER - LABEL_W - CELL * 2, bh = h - 52 * L.s;
        ctx.fillStyle = T.wash; ctx.fillRect(bx, mid - bh / 2, bw, bh);
        ctx.strokeStyle = T.blue; ctx.lineWidth = 3; ctx.setLineDash([14, 10]);
        ctx.strokeRect(bx, mid - bh / 2, bw, bh); ctx.setLineDash([]);
        ctx.fillStyle = r.style.color; ctx.font = r.style.font;
        ctx.textAlign = "center"; ctx.fillText(r.lines[0], bx + bw / 2, base); ctx.textAlign = "left";
      } else {
        ctx.fillStyle = r.style.color; ctx.font = r.style.font;
        r.lines.forEach((line, k) => ctx.fillText(line, X + LABEL_W + CELL, base + k * r.style.lh));
      }
      y += h;
    });
    ctx.fillStyle = T.line; ctx.fillRect(X + LABEL_W - 1, tableTop + BAR_H, 2, y - tableTop - BAR_H);
    ctx.strokeStyle = T.blue; ctx.lineWidth = 4; ctx.strokeRect(X, tableTop, INNER, y - tableTop);
    drawStamp(ctx, T, W - X - STAMP / 2 - 18, stampY, d.state === "solved" ? "確診" : "轉診", d.state === "solved" ? T.red : T.soft);

    // 頁尾
    ctx.fillStyle = T.soft;
    ctx.font = `400 27px ${T.kai}`;
    ctx.fillText(TAGLINE, X, y + 50);
    if (d.url) { ctx.textAlign = "right"; ctx.fillText(d.url, W - X, y + 50); ctx.textAlign = "left"; }
    return { canvas, w: W, h: H, scale: L.s };
  }

  const api = { draw, wrap };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ShareCard = api;
})(typeof self !== "undefined" ? self : this);
