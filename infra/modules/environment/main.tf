data "google_project" "this" {
  project_id = var.project_id
}

locals {
  # Google Cloudの中の名前は、管理画面のほかは、すべてこれで始める。ほかのbrainoidの製品と、同じプロジェクトに置けるようにするため。
  name = "brainoid-notes"
  # 管理画面は、Notesだけのものではない。どの製品の利用者も、ここで扱う。
  admin_name = "brainoid-admin"
  database   = "brainoid_notes"
  # Cloud RunのURLはプロジェクト番号から決まるので、作る前から分かる。
  run_suffix = "${data.google_project.this.number}.${var.region}.run.app"
  run_url    = "https://${local.name}-${local.run_suffix}"
  app_url    = var.domain == null ? local.run_url : "https://${var.domain}"
  # ドメインがなければ、同じサービスに付けた account と drive という札のURLで開く。札は infra/deploy.sh が付ける。
  account_url = var.domain == null ? "https://account---${local.name}-${local.run_suffix}" : "https://${var.account_domain}"
  drive_url   = var.domain == null ? "https://drive---${local.name}-${local.run_suffix}" : "https://${var.drive_domain}"
  worker_url  = "https://${local.name}-worker-${local.run_suffix}"
  admin_url   = var.domain == null ? "https://${local.admin_name}-${local.run_suffix}" : "https://${var.admin_domain}"
  sync_url    = var.domain == null ? "https://${local.name}-sync-${local.run_suffix}/sync" : "https://${var.domain}/sync"
  auth_domain = "${var.project_id}.firebaseapp.com"
  # 最初の1回だけ使う仮のイメージ。以後はGitHub Actionsが差し替える。
  placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
}

resource "google_project_service" "this" {
  for_each = toset([
    "aiplatform.googleapis.com",
    "apikeys.googleapis.com",
    "artifactregistry.googleapis.com",
    "cloudscheduler.googleapis.com",
    "cloudtasks.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "iap.googleapis.com", # 管理画面の入口
    "identitytoolkit.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "securetoken.googleapis.com", # ログインは1時間で切れる。続けるのに要る
    "servicenetworking.googleapis.com",
    "sqladmin.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "images" {
  project       = var.project_id
  location      = var.region
  repository_id = local.name
  format        = "DOCKER"
  docker_config {
    immutable_tags = true
  }
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 20
    }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "30d"
    }
  }
  depends_on = [google_project_service.this]
}

# ---- ネットワーク。データベースはインターネットに出さない ----

resource "google_compute_network" "main" {
  project                 = var.project_id
  name                    = local.name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.this]
}

resource "google_compute_subnetwork" "main" {
  project                  = var.project_id
  name                     = local.name
  region                   = var.region
  network                  = google_compute_network.main.id
  ip_cidr_range            = "10.10.0.0/24"
  private_ip_google_access = true
}

resource "google_compute_global_address" "database" {
  project       = var.project_id
  name          = "${local.name}-database"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  address       = "10.20.0.0"
  prefix_length = 20
  network       = google_compute_network.main.id
}

resource "google_service_networking_connection" "database" {
  network                 = google_compute_network.main.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.database.name]
}
