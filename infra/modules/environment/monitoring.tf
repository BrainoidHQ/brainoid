locals {
  # 知らせのメールで、どの環境のことかが分かるようにする。
  watched_name    = var.environment == "prod" ? "Brainoid" : "Brainoid（${var.environment}）"
  watched_product = { for id, name in { notes = "Brainoid Notes", account = "Brainoid Account", drive = "Brainoid Drive" } : id => replace(local.watched_name, "Brainoid", name) }
  own_services    = join("\" OR \"", [google_cloud_run_v2_service.app.name, module.notes.sync_service, module.notes.worker_service, module.admin.service])
  own_jobs        = join("\" OR \"", [for job in google_cloud_run_v2_job.jobs : job.name])
  own_logs = join(" OR ", [
    "(resource.type = \"cloud_run_revision\" AND resource.labels.service_name = (\"${local.own_services}\"))",
    "(resource.type = \"cloud_run_job\" AND resource.labels.job_name = (\"${local.own_jobs}\"))",
  ])
  runbook_url    = "https://github.com/BrainoidHQ/brainoid/blob/main/docs/incidents.md"
  with_alerts    = var.alert_email != null || var.alert_slack != null
  alert_channels = concat(google_monitoring_notification_channel.email[*].id, data.google_monitoring_notification_channel.slack[*].name)
  watched = !local.with_alerts ? {} : merge(
    { notes = { name = local.watched_product.notes, url = "${local.notes_url}/api/ready" } },
    # ドメインを分けたら、証明書とDNSも別になる。Accountだけが開けないと、だれもログインできない。
    var.notes_domain == null ? {} : {
      account = { name = local.watched_product.account, url = "${local.account_url}/api/ready" }
      drive   = { name = local.watched_product.drive, url = "${local.drive_url}/api/ready" }
    },
    # 同期サーバーは、起きている間ずっと費用がかかる。使われない間は止める環境で見張ると、確認のたびに起きて、止まらなくなる。
    # 見張らなくても、エラーの記録があれば下の errors が知らせる。
    var.min_instances == 0 ? {} : { sync = { name = "${local.watched_product.notes}の同期", url = "${local.sync_url}/health" } },
  )
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == null ? 0 : 1
  project      = var.project_id
  display_name = "${local.watched_name}の運営者への通知"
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
  display_name = "${each.value.name}（応答の監視）"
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
  display_name          = "${each.value.name}が応答していません"
  combiner              = "OR"
  notification_channels = local.alert_channels
  conditions {
    display_name = "10分間連続で応答の確認に失敗"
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
  display_name          = "${local.watched_name}でエラーが発生しました"
  combiner              = "OR"
  notification_channels = local.alert_channels
  conditions {
    display_name = "API、同期、AI、管理画面のサーバー、ジョブのいずれかがERRORを記録"
    condition_matched_log {
      # alarmの付いたものは、下の safety が、文章ごと知らせる。
      # IAPは、ログインしていない人を断るたびに、管理画面のサーバーの監査ログにERRORを残す。断るのは正しい動きなので、数えない。
      filter = "severity >= ERROR AND NOT jsonPayload.alarm:* AND NOT protoPayload.serviceName = \"iap.googleapis.com\" AND (${local.own_logs})"
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
  }
}

# 攻撃のおそれ、自動で止めたこと、緊急の操作、残高の食い違い、自動で直せない脆弱性。文章は、アプリ（shared/server/src/guard/alarms.ts）と
# GitHub Actions（infra/alarm.sh）が書く。同じことを何度も知らせないのも、そちらで決める。
resource "google_monitoring_alert_policy" "safety" {
  count                 = local.with_alerts ? 1 : 0
  project               = var.project_id
  display_name          = "${local.watched_name}のセキュリティに関する通知"
  combiner              = "OR"
  notification_channels = local.alert_channels
  conditions {
    display_name = "アプリまたはGitHub Actionsが、alarmの付いたログを記録"
    condition_matched_log {
      filter           = "severity >= ERROR AND jsonPayload.alarm:* AND (${local.own_logs} OR logName = \"projects/${var.project_id}/logs/${local.name}-checks\")"
      label_extractors = { message = "EXTRACT(jsonPayload.message)" }
    }
  }
  documentation {
    content = "$${log.extracted_label.message}"
    links {
      display_name = "手順書"
      url          = local.runbook_url
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = "300s"
    }
  }
}

# prodの構成は、承認を通ったGitHub Actionsだけが変える。ほかのだれかが変えたら、本人の操作か、乗っ取りのどちらか。
# devとstagingは、作りながら手で変えることが多いので、知らせない。
resource "google_monitoring_alert_policy" "changes" {
  count                 = local.with_alerts && var.environment == "prod" ? 1 : 0
  project               = var.project_id
  display_name          = "${local.watched_name}の構成または権限が直接変更されました"
  combiner              = "OR"
  notification_channels = local.alert_channels
  conditions {
    display_name = "人がGoogle Cloudの設定を変更したか、GitHub Actions以外が権限や鍵を変更"
    condition_matched_log {
      filter = join(" AND ", [
        "logName = \"projects/${var.project_id}/logs/cloudaudit.googleapis.com%2Factivity\"",
        "protoPayload.authenticationInfo.principalEmail:*",
        # infra/bootstrap-actions.sh が作る、構成を反映する側。
        "NOT protoPayload.authenticationInfo.principalEmail = \"${local.name}-applier@${var.project_id}.iam.gserviceaccount.com\"",
        "(NOT protoPayload.authenticationInfo.principalEmail =~ \"gserviceaccount[.]com$\" OR protoPayload.methodName =~ \"(SetIamPolicy|ServiceAccountKey|CreateServiceAccount|WorkloadIdentityPool)\")",
      ])
      label_extractors = {
        who    = "EXTRACT(protoPayload.authenticationInfo.principalEmail)"
        method = "EXTRACT(protoPayload.methodName)"
      }
    }
  }
  documentation {
    content = "$${log.extracted_label.who} が、$${log.extracted_label.method} を実行しました。自分の操作であれば、対応は不要です。心当たりがない場合は、そのアカウントが乗っ取られている可能性があります。手順書の「Someone changed Google Cloud」に従って対処してください。"
    links {
      display_name = "手順書"
      url          = local.runbook_url
    }
  }
  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
  }
}
