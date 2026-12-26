#!/bin/bash
# 猜bug — 雙擊這個檔案：在這台電腦開一個小伺服器，然後用瀏覽器打開遊戲。
# 關掉這個終端機視窗就會停止。
cd "$(dirname "$0")"
PORT=8780
echo "猜bug 開在 http://127.0.0.1:$PORT （關掉這個視窗就停止）"
(sleep 1; open "http://127.0.0.1:$PORT/") &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
