#!/usr/bin/env bash
# カードでの支払いに要るものを、StripeとSecret Managerに用意する。プロジェクトのオーナーが、環境ごとに1回動かす。
# 何度動かしても害はない。鍵を入れ替えるときも、これをもう一度動かす。
#   account/infra/stripe.sh <dev|staging|prod> <プロジェクトID>
# 聞かれた鍵は、画面にも、ファイルにも、コマンドの引数にも残さない。
set -euo pipefail

usage="使い方: account/infra/stripe.sh <dev|staging|prod> <プロジェクトID>"
environment="${1:?$usage}"
project="${2:?$usage}"
region="${REGION:-asia-northeast1}"
# 構成（infra/modules/environment と admin/infra）が付けた名前と同じ。
name=brainoid
app=brainoid-app
admin=brainoid-admin
version=2026-12-16.endive
for tool in gcloud curl jq; do
  command -v "$tool" >/dev/null || { echo "$tool をインストールしてから、もう一度実行してください" >&2; exit 1; }
done
# 本番だけが、本物のカードを使う。取り違えると、ただでBrainoid Plusや残高が手に入ったり、試しただけでお金が動いたりする。
case "$environment" in
  dev | staging) mode='test' ;;
  prod) mode='live' ;;
  *) echo "$usage" >&2; exit 1 ;;
esac

# 預けた値のほうが新しい。まだ預けていなければ、手元のものを見る。
tfvars=$(gcloud secrets versions access latest --secret "$name-tfvars" --project "$project" 2>/dev/null) ||
  tfvars=$(cat "$(dirname "$0")/../../infra/environments/$environment/terraform.tfvars") ||
  { echo "terraform.tfvars が見つかりません。先に、環境を作成してください（docs/setup-google-cloud.md の1）" >&2; exit 1; }
value_of() { sed -nE "s/^$1[[:space:]]*=[[:space:]]*\"([^\"]+)\".*/\1/p" <<<"$tfvars"; }
if [[ "$(value_of project_id)" != "$project" ]]; then
  echo "terraform.tfvars の project_id が、$project と違います" >&2
  exit 1
fi
number=$(gcloud projects describe "$project" --format 'value(projectNumber)')
# 支払いの画面があるのは、Account。構成の local.account_url と同じ。
domain=$(value_of account_domain)
url="https://${domain:-account---$app-$number.$region.run.app}"

# ask <何の鍵か> <始まりの文字>：打っても、画面に出さない。取り違えたら、何もせずに止まる
ask() {
  local key
  read -rsp "$1: " key </dev/tty
  echo >/dev/tty
  if [[ ! "$key" =~ ^$2_${mode}_[0-9A-Za-z_]+$ ]]; then
    echo "$environment では、$2_${mode}_ で始まる鍵を使います。もう一度、最初から実行してください" >&2
    return 1
  fi
  printf %s "$key"
}
# stripe <鍵> <メソッド> <パス> [curlの指定…]：最後の行に、HTTPの番号を付けて返す
stripe() {
  curl -sS --config <(printf 'user = "%s:"\n' "$1") -X "$2" "https://api.stripe.com$3" \
    -H "Stripe-Version: $version" -w '\n%{http_code}' "${@:4}"
}
# need <…stripeと同じ…>：うまくいかなければ、理由を出して止まる
need() {
  local reply
  reply=$(stripe "$@")
  if [[ "${reply##*$'\n'}" != 2* ]]; then
    echo "Stripeに拒否されました（$2 $3）：$(jq -r '.error.message // .' <<<"${reply%$'\n'*}")" >&2
    return 1
  fi
  printf %s "${reply%$'\n'*}"
}
# keep <名前> <サービスアカウント…>：標準入力から受け取った鍵を預け、書いたサーバーだけが読めるようにする
keep() {
  local reader
  gcloud secrets describe "$1" --project "$project" >/dev/null 2>&1 ||
    gcloud secrets create "$1" --project "$project" --labels "product=$name" \
      --replication-policy user-managed --locations "$region" --quiet
  gcloud secrets versions add "$1" --project "$project" --data-file - --quiet
  for reader in "${@:2}"; do
    gcloud secrets add-iam-policy-binding "$1" --project "$project" --condition None \
      --member "serviceAccount:$reader@$project.iam.gserviceaccount.com" \
      --role roles/secretmanager.secretAccessor --quiet >/dev/null
  done
}

cat <<END
$url での支払いを準備します。
Stripeの画面（https://dashboard.stripe.com/apikeys）から、鍵を2つコピーしてください。貼り付けた文字は、画面に表示されません。
END
setup=$(ask "1つ目：初期設定だけに使う鍵（このあと、どこにも保存しません）" "[rs]k")
runtime=$(ask "2つ目：サービスが使い続ける、権限を絞った鍵" "rk")

echo "1/4 鍵の権限を確認します"
# ないものを、変えたり見たりしようとしてみる。権限があれば「見つからない」、なければ403と返る。
missing=()
# can <権限の名前> <メソッド> <パス> [curlの指定…]
can() {
  local reply
  reply=$(stripe "$runtime" "${@:2}")
  case "${reply##*$'\n'}" in
    400 | 404) ;;
    401) echo "2つ目の鍵が、正しくありません" >&2; exit 1 ;;
    403) missing+=("$1") ;;
    *) echo "Stripeと通信できません：$(jq -r '.error.message // .' <<<"${reply%$'\n'*}")" >&2; exit 1 ;;
  esac
}
can customer_write POST /v1/customers/cus_none
can subscription_write POST /v1/subscriptions/sub_none
can checkout_session_write POST /v1/checkout/sessions/cs_none/expire
can customer_portal_write POST /v1/billing_portal/sessions -d customer=cus_none
can charge_write POST /v1/refunds -d charge=ch_none
can dispute_read GET /v1/disputes/dp_none
if ((${#missing[@]})); then
  printf '2つ目の鍵に、次の権限を追加してください：%s\n' "$(IFS=,; echo "${missing[*]}")" >&2
  exit 1
fi

echo "2/4 商品と、解約やカードの変更の画面を作成します"
# product <番号> <名前>：番号は account/core/src/payments/stripe.ts と同じ。名前は、支払いの画面と領収書に出る
product() {
  if [[ "$(stripe "$setup" GET "/v1/products/$1")" == *$'\n200' ]]; then
    need "$setup" POST "/v1/products/$1" --data-urlencode "name=$2" >/dev/null
  else
    need "$setup" POST /v1/products -d "id=$1" --data-urlencode "name=$2" >/dev/null
  fi
}
product brainoid-plus "Brainoid Plus"
product brainoid-ai-balance "Brainoid AIの残高"
# 同じStripeのアカウントに、ほかの環境のものがあっても、自分の分だけを直す。
portal=$(need "$setup" GET "/v1/billing_portal/configurations?active=true&limit=100" |
  jq -r --arg url "$url" 'first(.data[] | select(.metadata.app == $url) | .id) // empty')
portal=$(need "$setup" POST "/v1/billing_portal/configurations${portal:+/$portal}" \
  -d "metadata[app]=$url" -d "default_return_url=$url" \
  -d "features[browser_binding][enabled]=true" \
  -d "features[customer_update][enabled]=true" -d "features[customer_update][allowed_updates][0]=email" \
  -d "features[invoice_history][enabled]=true" \
  -d "features[payment_method_update][enabled]=true" \
  -d "features[subscription_cancel][enabled]=true" -d "features[subscription_cancel][mode]=at_period_end" |
  jq -r .id)
# 2つの鍵が、別のアカウントのものなら、ここで気づける。
need "$runtime" GET "/v1/billing_portal/configurations/$portal" >/dev/null

echo "3/4 Stripeからの通知の送信先を作成します"
# 署名の鍵は、作ったときにしか見られない。預け終えてから、前の送り先を消す。
old=$(need "$setup" GET "/v2/core/event_destinations?limit=100" |
  jq -r --arg url "$url" '.data[] | select(.metadata.app == $url) | .id')
destination=$(jq -n --arg url "$url" '{
  name: "Brainoid", type: "webhook_endpoint", event_payload: "thin",
  webhook_endpoint: {url: "\($url)/api/account/payments/events"}, metadata: {app: $url},
  include: ["webhook_endpoint.signing_secret"],
  enabled_events: ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
    "customer.subscription.paused", "customer.subscription.resumed", "checkout.session.completed",
    "charge.refunded", "refund.updated", "refund.failed", "charge.dispute.created", "charge.dispute.closed"] | map("v1.\(.)")
}')
signing=$(need "$setup" POST /v2/core/event_destinations \
  -H "Content-Type: application/json" --data-binary "$destination" | jq -er .webhook_endpoint.signing_secret)
printf %s "$signing" | keep "$name-stripe-webhook" "$app"
for id in $old; do need "$setup" DELETE "/v2/core/event_destinations/$id" >/dev/null; done

echo "4/4 サービスが使う鍵を保存します"
# 管理画面は、利用を止めた人の、次の引き落としを止めるのに使う。
printf %s "$runtime" | keep "$name-stripe-key" "$app" "$admin"

cat <<END

完了しました。初めての場合は、terraform.tfvars に次を書き、適用してください（docs/setup-google-cloud.md の「Accept card payments」）。
どれも、秘密ではありません。

payments = {
  portal         = "$portal"
  disclosure_url = "" # 特定商取引法に基づく表記のURL。prodでは必須
}

すでに適用済みで、鍵を入れ替えた場合は、次のコマンドで再読み込みしてください。そのあとで、前の鍵をStripeの画面で無効にします。
for service in $app $admin; do
  gcloud run services update \$service --project $project --region $region --update-secrets STRIPE_SECRET_KEY=$name-stripe-key:latest
done
END
