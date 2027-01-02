#!/usr/bin/env bash
# GitHub Actionsから、運営する人のSlackに知らせる。Google Cloudに記録を残すと、Terraformの monitoring.tf が拾って送る。
# Slackの鍵を、GitHubに置かずに済む。
#   PROJECT=... infra/alarm.sh <文章>
set -euo pipefail
gcloud logging write brainoid-notes-checks \
  "$(jq --null-input --compact-output --arg message "${1:?}" '{alarm: "updates", $message}')" \
  --payload-type json --severity ERROR --project "${PROJECT:?}" --quiet
