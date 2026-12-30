# ログインそのものの設定（Identity Platform）は、画面から手で行う（docs/setup-google-cloud.md）。
# プロジェクトに1つしかなく、ほかの製品と共用する。ここに書くと、ほかの製品のドメインを消してしまう。

# ブラウザに渡る公開の値。使える場所と相手を絞っておく。
resource "google_apikeys_key" "web" {
  project      = var.project_id
  name         = "${local.name}-web"
  display_name = "Brainoid Notes web"
  restrictions {
    browser_key_restrictions {
      allowed_referrers = distinct([
        "${local.app_url}/*",
        "${local.run_url}/*",
        "https://${local.auth_domain}/*",
      ])
    }
    api_targets {
      service = "identitytoolkit.googleapis.com"
    }
    api_targets {
      service = "securetoken.googleapis.com"
    }
  }
  depends_on = [google_project_service.this]
}
