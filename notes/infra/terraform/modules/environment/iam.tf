resource "google_service_account" "api" {
  project      = var.project_id
  account_id   = "${local.name}-api"
  display_name = "APIと定期ジョブ"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "worker" {
  project      = var.project_id
  account_id   = "${local.name}-worker"
  display_name = "AIの返事を書くサーバー"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "admin" {
  project      = var.project_id
  account_id   = "${local.name}-admin"
  display_name = "管理画面のサーバー"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "tasks" {
  project      = var.project_id
  account_id   = "${local.name}-tasks"
  display_name = "AIの仕事を渡す列"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "migrator" {
  project      = var.project_id
  account_id   = "${local.name}-migrator"
  display_name = "データベースの移行"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "${local.name}-scheduler"
  display_name = "定期ジョブの起動"
  depends_on   = [google_project_service.this]
}

resource "google_service_account" "deployer" {
  project      = var.project_id
  account_id   = "${local.name}-deployer"
  display_name = "GitHub Actionsからの配備"
  depends_on   = [google_project_service.this]
}

locals {
  database_users = {
    api      = google_service_account.api.member
    migrator = google_service_account.migrator.member
    worker   = google_service_account.worker.member
    admin    = google_service_account.admin.member
  }
}

# つなげるのは、Notesのデータベースだけ。同じプロジェクトにある、ほかの製品のものにはつなげない。
resource "google_project_iam_member" "database_connect" {
  for_each = local.database_users
  project  = var.project_id
  role     = "roles/cloudsql.client"
  member   = each.value
  condition {
    title      = "${local.name}-database"
    expression = "resource.name == 'projects/${var.project_id}/instances/${google_sql_database_instance.main.name}' && resource.type == 'sqladmin.googleapis.com/Instance'"
  }
}

resource "google_project_iam_member" "database_login" {
  for_each = local.database_users
  project  = var.project_id
  role     = "roles/cloudsql.instanceUser"
  member   = each.value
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

# ---- 管理画面。サーバーを呼べるのは入口だけ、入口を通れるのは運営する人だけにする ----

# 入口が名乗るサービスアカウントは、Googleが用意する。infra/bootstrap-actions.sh が、先に作っておく。
resource "google_cloud_run_v2_service_iam_member" "entrance_calls_admin" {
  project  = var.project_id
  location = google_cloud_run_v2_service.admin.location
  name     = google_cloud_run_v2_service.admin.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-iap.iam.gserviceaccount.com"
}

# メールアドレスは、for_eachの鍵にしない。鍵は、Terraformの出力で、変わるものの名前に入る。
resource "google_iap_web_cloud_run_service_iam_binding" "operators" {
  count                  = length(var.admin_emails) > 0 ? 1 : 0
  project                = var.project_id
  location               = google_cloud_run_v2_service.admin.location
  cloud_run_service_name = google_cloud_run_v2_service.admin.name
  role                   = "roles/iap.httpsResourceAccessor"
  members                = [for email in var.admin_emails : "user:${lower(email)}"]
}

# ---- 配備の権限。鍵ファイルを作らず、GitHubの身分証明をそのまま使う ----

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "${local.name}-github"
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
  # このリポジトリの、mainブランチの、Notesのこの環境向けの処理だけを通す。
  # リポジトリには、ほかの製品も入る。GitHubの環境の名前で見分ける。
  attribute_condition = join(" && ", [
    "assertion.repository_id == '${var.github_repository_id}'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.environment == 'notes-${var.environment}'",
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

# 差し替えられるのは、Notesのサービスとジョブだけ。
resource "google_cloud_run_v2_service_iam_member" "deployer" {
  for_each = {
    app    = google_cloud_run_v2_service.app.name
    sync   = google_cloud_run_v2_service.sync.name
    worker = google_cloud_run_v2_service.worker.name
    admin  = google_cloud_run_v2_service.admin.name
  }
  project  = var.project_id
  location = var.region
  name     = each.value
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

resource "google_cloud_run_v2_job_iam_member" "deployer" {
  for_each = local.jobs
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.jobs[each.key].name
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as" {
  for_each = {
    api      = google_service_account.api.name
    migrator = google_service_account.migrator.name
    worker   = google_service_account.worker.name
    admin    = google_service_account.admin.name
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
