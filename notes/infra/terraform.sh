#!/usr/bin/env bash
# 1つの環境の構成を、調べるか反映する。GitHub Actionsから呼ぶ。
#   infra/terraform.sh plan    変更を調べて、内容を記録に残す
#   infra/terraform.sh apply   もう一度調べ、承認された内容と同じときだけ反映する
# リポジトリは公開なので、ログに出すのは、変わるものの数だけにする。何が変わるかは、記録のほうに残す。
# 値は、Terraformのエラーにも出る。値を渡したあとの出力は、すべて記録のほうに残す。
set -euo pipefail
: "${PROJECT:?}" "${ENVIRONMENT:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"

# Terraformの local.name と同じ。
name=brainoid-notes
records="$PROJECT-$name-plans"
record="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
work=$(mktemp -d)
cd "$(dirname "$0")/terraform/environments/$ENVIRONMENT"

# keep <ファイル>：記録に残し、開くためのURLを返す。記録は上書きできない。
keep() {
  gcloud storage cp "$work/$1" "gs://$records/$record/$1" \
    --content-type "text/plain; charset=utf-8" --no-user-output-enabled >&2 &&
    echo "https://storage.cloud.google.com/$records/$record/$1"
}

# give_up <ファイル> <起きたこと>
give_up() {
  local url
  url=$(keep "$1") || url="記録に残せませんでした"
  echo "::error::$2 くわしい内容：$url"
  exit 1
}

# make_plan [terraform planに足す指定]：plan.bin と、人が読む plan.txt を作る
make_plan() {
  local status=0
  terraform plan -input=false -no-color -detailed-exitcode -var-file "$work/terraform.tfvars" \
    -out "$work/plan.bin" "$@" >"$work/error.txt" 2>&1 || status=$?
  if ((status != 0 && status != 2)); then give_up error.txt "変更を調べられませんでした。"; fi
  {
    list_changes
    echo
    terraform show -no-color "$work/plan.bin"
  } >"$work/plan.txt"
  changed=$((status == 2))
}

# 変わるものを1行ずつ「操作：名前」と書き出す。名前には値が入りうるので、ログには出さない。
list_changes() {
  terraform show -json "$work/plan.bin" | jq --raw-output '
    {create: "足す", update: "変える", delete: "消す", forget: "管理から外す"} as $words
    | [.resource_changes[]? | select(.mode == "managed" and .change.actions != ["no-op"]) | {
        address,
        action: (if (.change.actions | length) > 1 then "作り直す" else $words[.change.actions[0]] end)
      }]
    | sort_by(.action, .address) | .[] | "\(.action)：\(.address)"'
}

# initは値を読まないので、そのまま出してよい。
terraform init -input=false -no-color -lockfile=readonly -backend-config "bucket=$PROJECT-tfstate"
gcloud secrets versions access latest --secret "$name-tfvars" --project "$PROJECT" \
  --out-file "$work/terraform.tfvars"

case "${1:-}" in
  plan)
    # 調べるだけの権限では、鍵をかけられない。途中の状態を読んでも、反映する前にもう一度調べる。
    make_plan -lock=false
    if ((!changed)); then
      echo "::notice::$ENVIRONMENT の構成に、変更はありません"
      exit
    fi
    url=$(keep plan.txt)
    {
      echo "### $ENVIRONMENT の構成の変更"
      echo
      echo "| 操作 | 数 |"
      echo "| --- | --- |"
      list_changes | sed 's/：.*//' | uniq -c | while read -r count action; do
        if [[ "$action" == 消す || "$action" == 作り直す ]]; then action="**$action**"; fi
        echo "| $action | $count |"
      done
      echo
      echo "[くわしい内容]($url)を読んでから、承認してください。Google Cloudのプロジェクトを見られるアカウントで開けます。"
    } | tee -a "$GITHUB_STEP_SUMMARY"
    echo "changed=true" >>"$GITHUB_OUTPUT"
    echo "record=$record" >>"$GITHUB_OUTPUT"
    ;;
  apply)
    gcloud storage cp "gs://$records/${APPROVED:?}/plan.txt" "$work/approved.txt" --no-user-output-enabled
    # 承認を待つ間に配備があると、イメージが新しくなっている。前に調べた結果を使うと、古いイメージに戻してしまう。
    make_plan
    if ! cmp --silent "$work/approved.txt" "$work/plan.txt"; then
      mv "$work/plan.txt" "$work/new-plan.txt"
      give_up new-plan.txt "承認を待つ間に変更の内容が変わったので、反映しませんでした。はじめからやり直してください。"
    fi
    status=0
    terraform apply -input=false -json "$work/plan.bin" 2>&1 | tee "$work/apply.json" |
      jq --unbuffered --raw-input --raw-output 'fromjson? |
        if .type == "change_summary" then ."@message"
        elif .type == "apply_complete" then "1つ反映しました"
        elif .type == "apply_errored" then "1つ反映できませんでした"
        else empty end' || status=$?
    {
      jq --raw-input --raw-output '. as $line | (fromjson? // {"@message": $line})
        | ."@message", (.diagnostic.detail // empty)' "$work/apply.json"
      terraform output -no-color
    } >"$work/result.txt" 2>&1 || true
    if ((status != 0)); then give_up result.txt "反映が途中で止まりました。"; fi
    url=$(keep result.txt)
    echo "$ENVIRONMENT の構成に反映しました。[結果]($url)" | tee -a "$GITHUB_STEP_SUMMARY"
    ;;
  *)
    echo "使い方: infra/terraform.sh plan|apply" >&2
    exit 1
    ;;
esac
