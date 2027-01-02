#!/usr/bin/env bash
# どの試験も、どれかの製品のCIから動くことを確かめる。CIから動かす。
#   .github/check-coverage.sh
set -euo pipefail
cd "$(dirname "$0")/.."
wrong=0
fail() {
  echo "::error file=$1::$2"
  wrong=1
}

# サーバーと画面の試験は、製品の test/ に置く。部品だけの試験は、その部品の中に置き、package.json の test で動かす。
while read -r file; do
  case "$file" in
    */test/browser/*.e2e.ts | */test/api/*.test.ts) [[ "$file" =~ ^[^/]+/test/ ]] && continue ;;
    *.e2e.ts) ;;
    *)
      part=$(dirname "$file")
      until [[ -f "$part/package.json" ]]; do part=$(dirname "$part"); done
      [[ "$part" != . ]] && jq --exit-status .scripts.test "$part/package.json" >/dev/null && continue
      ;;
  esac
  fail "$file" "このテストは、どのCIからも実行されません。サーバーのテストは <製品>/test/api/、画面のテストは <製品>/test/browser/ に置いてください"
done < <(git ls-files '*.e2e.ts' '*.test.ts' '*.test.tsx' ':!.agents')

# 部品のあるフォルダには、CIを作る。
for product in $(git ls-files '*/package.json' | cut -d / -f 1 | sort -u); do
  if [[ ! -f ".github/workflows/$product-ci.yml" ]]; then
    fail "$product" ".github/workflows/$product-ci.yml がありません"
  fi
done

# mainに入ったときも、全部のCIが動き、どれかが落ちたらデプロイしない。
for file in .github/workflows/*-ci.yml; do
  name=$(basename "$file" -ci.yml)
  [[ "$name" == product ]] && continue
  if ! grep --quiet "uses: ./$file" .github/workflows/deploy.yml ||
    ! grep --quiet --extended-regexp "^    needs: \[.*\b$name\b.*\]" .github/workflows/deploy.yml; then
    fail "$file" "deploy.yml が、このCIの完了を待っていません"
  fi
done
exit "$wrong"
