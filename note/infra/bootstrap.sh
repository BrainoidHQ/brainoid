#!/usr/bin/env bash
# Terraformを動かす前の準備。何度動かしても害はない。
# バケットは、ほかのbrainoidの製品と共用する。中の置き場所は、製品ごとに分かれている。
#   infra/bootstrap.sh <プロジェクトID>
set -euo pipefail

project="${1:?使い方: infra/bootstrap.sh <プロジェクトID>}"
region="${REGION:-asia-northeast1}"
bucket="gs://${project}-tfstate"

gcloud services enable \
  cloudresourcemanager.googleapis.com serviceusage.googleapis.com storage.googleapis.com \
  --project "$project"

if ! gcloud storage buckets describe "$bucket" --project "$project" >/dev/null 2>&1; then
  gcloud storage buckets create "$bucket" --project "$project" --location "$region" \
    --uniform-bucket-level-access --public-access-prevention
fi
gcloud storage buckets update "$bucket" --versioning

echo "準備ができました。次: terraform init -backend-config=\"bucket=${project}-tfstate\""
