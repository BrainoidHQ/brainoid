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
  platform = {
    project_id        = "test-project"
    project_number    = "123456789"
    region            = "asia-northeast1"
    keep              = false
    ingress           = "INGRESS_TRAFFIC_ALL"
    network           = "projects/test-project/global/networks/brainoid"
    subnetwork        = "projects/test-project/regions/asia-northeast1/subnetworks/brainoid"
    database_instance = "brainoid"
    placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
  }
  operators = ["You@example.com", "other@example.com"]
  env       = { NOTES_URL = "https://notes.example.com", DB_NAME = "brainoid" }
}

run "behind_the_entrance" {
  command = plan

  assert {
    condition     = google_cloud_run_v2_service.this.iap_enabled && google_cloud_run_v2_service.this.invoker_iam_disabled != true
    error_message = "サーバーを、入口で守ること"
  }
  assert {
    condition = (
      google_cloud_run_v2_service_iam_member.entrance.name == "brainoid-admin" &&
      google_cloud_run_v2_service_iam_member.entrance.member == "serviceAccount:service-123456789@gcp-sa-iap.iam.gserviceaccount.com"
    )
    error_message = "サーバーを呼べるのは、入口だけであること"
  }
  assert {
    condition = (
      google_iap_web_cloud_run_service_iam_binding.operators[0].cloud_run_service_name == "brainoid-admin" &&
      google_iap_web_cloud_run_service_iam_binding.operators[0].members == toset(["user:you@example.com", "user:other@example.com"])
    )
    error_message = "入口を通れるのは、運営する人だけであること"
  }
  assert {
    condition = { for env in google_cloud_run_v2_service.this.template[0].containers[0].env : env.name => env.value } == {
      NOTES_URL    = "https://notes.example.com"
      DB_NAME      = "brainoid"
      DB_USER      = "mock@test-project.iam"
      ADMIN_URL    = "https://brainoid-admin-123456789.asia-northeast1.run.app"
      ADMIN_EMAILS = "You@example.com,other@example.com"
      IAP_AUDIENCE = "/projects/123456789/locations/asia-northeast1/services/brainoid-admin"
    }
    error_message = "入口の証明書のあて先と、運営する人が、渡した設定と一緒に、サーバーに渡ること"
  }
}

run "nobody_enters_by_default" {
  command = plan

  variables {
    operators = []
  }

  assert {
    condition     = length(google_iap_web_cloud_run_service_iam_binding.operators) == 0 && google_cloud_run_v2_service.this.iap_enabled
    error_message = "運営する人を書かなければ、だれも入れないこと"
  }
}

run "secrets_by_name" {
  command = plan

  variables {
    secrets = { STRIPE_SECRET_KEY = "brainoid-stripe-key" }
  }

  assert {
    condition = {
      for env in google_cloud_run_v2_service.this.template[0].containers[0].env :
      env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0
    } == { STRIPE_SECRET_KEY = "brainoid-stripe-key" }
    error_message = "鍵は、値ではなく、預けた場所だけを書くこと"
  }
}

run "with_domain" {
  command = plan

  variables {
    domain = "admin.example.com"
  }

  assert {
    condition     = output.url == "https://admin.example.com" && google_compute_managed_ssl_certificate.this[0].managed[0].domains == tolist(["admin.example.com"])
    error_message = "独自ドメインのURLになり、そのドメインの証明書を作ること"
  }
  assert {
    condition     = google_cloud_run_v2_service.this.iap_enabled && length(google_compute_backend_service.this[0].iap) == 0 && google_compute_backend_service.this[0].enable_cdn != true
    error_message = "入口が、Cloud Runの側の1つだけであること"
  }
}
