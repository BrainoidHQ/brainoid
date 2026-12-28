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
  mock_resource "google_compute_network" {
    defaults = {
      id = "projects/test-project/global/networks/brainoid"
    }
  }
}

override_resource {
  target = google_cloud_tasks_queue.ai
  values = { id = "projects/test-project/locations/asia-northeast1/queues/brainoid-ai" }
}

override_resource {
  target = google_cloud_tasks_queue.agents
  values = { id = "projects/test-project/locations/asia-northeast1/queues/brainoid-agents" }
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
    condition     = output.app_url == "https://brainoid-123456789.asia-northeast1.run.app"
    error_message = "独自ドメインがなければ、run.appのURLで使えること"
  }
  assert {
    condition     = google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_ALL" && length(google_compute_backend_service.app) == 0
    error_message = "ロードバランサーなしで直接開けること"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_service.app.template[0].containers[0].env : env.name => env.value }["SYNC_URL"] == "wss://brainoid-sync-123456789.asia-northeast1.run.app/sync"
    error_message = "画面に、同期サーバーのURLが渡ること"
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
    condition     = !google_sql_database_instance.main.settings[0].ip_configuration[0].ipv4_enabled
    error_message = "データベースをインターネットに出さないこと"
  }
  assert {
    condition     = google_sql_database_instance.main.settings[0].backup_configuration[0].point_in_time_recovery_enabled
    error_message = "時刻を指定して戻せること"
  }
  assert {
    condition = alltrue([
      for part in ["assertion.repository_id == '123456789'", "assertion.ref == 'refs/heads/main'", "assertion.environment == 'note-staging'"] :
      strcontains(google_iam_workload_identity_pool_provider.github.attribute_condition, part)
    ])
    error_message = "配備できるのは、このリポジトリのmainの、この環境だけであること"
  }
  assert {
    condition     = length(google_monitoring_alert_policy.down) == 0
    error_message = "知らせ先がなければ、見張りを作らないこと"
  }
}

run "repository_name_instead_of_id" {
  command = plan

  variables {
    github_repository_id = "owner/brainoid"
  }

  expect_failures = [var.github_repository_id]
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
        WORKER_URL             = "https://brainoid-worker-123456789.asia-northeast1.run.app"
        TASK_QUEUE             = "projects/test-project/locations/asia-northeast1/queues/brainoid-ai"
        AGENT_TASK_QUEUE       = "projects/test-project/locations/asia-northeast1/queues/brainoid-agents"
        AI_PROJECT_MONTHLY_USD = "5"
        AI_AGENT_DAILY_USD     = "1"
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
    condition     = google_cloud_scheduler_job.agents.http_target[0].uri == "https://brainoid-worker-123456789.asia-northeast1.run.app/tick" && google_cloud_scheduler_job.agents.http_target[0].oidc_token[0].audience == one(google_cloud_run_v2_service.worker.custom_audiences) && !google_cloud_scheduler_job.agents.paused
    error_message = "1分ごとに、AIのサーバーが受け付ける名乗り方で呼ぶこと"
  }
  assert {
    condition     = length(split(",", { for env in google_cloud_run_v2_job.jobs["migrate"].template[0].template[0].containers[0].env : env.name => env.value }["APP_DB_ROLES"])) == 2
    error_message = "AIのサーバーも、行の読み書きができること"
  }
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

run "with_domain" {
  command = plan

  variables {
    domain      = "note.example.com"
    alert_email = "ops@example.com"
  }

  assert {
    condition     = output.app_url == "https://note.example.com"
    error_message = "独自ドメインのURLになること"
  }
  assert {
    condition     = google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "ロードバランサーを通らない道を閉じること"
  }
  assert {
    condition     = output.github_variables.SYNC_URL == "https://note.example.com/sync" && google_cloud_run_v2_service.sync.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "同期も、同じドメインを通ること"
  }
  assert {
    condition     = contains(flatten(google_compute_url_map.app[0].path_matcher[0].path_rule[*].paths), "/sync")
    error_message = "同期の道が、同期サーバーに向かうこと"
  }
  assert {
    condition     = contains(google_identity_platform_config.main.authorized_domains, "note.example.com")
    error_message = "独自ドメインからログインできること"
  }
  assert {
    condition     = google_monitoring_uptime_check_config.ready["api"].monitored_resource[0].labels.host == "note.example.com" && google_monitoring_uptime_check_config.ready["sync"].http_check[0].path == "/sync/health"
    error_message = "利用者と同じURLを見張ること"
  }
  assert {
    condition     = google_monitoring_alert_policy.errors[0].display_name == "Brainoid Note（staging）でエラーが起きた"
    error_message = "知らせに、どの環境のことかが書いてあること"
  }
}
