resource "google_service_account" "api" {
  project      = var.project_id
  account_id   = "brainoid-api"
  display_name = "APIと定期ジョブ"
}

resource "google_service_account" "worker" {
  project      = var.project_id
  account_id   = "brainoid-worker"
  display_name = "AIの返事を書くサーバー"
}

resource "google_service_account" "tasks" {
  project      = var.project_id
  account_id   = "brainoid-tasks"
  display_name = "AIの仕事を渡す列"
}

resource "google_service_account" "migrator" {
  project      = var.project_id
  account_id   = "brainoid-migrator"
  display_name = "データベースの移行"
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "brainoid-scheduler"
  display_name = "定期ジョブの起動"
}

resource "google_service_account" "deployer" {
  project      = var.project_id
  account_id   = "brainoid-deployer"
  display_name = "GitHub Actionsからの配備"
}

resource "google_project_iam_member" "database" {
  for_each = {
    for pair in setproduct(["api", "migrator", "worker"], ["roles/cloudsql.client", "roles/cloudsql.instanceUser"]) :
    "${pair[0]} ${pair[1]}" => { account = pair[0], role = pair[1] }
  }
  project = var.project_id
  role    = each.value.role
  member = {
    api      = google_service_account.api.member
    migrator = google_service_account.migrator.member
    worker   = google_service_account.worker.member
  }[each.value.account]
}

# ---- AI。モデルを呼べるのはworkerだけ、workerを呼べるのは列とスケジューラーだけにする ----

resource "google_project_iam_member" "worker_calls_model" {
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = google_service_account.worker.member
}

# 返事と「いま動かす」はAPIが、時刻の来たエージェントはworkerが、列に入れる。
resource "google_cloud_tasks_queue_iam_member" "api_adds_replies" {
  project  = var.project_id
  location = google_cloud_tasks_queue.ai.location
  name     = google_cloud_tasks_queue.ai.name
  role     = "roles/cloudtasks.enqueuer"
  member   = google_service_account.api.member
}

resource "google_cloud_tasks_queue_iam_member" "add_agents" {
  for_each = local.adds_agents
  project  = var.project_id
  location = google_cloud_tasks_queue.agents.location
  name     = google_cloud_tasks_queue.agents.name
  role     = "roles/cloudtasks.enqueuer"
  member   = each.value
}

# 列がworkerを呼ぶときの名乗りを、列に入れる側が指定できるようにする。
resource "google_service_account_iam_member" "act_as_tasks" {
  for_each           = local.adds_agents
  service_account_id = google_service_account.tasks.name
  role               = "roles/iam.serviceAccountUser"
  member             = each.value
}

locals {
  adds_agents = {
    api    = google_service_account.api.member
    worker = google_service_account.worker.member
  }
}

resource "google_cloud_run_v2_service_iam_member" "tasks_call_worker" {
  project  = var.project_id
  location = google_cloud_run_v2_service.worker.location
  name     = google_cloud_run_v2_service.worker.name
  role     = "roles/run.invoker"
  member   = google_service_account.tasks.member
}

resource "google_cloud_run_v2_service_iam_member" "scheduler_calls_worker" {
  project  = var.project_id
  location = google_cloud_run_v2_service.worker.location
  name     = google_cloud_run_v2_service.worker.name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

# ---- 配備の権限。鍵ファイルを作らず、GitHubの身分証明をそのまま使う ----

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  depends_on                = [google_project_service.this]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "actions"
  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository_id" = "assertion.repository_id"
  }
  # このリポジトリの、mainブランチの、Noteのこの環境向けの処理だけを通す。
  # リポジトリには、ほかの製品も入る。GitHubの環境の名前で見分ける。
  attribute_condition = join(" && ", [
    "assertion.repository_id == '${var.github_repository_id}'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.environment == 'note-${var.environment}'",
  ])
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "github_deploys" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}

resource "google_project_iam_member" "deployer_run" {
  project = var.project_id
  role    = "roles/run.developer"
  member  = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as" {
  for_each = {
    api      = google_service_account.api.name
    migrator = google_service_account.migrator.name
    worker   = google_service_account.worker.name
  }
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

resource "google_artifact_registry_repository_iam_member" "deployer_pushes" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

resource "google_artifact_registry_repository_iam_member" "readers" {
  for_each   = toset(var.image_readers)
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${each.value}"
}
