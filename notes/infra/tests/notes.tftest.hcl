# Google Cloudにつながずに、構成を確かめる。
mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      name   = "projects/test-project/serviceAccounts/mock@test-project.iam.gserviceaccount.com"
      email  = "mock@test-project.iam.gserviceaccount.com"
      member = "serviceAccount:mock@test-project.iam.gserviceaccount.com"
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
  platform = {
    project_id        = "test-project"
    project_number    = "123456789"
    region            = "asia-northeast1"
    keep              = false
    ingress           = "INGRESS_TRAFFIC_ALL"
    network           = "projects/test-project/global/networks/brainoid"
    subnetwork        = "projects/test-project/regions/asia-northeast1/subnetworks/brainoid"
    database_instance = "brainoid"
    placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
  }
  app_member           = "serviceAccount:app@example.com"
  scheduler            = { email = "scheduler@example.com", member = "serviceAccount:scheduler@example.com" }
  min_instances        = 0
  max_sync_instances   = 1
  max_worker_instances = 2
  ai_enabled           = true
  sync_env             = { SIGN_IN_PROVIDERS = "google" }
  worker_env           = { AI_MODEL = "claude" }
}

run "sync" {
  command = plan

  assert {
    condition     = !google_cloud_run_v2_service.sync.template[0].containers[0].resources[0].cpu_idle
    error_message = "同期サーバーは、返事をしたあとも動き続けること"
  }
  assert {
    condition = { for env in google_cloud_run_v2_service.sync.template[0].containers[0].env : env.name => env.value } == {
      SIGN_IN_PROVIDERS = "google"
      DB_USER           = "mock@test-project.iam"
    }
    error_message = "渡した設定だけで動き、AIの仕事の渡し先を教えないこと"
  }
}

run "ai" {
  command = apply

  assert {
    condition     = google_cloud_run_v2_service.worker.ingress == "INGRESS_TRAFFIC_INTERNAL_ONLY" && google_cloud_run_v2_service.worker.invoker_iam_disabled != true
    error_message = "AIのサーバーは、外からも、名乗らない相手からも呼べないこと"
  }
  assert {
    condition = (
      google_cloud_run_v2_service_iam_member.tasks_call_worker.role == "roles/run.invoker" &&
      google_cloud_run_v2_service_iam_member.scheduler_calls_worker.member == "serviceAccount:scheduler@example.com"
    )
    error_message = "列とスケジューラーが、AIのサーバーを呼べること"
  }
  assert {
    condition = output.queue_env == tomap({
      WORKER_URL       = "https://brainoid-notes-worker-123456789.asia-northeast1.run.app"
      TASK_QUEUE       = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-ai"
      AGENT_TASK_QUEUE = "projects/test-project/locations/asia-northeast1/queues/brainoid-notes-agents"
      TASK_ACCOUNT     = "mock@test-project.iam.gserviceaccount.com"
    })
    error_message = "APIに、仕事の渡し先が渡ること"
  }
  assert {
    condition = { for env in google_cloud_run_v2_service.worker.template[0].containers[0].env : env.name => env.value } == merge(output.queue_env, {
      AI_MODEL = "claude"
      DB_USER  = "mock@test-project.iam"
    })
    error_message = "AIのサーバーにも、同じ渡し先が渡ること"
  }
  assert {
    condition     = google_cloud_tasks_queue.ai.rate_limits[0].max_concurrent_dispatches + google_cloud_tasks_queue.agents.rate_limits[0].max_concurrent_dispatches < var.max_worker_instances * google_cloud_run_v2_service.worker.template[0].max_instance_request_concurrency
    error_message = "2つの列が目いっぱい渡しても、時刻の見回りが入る余地があること"
  }
  assert {
    condition     = google_cloud_scheduler_job.agents.http_target[0].uri == "https://brainoid-notes-worker-123456789.asia-northeast1.run.app/tick" && google_cloud_scheduler_job.agents.http_target[0].oidc_token[0].audience == one(google_cloud_run_v2_service.worker.custom_audiences) && !google_cloud_scheduler_job.agents.paused
    error_message = "1分ごとに、AIのサーバーが受け付ける名乗り方で呼ぶこと"
  }
}

run "one_worker" {
  command = plan

  variables {
    max_worker_instances = 1
  }

  assert {
    condition     = google_cloud_tasks_queue.ai.rate_limits[0].max_concurrent_dispatches == 3
    error_message = "1台でも、返事の場所が残ること"
  }
}

run "without_ai" {
  command = plan

  variables {
    ai_enabled = false
  }

  assert {
    condition     = length(output.queue_env) == 0 && google_cloud_scheduler_job.agents.paused
    error_message = "切ったら、仕事の渡し先がどこにも渡らず、エージェントの見回りも止まること"
  }
}

run "behind_the_load_balancer" {
  command = plan

  variables {
    behind_load_balancer = true
    security_policy      = "projects/test-project/global/securityPolicies/flood"
    visitor_headers      = ["x-client-ip:{client_ip_address}"]
  }

  assert {
    condition     = google_compute_backend_service.sync[0].security_policy == var.security_policy
    error_message = "1つの回線からの大量のアクセスが、同期サーバーに届かないこと"
  }

  assert {
    condition     = google_compute_backend_service.sync[0].custom_request_headers == toset(["x-client-ip:{client_ip_address}"])
    error_message = "ロードバランサーが書いたIPアドレスで、相手を見分けられること"
  }
}

run "needs_a_flood_limit" {
  command = plan

  variables {
    behind_load_balancer = true
  }
  expect_failures = [var.security_policy]
}
