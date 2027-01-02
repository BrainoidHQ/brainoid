locals {
  # 知らせのメールで、どの環境のことかが分かるようにする。
  watched_name = var.environment == "prod" ? "Brainoid Notes" : "Brainoid Notes（${var.environment}）"
  # 同じプロジェクトにある、ほかの製品のエラーでは知らせない。
  own_services   = join("\" OR \"", [for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.sync, google_cloud_run_v2_service.worker, google_cloud_run_v2_service.admin] : service.name])
  own_jobs       = join("\" OR \"", [for job in google_cloud_run_v2_job.jobs : job.name])
  with_alerts    = var.alert_email != null || var.alert_slack != null
  alert_channels = concat(google_monitoring_notification_channel.email[*].id, data.google_monitoring_notification_channel.slack[*].name)
  watched = !local.with_alerts ? {} : merge(
    { api = { name = local.watched_name, url = "${local.app_url}/api/ready" } },
    # ドメインを分けたら、証明書とDNSも別になる。Accountだけが開けないと、だれもログインできない。
    var.domain == null ? {} : {
      account = { name = "${local.watched_name}のログイン", url = "${local.account_url}/api/ready" }
      drive   = { name = "${local.watched_name}のDrive", url = "${local.drive_url}/api/ready" }
    },
    # 同期サーバーは、起きている間ずっと費用がかかる。使われない間は止める環境で見張ると、確認のたびに起きて、止まらなくなる。
    # 見張らなくても、エラーの記録があれば下の errors が知らせる。
    var.min_instances == 0 ? {} : { sync = { name = "${local.watched_name}の同期", url = "${local.sync_url}/health" } },
  )
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == null ? 0 : 1
  project      = var.project_id
  display_name = "${local.watched_name}の運営"
  type         = "email"
  labels       = { email_address = var.alert_email }
  depends_on   = [google_project_service.this]
  # 使われている間は消せない。やめるときは、下の2つから外したあとで消す。
  lifecycle {
    create_before_destroy = true
  }
}

# Slackは、Google Cloudの画面でつないだものを、名前で探して使う。ここで作ると、Slackの鍵がstateに残る。
data "google_monitoring_notification_channel" "slack" {
  count        = var.alert_slack == null ? 0 : 1
  project      = var.project_id
  type         = "slack"
  display_name = var.alert_slack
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
  depends_on = [google_project_service.this]
}

resource "google_monitoring_alert_policy" "down" {
  for_each              = local.watched
  project               = var.project_id
  display_name          = "${each.value.name}が応答しない"
  combiner              = "OR"
  notification_channels = local.alert_channels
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
  count                 = local.with_alerts ? 1 : 0
  project               = var.project_id
  display_name          = "${local.watched_name}でエラーが起きた"
  combiner              = "OR"
  notification_channels = local.alert_channels
  conditions {
    display_name = "API、同期、AI、管理画面のサーバー、ジョブのどれかがERRORを記録"
    condition_matched_log {
      # IAPは、ログインしていない人を断るたびに、管理画面のサーバーの監査ログにERRORを残す。断るのは正しい動きなので、数えない。
      filter = join(" OR ", [
        "(severity >= ERROR AND resource.type = \"cloud_run_revision\" AND resource.labels.service_name = (\"${local.own_services}\") AND NOT protoPayload.serviceName = \"iap.googleapis.com\")",
        "(severity >= ERROR AND resource.type = \"cloud_run_job\" AND resource.labels.job_name = (\"${local.own_jobs}\"))",
      ])
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
  }
}
