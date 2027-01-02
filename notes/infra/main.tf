# Notesだけが使うサーバー。ノートの同時編集と、AI。画面とAPIのサーバーは、全製品で1つなので infra/modules/environment にある。

locals {
  worker     = "brainoid-notes-worker"
  worker_url = "https://${local.worker}-${var.platform.project_number}.${var.platform.region}.run.app"
  # ほとんどの時間は、AIの返事を待っているだけ。1台で何人分も受け持てる。
  works_per_worker = 8
  # エージェントが朝に集中しても、人への返事と、1分ごとの見回りの場所を空けておく。
  agents_at_once  = 4
  replies_at_once = var.max_worker_instances * local.works_per_worker - local.agents_at_once - 1
  # 空のままなら、AIに関わるものは画面に何も出ない。
  queue_env = var.ai_enabled ? {
    WORKER_URL       = local.worker_url
    TASK_QUEUE       = google_cloud_tasks_queue.ai.id
    AGENT_TASK_QUEUE = google_cloud_tasks_queue.agents.id
    TASK_ACCOUNT     = google_service_account.tasks.email
  } : {}
  env = {
    sync   = merge(var.sync_env, { DB_USER = module.sync.user })
    worker = merge(var.worker_env, local.queue_env, { DB_USER = module.worker.user })
  }
  # 請求の画面で、ほかの製品と費用を分けて見られるようにする。
  labels = { product = "brainoid-notes" }
}

module "sync" {
  source            = "../../infra/modules/database-client"
  project_id        = var.platform.project_id
  name              = "brainoid-notes-sync"
  description       = "ノートの同時編集のサーバー"
  database_instance = var.platform.database_instance
}

module "worker" {
  source            = "../../infra/modules/database-client"
  project_id        = var.platform.project_id
  name              = local.worker
  description       = "AIの返事を作成するサーバー"
  database_instance = var.platform.database_instance
}

# 書いている人とつながり続けるサーバー。APIとは、止め時も増やし方も違うので分ける。
resource "google_cloud_run_v2_service" "sync" {
  project              = var.platform.project_id
  name                 = "brainoid-notes-sync"
  location             = var.platform.region
  labels               = local.labels
  deletion_protection  = var.platform.keep
  ingress              = var.platform.ingress
  invoker_iam_disabled = true

  scaling {
    min_instance_count = var.min_instances
    max_instance_count = var.max_sync_instances
  }

  template {
    service_account = module.sync.email
    # つながっていられる上限。過ぎると切れて、画面が続きからつなぎ直す。
    timeout                          = "3600s"
    max_instance_request_concurrency = 1000

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = var.platform.network
        subnetwork = var.platform.subnetwork
      }
    }

    containers {
      # 起動するファイルは infra/deploy.sh が指定する。仮のイメージには入っていないため。
      image = var.platform.placeholder_image

      dynamic "env" {
        for_each = local.env.sync
        content {
          name  = env.key
          value = env.value
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        # 届いた更新のあとに、一覧や履歴へ反映する仕事がある。その間も動かし続ける。
        cpu_idle          = false
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }
}

# AIの返事を書き、エージェントを働かせるサーバー。1回の仕事が長いので、APIとは分ける。外からは呼べない。
resource "google_cloud_run_v2_service" "worker" {
  project             = var.platform.project_id
  name                = local.worker
  location            = var.platform.region
  labels              = local.labels
  deletion_protection = var.platform.keep
  ingress             = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  # 列とスケジューラーは、このURLあてだと名乗って呼ぶ。
  custom_audiences = [local.worker_url]

  scaling {
    min_instance_count = 0
    max_instance_count = var.max_worker_instances
  }

  template {
    service_account = module.worker.email
    # 1つの返事は5分、エージェントの仕事は8分で打ち切る。その片付けまで待てる長さにする。
    timeout                          = "600s"
    max_instance_request_concurrency = local.works_per_worker

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = var.platform.network
        subnetwork = var.platform.subnetwork
      }
    }

    containers {
      # 起動するファイルは infra/deploy.sh が指定する。仮のイメージには入っていないため。
      image = var.platform.placeholder_image

      dynamic "env" {
        for_each = local.env.worker
        content {
          name  = env.key
          value = env.value
        }
      }

      resources {
        limits = {
          cpu = "1"
          # とても長いノートの返事が、8つ重なっても足りる大きさ。録音は、小さくしたものを、作る間だけここに置く（1時間で約30MB）。
          memory = "2Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }
}

# AIの仕事の列。workerが落ちても、待ってからもう一度渡す。
resource "google_cloud_tasks_queue" "ai" {
  project  = var.platform.project_id
  location = var.platform.region
  name     = "brainoid-notes-ai"

  rate_limits {
    max_concurrent_dispatches = local.replies_at_once
    max_dispatches_per_second = 5
  }
  retry_config {
    max_attempts  = 8
    min_backoff   = "5s"
    max_backoff   = "60s"
    max_doublings = 4
  }
}

# エージェントの仕事の列。急がないので、少しずつ渡す。
resource "google_cloud_tasks_queue" "agents" {
  project  = var.platform.project_id
  location = var.platform.region
  name     = "brainoid-notes-agents"

  rate_limits {
    max_concurrent_dispatches = local.agents_at_once
    max_dispatches_per_second = 1
  }
  retry_config {
    max_attempts  = 8
    min_backoff   = "30s"
    max_backoff   = "300s"
    max_doublings = 4
  }
}

# 1分ごとに、時刻の来たエージェントがいないかを見る。1回抜けても、次の回が拾う。
resource "google_cloud_scheduler_job" "agents" {
  project          = var.platform.project_id
  region           = var.platform.region
  name             = "brainoid-notes-agents"
  description      = "実行時刻になったエージェントを起動する"
  schedule         = "* * * * *"
  time_zone        = "Asia/Tokyo"
  attempt_deadline = "60s"
  paused           = !var.ai_enabled
  http_target {
    http_method = "POST"
    uri         = "${local.worker_url}/tick"
    oidc_token {
      service_account_email = var.scheduler.email
      audience              = local.worker_url
    }
  }
  depends_on = [google_cloud_run_v2_service_iam_member.scheduler_calls_worker]
}
