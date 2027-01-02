#!/usr/bin/env bash
# OpenTofuを動かす前の準備。プロジェクトのオーナーが、環境ごとに、OpenTofuより先に1回動かす。何度動かしても害はない。
# 作るのは、stateを置くバケットと、stateを暗号化する鍵。鍵がないと、stateを読むことも作ることもできない。
#   infra/bootstrap.sh <プロジェクトID>
set -euo pipefail

project="${1:?使い方: infra/bootstrap.sh <プロジェクトID>}"
region="${REGION:-asia-northeast1}"
bucket="gs://${project}-tfstate"
# environments/*/main.tf と sign-in/environments/*/main.tf の key_provider と同じ。
location=asia-northeast1
ring=brainoid-shared

gcloud services enable \
  cloudkms.googleapis.com cloudresourcemanager.googleapis.com serviceusage.googleapis.com storage.googleapis.com \
  --project "$project"

if ! gcloud storage buckets describe "$bucket" --project "$project" >/dev/null 2>&1; then
  gcloud storage buckets create "$bucket" --project "$project" --location "$region" \
    --uniform-bucket-level-access --public-access-prevention
fi
gcloud storage buckets update "$bucket" --versioning

# 鍵の入れ物は、作ると消せない。
gcloud kms keyrings describe "$ring" --location "$location" --project "$project" >/dev/null 2>&1 ||
  gcloud kms keyrings create "$ring" --location "$location" --project "$project"
# ログインの設定（state）と、ほかの構成（environment）で、鍵を分ける。GitHub Actionsが使えるのは、あとのほうだけ。
# まちがえて鍵を捨てても、120日の間は元に戻せる。
for key in state environment; do
  gcloud kms keys describe "$key" --keyring "$ring" --location "$location" --project "$project" >/dev/null 2>&1 ||
    gcloud kms keys create "$key" --keyring "$ring" --location "$location" --project "$project" \
      --purpose encryption --destroy-scheduled-duration 120d --labels product=brainoid
done

echo "準備ができました。次: tofu init -backend-config=\"bucket=${project}-tfstate\""
