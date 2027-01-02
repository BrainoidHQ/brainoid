#!/usr/bin/env bash
# 組み立てたイメージが、本番の設定で動くかを確かめる。
#   DATABASE_URL=... infra/check-image.sh <イメージ>
set -euo pipefail
image="${1:?使い方: infra/check-image.sh <イメージ>}"
: "${DATABASE_URL:?}"
port=8480
sync_port=8481
worker_port=8482
admin_port=8483

servers=(brainoid-check brainoid-check-sync brainoid-check-worker brainoid-check-admin)
cleanup() { docker rm --force "${servers[@]}" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "テーブルを最新にする"
docker run --rm --network host --env DATABASE_URL="$DATABASE_URL" "$image" node dist/migrate.js

echo "起動し、データベースに接続できる"
docker run --detach --name brainoid-check --network host --env PORT=$port \
  --env DATABASE_URL="$DATABASE_URL" --env AUTH_PROJECT_ID=check --env AUTH_API_KEY=check \
  --env AUTH_DOMAIN=check.firebaseapp.com --env SYNC_URL=ws://127.0.0.1:$sync_port/sync \
  --env NOTES_URL=https://notes.example.com --env ACCOUNT_URL=https://account.example.com \
  --env DRIVE_URL=https://drive.example.com \
  "$image" >/dev/null
docker run --detach --name brainoid-check-sync --network host --env PORT=$sync_port \
  --env DATABASE_URL="$DATABASE_URL" \
  "$image" node dist/sync-server.js >/dev/null
docker run --detach --name brainoid-check-worker --network host --env PORT=$worker_port \
  --env DATABASE_URL="$DATABASE_URL" --env AI_PROVIDER=google-cloud --env AI_PROJECT_ID=check \
  --env WORKER_URL=http://127.0.0.1:$worker_port \
  "$image" node dist/worker.js >/dev/null
docker run --detach --name brainoid-check-admin --network host --env PORT=$admin_port \
  --env DATABASE_URL="$DATABASE_URL" --env IAP_AUDIENCE=/projects/1/locations/check/services/check \
  --env NOTES_URL=https://notes.example.com --env ACCOUNT_URL=https://account.example.com \
  --env DRIVE_URL=https://drive.example.com \
  --env ADMIN_URL=https://admin.example.com --env ADMIN_EMAILS=you@example.com \
  "$image" node dist/admin-server.js >/dev/null
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$port/api/ready"
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$sync_port/sync/health"
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$worker_port/health"
curl --silent --fail --request POST "http://127.0.0.1:$worker_port/tick" | grep -q '"ok":true'
# 同じサーバーが、URLを見て、製品ごとの画面を出す。
for product in Notes Account Drive; do
  curl --silent --fail --header "Host: ${product,,}.example.com" "http://127.0.0.1:$port/" |
    grep -q "<title>Brainoid $product</title>"
done
# 管理画面は、入口の証明書がなければ、画面のファイルも渡さない。
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$admin_port/api/ready"
for path in / /api/config; do
  test "$(curl --silent --output /dev/null --write-out '%{http_code}' --header 'Host: admin.example.com' \
    "http://127.0.0.1:$admin_port$path")" = 403
done

echo "停止すると、受け付けた処理を終えてから正常に終了する"
for name in "${servers[@]}"; do
  docker stop "$name" >/dev/null
  test "$(docker inspect "$name" --format '{{.State.ExitCode}}')" = 0
done

echo "録音の形式を変換できる"
docker run --rm "$image" sh -c 'test -s /etc/ssl/certs/ca-certificates.crt &&
  ffmpeg -v error -f lavfi -i sine=d=1 -c:a libopus /tmp/check.ogg && ffprobe -v error /tmp/check.ogg'

# 認証情報がないので必ず失敗する。Cloud SQLのライブラリを読み込めて、
# 認証情報を探すところまで進めば、本番だけで起きる読み込みの失敗はない。
echo "Cloud SQLへの接続に使うモジュールを読み込める"
output=$(docker run --rm --env CLOUD_SQL_INSTANCE=p:r:i --env DB_USER=u --env DB_NAME=d \
  "$image" timeout 60 node dist/purge.js 2>&1 || true)
if ! grep -q 'Could not load the default credentials' <<<"$output"; then
  echo "$output"
  exit 1
fi
echo "問題ありません"
