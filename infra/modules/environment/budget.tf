# ---- Google Cloudの費用。決めた額を超えたら知らせる。知らせるだけで、止めはしない ----

locals {
  # Slackにつないだ通知先（monitoring.tf）は、予算の知らせには使えない。使えるのはメールだけなので、Slackのチャンネルに付けたメールアドレスに送る。
  budget_email = try(var.budget.email, null)
}

resource "google_monitoring_notification_channel" "budget" {
  count        = local.budget_email == null ? 0 : 1
  project      = var.project_id
  display_name = "${local.watched_name}の費用"
  type         = "email"
  labels       = { email_address = local.budget_email }
  depends_on   = [google_project_service.this]
  # 使われている間は消せない。先に、下の予算から外す。
  lifecycle {
    create_before_destroy = true
  }
}

# 見るのは、このプロジェクトの分だけ。反映する側に、請求先アカウント全体の権限を持たせずに済む。
resource "google_billing_budget" "monthly" {
  count = var.budget == null ? 0 : 1
  # 請求先アカウントのIDは、プロジェクトから読む。コードにも terraform.tfvars にも書かない。
  billing_account = data.google_project.this.billing_account
  display_name    = local.watched_name
  budget_filter {
    projects        = ["projects/${data.google_project.this.number}"]
    calendar_period = "MONTH"
    # 無料枠や割引を引く前の額で見る。引いたあとで見ると、使いきるまで、増えたことに気づけない。
    credit_types_treatment = "EXCLUDE_ALL_CREDITS"
  }
  amount {
    specified_amount {
      # 通貨は、請求先アカウントのものになる。
      units = tostring(var.budget.monthly)
    }
  }
  # ふだんの月には届かないように、決めた額を超えてから知らせる。
  dynamic "threshold_rules" {
    for_each = [1, 1.5, 2]
    content {
      threshold_percent = threshold_rules.value
    }
  }
  # 月のはじめに急に増えたら、超えるのを待たずに知らせる。
  threshold_rules {
    threshold_percent = 1.5
    spend_basis       = "FORECASTED_SPEND"
  }
  all_updates_rule {
    monitoring_notification_channels = google_monitoring_notification_channel.budget[*].id
    # 送り先を書かなければ、請求先アカウントを管理する人にメールで届く。
    disable_default_iam_recipients = local.budget_email != null
  }
  depends_on = [google_project_service.this]
}
