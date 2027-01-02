# Google Cloudにつながずに、値の組み合わせごとの構成を確かめる。
mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number          = "123456789"
      billing_account = "000000-000000-000000"
    }
  }
  mock_resource "google_service_account" {
    defaults = {
      name   = "projects/test-project/serviceAccounts/mock@test-project.iam.gserviceaccount.com"
      email  = "mock@test-project.iam.gserviceaccount.com"
      member = "serviceAccount:mock@test-project.iam.gserviceaccount.com"
    }
  }
  mock_data "google_monitoring_notification_channel" {
    defaults = {
      name = "projects/test-project/notificationChannels/slack"
    }
  }
  mock_resource "google_compute_security_policy" {
    defaults = {
      id = "projects/test-project/global/securityPolicies/mock"
    }
  }
  mock_resource "google_compute_ssl_policy" {
    defaults = {
      id = "projects/test-project/global/sslPolicies/mock"
    }
  }
  mock_resource "google_compute_network" {
    defaults = {
      id = "projects/test-project/global/networks/brainoid"
    }
  }
}

variables {
  environment          = "staging"
  project_id           = "test-project"
  github_repository_id = "123456789"
  allowed_emails       = ["a@example.com", "b@example.com"]
  database_tier        = "db-f1-micro"
}

run "without_domain" {
  command = plan

  assert {
    condition     = output.notes_url == "https://brainoid-app-123456789.asia-northeast1.run.app"
    error_message = "独自ドメインがなければ、run.appのURLで使えること"
  }
  assert {
    condition     = output.account_url == "https://account---brainoid-app-123456789.asia-northeast1.run.app"
    error_message = "Accountは、同じサービスに付けた札のURLで使えること"
  }
  assert {
    condition     = output.drive_url == "https://drive---brainoid-app-123456789.asia-northeast1.run.app"
    error_message = "Driveも、同じサービスに付けた札のURLで使えること"
  }
  assert {
    condition = {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value
      if contains(["NOTES_URL", "ACCOUNT_URL", "DRIVE_URL"], env.name)
    } == { NOTES_URL = output.notes_url, ACCOUNT_URL = output.account_url, DRIVE_URL = output.drive_url }
    error_message = "製品ごとのURLが、APIに渡ること"
  }
  assert {
    condition     = contains(google_apikeys_key.web.restrictions[0].browser_key_restrictions[0].allowed_referrers, "${output.account_url}/*")
    error_message = "ログインの画面から、ログインのAPIを使えること"
  }
  assert {
    condition     = google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_ALL" && length(google_compute_backend_service.app) == 0
    error_message = "ロードバランサーなしで直接開けること"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value }["SYNC_URL"] == "wss://brainoid-notes-sync-123456789.asia-northeast1.run.app/sync"
    error_message = "画面に、同期サーバーのURLが渡ること"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value }["SIGN_IN_PROVIDERS"] == "google"
    error_message = "何も書かなければ、Googleだけでログインできること"
  }
  assert {
    condition = alltrue([
      for target in google_apikeys_key.web.restrictions[0].api_targets :
      contains(keys(google_project_service.this), target.service)
    ])
    error_message = "画面が使うAPIを、すべて有効にすること。漏れると、1時間後にログインが切れる"
  }
  assert {
    condition = alltrue([
      for containers in [
        google_cloud_run_v2_service.app.template[0].containers,
        google_cloud_run_v2_job.jobs["purge"].template[0].template[0].containers,
      ] :
      { for env in containers[0].env : env.name => env.value }["RECORDINGS_BUCKET"] == module.drive.recordings_bucket
    ])
    error_message = "録音を受け取る、読む、消すところが、同じ置き場を見ること"
  }
  assert {
    condition = alltrue([
      for containers in [
        google_cloud_run_v2_service.app.template[0].containers,
        google_cloud_run_v2_job.jobs["purge"].template[0].template[0].containers,
      ] :
      { for env in containers[0].env : env.name => env.value }["IMAGES_BUCKET"] == module.drive.images_bucket
    ])
    error_message = "画像を受け取るところと消すところが、同じ置き場を見ること"
  }
  assert {
    condition = toset(concat(
      [for grant in google_cloud_run_v2_service_iam_member.deployer : grant.name],
      [for grant in google_cloud_run_v2_job_iam_member.deployer : grant.name],
    )) == toset(["brainoid-app", "brainoid-notes-sync", "brainoid-notes-worker", "brainoid-admin", "brainoid-migrate", "brainoid-purge"])
    error_message = "デプロイで差し替えられるものを、ここにあるサーバーとジョブだけにすること"
  }
  assert {
    condition     = !google_sql_database_instance.main.settings[0].ip_configuration[0].ipv4_enabled
    error_message = "データベースをインターネットに出さないこと"
  }
  assert {
    condition     = google_sql_database_instance.main.settings[0].backup_configuration[0].point_in_time_recovery_enabled
    error_message = "時刻を指定して戻せること"
  }
  assert {
    condition     = google_sql_database_instance.main.settings[0].backup_configuration[0].location == "asia-northeast1"
    error_message = "バックアップも、データベースと同じ東京に置くこと"
  }
  assert {
    condition = alltrue([
      for part in ["assertion.repository_id == '123456789'", "assertion.ref == 'refs/heads/main'", "assertion.environment == 'staging'"] :
      strcontains(google_iam_workload_identity_pool_provider.github.attribute_condition, part)
    ])
    error_message = "デプロイできるのは、このリポジトリのmainの、この環境だけであること"
  }
  assert {
    condition     = length(google_monitoring_alert_policy.down) == 0
    error_message = "知らせ先がなければ、見張りを作らないこと"
  }
  assert {
    condition     = !anytrue([for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name == "CLIENT_IP_HEADER"])
    error_message = "ロードバランサーがなければ、だれも上書きしないヘッダーを信じないこと"
  }
}

run "repository_name_instead_of_id" {
  command = plan

  variables {
    github_repository_id = "owner/brainoid"
  }

  expect_failures = [var.github_repository_id]
}

run "domain_is_not_a_url" {
  command = plan

  variables {
    notes_domain   = "https://notes.example.com/"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.notes_domain]
}

run "account_needs_its_own_domain" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "notes.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.account_domain]
}

run "drive_needs_its_own_domain" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "account.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.drive_domain]
}

run "drive_goes_with_notes" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "account.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.drive_domain]
}

run "admin_needs_its_own_domain" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "account.example.com"
  }

  expect_failures = [var.admin_domain]
}

run "account_goes_with_notes" {
  command = plan

  variables {
    notes_domain = "notes.example.com"
    drive_domain = "drive.example.com"
    admin_domain = "admin.example.com"
  }

  expect_failures = [var.account_domain]
}

run "admin_goes_with_notes" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
  }

  expect_failures = [var.admin_domain]
}

run "admin" {
  command = plan

  variables {
    admin_emails = ["You@example.com", "other@example.com"]
    ai_balance   = { yen_per_usd = 250 }
  }

  assert {
    condition = {
      for name, value in module.admin.env : name => value
      if contains(["NOTES_URL", "ACCOUNT_URL", "DRIVE_URL", "ADMIN_URL", "ADMIN_EMAILS"], name)
      } == {
      NOTES_URL    = output.notes_url
      ACCOUNT_URL  = output.account_url
      DRIVE_URL    = output.drive_url
      ADMIN_URL    = "https://brainoid-admin-123456789.asia-northeast1.run.app"
      ADMIN_EMAILS = "You@example.com,other@example.com"
    }
    error_message = "運営者と、製品ごとのURLが、管理画面のサーバーに渡ること"
  }
  assert {
    condition     = module.notes.env.sync["ADMIN_EMAILS"] == "You@example.com,other@example.com"
    error_message = "使いすぎた人を自動で止めるときに、運営者を止めないこと"
  }
  assert {
    condition = { for name, value in module.admin.env : name => value if startswith(name, "AI_") } == {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value
      if contains(["AI_YEN_PER_USD", "AI_TRIAL_YEN", "AI_MONTHLY_USD", "AI_AGENT_DAILY_USD", "AI_TOTAL_MONTHLY_USD", "AI_TRIAL_TOTAL_MONTHLY_USD"], env.name)
    }
    error_message = "1人ごとの残高を、Notesと同じ値で計算すること"
  }
}

run "operators_are_addresses" {
  command = plan

  variables {
    admin_emails = ["you@example.com,other@example.com"]
  }

  expect_failures = [var.admin_emails]
}

run "contact_is_one_address" {
  command = plan

  variables {
    contact_email = "support@example.com, you@example.com"
  }

  expect_failures = [var.contact_email]
}

run "sign_in_providers_are_known" {
  command = plan

  variables {
    sign_in_providers = ["google", "example"]
  }

  expect_failures = [var.sign_in_providers]
}

run "sign_in_providers_are_passed" {
  command = plan

  variables {
    sign_in_providers = ["google", "github"]
  }

  assert {
    condition = alltrue([
      for env in [local.app_env, module.notes.env.sync] :
      env["SIGN_IN_PROVIDERS"] == "google,github"
    ])
    error_message = "ログインに使えるサービスが、APIと同期サーバーの両方に渡ること"
  }
}

run "terms_need_a_date" {
  command = plan

  variables {
    terms = [{
      version     = "第2版"
      url         = "https://example.com/terms"
      privacy_url = "https://example.com/privacy"
    }]
  }

  expect_failures = [var.terms]
}

run "new_terms_say_what_changes" {
  command = plan

  variables {
    terms = [
      {
        version     = "2027-01-15"
        url         = "https://example.com/terms"
        privacy_url = "https://example.com/privacy"
      },
      {
        version     = "2027-06-01"
        url         = "https://example.com/terms-2"
        privacy_url = "https://example.com/privacy"
      },
    ]
  }

  expect_failures = [var.terms]
}

run "terms_are_in_order" {
  command = plan

  variables {
    terms = [
      {
        version     = "2027-06-01"
        url         = "https://example.com/terms-2"
        privacy_url = "https://example.com/privacy"
      },
      {
        version     = "2027-01-15"
        url         = "https://example.com/terms"
        privacy_url = "https://example.com/privacy"
        changes     = "料金を変更します"
      },
    ]
  }

  expect_failures = [var.terms]
}

run "terms_are_passed" {
  command = plan

  variables {
    terms = [
      {
        version     = "2027-01-15"
        url         = "https://example.com/terms"
        privacy_url = "https://example.com/privacy"
        points      = ["18歳以上の人だけが使えます"]
      },
      {
        version     = "2027-06-01"
        url         = "https://example.com/terms-2"
        privacy_url = "https://example.com/privacy"
        changes     = "料金を変更します"
      },
    ]
  }

  assert {
    condition = jsondecode(one([
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.value
      if env.name == "TERMS"
      ])) == [
      {
        version    = "2027-01-15"
        url        = "https://example.com/terms"
        privacyUrl = "https://example.com/privacy"
        points     = ["18歳以上の人だけが使えます"]
        changes    = null
      },
      {
        version    = "2027-06-01"
        url        = "https://example.com/terms-2"
        privacyUrl = "https://example.com/privacy"
        points     = []
        changes    = "料金を変更します"
      },
    ]
    error_message = "同意してもらう文書が、APIに渡ること"
  }
}

run "unknown_environment" {
  command = plan

  variables {
    environment = "production"
  }

  expect_failures = [var.environment]
}

run "ai" {
  command = plan

  assert {
    condition = alltrue([
      for name, value in {
        WORKER_URL         = "https://brainoid-notes-worker-123456789.asia-northeast1.run.app"
        AI_MONTHLY_USD     = "5"
        AI_AGENT_DAILY_USD = "1"
        AI_TIDYING         = "off"
        AI_TIDY_RUN_USD    = "0.02"
        # 書かなければ、全体の4割になる。
        AI_TRIAL_TOTAL_MONTHLY_USD = "20"
        } : alltrue([
          for env in [local.app_env, module.notes.env.worker] :
          env[name] == value
      ])
    ])
    error_message = "APIとAIのサーバーに、同じ渡し先と上限が渡ること"
  }
  assert {
    condition     = length(local.database_users) == 4
    error_message = "同期とAIと管理画面のサーバーも、行の読み書きができること"
  }
}

run "tidying_on" {
  command = plan

  variables {
    ai_tidying = true
  }

  assert {
    condition = alltrue([
      for env in [local.app_env, module.notes.env.worker] :
      env["AI_TIDYING"] == "on"
    ])
    error_message = "自動で整える機能は、スイッチを出すAPIと、整えるAIのサーバーの両方で、オンになること"
  }
}

run "ai_without_balance" {
  command = plan

  assert {
    condition = !anytrue([
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : contains(["AI_YEN_PER_USD", "AI_TRIAL_YEN"], env.name)
    ])
    error_message = "書かなければ、残高を使わないこと"
  }
}

run "ai_with_balance" {
  command = plan

  variables {
    ai_balance = { yen_per_usd = 250 }
  }

  assert {
    condition = alltrue([
      for env in [local.app_env, module.notes.env.worker] : alltrue([
        for name, value in { AI_YEN_PER_USD = "250", AI_TRIAL_YEN = "300" } :
        env[name] == value
      ])
    ])
    error_message = "APIとAIのサーバーに、同じ価格が渡ること"
  }
}

run "ai_balance_needs_whole_yen" {
  command = plan

  variables {
    ai_balance = { yen_per_usd = 0.5 }
  }

  expect_failures = [var.ai_balance]
}

run "plus_and_payments_are_off" {
  command = plan

  assert {
    condition = !anytrue(flatten([
      for names in [google_cloud_run_v2_service.app.template[0].containers[0].env[*].name, keys(module.admin.env), keys(module.admin.secrets)] : [
        for name in names : startswith(name, "STRIPE_") || endswith(name, "_WITH_PLUS") || name == "PLUS_YEN"
      ]
    ]))
    error_message = "書かなければ、Brainoid Plusも、カードでの支払いも出ないこと"
  }
}

run "plus_is_passed" {
  command = plan

  variables {
    plus = {}
  }

  assert {
    condition = alltrue([
      for env in [local.app_env, module.admin.env] : {
        for name, value in env : name => value
        if contains(["STORAGE_GB_PER_PERSON", "STORAGE_GB_WITH_PLUS", "PLUS_YEN"], name)
      } == { STORAGE_GB_PER_PERSON = "1", STORAGE_GB_WITH_PLUS = "30", PLUS_YEN = "680" }
    ])
    error_message = "会費と広さが、Notesと管理画面に、同じ値で渡ること"
  }
}

run "history_and_recordings_are_passed" {
  command = plan

  variables {
    recording_mb = 300
    plus         = { history_days = 730 }
  }

  assert {
    condition = alltrue([
      for template in [
        google_cloud_run_v2_service.app.template[0],
        google_cloud_run_v2_job.jobs["purge"].template[0].template[0],
        ] : {
        for env in template.containers[0].env : env.name => env.value
        if startswith(env.name, "HISTORY_") || startswith(env.name, "RECORDING_")
        } == {
        HISTORY_DAYS           = "30"
        HISTORY_DAYS_WITH_PLUS = "730"
        RECORDING_MB           = "300"
        RECORDING_MB_WITH_PLUS = "2048"
      }
    ])
    error_message = "履歴の日数と録音の大きさが、画面のサーバーと、古い版を消すジョブに、同じ値で渡ること"
  }
}

run "history_is_longer" {
  command = plan

  variables {
    plus = { history_days = 10 }
  }

  expect_failures = [var.plus]
}

run "plus_is_larger" {
  command = plan

  variables {
    storage_gb_per_person = 50
    plus                  = {}
  }

  expect_failures = [var.plus]
}

run "payments_are_passed" {
  command = plan

  variables {
    plus     = {}
    payments = { portal = "bpc_1AbCdEf" }
  }

  assert {
    condition = {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value
      if contains(["STRIPE_PORTAL", "DISCLOSURE_URL"], env.name)
      } == {
      STRIPE_PORTAL  = "bpc_1AbCdEf"
      DISCLOSURE_URL = ""
    }
    error_message = "支払いの画面の設定が、APIに渡ること"
  }

  assert {
    condition = {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env :
      env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0
      } == {
      STRIPE_SECRET_KEY     = "brainoid-stripe-key"
      STRIPE_WEBHOOK_SECRET = "brainoid-stripe-webhook"
    }
    error_message = "鍵は、値ではなく、預けた場所だけを書くこと"
  }

  assert {
    condition     = module.admin.secrets == tomap({ STRIPE_SECRET_KEY = "brainoid-stripe-key" })
    error_message = "管理画面には、支払いを止めるための鍵だけを渡すこと"
  }
}

run "payments_need_the_portal" {
  command = plan

  variables {
    payments = { portal = "" }
  }

  expect_failures = [var.payments]
}

run "production_payments_need_the_disclosure" {
  command = plan

  variables {
    environment = "prod"
    payments    = { portal = "bpc_1AbCdEf" }
  }

  expect_failures = [var.payments]
}

run "one_limit_changed" {
  command = plan

  variables {
    ai_limits_usd = { agent_day = 3 }
  }

  assert {
    condition     = var.ai_limits_usd.agent_day == 3 && var.ai_limits_usd.agent_run == 0.5
    error_message = "1つだけ変えても、ほかは元の値のままであること"
  }
}

run "claude_on_google_cloud" {
  command = plan

  assert {
    condition = (
      module.notes.env.worker["AI_PROVIDER"] == "google-cloud" &&
      !anytrue([for name in keys(module.notes.env.worker) : startswith(name, "ANTHROPIC_")])
    )
    error_message = "IDを入れるまでは、GoogleのModel GardenにあるClaudeを使い続けること"
  }
}

run "claude_from_anthropic" {
  command = plan

  variables {
    ai_anthropic = {
      organization_id    = "00000000-0000-4000-8000-000000000000"
      federation_rule_id = "fdrl_01AbCdEf"
      service_account_id = "svac_01AbCdEf"
      workspace_id       = "wrkspc_01AbCdEf"
    }
  }

  assert {
    condition = { for name, value in module.notes.env.worker : name => value if name == "AI_PROVIDER" || startswith(name, "ANTHROPIC_") } == {
      AI_PROVIDER                  = "anthropic"
      ANTHROPIC_ORGANIZATION_ID    = "00000000-0000-4000-8000-000000000000"
      ANTHROPIC_FEDERATION_RULE_ID = "fdrl_01AbCdEf"
      ANTHROPIC_SERVICE_ACCOUNT_ID = "svac_01AbCdEf"
      ANTHROPIC_WORKSPACE_ID       = "wrkspc_01AbCdEf"
    }
    error_message = "つなぎ先と4つのIDが、AIのサーバーに渡ること"
  }
}

run "claude_from_anthropic_outside_europe" {
  command = plan

  variables {
    ai_location = "eu"
    ai_anthropic = {
      organization_id    = "00000000-0000-4000-8000-000000000000"
      federation_rule_id = "fdrl_01AbCdEf"
      service_account_id = "svac_01AbCdEf"
      workspace_id       = "wrkspc_01AbCdEf"
    }
  }

  expect_failures = [var.ai_anthropic]
}

run "claude_from_anthropic_swapped_ids" {
  command = plan

  variables {
    ai_anthropic = {
      organization_id    = "00000000-0000-4000-8000-000000000000"
      federation_rule_id = "svac_01AbCdEf"
      service_account_id = "fdrl_01AbCdEf"
      workspace_id       = "wrkspc_01AbCdEf"
    }
  }

  expect_failures = [var.ai_anthropic]
}

run "without_ai" {
  command = plan

  variables {
    ai_enabled = false
  }

  assert {
    condition     = !contains([for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name], "WORKER_URL")
    error_message = "切ったら、AIのことがAPIに何も渡らないこと"
  }
  assert {
    condition     = !contains(keys(module.notes.env.worker), "AI_MONTHLY_USD")
    error_message = "切ったら、AIのサーバーにも上限が渡らないこと"
  }
}

run "alerts_while_scaling_to_zero" {
  command = plan

  variables {
    alert_email = "ops@example.com"
  }

  assert {
    condition     = keys(google_monitoring_uptime_check_config.ready) == ["notes"] && keys(google_monitoring_alert_policy.down) == ["notes"]
    error_message = "使われない間は止まる同期サーバーを、見張りで起こし続けないこと"
  }
  assert {
    condition     = strcontains(google_monitoring_alert_policy.errors[0].conditions[0].condition_matched_log[0].filter, "brainoid-notes-sync")
    error_message = "同期サーバーのエラーは知らせること"
  }
}

run "alerts_to_slack" {
  command = plan

  variables {
    alert_slack = "Brainoid"
  }

  assert {
    condition     = data.google_monitoring_notification_channel.slack[0].type == "slack" && data.google_monitoring_notification_channel.slack[0].display_name == "Brainoid"
    error_message = "画面でつないだSlackを、表示名で探すこと"
  }
  assert {
    condition = length(google_monitoring_notification_channel.email) == 0 && alltrue([
      for policy in [google_monitoring_alert_policy.down["notes"], google_monitoring_alert_policy.errors[0], google_monitoring_alert_policy.safety[0]] :
      policy.notification_channels == tolist(["projects/test-project/notificationChannels/slack"])
    ])
    error_message = "メールがなくても見張り、Slackだけに知らせること"
  }
}

run "changes_to_prod" {
  command = plan

  variables {
    environment = "prod"
    alert_slack = "Brainoid Notes"
  }

  assert {
    condition     = strcontains(google_monitoring_alert_policy.changes[0].conditions[0].condition_matched_log[0].filter, "NOT protoPayload.authenticationInfo.principalEmail = \"brainoid-applier@test-project.iam.gserviceaccount.com\"")
    error_message = "承認を通ったGitHub Actionsの変更では、知らせないこと"
  }
  assert {
    condition     = google_sql_database_instance.main.settings[0].retain_backups_on_delete
    error_message = "データベースを消されても、控えが残ること"
  }
}

run "alerts_to_email_and_slack" {
  command = plan

  variables {
    alert_email = "ops@example.com"
    alert_slack = "Brainoid"
  }

  assert {
    condition = alltrue([
      for policy in [google_monitoring_alert_policy.down["notes"], google_monitoring_alert_policy.errors[0], google_monitoring_alert_policy.safety[0]] :
      length(policy.notification_channels) == 2
    ])
    error_message = "両方を書いたら、両方に知らせること"
  }
}

run "without_budget" {
  command = plan

  assert {
    condition     = length(google_billing_budget.monthly) == 0 && length(google_monitoring_notification_channel.budget) == 0
    error_message = "額を決めなければ、予算を作らないこと"
  }
}

run "budget_to_slack" {
  command = plan
  variables {
    budget = { monthly = 10000, email = "channel@example.com" }
  }

  assert {
    condition     = tolist(google_billing_budget.monthly[0].budget_filter[0].projects) == tolist(["projects/123456789"])
    error_message = "ほかのプロジェクトの費用を、混ぜないこと"
  }
  assert {
    condition     = google_billing_budget.monthly[0].amount[0].specified_amount[0].units == "10000"
    error_message = "決めた額のまま渡すこと"
  }
  assert {
    condition     = alltrue([for rule in google_billing_budget.monthly[0].threshold_rules : rule.threshold_percent >= 1])
    error_message = "決めた額に収まる月には、知らせないこと"
  }
  assert {
    condition = (
      google_monitoring_notification_channel.budget[0].labels.email_address == "channel@example.com" &&
      google_billing_budget.monthly[0].all_updates_rule[0].disable_default_iam_recipients
    )
    error_message = "決めた送り先にだけ知らせること"
  }
}

run "budget_to_billing_administrators" {
  command = plan
  variables {
    budget = { monthly = 10000 }
  }

  assert {
    condition = (
      length(google_monitoring_notification_channel.budget) == 0 &&
      !google_billing_budget.monthly[0].all_updates_rule[0].disable_default_iam_recipients
    )
    error_message = "送り先がなくても、だれにも届かない予算を作らないこと"
  }
}

run "budget_needs_an_amount" {
  command = plan
  variables {
    budget = { monthly = 0 }
  }
  expect_failures = [var.budget]
}

run "with_domain" {
  command = plan

  variables {
    notes_domain   = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
    alert_email    = "ops@example.com"
    min_instances  = 1
  }

  assert {
    condition     = output.notes_url == "https://notes.example.com" && output.account_url == "https://account.example.com" && output.drive_url == "https://drive.example.com" && output.admin_url == "https://admin.example.com"
    error_message = "独自ドメインのURLになること"
  }
  assert {
    condition = (
      google_compute_managed_ssl_certificate.notes[0].managed[0].domains == tolist(["notes.example.com"]) &&
      google_compute_managed_ssl_certificate.account[0].managed[0].domains == tolist(["account.example.com"]) &&
      google_compute_managed_ssl_certificate.drive[0].managed[0].domains == tolist(["drive.example.com"])
    )
    error_message = "証明書を、ドメインごとに分けること"
  }
  assert {
    condition     = google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" && local.platform.ingress == google_cloud_run_v2_service.app.ingress
    error_message = "ロードバランサーを通らない道を閉じること"
  }
  assert {
    condition     = { for rule in google_compute_url_map.web[0].host_rule : one(rule.hosts) => rule.path_matcher } == { "notes.example.com" = "notes", "admin.example.com" = "admin" }
    error_message = "管理画面のドメインが、別の道を通ること"
  }
  assert {
    condition     = output.github_variables.SYNC_URL == "https://notes.example.com/sync"
    error_message = "同期も、同じドメインを通ること"
  }
  assert {
    condition = (
      local.app_env["CLIENT_IP_HEADER"] == "x-client-ip" && module.notes.env.sync["CLIENT_IP_HEADER"] == "x-client-ip" &&
      google_compute_backend_service.app[0].custom_request_headers == toset(["x-client-ip:{client_ip_address}"])
    )
    error_message = "ロードバランサーが書いたIPアドレスで、相手を見分けること"
  }
  assert {
    condition     = contains(flatten(google_compute_url_map.web[0].path_matcher[0].path_rule[*].paths), "/sync")
    error_message = "同期の道が、同期サーバーに向かうこと"
  }
  assert {
    condition     = google_monitoring_uptime_check_config.ready["notes"].monitored_resource[0].labels.host == "notes.example.com" && google_monitoring_uptime_check_config.ready["account"].monitored_resource[0].labels.host == "account.example.com" && google_monitoring_uptime_check_config.ready["drive"].monitored_resource[0].labels.host == "drive.example.com" && google_monitoring_uptime_check_config.ready["sync"].http_check[0].path == "/sync/health"
    error_message = "利用者と同じURLを見張ること"
  }
  assert {
    condition     = google_monitoring_alert_policy.errors[0].conditions[0].condition_matched_log[0].filter == "severity >= ERROR AND NOT jsonPayload.alarm:* AND NOT protoPayload.serviceName = \"iap.googleapis.com\" AND ((resource.type = \"cloud_run_revision\" AND resource.labels.service_name = (\"brainoid-app\" OR \"brainoid-notes-sync\" OR \"brainoid-notes-worker\" OR \"brainoid-admin\")) OR (resource.type = \"cloud_run_job\" AND resource.labels.job_name = (\"brainoid-migrate\" OR \"brainoid-purge\")))"
    error_message = "ほかの製品のエラーと、IAPが人を断った記録では知らせないこと。文章ごと知らせるものを、2度知らせないこと"
  }
  assert {
    condition = (
      strcontains(google_monitoring_alert_policy.safety[0].conditions[0].condition_matched_log[0].filter, "jsonPayload.alarm:* AND (") &&
      google_monitoring_alert_policy.safety[0].documentation[0].content == "$${log.extracted_label.message}" &&
      contains(keys(google_monitoring_alert_policy.safety[0].conditions[0].condition_matched_log[0].label_extractors), "message")
    )
    error_message = "安全に関わる知らせは、アプリが書いた文章のまま届くこと"
  }
  assert {
    condition     = length(google_monitoring_alert_policy.changes) == 0
    error_message = "作りながら手で変える環境では、構成の変更を知らせないこと"
  }
  assert {
    condition     = google_compute_backend_service.app[0].security_policy == google_compute_security_policy.flood[0].id && { for rule in google_compute_security_policy.flood[0].rule : rule.priority => rule.action } == { 1000 = "throttle", 2147483647 = "allow" }
    error_message = "1つの回線からの大量のアクセスが、サーバーに届かないこと"
  }
  assert {
    condition     = google_compute_target_https_proxy.web[0].ssl_policy == google_compute_ssl_policy.modern[0].id && google_compute_ssl_policy.modern[0].min_tls_version == "TLS_1_2"
    error_message = "古い暗号の接続を断ること"
  }
  assert {
    condition     = google_monitoring_alert_policy.errors[0].display_name == "Brainoid（staging）でエラーが発生しました"
    error_message = "知らせに、どの環境のことかが書いてあること"
  }
}
