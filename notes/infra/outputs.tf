output "sync_service" {
  value = google_cloud_run_v2_service.sync.name
}

output "sync_backend" {
  description = "ロードバランサーが、同時編集の道を向ける先"
  value       = one(google_compute_backend_service.sync[*].id)
}

output "worker_service" {
  value = google_cloud_run_v2_service.worker.name
}

output "worker_member" {
  value = module.worker.member
}

output "queue_env" {
  description = "AIのジョブの送信先。画面とAPIのサーバーにも渡す"
  value       = local.queue_env
}

output "service_account_ids" {
  description = "デプロイのときに、これらのサーバーのサービスアカウントを使えるようにするためのもの"
  value = {
    sync   = module.sync.id
    worker = module.worker.id
  }
}

output "database_users" {
  value = [module.sync.user, module.worker.user]
}

output "env" {
  description = "サーバーに渡した設定。ほかのサーバーと同じ値かを、infra/modules/environment の試験で確かめる"
  value       = local.env
}
