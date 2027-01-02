# サーバーに渡す設定。同じ値をいくつものサーバーが読むので、ここにまとめる。
locals {
  database_env = {
    CLOUD_SQL_INSTANCE = google_sql_database_instance.main.connection_name
    DB_NAME            = google_sql_database.main.name
    DB_POOL_MAX        = tostring(var.database_pool)
  }
  addresses = {
    NOTES_URL   = local.notes_url
    ACCOUNT_URL = local.account_url
    DRIVE_URL   = local.drive_url
  }
  files_env = {
    IMAGES_BUCKET     = module.drive.images_bucket
    RECORDINGS_BUCKET = module.drive.recordings_bucket
  }
  # 1人ごとに使える量と、会費のBrainoid Plus。管理画面は、Plusのクーポンを作れるかを、これで決める。
  plus_env = merge({
    STORAGE_GB_PER_PERSON = tostring(var.storage_gb_per_person)
    HISTORY_DAYS          = tostring(var.history_days)
    RECORDING_MB          = tostring(var.recording_mb)
    }, var.plus == null ? {} : {
    STORAGE_GB_WITH_PLUS   = tostring(var.plus.storage_gb)
    HISTORY_DAYS_WITH_PLUS = tostring(var.plus.history_days)
    RECORDING_MB_WITH_PLUS = tostring(var.plus.recording_mb)
    PLUS_YEN               = tostring(var.plus.yen)
  })
  payment_env = var.payments == null ? {} : {
    STRIPE_PORTAL  = var.payments.portal
    DISCLOSURE_URL = var.payments.disclosure_url
  }
  # 中身は account/infra/stripe.sh が預ける。OpenTofuは中身を知らないので、stateにも残らない。
  payment_secrets = var.payments == null ? {} : {
    STRIPE_SECRET_KEY     = "${local.name}-stripe-key"
    STRIPE_WEBHOOK_SECRET = "${local.name}-stripe-webhook"
  }
  # 空のままなら、AIに関わるものは画面に何も出ない。
  ai_env = var.ai_enabled ? merge(local.spending_env, {
    AI_REPLY_USD     = tostring(var.ai_limits_usd.reply)
    AI_AGENT_RUN_USD = tostring(var.ai_limits_usd.agent_run)
    AI_TIDYING       = var.ai_tidying ? "on" : "off"
    AI_TIDY_RUN_USD  = tostring(var.ai_limits_usd.tidy_run)
  }) : {}
  # 残高と上限。管理画面も、Notesと同じ値で、1人ごとの残高を計算する。
  spending_env = var.ai_enabled ? merge({
    AI_MONTHLY_USD       = tostring(var.ai_limits_usd.person_month)
    AI_AGENT_DAILY_USD   = tostring(var.ai_limits_usd.agent_day)
    AI_TOTAL_MONTHLY_USD = tostring(var.ai_limits_usd.total_month)
    # 書かなければ、全体の4割。登録がいくら増えても、残高をもらった人の分は残る。
    AI_TRIAL_TOTAL_MONTHLY_USD = tostring(coalesce(var.ai_limits_usd.trial_total_month, var.ai_limits_usd.total_month * 0.4))
    }, var.ai_balance == null ? {} : {
    AI_YEN_PER_USD = tostring(var.ai_balance.yen_per_usd)
    AI_TRIAL_YEN   = tostring(var.ai_balance.trial_yen)
  }) : {}
  anthropic_env = var.ai_anthropic == null ? {} : {
    ANTHROPIC_ORGANIZATION_ID    = var.ai_anthropic.organization_id
    ANTHROPIC_FEDERATION_RULE_ID = var.ai_anthropic.federation_rule_id
    ANTHROPIC_SERVICE_ACCOUNT_ID = var.ai_anthropic.service_account_id
    ANTHROPIC_WORKSPACE_ID       = var.ai_anthropic.workspace_id
  }
  # 同期サーバーは、もうAUTH_PROJECT_IDを読まない。1つ前の版に戻しても起動するように、しばらく渡しておく。
  auth_env = {
    AUTH_PROJECT_ID   = var.project_id
    SIGN_IN_PROVIDERS = join(",", var.sign_in_providers)
  }
  # 相手のIPアドレスが入るヘッダー（domain.tf）。ロードバランサーがなければ、Cloud Runが書くものを見る。
  visitor_env = var.notes_domain == null ? {} : { CLIENT_IP_HEADER = local.client_ip_header }
  terms_env = length(var.terms) == 0 ? {} : {
    TERMS = jsonencode([for terms in var.terms : {
      version    = terms.version
      url        = terms.url
      privacyUrl = terms.privacy_url
      points     = terms.points
      changes    = terms.changes
    }])
  }
}
