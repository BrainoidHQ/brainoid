output "app_url" {
  value = local.app_url
}

output "account_url" {
  description = "ログインの画面のURL。ここのドメインを、リポジトリの根の infra/ の authorized_domains に足す"
  value       = local.account_url
}

output "drive_url" {
  description = "入れた画像と録音を見る画面のURL"
  value       = local.drive_url
}

output "admin_url" {
  description = "運営する人の管理画面のURL。admin_emailsの人だけが開ける"
  value       = local.admin_url
}

output "domain_ip_address" {
  description = "domain、account_domain、drive_domain、admin_domainの、どのAレコードにも書く値"
  value       = one(google_compute_global_address.web[*].address)
}

output "deployer" {
  value = google_service_account.deployer.email
}

output "github_variables" {
  description = "GitHubのEnvironmentに登録する値。鍵ではないが、WORKLOAD_IDENTITY_PROVIDERだけは、公開のログに出ないようにSecretsに入れる"
  value = {
    GCP_PROJECT_ID             = var.project_id
    GCP_REGION                 = var.region
    IMAGE_REPOSITORY           = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/app"
    WORKLOAD_IDENTITY_PROVIDER = google_iam_workload_identity_pool_provider.github.name
    DEPLOY_SERVICE_ACCOUNT     = google_service_account.deployer.email
    APP_URL                    = local.app_url
    SYNC_URL                   = local.sync_url
  }
}
