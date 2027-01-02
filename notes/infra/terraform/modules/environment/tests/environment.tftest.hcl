# Google Cloudにつながずに、値の組み合わせごとの構成を確かめる。
mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789"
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
    override_during = plan
    defaults = {
      id = "projects/test-project/global/securityPolicies/mock"
    }
  }
  mock_resource "google_compute_ssl_policy" {
    override_during = plan
    defaults = {
      id = "projects/test-project/global/sslPolicies/mock"
    }
  }
  mock_resource "google_compute_network" {
    defaults = {
      id = "projects/test-project/global/networks/brainoid-notes"
    }
  }
}

override_resource {
  target = google_cloud_tasks_queue.ai
  values = { id = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-ai" }
}

override_resource {
  target = google_cloud_tasks_queue.agents
  values = { id = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-agents" }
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
    condition     = output.app_url == "https://brainoid-notes-123456789.asia-northeast1.run.app"
    error_message = "独自ドメインがなければ、run.appのURLで使えること"
  }
  assert {
    condition     = output.account_url == "https://account---brainoid-notes-123456789.asia-northeast1.run.app"
    error_message = "Accountは、同じサービスに付けた札のURLで使えること"
  }
  assert {
    condition     = output.drive_url == "https://drive---brainoid-notes-123456789.asia-northeast1.run.app"
    error_message = "Driveも、同じサービスに付けた札のURLで使えること"
  }
  assert {
    condition = {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value
      if contains(["APP_URL", "ACCOUNT_URL", "DRIVE_URL"], env.name)
    } == { APP_URL = output.app_url, ACCOUNT_URL = output.account_url, DRIVE_URL = output.drive_url }
    error_message = "製品ごとの住所が、APIに渡ること"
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
    condition = alltrue([
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.sync] :
      { for env in service.template[0].containers[0].env : env.name => env.value }["SIGN_IN_PROVIDERS"] == "google"
    ])
    error_message = "何も書かなければ、Googleだけでログインできること"
  }
  assert {
    condition     = !google_cloud_run_v2_service.sync.template[0].containers[0].resources[0].cpu_idle
    error_message = "同期サーバーは、返事をしたあとも動き続けること"
  }
  assert {
    condition = alltrue([
      for target in google_apikeys_key.web.restrictions[0].api_targets :
      contains(keys(google_project_service.this), target.service)
    ])
    error_message = "画面が使うAPIを、すべて有効にすること。漏れると、1時間後にログインが切れる"
  }
  assert {
    condition     = google_storage_bucket.recordings.soft_delete_policy[0].retention_duration_seconds == 0
    error_message = "消した録音を、残さないこと"
  }
  assert {
    condition     = google_storage_bucket.recordings.location == "asia-northeast1" && google_storage_bucket.recordings.public_access_prevention == "enforced"
    error_message = "録音を東京に置き、だれにでも見える設定にできないこと"
  }
  assert {
    condition     = google_storage_bucket.recordings.cors[0].origin == tolist([output.app_url])
    error_message = "録音を送れるのは、Notesの画面からだけであること"
  }
  assert {
    condition = alltrue([
      for containers in [
        google_cloud_run_v2_service.app.template[0].containers,
        google_cloud_run_v2_service.worker.template[0].containers,
        google_cloud_run_v2_job.jobs["purge"].template[0].template[0].containers,
      ] :
      { for env in containers[0].env : env.name => env.value }["RECORDINGS_BUCKET"] == google_storage_bucket.recordings.name
    ])
    error_message = "録音を受け取る、読む、消すところが、同じ置き場を見ること"
  }
  assert {
    condition     = google_storage_bucket.images.location == "asia-northeast1" && google_storage_bucket.images.public_access_prevention == "enforced"
    error_message = "画像を東京に置き、だれにでも見える設定にできないこと"
  }
  assert {
    condition     = google_storage_bucket.images.soft_delete_policy[0].retention_duration_seconds == 0
    error_message = "ごみ箱からも消した画像を、残さないこと"
  }
  assert {
    condition     = google_storage_bucket.images.cors[0].origin == tolist([output.app_url, output.drive_url])
    error_message = "画像を送れるのは、Notesの画面からだけであること"
  }
  assert {
    condition = alltrue([
      for containers in [
        google_cloud_run_v2_service.app.template[0].containers,
        google_cloud_run_v2_job.jobs["purge"].template[0].template[0].containers,
      ] :
      { for env in containers[0].env : env.name => env.value }["IMAGES_BUCKET"] == google_storage_bucket.images.name
    ])
    error_message = "画像を受け取るところと消すところが、同じ置き場を見ること"
  }
  assert {
    condition     = !contains([for env in google_cloud_run_v2_service.worker.template[0].containers[0].env : env.name], "IMAGES_BUCKET")
    error_message = "画像を読まないworkerに、置き場を教えないこと"
  }
  # ここから2つは、同じプロジェクトにある、ほかのbrainoidの製品に触れないための決まり。
  assert {
    condition = alltrue([
      for grant in google_project_iam_member.database_connect :
      grant.condition[0].expression == "resource.name == 'projects/test-project/instances/brainoid-notes' && resource.type == 'sqladmin.googleapis.com/Instance'"
    ])
    error_message = "つなげるデータベースを、Notesのものだけにすること"
  }
  assert {
    condition = toset(concat(
      [for grant in google_cloud_run_v2_service_iam_member.deployer : grant.name],
      [for grant in google_cloud_run_v2_job_iam_member.deployer : grant.name],
    )) == toset(["brainoid-notes", "brainoid-notes-sync", "brainoid-notes-worker", "brainoid-admin", "brainoid-notes-migrate", "brainoid-notes-purge"])
    error_message = "配備で差し替えられるものを、Notesのサービスとジョブだけにすること"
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
      for part in ["assertion.repository_id == '123456789'", "assertion.ref == 'refs/heads/main'", "assertion.environment == 'notes-staging'"] :
      strcontains(google_iam_workload_identity_pool_provider.github.attribute_condition, part)
    ])
    error_message = "配備できるのは、このリポジトリのmainの、この環境だけであること"
  }
  assert {
    condition     = length(google_monitoring_alert_policy.down) == 0
    error_message = "知らせ先がなければ、見張りを作らないこと"
  }
  assert {
    condition = !anytrue(flatten([
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.sync] :
      [for env in service.template[0].containers[0].env : env.name == "CLIENT_IP_HEADER"]
    ]))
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
    domain         = "https://notes.example.com/"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.domain]
}

run "account_needs_its_own_domain" {
  command = plan

  variables {
    domain         = "notes.example.com"
    account_domain = "notes.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.account_domain]
}

run "drive_needs_its_own_domain" {
  command = plan

  variables {
    domain         = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "account.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.drive_domain]
}

run "drive_goes_with_notes" {
  command = plan

  variables {
    domain         = "notes.example.com"
    account_domain = "account.example.com"
    admin_domain   = "admin.example.com"
  }

  expect_failures = [var.drive_domain]
}

run "admin_needs_its_own_domain" {
  command = plan

  variables {
    domain         = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "account.example.com"
  }

  expect_failures = [var.admin_domain]
}

run "account_goes_with_notes" {
  command = plan

  variables {
    domain       = "notes.example.com"
    drive_domain = "drive.example.com"
    admin_domain = "admin.example.com"
  }

  expect_failures = [var.account_domain]
}

run "admin_goes_with_notes" {
  command = plan

  variables {
    domain         = "notes.example.com"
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
    condition     = google_cloud_run_v2_service.admin.iap_enabled && google_cloud_run_v2_service.admin.invoker_iam_disabled != true
    error_message = "管理画面のサーバーを、入口で守ること"
  }
  assert {
    condition = (
      google_cloud_run_v2_service_iam_member.entrance_calls_admin.name == "brainoid-admin" &&
      google_cloud_run_v2_service_iam_member.entrance_calls_admin.member == "serviceAccount:service-123456789@gcp-sa-iap.iam.gserviceaccount.com"
    )
    error_message = "管理画面のサーバーを呼べるのは、入口だけであること"
  }
  assert {
    condition = (
      google_iap_web_cloud_run_service_iam_binding.operators[0].cloud_run_service_name == "brainoid-admin" &&
      google_iap_web_cloud_run_service_iam_binding.operators[0].members == toset(["user:you@example.com", "user:other@example.com"])
    )
    error_message = "入口を通れるのは、運営する人だけであること"
  }
  assert {
    condition = {
      for env in google_cloud_run_v2_service.admin.template[0].containers[0].env : env.name => env.value
      if contains(["APP_URL", "ACCOUNT_URL", "DRIVE_URL", "ADMIN_URL", "ADMIN_EMAILS", "IAP_AUDIENCE"], env.name)
      } == {
      APP_URL      = output.app_url
      ACCOUNT_URL  = output.account_url
      DRIVE_URL    = output.drive_url
      ADMIN_URL    = "https://brainoid-admin-123456789.asia-northeast1.run.app"
      ADMIN_EMAILS = "You@example.com,other@example.com"
      IAP_AUDIENCE = "/projects/123456789/locations/asia-northeast1/services/brainoid-admin"
    }
    error_message = "入口の証明書のあて先と、運営する人と、製品ごとの住所が、管理画面のサーバーに渡ること"
  }
  assert {
    condition = {
      for env in google_cloud_run_v2_service.admin.template[0].containers[0].env : env.name => env.value if startswith(env.name, "AI_")
      } == {
      for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value
      if contains(["AI_YEN_PER_USD", "AI_TRIAL_YEN", "AI_MONTHLY_USD", "AI_AGENT_DAILY_USD", "AI_TOTAL_MONTHLY_USD", "AI_TRIAL_TOTAL_MONTHLY_USD"], env.name)
    }
    error_message = "1人ごとの残高を、Notesと同じ値で計算すること"
  }
}

run "nobody_enters_admin_by_default" {
  command = plan

  assert {
    condition     = length(google_iap_web_cloud_run_service_iam_binding.operators) == 0 && google_cloud_run_v2_service.admin.iap_enabled
    error_message = "運営する人を書かなければ、だれも管理画面に入れないこと"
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
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.sync] :
      { for env in service.template[0].containers[0].env : env.name => env.value }["SIGN_IN_PROVIDERS"] == "google,github"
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
        changes     = "料金を変えます"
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
        changes     = "料金を変えます"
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
        changes    = "料金を変えます"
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
  command = apply

  assert {
    condition     = google_cloud_run_v2_service.worker.ingress == "INGRESS_TRAFFIC_INTERNAL_ONLY" && google_cloud_run_v2_service.worker.invoker_iam_disabled != true
    error_message = "AIのサーバーは、外からも、名乗らない相手からも呼べないこと"
  }
  assert {
    condition     = google_cloud_run_v2_service_iam_member.tasks_call_worker.role == "roles/run.invoker"
    error_message = "列が、AIのサーバーを呼べること"
  }
  assert {
    condition = alltrue([
      for name, value in {
        WORKER_URL         = "https://brainoid-notes-worker-123456789.asia-northeast1.run.app"
        TASK_QUEUE         = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-ai"
        AGENT_TASK_QUEUE   = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-agents"
        AI_MONTHLY_USD     = "5"
        AI_AGENT_DAILY_USD = "1"
        AI_TIDYING         = "off"
        AI_TIDY_RUN_USD    = "0.02"
        # 書かなければ、全体の4割になる。
        AI_TRIAL_TOTAL_MONTHLY_USD = "20"
        } : alltrue([
          for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.worker] :
          { for env in service.template[0].containers[0].env : env.name => env.value }[name] == value
      ])
    ])
    error_message = "APIとAIのサーバーに、同じ渡し先と上限が渡ること"
  }
  assert {
    condition     = google_cloud_tasks_queue.ai.rate_limits[0].max_concurrent_dispatches + google_cloud_tasks_queue.agents.rate_limits[0].max_concurrent_dispatches < var.max_worker_instances * google_cloud_run_v2_service.worker.template[0].max_instance_request_concurrency
    error_message = "2つの列が目いっぱい渡しても、時刻の見回りが入る余地があること"
  }
  assert {
    condition     = google_cloud_scheduler_job.agents.http_target[0].uri == "https://brainoid-notes-worker-123456789.asia-northeast1.run.app/tick" && google_cloud_scheduler_job.agents.http_target[0].oidc_token[0].audience == one(google_cloud_run_v2_service.worker.custom_audiences) && !google_cloud_scheduler_job.agents.paused
    error_message = "1分ごとに、AIのサーバーが受け付ける名乗り方で呼ぶこと"
  }
  assert {
    condition     = length(split(",", { for env in google_cloud_run_v2_job.jobs["migrate"].template[0].template[0].containers[0].env : env.name => env.value }["APP_DB_ROLES"])) == 3
    error_message = "AIと管理画面のサーバーも、行の読み書きができること"
  }
}

run "tidying_on" {
  command = plan

  variables {
    ai_tidying = true
  }

  assert {
    condition = alltrue([
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.worker] :
      { for env in service.template[0].containers[0].env : env.name => env.value }["AI_TIDYING"] == "on"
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
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.worker] : alltrue([
        for name, value in { AI_YEN_PER_USD = "250", AI_TRIAL_YEN = "300" } :
        { for env in service.template[0].containers[0].env : env.name => env.value }[name] == value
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
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.admin] : [
        for env in service.template[0].containers[0].env :
        startswith(env.name, "STRIPE_") || contains(["STORAGE_GB_WITH_PLUS", "PLUS_YEN"], env.name)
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
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.admin] : {
        for env in service.template[0].containers[0].env : env.name => env.value
        if contains(["STORAGE_GB_PER_PERSON", "STORAGE_GB_WITH_PLUS", "PLUS_YEN"], env.name)
      } == { STORAGE_GB_PER_PERSON = "1", STORAGE_GB_WITH_PLUS = "30", PLUS_YEN = "680" }
    ])
    error_message = "会費と広さが、Notesと管理画面に、同じ値で渡ること"
  }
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
      STRIPE_SECRET_KEY     = "brainoid-notes-stripe-key"
      STRIPE_WEBHOOK_SECRET = "brainoid-notes-stripe-webhook"
    }
    error_message = "鍵は、値ではなく、預けた場所だけを書くこと"
  }

  assert {
    condition = {
      for env in google_cloud_run_v2_service.admin.template[0].containers[0].env :
      env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0
    } == { STRIPE_SECRET_KEY = "brainoid-notes-stripe-key" }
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
    ai_limits_usd        = { agent_day = 3 }
    max_worker_instances = 1
  }

  assert {
    condition     = var.ai_limits_usd.agent_day == 3 && var.ai_limits_usd.agent_run == 0.5 && google_cloud_tasks_queue.ai.rate_limits[0].max_concurrent_dispatches == 3
    error_message = "1つだけ変えても、ほかは元の値のままで、1台でも返事の場所が残ること"
  }
}

run "claude_on_google_cloud" {
  command = plan

  assert {
    condition = (
      { for env in google_cloud_run_v2_service.worker.template[0].containers[0].env : env.name => env.value }["AI_PROVIDER"] == "google-cloud" &&
      !anytrue([for env in google_cloud_run_v2_service.worker.template[0].containers[0].env : startswith(env.name, "ANTHROPIC_")])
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
    condition = { for env in google_cloud_run_v2_service.worker.template[0].containers[0].env : env.name => env.value if env.name == "AI_PROVIDER" || startswith(env.name, "ANTHROPIC_") } == {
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
    condition     = google_cloud_scheduler_job.agents.paused
    error_message = "切ったら、エージェントの見回りも止まること"
  }
}

run "alerts_while_scaling_to_zero" {
  command = plan

  variables {
    alert_email = "ops@example.com"
  }

  assert {
    condition     = keys(google_monitoring_uptime_check_config.ready) == ["api"] && keys(google_monitoring_alert_policy.down) == ["api"]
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
    alert_slack = "Brainoid Notes"
  }

  assert {
    condition     = data.google_monitoring_notification_channel.slack[0].type == "slack" && data.google_monitoring_notification_channel.slack[0].display_name == "Brainoid Notes"
    error_message = "画面でつないだSlackを、表示名で探すこと"
  }
  assert {
    condition = length(google_monitoring_notification_channel.email) == 0 && alltrue([
      for policy in [google_monitoring_alert_policy.down["api"], google_monitoring_alert_policy.errors[0], google_monitoring_alert_policy.safety[0]] :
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
    condition     = strcontains(google_monitoring_alert_policy.changes[0].conditions[0].condition_matched_log[0].filter, "NOT protoPayload.authenticationInfo.principalEmail = \"brainoid-notes-applier@test-project.iam.gserviceaccount.com\"")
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
    alert_slack = "Brainoid Notes"
  }

  assert {
    condition = alltrue([
      for policy in [google_monitoring_alert_policy.down["api"], google_monitoring_alert_policy.errors[0], google_monitoring_alert_policy.safety[0]] :
      length(policy.notification_channels) == 2
    ])
    error_message = "両方を書いたら、両方に知らせること"
  }
}

run "with_domain" {
  command = plan

  variables {
    domain         = "notes.example.com"
    account_domain = "account.example.com"
    drive_domain   = "drive.example.com"
    admin_domain   = "admin.example.com"
    alert_email    = "ops@example.com"
    min_instances  = 1
  }

  assert {
    condition     = output.app_url == "https://notes.example.com" && output.account_url == "https://account.example.com" && output.drive_url == "https://drive.example.com" && output.admin_url == "https://admin.example.com"
    error_message = "独自ドメインのURLになること"
  }
  assert {
    condition = (
      google_compute_managed_ssl_certificate.app[0].managed[0].domains == tolist(["notes.example.com"]) &&
      google_compute_managed_ssl_certificate.account[0].managed[0].domains == tolist(["account.example.com"]) &&
      google_compute_managed_ssl_certificate.drive[0].managed[0].domains == tolist(["drive.example.com"]) &&
      google_compute_managed_ssl_certificate.admin[0].managed[0].domains == tolist(["admin.example.com"])
    )
    error_message = "証明書を、ドメインごとに分けること"
  }
  assert {
    condition     = google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" && google_cloud_run_v2_service.admin.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "ロードバランサーを通らない道を閉じること"
  }
  assert {
    condition = (
      { for rule in google_compute_url_map.app[0].host_rule : one(rule.hosts) => rule.path_matcher } == { "notes.example.com" = "app", "admin.example.com" = "admin" } &&
      google_cloud_run_v2_service.admin.iap_enabled && length(google_compute_backend_service.admin[0].iap) == 0 && google_compute_backend_service.admin[0].enable_cdn != true
    )
    error_message = "管理画面のドメインが別の道を通り、入口がCloud Runの側の1つだけであること"
  }
  assert {
    condition     = output.github_variables.SYNC_URL == "https://notes.example.com/sync" && google_cloud_run_v2_service.sync.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "同期も、同じドメインを通ること"
  }
  assert {
    condition = alltrue(flatten([
      for service in [google_cloud_run_v2_service.app, google_cloud_run_v2_service.sync] :
      { for env in service.template[0].containers[0].env : env.name => env.value }["CLIENT_IP_HEADER"] == "x-client-ip"
      ])) && alltrue([
      for backend in [google_compute_backend_service.app[0], google_compute_backend_service.sync[0]] :
      contains(backend.custom_request_headers, "x-client-ip:{client_ip_address}")
    ])
    error_message = "ロードバランサーが書いたIPアドレスで、相手を見分けること"
  }
  assert {
    condition     = contains(flatten(google_compute_url_map.app[0].path_matcher[0].path_rule[*].paths), "/sync")
    error_message = "同期の道が、同期サーバーに向かうこと"
  }
  assert {
    condition     = google_monitoring_uptime_check_config.ready["api"].monitored_resource[0].labels.host == "notes.example.com" && google_monitoring_uptime_check_config.ready["account"].monitored_resource[0].labels.host == "account.example.com" && google_monitoring_uptime_check_config.ready["drive"].monitored_resource[0].labels.host == "drive.example.com" && google_monitoring_uptime_check_config.ready["sync"].http_check[0].path == "/sync/health"
    error_message = "利用者と同じURLを見張ること"
  }
  assert {
    condition     = google_monitoring_alert_policy.errors[0].conditions[0].condition_matched_log[0].filter == "severity >= ERROR AND NOT jsonPayload.alarm:* AND NOT protoPayload.serviceName = \"iap.googleapis.com\" AND ((resource.type = \"cloud_run_revision\" AND resource.labels.service_name = (\"brainoid-notes\" OR \"brainoid-notes-sync\" OR \"brainoid-notes-worker\" OR \"brainoid-admin\")) OR (resource.type = \"cloud_run_job\" AND resource.labels.job_name = (\"brainoid-notes-migrate\" OR \"brainoid-notes-purge\")))"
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
    condition = alltrue([
      for backend in [google_compute_backend_service.app[0], google_compute_backend_service.sync[0]] : backend.security_policy == google_compute_security_policy.flood[0].id
    ]) && { for rule in google_compute_security_policy.flood[0].rule : rule.priority => rule.action } == { 1000 = "throttle", 2147483647 = "allow" }
    error_message = "Notesにも同期にも、1つの回線からの大量のアクセスが届かないこと"
  }
  assert {
    condition     = google_compute_target_https_proxy.app[0].ssl_policy == google_compute_ssl_policy.modern[0].id && google_compute_ssl_policy.modern[0].min_tls_version == "TLS_1_2"
    error_message = "古い暗号の接続を断ること"
  }
  assert {
    condition     = google_monitoring_alert_policy.errors[0].display_name == "Brainoid Notes（staging）でエラーが起きた"
    error_message = "知らせに、どの環境のことかが書いてあること"
  }
}
