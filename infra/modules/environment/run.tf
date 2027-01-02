locals {
  # ほとんどの時間は、AIの返事を待っているだけ。1台で何人分も受け持てる。
  works_per_worker = 8
  # エージェントが朝に集中しても、人への返事と、1分ごとの見回りの場所を空けておく。
  agents_at_once  = 4
  replies_at_once = var.max_worker_instances * local.works_per_worker - local.agents_at_once - 1
  database_env = {
    CLOUD_SQL_INSTANCE = google_sql_database_instance.main.connection_name
    DB_NAME            = google_sql_database.main.name
    DB_POOL_MAX        = tostring(var.database_pool)
  }
  # ロードバランサーを置いたら、それを通らない道を閉じる。
  ingress        = var.domain == null ? "INGRESS_TRAFFIC_ALL" : "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  recordings_env = { RECORDINGS_BUCKET = google_storage_bucket.recordings.name }
  files_env = merge(local.recordings_env, local.plus_env, {
    IMAGES_BUCKET = google_storage_bucket.images.name
  })
  # 1人ごとの広さと、会費のBrainoid Plus。管理画面も、Notesと同じ値で、クーポンの説明を出す。
  plus_env = merge({ STORAGE_GB_PER_PERSON = tostring(var.storage_gb_per_person) }, var.plus == null ? {} : {
    STORAGE_GB_WITH_PLUS = tostring(var.plus.storage_gb)
    PLUS_YEN             = tostring(var.plus.yen)
  })
  payment_env = var.payments == null ? {} : {
    STRIPE_PORTAL  = var.payments.portal
    DISCLOSURE_URL = var.payments.disclosure_url
  }
  # 中身は infra/stripe.sh が預ける。Terraformは中身を知らないので、stateにも残らない。
  payment_secrets = var.payments == null ? {} : {
    STRIPE_SECRET_KEY     = "${local.name}-stripe-key"
    STRIPE_WEBHOOK_SECRET = "${local.name}-stripe-webhook"
  }
  # 管理画面で利用を止めた人の、次の引き落としも止める。
  admin_secrets = { for name, secret in local.payment_secrets : name => secret if name == "STRIPE_SECRET_KEY" }
  # 空のままなら、AIに関わるものは画面に何も出ない。
  ai_env = var.ai_enabled ? merge(local.spending_env, {
    WORKER_URL       = local.worker_url
    TASK_QUEUE       = google_cloud_tasks_queue.ai.id
    AGENT_TASK_QUEUE = google_cloud_tasks_queue.agents.id
    TASK_ACCOUNT     = google_service_account.tasks.email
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
  # 同期サーバーは、もうAUTH_PROJECT_IDを読まない。1つ前の版に戻しても起動するように、しばらく渡しておく。
  auth_env = {
    AUTH_PROJECT_ID   = var.project_id
    SIGN_IN_PROVIDERS = join(",", var.sign_in_providers)
  }
  # 相手のIPアドレスが入るヘッダー（domain.tf）。ロードバランサーがなければ、Cloud Runが書くものを見る。
  visitor_env = var.domain == null ? {} : { CLIENT_IP_HEADER = local.client_ip_header }
  terms_env = length(var.terms) == 0 ? {} : {
    TERMS = jsonencode([for terms in var.terms : {
      version    = terms.version
      url        = terms.url
      privacyUrl = terms.privacy_url
      points     = terms.points
      changes    = terms.changes
    }])
  }
  anthropic_env = var.ai_anthropic == null ? {} : {
    ANTHROPIC_ORGANIZATION_ID    = var.ai_anthropic.organization_id
    ANTHROPIC_FEDERATION_RULE_ID = var.ai_anthropic.federation_rule_id
    ANTHROPIC_SERVICE_ACCOUNT_ID = var.ai_anthropic.service_account_id
    ANTHROPIC_WORKSPACE_ID       = var.ai_anthropic.workspace_id
  }
  # GitHub Actionsが差し替えるので、Terraformは元に戻さない。
  jobs = {
    migrate = {
      account = google_service_account.migrator.email
      env = merge(local.database_env, {
        DB_USER      = google_sql_user.migrator.name
        APP_DB_ROLES = join(",", [google_sql_user.api.name, google_sql_user.worker.name, google_sql_user.admin_server.name])
      })
    }
    purge = {
      account = google_service_account.api.email
      env = merge(local.database_env, local.files_env, {
        DB_USER           = google_sql_user.api.name
        DATABASE_ALERT_GB = tostring(var.database_alert_gb)
      })
    }
  }
}

resource "google_cloud_run_v2_service" "app" {
  project             = var.project_id
  name                = local.name
  location            = var.region
  deletion_protection = var.environment == "prod"
  ingress             = local.ingress
  # 誰でも開ける。中身は、API自身がログインと参加者を確かめて守る。
  invoker_iam_disabled = true

  scaling {
    min_instance_count = var.min_instances
    max_instance_count = var.max_instances
  }

  template {
    service_account = google_service_account.api.email
    # ほとんどは、すぐに返る。画像ごと書き出すzipだけは、遅い回線だと長くかかる。
    timeout                          = "900s"
    max_instance_request_concurrency = 80

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.main.id
        subnetwork = google_compute_subnetwork.main.id
      }
    }

    containers {
      image = local.placeholder_image

      dynamic "env" {
        for_each = merge(local.database_env, local.files_env, local.auth_env, local.ai_env, local.visitor_env, local.terms_env, local.payment_env, {
          DB_USER        = google_sql_user.api.name
          APP_URL        = local.app_url
          ACCOUNT_URL    = local.account_url
          DRIVE_URL      = local.drive_url
          AUTH_API_KEY   = google_apikeys_key.web.key_string
          AUTH_DOMAIN    = local.auth_domain
          SYNC_URL       = replace(local.sync_url, "https://", "wss://")
          SIGNUP_MODE    = var.signup_mode
          ALLOWED_EMAILS = join(",", var.allowed_emails)
          ADMIN_EMAILS   = join(",", var.admin_emails)
          CONTACT_EMAIL  = var.contact_email
        })
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.payment_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi" # いちばん大きなノートを読み書きしても足りる大きさ
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }

  depends_on = [google_project_iam_member.database_connect, google_project_iam_member.database_login]
}

# 書いている人とつながり続けるサーバー。APIとは、止め時も増やし方も違うので分ける。
resource "google_cloud_run_v2_service" "sync" {
  project              = var.project_id
  name                 = "${local.name}-sync"
  location             = var.region
  deletion_protection  = var.environment == "prod"
  ingress              = local.ingress
  invoker_iam_disabled = true

  scaling {
    min_instance_count = var.min_instances
    max_instance_count = var.max_sync_instances
  }

  template {
    service_account = google_service_account.api.email
    # つながっていられる上限。過ぎると切れて、画面が続きからつなぎ直す。
    timeout                          = "3600s"
    max_instance_request_concurrency = 1000

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.main.id
        subnetwork = google_compute_subnetwork.main.id
      }
    }

    containers {
      # 起動するファイルは infra/deploy.sh が指定する。仮のイメージには入っていないため。
      image = local.placeholder_image

      dynamic "env" {
        for_each = merge(local.database_env, local.auth_env, local.visitor_env, {
          DB_USER = google_sql_user.api.name
          # 使いすぎた人を自動で止めるときに、運営する人だけは止めない。
          ADMIN_EMAILS = join(",", var.admin_emails)
        })
        content {
          name  = env.key
          value = env.value
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        # 届いた更新のあとに、一覧や履歴へ反映する仕事がある。その間も動かし続ける。
        cpu_idle          = false
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }

  depends_on = [google_project_iam_member.database_connect, google_project_iam_member.database_login]
}

# 運営する人だけが使う、管理画面のサーバー。入口（Identity-Aware Proxy）が、許したGoogleアカウントだけを通す。
# 入口は、サーバーの全体にかかる。だれでも開けるNotesとは、サーバーを分けるしかない。
resource "google_cloud_run_v2_service" "admin" {
  project             = var.project_id
  name                = local.admin_name
  location            = var.region
  deletion_protection = var.environment == "prod"
  ingress             = local.ingress
  iap_enabled         = true

  scaling {
    min_instance_count = 0
    max_instance_count = 1
  }

  template {
    service_account                  = google_service_account.admin.email
    timeout                          = "60s"
    max_instance_request_concurrency = 80

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.main.id
        subnetwork = google_compute_subnetwork.main.id
      }
    }

    containers {
      # 起動するファイルは infra/deploy.sh が指定する。仮のイメージには入っていないため。
      image = local.placeholder_image

      dynamic "env" {
        for_each = merge(local.database_env, local.spending_env, local.plus_env, {
          DB_USER     = google_sql_user.admin_server.name
          APP_URL     = local.app_url
          ACCOUNT_URL = local.account_url
          DRIVE_URL   = local.drive_url
          ADMIN_URL   = local.admin_url
          # 入口が書く証明書の、あて先。サーバーは、これが自分あてかを、毎回確かめる。
          IAP_AUDIENCE  = "/projects/${data.google_project.this.number}/locations/${var.region}/services/${local.admin_name}"
          ADMIN_EMAILS  = join(",", var.admin_emails)
          CONTACT_EMAIL = var.contact_email
        })
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.admin_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }

  depends_on = [google_project_iam_member.database_connect, google_project_iam_member.database_login]
}

# AIの返事を書き、エージェントを働かせるサーバー。1回の仕事が長いので、APIとは分ける。外からは呼べない。
resource "google_cloud_run_v2_service" "worker" {
  project             = var.project_id
  name                = "${local.name}-worker"
  location            = var.region
  deletion_protection = var.environment == "prod"
  ingress             = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  # 列とスケジューラーは、このURLあてだと名乗って呼ぶ。
  custom_audiences = [local.worker_url]

  scaling {
    min_instance_count = 0
    max_instance_count = var.max_worker_instances
  }

  template {
    service_account = google_service_account.worker.email
    # 1つの返事は5分、エージェントの仕事は8分で打ち切る。その片付けまで待てる長さにする。
    timeout                          = "600s"
    max_instance_request_concurrency = local.works_per_worker

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.main.id
        subnetwork = google_compute_subnetwork.main.id
      }
    }

    containers {
      # 起動するファイルは infra/deploy.sh が指定する。仮のイメージには入っていないため。
      image = local.placeholder_image

      dynamic "env" {
        for_each = merge(local.database_env, local.recordings_env, local.ai_env, local.anthropic_env, {
          DB_USER       = google_sql_user.worker.name
          AI_PROVIDER   = var.ai_anthropic == null ? "google-cloud" : "anthropic"
          AI_PROJECT_ID = var.project_id
          AI_MODEL      = var.ai_model
          AI_LOCATION   = var.ai_location
        })
        content {
          name  = env.key
          value = env.value
        }
      }

      resources {
        limits = {
          cpu = "1"
          # とても長いノートの返事が、8つ重なっても足りる大きさ。録音は、小さくしたものを、作る間だけここに置く（1時間で約30MB）。
          memory = "2Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 60
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
    ]
  }

  depends_on = [google_project_iam_member.database_connect, google_project_iam_member.database_login]
}

# AIの仕事の列。workerが落ちても、待ってからもう一度渡す。
resource "google_cloud_tasks_queue" "ai" {
  project  = var.project_id
  location = var.region
  name     = "${local.name}-ai"

  rate_limits {
    max_concurrent_dispatches = local.replies_at_once
    max_dispatches_per_second = 5
  }
  retry_config {
    max_attempts  = 8
    min_backoff   = "5s"
    max_backoff   = "60s"
    max_doublings = 4
  }
  depends_on = [google_project_service.this]
}

# エージェントの仕事の列。急がないので、少しずつ渡す。
resource "google_cloud_tasks_queue" "agents" {
  project  = var.project_id
  location = var.region
  name     = "${local.name}-agents"

  rate_limits {
    max_concurrent_dispatches = local.agents_at_once
    max_dispatches_per_second = 1
  }
  retry_config {
    max_attempts  = 8
    min_backoff   = "30s"
    max_backoff   = "300s"
    max_doublings = 4
  }
  depends_on = [google_project_service.this]
}

resource "google_cloud_run_v2_job" "jobs" {
  for_each            = local.jobs
  project             = var.project_id
  name                = "${local.name}-${each.key}"
  location            = var.region
  deletion_protection = false

  template {
    template {
      service_account = each.value.account
      timeout         = "900s"
      max_retries     = 0

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.main.id
          subnetwork = google_compute_subnetwork.main.id
        }
      }

      containers {
        image   = local.placeholder_image
        command = ["node"]
        args    = ["dist/jobs/${each.key}.js"]
        dynamic "env" {
          for_each = each.value.env
          content {
            name  = env.key
            value = env.value
          }
        }
        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [client, client_version, template[0].template[0].containers[0].image]
  }

  depends_on = [google_project_iam_member.database_connect, google_project_iam_member.database_login]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.jobs["purge"].name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

resource "google_cloud_scheduler_job" "purge" {
  project     = var.project_id
  region      = var.region
  name        = "${local.name}-purge"
  description = "30日の猶予が過ぎたプロジェクト、ノート、履歴と、消された録音を完全に消す"
  schedule    = "20 4 * * *"
  time_zone   = "Asia/Tokyo"
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.jobs["purge"].id}:run"
    oauth_token {
      service_account_email = google_service_account.scheduler.email
    }
  }
}

# 1分ごとに、時刻の来たエージェントがいないかを見る。1回抜けても、次の回が拾う。
resource "google_cloud_scheduler_job" "agents" {
  project          = var.project_id
  region           = var.region
  name             = "${local.name}-agents"
  description      = "時刻の来たエージェントを働かせる"
  schedule         = "* * * * *"
  time_zone        = "Asia/Tokyo"
  attempt_deadline = "60s"
  paused           = !var.ai_enabled
  http_target {
    http_method = "POST"
    uri         = "${local.worker_url}/tick"
    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = local.worker_url
    }
  }
  depends_on = [google_cloud_run_v2_service_iam_member.scheduler_calls_worker]
}
