# 独自ドメインを使うときに、ロードバランサー（infra/modules/environment/domain.tf）から、同時編集のサーバーへ来る道。
resource "google_compute_region_network_endpoint_group" "sync" {
  count                 = var.behind_load_balancer ? 1 : 0
  project               = var.platform.project_id
  name                  = google_cloud_run_v2_service.sync.name
  region                = var.platform.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.sync.name
  }
}

resource "google_compute_backend_service" "sync" {
  count                  = var.behind_load_balancer ? 1 : 0
  project                = var.platform.project_id
  name                   = google_cloud_run_v2_service.sync.name
  load_balancing_scheme  = "EXTERNAL_MANAGED"
  security_policy        = var.security_policy
  custom_request_headers = var.visitor_headers
  backend {
    group = google_compute_region_network_endpoint_group.sync[0].id
  }
}
