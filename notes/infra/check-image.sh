#!/usr/bin/env bash
# 組み立てたイメージが、本番の設定で動くかを確かめる。
#   DATABASE_URL=... infra/check-image.sh <イメージ>
set -euo pipefail
image="${1:?使い方: infra/check-image.sh <イメージ>}"
: "${DATABASE_URL:?}"
port=8480
sync_port=8481
worker_port=8482

cleanup() { docker rm --force brainoid-check brainoid-check-sync brainoid-check-worker >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "表を新しくする"
docker run --rm --network host --env DATABASE_URL="$DATABASE_URL" "$image" node dist/jobs/migrate.js

echo "起動して、データベースまで届く"
docker run --detach --name brainoid-check --network host --env PORT=$port \
  --env DATABASE_URL="$DATABASE_URL" --env AUTH_PROJECT_ID=check --env AUTH_API_KEY=check \
  --env AUTH_DOMAIN=check.firebaseapp.com --env SYNC_URL=ws://127.0.0.1:$sync_port/sync \
  --env APP_URL=https://notes.example.com --env ACCOUNT_URL=https://account.example.com \
  "$image" >/dev/null
docker run --detach --name brainoid-check-sync --network host --env PORT=$sync_port \
  --env DATABASE_URL="$DATABASE_URL" \
  "$image" node dist/sync-server.js >/dev/null
docker run --detach --name brainoid-check-worker --network host --env PORT=$worker_port \
  --env DATABASE_URL="$DATABASE_URL" --env AI_PROVIDER=google-cloud --env AI_PROJECT_ID=check \
  --env WORKER_URL=http://127.0.0.1:$worker_port \
  "$image" node dist/worker.js >/dev/null
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$port/api/ready"
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$sync_port/sync/health"
curl --silent --fail --retry 20 --retry-delay 1 --retry-all-errors --output /dev/null \
  "http://127.0.0.1:$worker_port/health"
curl --silent --fail --request POST "http://127.0.0.1:$worker_port/tick" | grep -q '"ok":true'
# 同じサーバーが、住所を見て、製品ごとの画面を出す。
for product in Notes Account; do
  curl --silent --fail --header "Host: ${product,,}.example.com" "http://127.0.0.1:$port/" |
    grep -q "<title>Brainoid $product</title>"
done

echo "止めると、受け付けた分を終えてから正常に終わる"
for name in brainoid-check brainoid-check-sync brainoid-check-worker; do
  docker stop "$name" >/dev/null
  test "$(docker inspect "$name" --format '{{.State.ExitCode}}')" = 0
done

echo "録音の形をそろえられる"
docker run --rm "$image" sh -c 'test -s /etc/ssl/certs/ca-certificates.crt &&
  ffmpeg -v error -f lavfi -i sine=d=1 -c:a libopus /tmp/check.ogg && ffprobe -v error /tmp/check.ogg'

# 認証情報がないので必ず失敗する。Cloud SQLのライブラリを読み込めて、
# 認証情報を探すところまで進めば、本番だけで起きる読み込みの失敗はない。
echo "Cloud SQLにつなぐ経路を読み込める"
output=$(docker run --rm --env CLOUD_SQL_INSTANCE=p:r:i --env DB_USER=u --env DB_NAME=d \
  "$image" timeout 60 node dist/jobs/purge.js 2>&1 || true)
if ! grep -q 'Could not load the default credentials' <<<"$output"; then
  echo "$output"
  exit 1
fi
echo "問題ありません"
