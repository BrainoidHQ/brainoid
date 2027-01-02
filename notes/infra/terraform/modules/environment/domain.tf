# 独自ドメインを使うときだけ作る。CDNは、APIが付けたCache-Controlに従う。
locals {
  with_domain = var.domain == null ? 0 : 1
  # ロードバランサーが、相手のIPアドレスで必ず上書きする。相手が同じ名前のヘッダーを送ってきても、届かない。
  client_ip_header = "x-client-ip"
}

resource "google_compute_global_address" "web" {
  count      = local.with_domain
  project    = var.project_id
  name       = "${local.name}-web"
  depends_on = [google_project_service.this]
}

resource "google_compute_region_network_endpoint_group" "app" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = local.name
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.app.name
  }
}

resource "google_compute_backend_service" "app" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = local.name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  enable_cdn            = true
  # APIが、ログインしていない相手を数えるために使う。
  custom_request_headers = ["${local.client_ip_header}:{client_ip_address}"]
  cdn_policy {
    cache_mode = "USE_ORIGIN_HEADERS"
    cache_key_policy {
      include_host         = true
      include_protocol     = true
      include_query_string = true
    }
  }
  backend {
    group = google_compute_region_network_endpoint_group.app[0].id
  }
}

resource "google_compute_region_network_endpoint_group" "sync" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = "${local.name}-sync"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.sync.name
  }
}

resource "google_compute_backend_service" "sync" {
  count                  = local.with_domain
  project                = var.project_id
  name                   = "${local.name}-sync"
  load_balancing_scheme  = "EXTERNAL_MANAGED"
  custom_request_headers = ["${local.client_ip_header}:{client_ip_address}"]
  backend {
    group = google_compute_region_network_endpoint_group.sync[0].id
  }
}

# 管理画面の入口は、Cloud Runの側に付けてある。ロードバランサーにも付けると、両方とも使えなくなる。CDNも、入口と一緒には使えない。
resource "google_compute_region_network_endpoint_group" "admin" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = local.admin_name
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.admin.name
  }
}

resource "google_compute_backend_service" "admin" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = local.admin_name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  backend {
    group = google_compute_region_network_endpoint_group.admin[0].id
  }
}

resource "google_compute_url_map" "app" {
  count           = local.with_domain
  project         = var.project_id
  name            = local.name
  default_service = google_compute_backend_service.app[0].id
  # ほかのドメイン（AccountとDrive）は、上の行のとおり、いつもAPIへ向かう。
  host_rule {
    hosts        = [var.domain]
    path_matcher = "app"
  }
  path_matcher {
    name            = "app"
    default_service = google_compute_backend_service.app[0].id
    path_rule {
      paths   = ["/sync", "/sync/*"]
      service = google_compute_backend_service.sync[0].id
    }
  }
  host_rule {
    hosts        = [var.admin_domain]
    path_matcher = "admin"
  }
  path_matcher {
    name            = "admin"
    default_service = google_compute_backend_service.admin[0].id
  }
}

resource "google_compute_managed_ssl_certificate" "app" {
  count   = local.with_domain
  project = var.project_id
  name    = local.name
  managed {
    domains = [var.domain]
  }
  depends_on = [google_project_service.this]
}

# ドメインごとに分ける。1つの証明書に名前を足すと、作り直しになり、開いているNotesも止まる。
resource "google_compute_managed_ssl_certificate" "account" {
  count   = local.with_domain
  project = var.project_id
  name    = "${local.name}-account"
  managed {
    domains = [var.account_domain]
  }
  depends_on = [google_project_service.this]
}

resource "google_compute_managed_ssl_certificate" "drive" {
  count   = local.with_domain
  project = var.project_id
  name    = "${local.name}-drive"
  managed {
    domains = [var.drive_domain]
  }
  depends_on = [google_project_service.this]
}

resource "google_compute_managed_ssl_certificate" "admin" {
  count   = local.with_domain
  project = var.project_id
  name    = local.admin_name
  managed {
    domains = [var.admin_domain]
  }
  depends_on = [google_project_service.this]
}

resource "google_compute_target_https_proxy" "app" {
  count   = local.with_domain
  project = var.project_id
  name    = local.name
  url_map = google_compute_url_map.app[0].id
  ssl_certificates = [
    google_compute_managed_ssl_certificate.app[0].id,
    google_compute_managed_ssl_certificate.account[0].id,
    google_compute_managed_ssl_certificate.drive[0].id,
    google_compute_managed_ssl_certificate.admin[0].id,
  ]
}

resource "google_compute_global_forwarding_rule" "https" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = "${local.name}-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  target                = google_compute_target_https_proxy.app[0].id
  ip_address            = google_compute_global_address.web[0].id
  port_range            = "443"
}

resource "google_compute_url_map" "redirect" {
  count   = local.with_domain
  project = var.project_id
  name    = "${local.name}-redirect"
  default_url_redirect {
    https_redirect = true
    strip_query    = false
  }
  depends_on = [google_project_service.this]
}

resource "google_compute_target_http_proxy" "redirect" {
  count   = local.with_domain
  project = var.project_id
  name    = "${local.name}-redirect"
  url_map = google_compute_url_map.redirect[0].id
}

resource "google_compute_global_forwarding_rule" "http" {
  count                 = local.with_domain
  project               = var.project_id
  name                  = "${local.name}-http"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  target                = google_compute_target_http_proxy.redirect[0].id
  ip_address            = google_compute_global_address.web[0].id
  port_range            = "80"
}
