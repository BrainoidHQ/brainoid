# データベースにつなぐサーバーかジョブ1つ分の、サービスアカウントと、データベースの利用者。
# パスワードは使わず、サービスアカウントの権限でつなぐ。

resource "google_service_account" "this" {
  project      = var.project_id
  account_id   = var.name
  display_name = var.description
}

# つなげるのは、この環境のデータベースだけ。
resource "google_project_iam_member" "connect" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = google_service_account.this.member
  condition {
    title      = "${var.database_instance}-database"
    expression = "resource.name == 'projects/${var.project_id}/instances/${var.database_instance}' && resource.type == 'sqladmin.googleapis.com/Instance'"
  }
}

resource "google_project_iam_member" "login" {
  project = var.project_id
  role    = "roles/cloudsql.instanceUser"
  member  = google_service_account.this.member
}

# 何も書かなければ、表には触れない。行の読み書きは、移行のジョブが許す。
resource "google_sql_user" "this" {
  project        = var.project_id
  instance       = var.database_instance
  name           = trimsuffix(google_service_account.this.email, ".gserviceaccount.com")
  type           = "CLOUD_IAM_SERVICE_ACCOUNT"
  database_roles = var.database_roles
}
