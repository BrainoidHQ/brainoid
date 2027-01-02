#!/usr/bin/env bash
# GitHub Actionsが構成を反映できるようにする。プロジェクトのオーナーが、環境ごとに1回動かす。何度動かしても害はない。
# ここで作るものは、OpenTofuの構成には書かない。書くと、反映する側が、自分の権限を自分で変えられてしまう。
#   infra/bootstrap-actions.sh <dev|staging|prod>
set -euo pipefail

environment="${1:?使い方: infra/bootstrap-actions.sh <dev|staging|prod>}"
region="${REGION:-asia-northeast1}"
# 構成の local.name と同じ。どの製品にも働く役なので、製品の名前は付けない。
name=brainoid

tfvars="$(dirname "$0")/environments/$environment/terraform.tfvars"
if [[ ! -f "$tfvars" ]]; then
  echo "$tfvars がありません。すでに保存してある場合は、次のコマンドで取り出せます：" >&2
  echo "gcloud secrets versions access latest --secret=$name-tfvars --project=<プロジェクトID> --out-file=$tfvars" >&2
  exit 1
fi
value_of() { sed -nE "s/^$1[[:space:]]*=[[:space:]]*\"([^\"]+)\".*/\1/p" "$tfvars"; }
project=$(value_of project_id)
repository=$(value_of github_repository_id)
: "${project:?terraform.tfvars に project_id がありません}"
: "${repository:?terraform.tfvars に github_repository_id がありません}"
number=$(gcloud projects describe "$project" --format 'value(projectNumber)')

state="gs://$project-tfstate"
records="gs://$project-$name-plans"
pool="$name-infra"
# 調べる側は読むだけ。反映する側は構成を変えられるが、承認を通った処理だけが名乗れる。
planner="$name-planner@$project.iam.gserviceaccount.com"
applier="$name-applier@$project.iam.gserviceaccount.com"
# アプリをデプロイする側。構成（modules/environment/deployment.tf）が、先に作っている。
deployer="$name-deployer@$project.iam.gserviceaccount.com"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# 作ったばかりのものは、少しの間「見つからない」と断られることがある。
patiently() {
  for _ in 1 2 3 4 5; do
    if "$@" >/dev/null; then return; fi
    sleep 5
  done
  return 1
}

# 管理画面の入口（Identity-Aware Proxy）が名乗るサービスアカウント。OpenTofuには、作る手段がない。
gcloud services enable iap.googleapis.com --project "$project"
patiently gcloud beta services identity create --service iap.googleapis.com --project "$project"

echo "1/4 GitHubからの認証を受け付けます"
# cloudbillingがないと、OpenTofuが、予算を作る請求先アカウントを知ることができない。
gcloud services enable billingbudgets.googleapis.com cloudbilling.googleapis.com iam.googleapis.com \
  iamcredentials.googleapis.com secretmanager.googleapis.com sts.googleapis.com --project "$project"
gcloud iam workload-identity-pools describe "$pool" --location global --project "$project" >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create "$pool" --location global --project "$project"
# このリポジトリの、mainの infra-apply.yml だけを通す。フォーク、pull request、ほかのブランチからは使えない。
condition="assertion.repository_id == '$repository'
  && assertion.ref == 'refs/heads/main'
  && assertion.event_name in ['push', 'workflow_dispatch']
  && assertion.job_workflow_ref.endsWith('/.github/workflows/infra-apply.yml@refs/heads/main')
  && assertion.environment in ['$environment', '$environment-infra']"
verb=create-oidc
if gcloud iam workload-identity-pools providers describe actions --workload-identity-pool "$pool" \
  --location global --project "$project" >/dev/null 2>&1; then verb=update-oidc; fi
patiently gcloud iam workload-identity-pools providers "$verb" actions --workload-identity-pool "$pool" \
  --location global --project "$project" --issuer-uri https://token.actions.githubusercontent.com \
  --attribute-mapping "google.subject=assertion.sub,attribute.environment=assertion.environment" \
  --attribute-condition "$condition"

echo "2/4 確認用と適用用のサービスアカウントを作成します"
# account <名前> <説明> <GitHubの環境>
account() {
  local email="$1@$project.iam.gserviceaccount.com"
  gcloud iam service-accounts describe "$email" --project "$project" >/dev/null 2>&1 ||
    gcloud iam service-accounts create "$1" --display-name "$2" --project "$project"
  patiently gcloud iam service-accounts add-iam-policy-binding "$email" --project "$project" --condition None \
    --role roles/iam.workloadIdentityUser \
    --member "principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/attribute.environment/$3"
}
account "$name-planner" "構成の変更を確認する" "$environment"
account "$name-applier" "構成の変更を適用する" "$environment-infra"

echo "3/4 権限を付与します（1〜2分かかります）"
# grant <相手> <条件の指定> <役割…>
grant() {
  for role in "${@:3}"; do
    patiently gcloud projects add-iam-policy-binding "$project" --member "serviceAccount:$1" --role "$role" "$2"
  done
}
grant "$planner" --condition=None \
  roles/artifactregistry.reader roles/cloudscheduler.viewer roles/cloudsql.viewer roles/cloudtasks.viewer \
  roles/compute.networkViewer roles/compute.viewer roles/iam.securityReviewer roles/iam.workloadIdentityPoolViewer \
  roles/monitoring.viewer roles/run.viewer roles/serviceusage.apiKeysViewer roles/serviceusage.serviceUsageConsumer \
  roles/storage.bucketViewer
grant "$applier" --condition=None \
  roles/artifactregistry.admin roles/cloudscheduler.admin roles/cloudsql.admin roles/cloudtasks.admin \
  roles/compute.loadBalancerAdmin roles/compute.networkAdmin roles/compute.securityAdmin \
  roles/iam.serviceAccountAdmin roles/iam.serviceAccountUser \
  roles/iam.workloadIdentityPoolAdmin roles/iap.admin roles/logging.configWriter roles/monitoring.editor roles/run.admin \
  roles/serviceusage.apiKeysAdmin roles/serviceusage.serviceUsageAdmin
# 予算（budget.tf）は、このプロジェクトだけのものを作る。請求先アカウントの権限は持たせない。
# Googleが用意した役割でこれができるのは、オーナーや編集者など、何でもできるものだけ。
# custom_role <名前> <説明> <できること>
custom_role() {
  local verb=create
  if gcloud iam roles describe "$1" --project "$project" >/dev/null 2>&1; then verb=update; fi
  gcloud iam roles "$verb" "$1" --project "$project" --title "$2" --permissions "$3" --stage GA --quiet >/dev/null
}
budget_role="${name//-/_}_budget"
custom_role "${budget_role}_reader" "予算を読み取る" billing.resourcebudgets.read
custom_role "${budget_role}_writer" "予算を変更する" billing.resourcebudgets.read,billing.resourcebudgets.write
grant "$planner" --condition=None "projects/$project/roles/${budget_role}_reader"
grant "$applier" --condition=None "projects/$project/roles/${budget_role}_writer"
# プロジェクト全体の権限のうち、配れるのは、構成に書いてある3つだけ。増やすときは、ここにも足して、もう一度動かす。
cat >"$work/roles.json" <<JSON
{
  "title": "$name-roles",
  "expression": "api.getAttribute('iam.googleapis.com/modifiedGrantsByRole', []).hasOnly(['roles/aiplatform.user', 'roles/cloudsql.client', 'roles/cloudsql.instanceUser'])"
}
JSON
grant "$applier" "--condition-from-file=$work/roles.json" roles/resourcemanager.projectIamAdmin
# 触れるバケットは、drive/infra のものだけ。下で作る記録も、stateも、ほかの製品のものも、書き換えられないようにする。
cat >"$work/buckets.json" <<JSON
{
  "title": "$name-buckets",
  "expression": "resource.name.startsWith('projects/_/buckets/$name-drive-recordings-') || resource.name.startsWith('projects/_/buckets/$name-drive-images-')"
}
JSON
grant "$applier" "--condition-from-file=$work/buckets.json" roles/storage.admin
# 自動の更新に失敗したことを、Slackに知らせる（infra/alarm.sh）。できるのは、記録を書き足すことだけ。
grant "$deployer" --condition=None roles/logging.logWriter

echo "4/4 変数とログの保存場所を作成します"
# 変更の内容には、メールアドレスなども出る。プロジェクトの人だけが開けて、90日で消える場所に置く。
echo '{"rule": [{"action": {"type": "Delete"}, "condition": {"age": 90}}]}' >"$work/lifecycle.json"
gcloud storage buckets describe "$records" --project "$project" >/dev/null 2>&1 ||
  gcloud storage buckets create "$records" --project "$project" --location "$region" \
    --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update "$records" --lifecycle-file "$work/lifecycle.json" --update-labels "product=$name"
gcloud secrets describe "$name-tfvars" --project "$project" >/dev/null 2>&1 ||
  gcloud secrets create "$name-tfvars" --project "$project" --labels "product=$name" \
    --replication-policy user-managed --locations "$region"
# stateのバケットは、ほかの製品と共用する。中身に触れるのは、この環境の分だけにする。
cat >"$work/state.json" <<JSON
{
  "title": "$name-state",
  "expression": "resource.name.startsWith('projects/_/buckets/$project-tfstate/objects/$name/')"
}
JSON
for member in "$planner" "$applier"; do
  # stateと、変更の一覧を暗号化する鍵（infra/bootstrap.sh）。調べるだけでも、一覧を書くのに要る。
  patiently gcloud kms keys add-iam-policy-binding environment --keyring brainoid-shared --location asia-northeast1 \
    --project "$project" --member "serviceAccount:$member" --role roles/cloudkms.cryptoKeyEncrypterDecrypter --condition None
  # 書き足せるが、書き換えも消すこともできない。承認したあとで、内容をすり替えられないようにするため。
  for role in roles/storage.objectCreator roles/storage.objectViewer; do
    patiently gcloud storage buckets add-iam-policy-binding "$records" --member "serviceAccount:$member" --role "$role"
  done
  patiently gcloud storage buckets add-iam-policy-binding "$state" --member "serviceAccount:$member" \
    --role roles/storage.legacyBucketReader --condition None
  patiently gcloud secrets add-iam-policy-binding "$name-tfvars" --project "$project" \
    --member "serviceAccount:$member" --role roles/secretmanager.secretAccessor --condition None
done
patiently gcloud storage buckets add-iam-policy-binding "$state" --member "serviceAccount:$planner" \
  --role roles/storage.objectViewer --condition-from-file "$work/state.json"
patiently gcloud storage buckets add-iam-policy-binding "$state" --member "serviceAccount:$applier" \
  --role roles/storage.objectUser --condition-from-file "$work/state.json"
# 2回目からは預け直さない。預けてある値のほうが新しいことがある。
if [[ -z "$(gcloud secrets versions list "$name-tfvars" --project "$project" --limit 1 --format 'value(name)')" ]]; then
  gcloud secrets versions add "$name-tfvars" --project "$project" --data-file "$tfvars"
fi

cat <<END

完了しました。GitHubの環境に、次の2つを登録してください。
INFRA_IDENTITY_PROVIDER にはプロジェクト番号が入っているので、公開のログに出ないように、Variables ではなく Secrets に登録します。
  $environment の Variables：
  GCP_PROJECT_ID          = $project
  $environment と $environment-infra の両方の Secrets：
  INFRA_IDENTITY_PROVIDER = projects/$number/locations/global/workloadIdentityPools/$pool/providers/actions
END
