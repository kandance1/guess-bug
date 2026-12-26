#!/usr/bin/env bash
# 猜bug — 設定或更換 AI 試用的金鑰（站長付費、給訪客試用的那一把）。
# 用法：./set-key.sh          貼上新的金鑰，存到 Cloudflare 並重新部署
#       ./set-key.sh --off    拿掉金鑰，關掉試用（網站照常，改用內建劇本）
#
# 金鑰只會存在 Cloudflare 的 secret，不會寫進檔案，也不會顯示在畫面上。
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="guess-bug-kandance"

EMPTY="$(mktemp -d)"; trap 'rm -rf "$EMPTY"' EXIT
cd "$EMPTY"        # 在空的資料夾裡執行，wrangler 不會碰到專案檔案
if [ "${1:-}" = "--off" ]; then
  npx --yes wrangler@latest pages secret delete TRIAL_API_KEY --project-name "$PROJECT"
else
  echo "接下來請貼上金鑰再按 Enter（畫面不會顯示內容）。"
  npx --yes wrangler@latest pages secret put TRIAL_API_KEY --project-name "$PROJECT"
fi

echo "重新部署，讓設定生效…"
"$HERE/deploy.sh"

echo
SITE="https://$PROJECT.pages.dev"
STATE=""
for _ in 1 2 3 4 5 6; do          # 新版本生效要一點時間
  sleep 5
  STATE="$(curl -fsS --max-time 15 "$SITE/api/trial" || true)"
  if [ "${1:-}" = "--off" ]; then case "$STATE" in *'"on":false'*) break ;; esac
  else case "$STATE" in *'"why":"key"'*|"") ;; *) break ;; esac; fi
done
case "$STATE" in
  *'"on":true'*)
    if [ "${1:-}" = "--off" ]; then echo "還沒關掉，等一分鐘再打開 $SITE 看看。"; exit 0; fi
    echo "金鑰已經放好，實際問 AI 一句試試…"
    OUT="$(curl -sS --max-time 95 -X POST -H "Origin: $SITE" -H 'Content-Type: application/json' \
      -d '{"dept":"sw","no":1,"text":"你哪裡不舒服？"}' "$SITE/api/trial" || true)"
    case "$OUT" in
      *'"reply"'*) echo "成功，AI 病患有回答，試用已經開啟：$SITE" ;;
      *'"upstream":401'*|*'"upstream":403'*) echo "AI 服務商不接受這把金鑰（401）。可能是複製不完整、已經失效，或不是 wrangler.toml 裡 TRIAL_PROVIDER 那一家的一般 API Key。訪客這段時間會看到內建劇本，網站不受影響。請重新複製一次，再跑 ./set-key.sh。" ;;
      *'"upstream":402'*|*'"upstream":429'*) echo "金鑰可以用，但服務商說餘額不足或太頻繁（429）。請到服務商後台確認餘額，再打開 $SITE 問一句試試。" ;;
      *'"fail"'*)  echo "AI 沒有回應。請檢查：金鑰有沒有貼錯、帳戶有沒有餘額、是不是 wrangler.toml 裡 TRIAL_PROVIDER 那一家的一般 API Key。訪客這段時間會看到內建劇本，網站不受影響。" ;;
      *)           echo "還測不出結果，請打開 $SITE 問一句看看。" ;;
    esac ;;
  *'"why":"key"'*)
    if [ "${1:-}" = "--off" ]; then echo "試用已經關掉，網站改用內建劇本。"; else echo "網站還沒讀到金鑰，等一分鐘再打開 $SITE 看看。"; fi ;;
  *'"why":'*) echo "設定不完整：到 wrangler.toml 檢查 TRIAL_PROVIDER 和 TRIAL_MODEL，再跑一次 ./deploy.sh。" ;;
  *)          echo "還查不到試用狀態，請稍後打開 $SITE 看看。" ;;
esac
