#!/usr/bin/env bash
# stateを暗号化する鍵を作る。プロジェクトのオーナーが、環境ごとに、OpenTofuより先に1回動かす。何度動かしても害はない。
# 鍵は、OpenTofuには書かない。鍵がないと、stateを読むことも作ることもできない。
#   infra/bootstrap.sh <プロジェクトID>
set -euo pipefail

project="${1:?使い方: infra/bootstrap.sh <プロジェクトID>}"
# environments/*/main.tf の key_provider と同じ。
location=asia-northeast1
ring=brainoid-shared
key=state

gcloud services enable cloudkms.googleapis.com --project "$project"

# 鍵の入れ物は、作ると消せない。
gcloud kms keyrings describe "$ring" --location "$location" --project "$project" >/dev/null 2>&1 ||
  gcloud kms keyrings create "$ring" --location "$location" --project "$project"
# まちがえて鍵を捨てても、120日の間は元に戻せる。
gcloud kms keys describe "$key" --keyring "$ring" --location "$location" --project "$project" >/dev/null 2>&1 ||
  gcloud kms keys create "$key" --keyring "$ring" --location "$location" --project "$project" \
    --purpose encryption --destroy-scheduled-duration 120d --labels product=brainoid-shared

echo "準備ができました。次: tofu init -backend-config=\"bucket=${project}-tfstate\""
