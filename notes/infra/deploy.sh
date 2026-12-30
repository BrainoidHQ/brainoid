#!/usr/bin/env bash
# 1つのイメージを1つの環境へ出す。GitHub Actionsから呼ぶ。
#   表を新しくする → 同期サーバー → AIのサーバー → APIと画面 の順に出し、動くか確かめる。
#   だめなら、出したものを前の版に戻す。
# 表は戻さない。だから、表の変更は必ず前の版でも動く形にすること。
# 開いている画面は前の版のままなので、同期の約束も、前の版の画面と話せる形を保つこと。
# 本文の形式を変えるときだけは、前の版の画面と話せない。画面が出るまで、書いた分はブラウザに残る。
set -euo pipefail
: "${PROJECT:?}" "${REGION:?}" "${IMAGE:?}" "${APP_URL:?}" "${SYNC_URL:?}" "${VERSION:?}"

# Terraformの local.name と同じ。
name=brainoid-notes
flags=(--project "$PROJECT" --region "$REGION" --quiet)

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

deployed=()
declare -A previous

roll_back() {
  for service in "${deployed[@]}"; do
    echo "::error::$service を、前の版 ${previous[$service]} に戻します"
    gcloud run services update-traffic "$service" --to-revisions "${previous[$service]}=100" "${flags[@]}"
  done
  exit 1
}

# release <サービス> <起動するファイル> [確かめるURL]
# AIのサーバーは外から呼べないので、URLでは確かめない。起動しなければ、deployが失敗する。
release() {
  previous[$1]=$(gcloud run services describe "$1" "${flags[@]}" \
    --format 'value(status.latestReadyRevisionName)')
  deployed+=("$1")
  gcloud run deploy "$1" --image "$IMAGE" --command node --args "$2" "${flags[@]}" || roll_back
  gcloud run services update-traffic "$1" --to-latest "${flags[@]}" || roll_back
  if [[ -n "${3:-}" ]]; then answers "$3" || roll_back; fi
}

for job in migrate purge; do
  gcloud run jobs update "$name-$job" --image "$IMAGE" "${flags[@]}"
done
gcloud run jobs execute "$name-migrate" --wait "${flags[@]}"

release "$name-sync" dist/sync-server.js "$SYNC_URL/health"
release "$name-worker" dist/worker.js
release "$name" dist/server.js "$APP_URL/api/ready"
echo "配備しました: $APP_URL ($VERSION)"
