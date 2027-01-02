# Google Cloudにつながずに、構成を確かめる。
mock_provider "google" {}

variables {
  platform = {
    project_id     = "test-project"
    project_number = "123456789"
    region         = "asia-northeast1"
  }
  app_member        = "serviceAccount:app@example.com"
  worker_member     = "serviceAccount:worker@example.com"
  recording_origins = ["https://notes.example.com"]
  image_origins     = ["https://notes.example.com", "https://drive.example.com"]
}

run "buckets" {
  command = plan

  assert {
    condition     = output.images_bucket == "brainoid-drive-images-123456789" && output.recordings_bucket == "brainoid-drive-recordings-123456789"
    error_message = "infra/bootstrap-actions.sh が、反映する側に許した名前であること"
  }
  assert {
    condition = alltrue([
      for bucket in [google_storage_bucket.images, google_storage_bucket.recordings] :
      bucket.location == "asia-northeast1" && bucket.public_access_prevention == "enforced"
    ])
    error_message = "東京に置き、だれでも閲覧できる設定にできないこと"
  }
  assert {
    condition = alltrue([
      for bucket in [google_storage_bucket.images, google_storage_bucket.recordings] :
      bucket.soft_delete_policy[0].retention_duration_seconds == 0
    ])
    error_message = "消した録音と、ごみ箱からも消した画像を、残さないこと"
  }
  assert {
    condition     = google_storage_bucket.recordings.cors[0].origin == tolist(["https://notes.example.com"])
    error_message = "録音を送れるのは、Notesの画面からだけであること"
  }
  assert {
    condition     = google_storage_bucket.images.cors[0].origin == tolist(["https://notes.example.com", "https://drive.example.com"])
    error_message = "画像を送れるのは、NotesとDriveの画面からだけであること"
  }
  assert {
    condition = (
      google_storage_bucket_iam_member.images.member == "serviceAccount:app@example.com" &&
      google_storage_bucket_iam_member.recordings["worker"].role == "roles/storage.objectViewer"
    )
    error_message = "AIのサーバーは、録音を読むだけで、画像には触れないこと"
  }
}
