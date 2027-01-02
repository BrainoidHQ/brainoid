# モデルを呼べるのはworkerだけ、workerを呼べるのは列とスケジューラーだけにする。

resource "google_service_account" "tasks" {
  project      = var.platform.project_id
  account_id   = "brainoid-notes-tasks"
  display_name = "AIのジョブのキュー"
}

resource "google_project_iam_member" "worker_calls_model" {
  project = var.platform.project_id
  role    = "roles/aiplatform.user"
  member  = module.worker.member
}

# 返事と「いま動かす」はAPIが、時刻の来たエージェントはworkerが、列に入れる。
resource "google_cloud_tasks_queue_iam_member" "app_adds_replies" {
  project  = var.platform.project_id
  location = google_cloud_tasks_queue.ai.location
  name     = google_cloud_tasks_queue.ai.name
  role     = "roles/cloudtasks.enqueuer"
  member   = var.app_member
}

locals {
  adds_agents = {
    app    = var.app_member
    worker = module.worker.member
  }
}

resource "google_cloud_tasks_queue_iam_member" "add_agents" {
  for_each = local.adds_agents
  project  = var.platform.project_id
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

resource "google_cloud_run_v2_service_iam_member" "tasks_call_worker" {
  project  = var.platform.project_id
  location = google_cloud_run_v2_service.worker.location
  name     = google_cloud_run_v2_service.worker.name
  role     = "roles/run.invoker"
  member   = google_service_account.tasks.member
}

resource "google_cloud_run_v2_service_iam_member" "scheduler_calls_worker" {
  project  = var.platform.project_id
  location = google_cloud_run_v2_service.worker.location
  name     = google_cloud_run_v2_service.worker.name
  role     = "roles/run.invoker"
  member   = var.scheduler.member
}
