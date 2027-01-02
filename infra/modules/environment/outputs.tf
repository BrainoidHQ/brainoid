output "notes_url" {
  value = local.notes_url
}

output "account_url" {
  description = "ログインの画面のURL。ここのドメインを、infra/sign-in の authorized_domains に追加する"
  value       = local.account_url
}

output "drive_url" {
  description = "画像と録音を管理する画面のURL"
  value       = local.drive_url
}

output "admin_url" {
  description = "運営者の管理画面のURL。admin_emailsの人だけが開ける"
  value       = module.admin.url
}

output "domain_ip_address" {
  description = "notes_domain、account_domain、drive_domain、admin_domainの、どのAレコードにも書く値"
  value       = one(google_compute_global_address.web[*].address)
}

output "deployer" {
  value = google_service_account.deployer.email
}

output "github_variables" {
  description = "GitHubのEnvironmentに登録する値。鍵ではないが、WORKLOAD_IDENTITY_PROVIDERだけは、公開のログに出ないようにSecretsに登録する"
  value = {
    GCP_PROJECT_ID             = var.project_id
    GCP_REGION                 = var.region
    IMAGE_REPOSITORY           = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/app"
    WORKLOAD_IDENTITY_PROVIDER = google_iam_workload_identity_pool_provider.github.name
    DEPLOY_SERVICE_ACCOUNT     = google_service_account.deployer.email
    NOTES_URL                  = local.notes_url
    SYNC_URL                   = local.sync_url
  }
}
