output "url" {
  value = local.url
}

output "service" {
  description = "Cloud Runの中での名前"
  value       = google_cloud_run_v2_service.this.name
}

output "service_account_id" {
  description = "デプロイのときに、このサーバーのサービスアカウントを使えるようにするためのもの"
  value       = module.client.id
}

output "database_user" {
  value = module.client.user
}

output "backend" {
  description = "ロードバランサーが、管理画面のドメインを向ける先"
  value       = one(google_compute_backend_service.this[*].id)
}

output "certificate" {
  value = one(google_compute_managed_ssl_certificate.this[*].id)
}

output "env" {
  description = "サーバーに渡した設定。ほかのサーバーと同じ値かを、infra/modules/environment の試験で確かめる"
  value       = local.env
}

output "secrets" {
  description = "サーバーに渡した鍵の保存場所"
  value       = var.secrets
}
