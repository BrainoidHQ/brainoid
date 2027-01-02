# 画面とAPIのサーバーと、データベースに触るジョブ。どれも、1つのイメージから動かす。
locals {
  app_env = merge(local.database_env, local.files_env, local.plus_env, local.addresses, local.auth_env, local.ai_env, module.notes.queue_env, local.visitor_env, local.terms_env, local.payment_env, {
    DB_USER        = module.app_client.user
    AUTH_API_KEY   = google_apikeys_key.web.key_string
    AUTH_DOMAIN    = local.auth_domain
    SYNC_URL       = replace(local.sync_url, "https://", "wss://")
    SIGNUP_MODE    = var.signup_mode
    ALLOWED_EMAILS = join(",", var.allowed_emails)
    ADMIN_EMAILS   = join(",", var.admin_emails)
    CONTACT_EMAIL  = var.contact_email
  })
}

resource "google_cloud_run_v2_service" "app" {
  project             = var.project_id
  name                = local.app
  location            = var.region
  deletion_protection = local.platform.keep
  ingress             = local.platform.ingress
  # 誰でも開ける。中身は、API自身がログインと参加者を確かめて守る。
  invoker_iam_disabled = true

  scaling {
    min_instance_count = var.min_instances
    max_instance_count = var.max_instances
  }

  template {
    service_account = module.app_client.email
    # ほとんどは、すぐに返る。画像ごと書き出すzipだけは、遅い回線だと長くかかる。
    timeout                          = "900s"
    max_instance_request_concurrency = 80

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = local.platform.network
        subnetwork = local.platform.subnetwork
      }
    }

    containers {
      image = local.platform.placeholder_image

      dynamic "env" {
        for_each = local.app_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.payment_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi" # いちばん大きなノートを読み書きしても足りる大きさ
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

locals {
  # 行の読み書きを許すサーバー。サーバーを足したら、ここにも足す。
  database_users = concat([module.app_client.user, module.admin.database_user], module.notes.database_users)
  jobs = {
    migrate = {
      account = module.migrator_client.email
      env = merge(local.database_env, {
        DB_USER      = module.migrator_client.user
        APP_DB_ROLES = join(",", local.database_users)
      })
    }
    purge = {
      account = module.app_client.email
      env = merge(local.database_env, local.files_env, local.plus_env, {
        DB_USER           = module.app_client.user
        DATABASE_ALERT_GB = tostring(var.database_alert_gb)
      })
    }
  }
}

# イメージはGitHub Actionsが差し替えるので、OpenTofuは元に戻さない。
resource "google_cloud_run_v2_job" "jobs" {
  for_each            = local.jobs
  project             = var.project_id
  name                = "${local.name}-${each.key}"
  location            = var.region
  deletion_protection = false

  template {
    template {
      service_account = each.value.account
      timeout         = "900s"
      max_retries     = 0

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = local.platform.network
          subnetwork = local.platform.subnetwork
        }
      }

      containers {
        image   = local.platform.placeholder_image
        command = ["node"]
        args    = ["dist/${each.key}.js"]
        dynamic "env" {
          for_each = each.value.env
          content {
            name  = env.key
            value = env.value
          }
        }
        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [client, client_version, template[0].template[0].containers[0].image]
  }
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "${local.name}-scheduler"
  display_name = "定期実行ジョブの起動"
  depends_on   = [google_project_service.this]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.jobs["purge"].name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

resource "google_cloud_scheduler_job" "purge" {
  project     = var.project_id
  region      = var.region
  name        = "${local.name}-purge"
  description = "削除から30日が過ぎたプロジェクト、ノート、履歴と、削除された録音を完全に削除する"
  schedule    = "20 4 * * *"
  time_zone   = "Asia/Tokyo"
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.jobs["purge"].id}:run"
    oauth_token {
      service_account_email = google_service_account.scheduler.email
    }
  }
}

# 期限つきのURLに、自分の名前で署名できるようにする。鍵ファイルは作らない。
resource "google_service_account_iam_member" "app_signs_urls" {
  service_account_id = module.app_client.id
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = module.app_client.member
}
