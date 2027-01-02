resource "google_sql_database_instance" "main" {
  project             = var.project_id
  name                = local.name
  region              = var.region
  database_version    = "POSTGRES_17"
  deletion_protection = true

  settings {
    edition                     = "ENTERPRISE"
    tier                        = var.database_tier
    user_labels                 = { product = local.name }
    availability_type           = var.database_high_availability ? "REGIONAL" : "ZONAL"
    disk_autoresize             = true
    disk_autoresize_limit       = 100
    deletion_protection_enabled = true
    # 書かないと、データベースを消したときに、控えも一緒に消える。消した人が攻撃者でも、ここから戻せるようにする。
    retain_backups_on_delete = true

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.main.id
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    # 毎日の控えに加えて、7日以内なら好きな時刻に戻せる。
    backup_configuration {
      enabled                        = true
      location                       = var.region # 書かないと、アジアのどこかに置かれる
      start_time                     = "18:00"    # 日本時間の午前3時
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7
      backup_retention_settings {
        retained_backups = 30
      }
    }

    maintenance_window {
      day  = 7
      hour = 18
    }

    insights_config {
      query_insights_enabled = true
    }

    # パスワードを使わず、サービスアカウントの権限でつなぐ。
    database_flags {
      name  = "cloudsql.iam_authentication"
      value = "on"
    }
  }

  depends_on = [google_service_networking_connection.database]
}

resource "google_sql_database" "main" {
  project  = var.project_id
  instance = google_sql_database_instance.main.name
  name     = local.name
}

# 表を作り変えられるのは移行のジョブだけ。ほかのサーバーには、移行のジョブが、行の読み書きだけを許す。
module "migrator_client" {
  source            = "../database-client"
  project_id        = var.project_id
  name              = "${local.name}-migrator"
  description       = "データベースのマイグレーション"
  database_instance = google_sql_database_instance.main.name
  database_roles    = ["cloudsqlsuperuser"]
}

module "app_client" {
  source            = "../database-client"
  project_id        = var.project_id
  name              = local.app
  description       = "画面とAPIのサーバーと、定期のジョブ"
  database_instance = google_sql_database_instance.main.name
}
