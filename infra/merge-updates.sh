#!/usr/bin/env bash
# Dependabotが出した更新のうち、確かめに通ったものをmainに入れる。.github/workflows/updates.yml から、1日1回呼ぶ。
# 自動で入れるのは、脆弱性を直す小さな版の変更と、Node.jsのイメージの小さな版の変更だけ。大きな版の変更は壊れやすいので、人が見る。
# pull requestの中身は、ここでは動かさない。mainに書ける鍵を持っているため。
#   GH_TOKEN=... GITHUB_REPOSITORY=<持ち主>/<名前> infra/merge-updates.sh
# 結果は GITHUB_OUTPUT に書く。merged：入れた数。waiting：人が見るもの（1度だけ知らせるように、札を付ける）。
set -euo pipefail
: "${GH_TOKEN:?}"
repo="repos/${GITHUB_REPOSITORY:?}"
label=needs-maintainer
# この日数を過ぎても入らなければ、理由が何でも、人が見る。
patience_days=7
merged=0
waiting=()
cd "$(dirname "$0")/.."

# 通っていないといけない確かめ。製品を足しても、ここは直さなくてよい。
required=(shared/repository app/migrations app/image)
for file in .github/workflows/*-ci.yml; do
  product=$(basename "$file" -ci.yml)
  [[ "$product" == product ]] && continue
  required+=("$product/check")
  if compgen -G "$product/test/browser/*.e2e.ts" >/dev/null; then required+=("$product/e2e"); fi
  if compgen -G "$product/infra/*.tf" >/dev/null; then required+=("$product/infra"); fi
done

# verdict <コミット>：passed、failed、pendingのどれか。大事な確かめが動いていないときに、通ったことにしない。
verdict() {
  gh api "$repo/commits/$1/check-runs?per_page=100" | jq --raw-output '
    [.check_runs[] | {name: (.name | gsub(" "; "")), status, conclusion}] as $runs
    | if any($runs[]; .status == "completed" and (.conclusion | IN("success", "skipped", "neutral") | not)) then "failed"
      elif any($runs[]; .status != "completed") then "pending"
      elif all($ARGS.positional[]; . as $name | any($runs[]; .name == $name and .conclusion == "success")) then "passed"
      else "pending" end' --args "${required[@]}"
}

# retry <コミット>：失敗した仕事を、1度だけやり直す。公開から1日たっていない版は、翌日なら通る。もうやり直していたら失敗を返す。
retry() {
  local runs
  runs=$(gh api "$repo/actions/runs?head_sha=$1&status=failure&per_page=100" \
    --jq '.workflow_runs[] | select(.run_attempt == 1) | .id')
  [[ -n "$runs" ]] || return 1
  for run in $runs; do gh api --method POST "$repo/actions/runs/$run/rerun-failed-jobs" >/dev/null; done
}

updates=$(gh api "$repo/pulls?state=open&base=main&per_page=100" --jq '
  .[] | select(.user.login == "dependabot[bot]" and .head.repo.full_name == .base.repo.full_name)
  | [.number, .head.sha, .head.ref, any(.labels[]; .name == "'"$label"'"), ((now - (.created_at | fromdate)) / 86400 | floor)] | @tsv')

while IFS=$'\t' read -r number sha branch is_told age; do
  [[ -n "$number" ]] || continue
  needs_person=false
  case "$branch" in
    # .github/dependabot.yml の npm-security にまとめたもの。小さな版の変更だけが入る。
    dependabot/npm_and_yarn/npm-security-* | dependabot/docker/app/*)
      # だれかがあとから書き足したものは、自動では入れない。
      untouched=$(gh api "$repo/pulls/$number/commits?per_page=100" \
        --jq 'all(.[]; .author.login == "dependabot[bot]" and .commit.verification.verified)')
      result=$(verdict "$sha")
      echo "#$number: $result"
      if [[ "$untouched" != true ]]; then
        needs_person=true
      elif [[ "$result" == passed ]] &&
        gh api --method PUT "$repo/pulls/$number/merge" -f sha="$sha" -f merge_method=squash >/dev/null; then
        merged=$((merged + 1))
        continue
      elif [[ "$result" == failed ]] && ! retry "$sha"; then
        needs_person=true
      elif ((age >= patience_days)); then
        needs_person=true
      fi
      ;;
    dependabot/npm_and_yarn/*) needs_person=true ;;
    # GitHub Actionsの部品の更新は、脆弱性とは限らず、この鍵では入れられない。急がないので、知らせない。
    *) continue ;;
  esac
  if [[ "$needs_person" == true && "$is_told" != true ]]; then
    gh api --method POST "$repo/issues/$number/labels" -f "labels[]=$label" >/dev/null
    waiting+=("#$number")
  fi
done <<<"$updates"

echo "取り込んだ数：$merged、人の確認が必要なもの：${waiting[*]:-なし}"
{
  echo "merged=$merged"
  echo "waiting=${waiting[*]:-}"
} >>"${GITHUB_OUTPUT:-/dev/stdout}"
