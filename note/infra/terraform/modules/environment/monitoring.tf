locals {
  # 知らせのメールで、どの環境のことかが分かるようにする。
  watched_name = var.environment == "prod" ? "Brainoid Note" : "Brainoid Note（${var.environment}）"
  with_alerts  = var.alert_email == null ? 0 : 1
  watched = var.alert_email == null ? {} : {
    api  = { name = local.watched_name, url = "${local.app_url}/api/ready" }
    sync = { name = "${local.watched_name}の同期", url = "${local.sync_url}/health" }
  }
}

resource "google_monitoring_notification_channel" "email" {
  count        = local.with_alerts
  project      = var.project_id
  display_name = "${local.watched_name}の運営"
  type         = "email"
  labels       = { email_address = var.alert_email }
  depends_on   = [google_project_service.this]
}

resource "google_monitoring_uptime_check_config" "ready" {
  for_each     = local.watched
  project      = var.project_id
  display_name = "${each.value.name}（応答するか）"
  period       = "300s"
  timeout      = "10s"
  http_check {
    path         = regex("^https://[^/]+(/.*)$", each.value.url)[0]
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }
  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = regex("^https://([^/]+)/", each.value.url)[0]
    }
  }
}

resource "google_monitoring_alert_policy" "down" {
  for_each              = local.watched
  project               = var.project_id
  display_name          = "${each.value.name}が応答しない"
  combiner              = "OR"
  notification_channels = [google_monitoring_notification_channel.email[0].id]
  conditions {
    display_name = "10分続けて確認に失敗"
    condition_threshold {
      filter          = "resource.type = \"uptime_url\" AND metric.type = \"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.labels.check_id = \"${google_monitoring_uptime_check_config.ready[each.key].uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "600s"
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.*"]
      }
    }
  }
}

resource "google_monitoring_alert_policy" "errors" {
  count                 = local.with_alerts
  project               = var.project_id
  display_name          = "${local.watched_name}でエラーが起きた"
  combiner              = "OR"
  notification_channels = [google_monitoring_notification_channel.email[0].id]
  conditions {
    display_name = "API、同期、AIのサーバー、ジョブのどれかがERRORを記録"
    condition_matched_log {
      filter = "resource.type = (\"cloud_run_revision\" OR \"cloud_run_job\") AND severity >= ERROR"
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
  }
}
