#!/usr/bin/env bash
# 管理画面の入口（Identity-Aware Proxy）に、OAuthのクライアントを渡す。
# プロジェクトが組織に入っていないときと、組織の外のアカウントで開くときだけ要る。
# 秘密の値は、OpenTofuにも、GitHubにも渡さない。自分のコンピューターで動かし、ここに貼る。何度動かしても害はない。
#   admin/infra/set-oauth-client.sh <プロジェクトID>
set -euo pipefail
project="${1:?使い方: admin/infra/set-oauth-client.sh <プロジェクトID>}"
if [[ -n "${CI:-}" ]]; then
  echo "GitHub Actionsでは実行できません。公開のログに、秘密の値が残ることがあります" >&2
  exit 1
fi

read -rp "クライアントID: " id
read -rsp "クライアントシークレット（入力しても、画面には表示されません）: " secret
echo
if [[ ! "$id" =~ ^[0-9a-z-]+\.apps\.googleusercontent\.com$ || ! "$secret" =~ ^[0-9A-Za-z_-]+$ ]]; then
  echo "クライアントIDは .apps.googleusercontent.com で終わる文字列、シークレットは英数字と - _ だけの文字列です" >&2
  exit 1
fi

# 自分だけが読めるフォルダに置き、終わったら消す。
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '{"accessSettings": {"oauthSettings": {"clientId": "%s", "clientSecret": "%s"}}}\n' "$id" "$secret" \
  >"$work/settings.json"
gcloud services enable iap.googleapis.com --project "$project"
gcloud iap settings set "$work/settings.json" --project "$project" --quiet >/dev/null

cat <<END
設定しました。クライアントの「承認済みのリダイレクトURI」に、次があることを確認してください。
  https://iap.googleapis.com/v1/oauth/clientIds/$id:handleRedirect
END
