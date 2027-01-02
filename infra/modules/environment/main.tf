# 1つの環境の、全製品で使うものと、全体の組み立て。
# 1つの製品だけが使うものは、その製品の infra/ に置き、ここから呼ぶ（products.tf）。

data "google_project" "this" {
  project_id = var.project_id
}

locals {
  # 全製品で使うものの名前は、これで始める。1つの製品だけが使うものは、brainoid-notes のように、製品の名前で始める。
  name = "brainoid"
  # 画面とAPIのサーバー。Notes、Account、Driveのどれも、これがドメインを見て答え分ける。
  app = "${local.name}-app"
  # Cloud RunのURLはプロジェクト番号から決まるので、作る前から分かる。
  run_suffix = "${data.google_project.this.number}.${var.region}.run.app"
  run_url    = "https://${local.app}-${local.run_suffix}"
  notes_url  = var.notes_domain == null ? local.run_url : "https://${var.notes_domain}"
  # ドメインがなければ、同じサービスに付けた account と drive という札のURLで開く。札は infra/deploy.sh が付ける。
  account_url = var.notes_domain == null ? "https://account---${local.app}-${local.run_suffix}" : "https://${var.account_domain}"
  drive_url   = var.notes_domain == null ? "https://drive---${local.app}-${local.run_suffix}" : "https://${var.drive_domain}"
  sync_url    = var.notes_domain == null ? "https://brainoid-notes-sync-${local.run_suffix}/sync" : "https://${var.notes_domain}/sync"
  auth_domain = "${var.project_id}.firebaseapp.com"
}

resource "google_project_service" "this" {
  for_each = toset([
    "aiplatform.googleapis.com",
    "apikeys.googleapis.com",
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudbilling.googleapis.com", # 請求先アカウントを、プロジェクトから読む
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
