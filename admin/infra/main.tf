# 運営する人だけが使う、管理画面（Brainoid Admin）のサーバーと入口。全体を組み立てる infra/modules/environment から呼ぶ。

locals {
  name = "brainoid-admin"
  url  = var.domain == null ? "https://${local.name}-${var.platform.project_number}.${var.platform.region}.run.app" : "https://${var.domain}"
  env = merge(var.env, {
    DB_USER   = module.client.user
    ADMIN_URL = local.url
    # 入口が書く証明書の、あて先。サーバーは、これが自分あてかを、毎回確かめる。
    IAP_AUDIENCE = "/projects/${var.platform.project_number}/locations/${var.platform.region}/services/${local.name}"
    ADMIN_EMAILS = join(",", var.operators)
  })
}

module "client" {
  source            = "../../infra/modules/database-client"
  project_id        = var.platform.project_id
  name              = local.name
  description       = "管理画面のサーバー"
  database_instance = var.platform.database_instance
}

# 入口（Identity-Aware Proxy）が、許したGoogleアカウントだけを通す。
# 入口は、サーバーの全体にかかる。だれでも開けるNotesとは、サーバーを分けるしかない。
resource "google_cloud_run_v2_service" "this" {
  project             = var.platform.project_id
  name                = local.name
  location            = var.platform.region
  labels              = { product = "brainoid-admin" }
  deletion_protection = var.platform.keep
  ingress             = var.platform.ingress
  iap_enabled         = true

  scaling {
    min_instance_count = 0
    max_instance_count = 1
  }

  template {
    service_account                  = module.client.email
    timeout                          = "60s"
    max_instance_request_concurrency = 80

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
        for_each = local.env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.secrets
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
          memory = "512Mi"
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

# ---- サーバーを呼べるのは入口だけ、入口を通れるのは運営する人だけにする ----

# 入口が名乗るサービスアカウントは、Googleが用意する。infra/bootstrap-actions.sh が、先に作っておく。
resource "google_cloud_run_v2_service_iam_member" "entrance" {
  project  = var.platform.project_id
  location = google_cloud_run_v2_service.this.location
  name     = google_cloud_run_v2_service.this.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-${var.platform.project_number}@gcp-sa-iap.iam.gserviceaccount.com"
}

# メールアドレスは、for_eachの鍵にしない。鍵は、OpenTofuの出力で、変わるものの名前に入る。
resource "google_iap_web_cloud_run_service_iam_binding" "operators" {
  count                  = length(var.operators) > 0 ? 1 : 0
  project                = var.platform.project_id
  location               = google_cloud_run_v2_service.this.location
  cloud_run_service_name = google_cloud_run_v2_service.this.name
  role                   = "roles/iap.httpsResourceAccessor"
  members                = [for email in var.operators : "user:${lower(email)}"]
}
