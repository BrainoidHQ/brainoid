#!/usr/bin/env bash
# 1つのイメージを1つの環境へ出す。GitHub Actionsから呼ぶ。
#   表を新しくする → 同期サーバー → AIのサーバー → 管理画面 → APIと画面 の順に出し、動くか確かめる。
#   だめなら、出したものを前の版に戻す。
# 表は戻さない。だから、表の変更は必ず前の版でも動く形にすること。
# 開いている画面は前の版のままなので、同期の約束も、前の版の画面と話せる形を保つこと。
# 本文の形式を変えるときだけは、前の版の画面と話せない。画面が出るまで、書いた分はブラウザに残る。
set -euo pipefail
: "${PROJECT:?}" "${REGION:?}" "${IMAGE:?}" "${NOTES_URL:?}" "${SYNC_URL:?}" "${VERSION:?}"

# 構成（modules/environment、notes/infra、admin/infra）が付けた名前と同じ。
app=brainoid-app
sync=brainoid-notes-sync
worker=brainoid-notes-worker
admin=brainoid-admin
flags=(--project "$PROJECT" --region "$REGION" --quiet)

# 管理画面は、あとから足したサーバー。構成がまだの環境では、表に手を付ける前に止まる。
if ! gcloud run services describe "$admin" "${flags[@]}" --format 'value(metadata.name)' >/dev/null; then
  echo "::error::$admin がありません。先に、構成（infra）を適用してください"
  exit 1
fi

# gcloudは、プロジェクト番号の入らない形のURLも出す。リポジトリは公開なので、どのURLもログに出さない。
for service in "$app" "$sync" "$worker" "$admin"; do
  gcloud run services describe "$service" "${flags[@]}" --format json |
    jq --raw-output '[.. | strings | scan("[a-z0-9.-]+\\.run\\.app")] | unique[] | "::add-mask::\(.)"'
done

# AccountとDriveも、Notesと同じサービスが受ける。URLは、OpenTofuがサービスに渡した値をそのまま使う。
# address_of <設定の名前>
address_of() {
  local url
  url=$(gcloud run services describe "$app" "${flags[@]}" --format json |
    jq --raw-output --arg name "$1" '.spec.template.spec.containers[0].env[] | select(.name == $name).value')
  if [[ -z "$url" ]]; then
    echo "::error::$app に $1 がありません。先に、構成（infra）を適用してください" >&2
    return 1
  fi
  echo "$url"
}
account_url=$(address_of ACCOUNT_URL)
drive_url=$(address_of DRIVE_URL)

# answers <URL>：いま出した版が応答するか
answers() {
  for _ in $(seq 20); do
    if curl --silent --fail --max-time 10 "$1" | grep -qF "\"version\":\"$VERSION\""; then
      return 0
    fi
    sleep 3
  done
  return 1
}

# point <サービス> <版> <割合の指定>：使う人を、その版に向ける。
# 独自ドメインがなければ、AccountとDriveのURLは、版に付けた account と drive という札で決まる。Notesと必ず同じ版に付ける。
point() {
  local tags=()
  if [[ "$1" == "$app" && "$account_url" == https://account---* ]]; then
    tags=(--update-tags "account=$2,drive=$2")
  fi
  gcloud run services update-traffic "$1" "$3" "${tags[@]}" "${flags[@]}"
}

deployed=()
declare -A previous

roll_back() {
  for service in "${deployed[@]}"; do
    echo "::error::$service を、前のバージョン ${previous[$service]} に戻します"
    point "$service" "${previous[$service]}" "--to-revisions=${previous[$service]}=100"
  done
  exit 1
}

# release <サービス> <起動するファイル> [確かめるURL...]
# AIと管理画面のサーバーは外から呼べないので、URLでは確かめない。起動しなければ、deployが失敗する。
release() {
  previous[$1]=$(gcloud run services describe "$1" "${flags[@]}" \
    --format 'value(status.latestReadyRevisionName)')
  deployed+=("$1")
  gcloud run deploy "$1" --image "$IMAGE" --command node --args "$2" "${flags[@]}" || roll_back
  point "$1" LATEST --to-latest || roll_back
  for url in "${@:3}"; do answers "$url" || roll_back; done
}

for job in migrate purge; do
  gcloud run jobs update "brainoid-$job" --image "$IMAGE" "${flags[@]}"
done
gcloud run jobs execute brainoid-migrate --wait "${flags[@]}"

release "$sync" dist/sync-server.js "$SYNC_URL/health"
release "$worker" dist/worker.js
release "$admin" dist/admin-server.js
# 入口（Identity-Aware Proxy）が外れていたら、だれにでも返事が届く。
admin_url=$(gcloud run services describe "$admin" "${flags[@]}" --format 'value(status.url)')
if curl --silent --max-time 30 "$admin_url/api/health" | grep -qF '"ok":true'; then
  echo "::error::$admin が、IAPを経由せずに応答しました"
  roll_back
fi
release "$app" dist/server.js "$NOTES_URL/api/ready" "$account_url/api/ready" "$drive_url/api/ready"
echo "デプロイしました: $VERSION"
