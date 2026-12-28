# Googleログインの有効化だけは、画面から手で行う（docs/setup-google-cloud.md）。
# OAuthの秘密の値を、Terraformの状態ファイルに残さないため。
resource "google_identity_platform_config" "main" {
  project = var.project_id
  authorized_domains = compact([
    local.auth_domain,
    trimprefix(local.run_url, "https://"),
    var.domain,
  ])
  sign_in {
    allow_duplicate_emails = false
  }
  depends_on = [google_project_service.this]
}

# ブラウザに渡る公開の値。使える場所と相手を絞っておく。
resource "google_apikeys_key" "web" {
  project      = var.project_id
  name         = "brainoid-web"
  display_name = "Brainoid Note web"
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
