#!/usr/bin/env bash
# 公開リポジトリのログは、だれでも読める。環境を指す値が出ないように、Google Cloudに触る前に、仕事ごとに1回呼ぶ。
# secretsに入れた値が伏せ字になるのは、全体がそのままの形で出たときだけ。プロジェクト番号は、いろいろな住所の一部になって出るので、番号だけでも伏せる。
#   PROVIDER=projects/<プロジェクト番号>/... PROJECT=<プロジェクトID> infra/mask-logs.sh
set -euo pipefail

if [[ ! "${PROVIDER:-}" =~ ^projects/([0-9]+)/ ]]; then
  echo "::error::GitHubの環境の Secrets に、IDENTITY_PROVIDER で終わる値がありません。登録のしかたは notes/docs/setup-google-cloud.md の4と6"
  exit 1
fi
echo "::add-mask::${BASH_REMATCH[1]}"
echo "::add-mask::@${PROJECT:?}.iam.gserviceaccount.com"
