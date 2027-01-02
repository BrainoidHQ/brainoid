# 会議の録音。画面とは、期限つきのURLで直接やりとりする。
resource "google_storage_bucket" "recordings" {
  project  = var.project_id
  name     = "${local.name}-recordings-${data.google_project.this.number}" # 世界で1つだけの名前にする
  location = var.region
  labels   = { product = local.name }

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # 消した録音は、その場でなくす。会議の相手に頼まれたときに、消えたと言い切れるようにする。
  # 書かないと、消したあとも7日間、Google Cloudの中に残る。
  soft_delete_policy {
    retention_duration_seconds = 0
  }

  # 画面から録音を送り、聞けるようにする。
  cors {
    origin          = [local.app_url]
    method          = ["GET", "PUT"]
    response_header = ["Content-Type", "x-goog-content-length-range", "x-goog-if-generation-match"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.this]
}

# ノートに入れた画像と、その縮小版。縮小版は、公開ノートを開いた人にも、期限つきのURLで見せる。
resource "google_storage_bucket" "images" {
  project  = var.project_id
  name     = "${local.name}-images-${data.google_project.this.number}"
  location = var.region
  labels   = { product = local.name }

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # 30日のごみ箱は、Notesが持つ。そこからも消したものは、その場でなくす。
  soft_delete_policy {
    retention_duration_seconds = 0
  }

  # NotesとDriveの画面から、画像を送れるようにする。見せるだけなら、要らない。
  cors {
    origin          = [local.app_url, local.drive_url]
    method          = ["PUT"]
    response_header = ["Content-Type", "x-goog-content-length-range", "x-goog-if-generation-match"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.this]
}

# APIと掃除のジョブは、画像を受け取り、見せ、消す。
resource "google_storage_bucket_iam_member" "images" {
  bucket = google_storage_bucket.images.name
  role   = "roles/storage.objectUser"
  member = google_service_account.api.member
}

# APIと掃除のジョブは、録音を受け取り、聞かせ、消す。workerは読むだけ。
resource "google_storage_bucket_iam_member" "recordings" {
  for_each = {
    api    = { role = "roles/storage.objectUser", member = google_service_account.api.member }
    worker = { role = "roles/storage.objectViewer", member = google_service_account.worker.member }
  }
  bucket = google_storage_bucket.recordings.name
  role   = each.value.role
  member = each.value.member
}

# 期限つきのURLに、APIが自分の名前で署名できるようにする。鍵ファイルは作らない。
resource "google_service_account_iam_member" "api_signs_urls" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = google_service_account.api.member
}
