# Driveが預かるファイルの置き場。画面とAPIのサーバーは、全製品で1つなので infra/modules/environment にある。

# 会議の録音。画面とは、期限つきのURLで直接やりとりする。
resource "google_storage_bucket" "recordings" {
  project  = var.platform.project_id
  name     = "brainoid-drive-recordings-${var.platform.project_number}" # 世界で1つだけの名前にする
  location = var.platform.region
  labels   = { product = "brainoid-drive" }

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # 消した録音は、その場でなくす。会議の相手に頼まれたときに、消えたと言い切れるようにする。
  # 書かないと、消したあとも7日間、Google Cloudの中に残る。
  soft_delete_policy {
    retention_duration_seconds = 0
  }

  # 画面から録音を送り、聞けるようにする。
  cors {
    origin          = var.recording_origins
    method          = ["GET", "PUT"]
    response_header = ["Content-Type", "x-goog-content-length-range", "x-goog-if-generation-match"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }
}

# ノートに入れた画像と、その縮小版。縮小版は、公開ノートを開いた人にも、期限つきのURLで見せる。
resource "google_storage_bucket" "images" {
  project  = var.platform.project_id
  name     = "brainoid-drive-images-${var.platform.project_number}"
  location = var.platform.region
  labels   = { product = "brainoid-drive" }

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # 30日のごみ箱は、Notesが持つ。そこからも消したものは、その場でなくす。
  soft_delete_policy {
    retention_duration_seconds = 0
  }

  # NotesとDriveの画面から、画像を送れるようにする。見せるだけなら、要らない。
  cors {
    origin          = var.image_origins
    method          = ["PUT"]
    response_header = ["Content-Type", "x-goog-content-length-range", "x-goog-if-generation-match"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }
}

# APIと掃除のジョブは、画像を受け取り、見せ、消す。
resource "google_storage_bucket_iam_member" "images" {
  bucket = google_storage_bucket.images.name
  role   = "roles/storage.objectUser"
  member = var.app_member
}

# APIと掃除のジョブは、録音を受け取り、聞かせ、消す。AIのサーバーは読むだけ。
resource "google_storage_bucket_iam_member" "recordings" {
  for_each = {
    app    = { role = "roles/storage.objectUser", member = var.app_member }
    worker = { role = "roles/storage.objectViewer", member = var.worker_member }
  }
  bucket = google_storage_bucket.recordings.name
  role   = each.value.role
  member = each.value.member
}
