# 独自ドメインを使うときに、ロードバランサー（infra/modules/environment/domain.tf）からここへ来る道。
locals {
  with_domain = var.domain == null ? 0 : 1
}

# 入口は、Cloud Runの側に付けてある。ロードバランサーにも付けると、両方とも使えなくなる。CDNも、入口と一緒には使えない。
resource "google_compute_region_network_endpoint_group" "this" {
  count                 = local.with_domain
  project               = var.platform.project_id
  name                  = local.name
  region                = var.platform.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.this.name
  }
}

resource "google_compute_backend_service" "this" {
  count                 = local.with_domain
  project               = var.platform.project_id
  name                  = local.name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  backend {
    group = google_compute_region_network_endpoint_group.this[0].id
  }
}

resource "google_compute_managed_ssl_certificate" "this" {
  count   = local.with_domain
  project = var.platform.project_id
  name    = local.name
  managed {
    domains = [var.domain]
  }
}
