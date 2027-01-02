# 1つの製品だけが使うもの。中身は、製品ごとの infra/ にある。
# Accountだけのサーバーや置き場はないので、account/infra には、Stripeの準備のスクリプトだけがある。

locals {
  # どのサーバーにも共通の値。
  platform = {
    project_id        = var.project_id
    project_number    = data.google_project.this.number
    region            = var.region
    keep              = var.environment == "prod"
    network           = google_compute_network.main.id
    subnetwork        = google_compute_subnetwork.main.id
    database_instance = google_sql_database_instance.main.name
    # ロードバランサーを置いたら、それを通らない道を閉じる。
    ingress = var.notes_domain == null ? "INGRESS_TRAFFIC_ALL" : "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    # 最初の1回だけ使う仮のイメージ。以後はGitHub Actionsが差し替える。
    placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
  }
}

module "notes" {
  source               = "../../../notes/infra"
  platform             = local.platform
  app_member           = module.app_client.member
  scheduler            = { email = google_service_account.scheduler.email, member = google_service_account.scheduler.member }
  behind_load_balancer = var.notes_domain != null
  visitor_headers      = local.visitor_headers
  min_instances        = var.min_instances
  max_sync_instances   = var.max_sync_instances
  max_worker_instances = var.max_worker_instances
  ai_enabled           = var.ai_enabled
  security_policy      = one(google_compute_security_policy.flood[*].id)
  # 使いすぎた人を自動で止めるときに、運営する人だけは止めない。
  sync_env = merge(local.database_env, local.auth_env, local.visitor_env, { ADMIN_EMAILS = join(",", var.admin_emails) })
  worker_env = merge(local.database_env, local.ai_env, local.anthropic_env, {
    RECORDINGS_BUCKET = module.drive.recordings_bucket
    AI_PROVIDER       = var.ai_anthropic == null ? "google-cloud" : "anthropic"
    AI_PROJECT_ID     = var.project_id
    AI_MODEL          = var.ai_model
    AI_LOCATION       = var.ai_location
  })
  depends_on = [google_project_service.this]
}

module "drive" {
  source            = "../../../drive/infra"
  platform          = local.platform
  app_member        = module.app_client.member
  worker_member     = module.notes.worker_member
  recording_origins = [local.notes_url]
  image_origins     = [local.notes_url, local.drive_url]
  depends_on        = [google_project_service.this]
}

module "admin" {
  source    = "../../../admin/infra"
  platform  = local.platform
  domain    = var.admin_domain
  operators = var.admin_emails
  # 残高と上限と会費を、画面とAPIのサーバーと同じ値で計算する。
  env = merge(local.database_env, local.addresses, local.spending_env, local.plus_env, { CONTACT_EMAIL = var.contact_email })
  # 管理画面で利用を止めた人の、次の引き落としも止める。
  secrets    = { for name, secret in local.payment_secrets : name => secret if name == "STRIPE_SECRET_KEY" }
  depends_on = [google_project_service.this]
}
