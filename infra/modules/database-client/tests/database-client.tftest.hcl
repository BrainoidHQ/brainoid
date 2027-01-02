# Google Cloudにつながずに、構成を確かめる。
mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      name   = "projects/test-project/serviceAccounts/mock@test-project.iam.gserviceaccount.com"
      email  = "mock@test-project.iam.gserviceaccount.com"
      member = "serviceAccount:mock@test-project.iam.gserviceaccount.com"
    }
  }
}

variables {
  project_id        = "test-project"
  name              = "brainoid-app"
  description       = "試すサーバー"
  database_instance = "brainoid"
}

run "one_database" {
  command = apply

  assert {
    condition     = google_project_iam_member.connect.condition[0].expression == "resource.name == 'projects/test-project/instances/brainoid' && resource.type == 'sqladmin.googleapis.com/Instance'"
    error_message = "つなげるデータベースを、1つだけにすること"
  }
  assert {
    condition     = output.user == "mock@test-project.iam" && google_sql_user.this.database_roles == null
    error_message = "サービスアカウントの名前でつなぎ、はじめは表に触れないこと"
  }
}
