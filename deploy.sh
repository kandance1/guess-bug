#!/usr/bin/env bash
# 猜bug — 直接上傳到 Cloudflare Pages（不經過 GitHub）。
# 用法：./deploy.sh
#
# 第一次部署前，要先在「空的資料夾」裡建立 Pages 專案（不要在這個資料夾裡建，會把整包傳上去）：
#   mkdir -p /tmp/empty-pages && cd /tmp/empty-pages
#   npx wrangler@latest pages project create guess-bug-kandance --production-branch main --force
#
# 公開的只有網頁本體（index.html、404.html、css、js）；functions/ 和 wrangler.toml 會帶去編譯成後端，但看不到原始碼；
# tools/、README、啟動檔不會上傳。AI 試用的金鑰和資料庫怎麼設定，見 README「AI 試用」。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
PROJECT="guess-bug-kandance"

for f in js/*.js; do
  node --check "$f" || { echo "$f 有語法錯誤，已中止部署" >&2; exit 1; }
done
while IFS= read -r f; do
  node --check --input-type=module < "$f" || { echo "$f 有語法錯誤，已中止部署" >&2; exit 1; }
done < <(find functions -name '*.js')
node tools/test-engine.js || { echo "題庫檢查沒過，已中止部署" >&2; exit 1; }

STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir "$STAGE/public"
# 只複製列在這裡的東西，資料夾裡多了別的檔案也不會跟著上傳
cp index.html 404.html _headers "$STAGE/public/"
rsync -a --exclude '.DS_Store' css js "$STAGE/public/"
rsync -a --exclude '.DS_Store' functions js "$STAGE/"   # 後端也要用題庫和 engine.js
cp wrangler.toml "$STAGE/"
echo "將上傳到 ${PROJECT}："
(cd "$STAGE" && find . -type f | sed 's|^\./||' | sort | sed 's/^/  /')

if [ "${1:-}" = "--stage" ]; then trap - EXIT; echo "$STAGE"; exit 0; fi   # 只準備檔案、不上傳，給本機測試用

cd "$STAGE"   # 在暫存資料夾裡執行，wrangler 就算自己找檔案也只看得到這些
npx --yes wrangler@latest pages deploy --project-name "$PROJECT" --branch main --commit-dirty=true --commit-message "web deploy"
