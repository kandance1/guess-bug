-- 猜bug — AI 試用的資料表（D1：guess-bug-trial）
CREATE TABLE IF NOT EXISTS trial_case (      -- 哪位訪客用掉了哪幾位病患
  vid  TEXT NOT NULL,                        -- 隨機編號，跟真人身分無關
  kase TEXT NOT NULL,                        -- 科別:看診號，例如 sw:3
  asks INTEGER NOT NULL DEFAULT 0,
  at   INTEGER NOT NULL,
  PRIMARY KEY (vid, kase)
);
CREATE TABLE IF NOT EXISTS trial_count (     -- 每日計數：全站、每個 IP（只存雜湊）
  k   TEXT PRIMARY KEY,
  n   INTEGER NOT NULL,
  exp INTEGER NOT NULL
);
