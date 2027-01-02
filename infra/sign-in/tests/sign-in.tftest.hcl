# Google Cloudにつながずに確かめる。
mock_provider "google" {}

variables {
  project_id         = "test-project"
  authorized_domains = ["test-project.firebaseapp.com", "account.example.com"]
}

run "sign_in" {
  command = plan

  assert {
    condition     = google_identity_platform_config.this.authorized_domains == tolist(["test-project.firebaseapp.com", "account.example.com"])
    error_message = "書いたドメインが、そのままの順で渡ること"
  }
  assert {
    condition     = !google_identity_platform_config.this.sign_in[0].allow_duplicate_emails
    error_message = "同じメールアドレスの人を、2人作れないこと"
  }
  assert {
    condition = !anytrue([
      google_identity_platform_config.this.sign_in[0].email[0].enabled,
      google_identity_platform_config.this.sign_in[0].phone_number[0].enabled,
      google_identity_platform_config.this.sign_in[0].anonymous[0].enabled,
    ])
    error_message = "つないだサービスを通さずに、利用者を増やせないこと"
  }
  assert {
    condition     = !google_project_service.identity.disable_on_destroy
    error_message = "ここを消しても、ほかの製品のログインが止まらないこと"
  }
}

run "without_handler" {
  command = plan
  variables {
    authorized_domains = ["account.example.com"]
  }
  expect_failures = [var.authorized_domains]
}

run "with_url" {
  command = plan
  variables {
    authorized_domains = ["test-project.firebaseapp.com", "https://account.example.com"]
  }
  expect_failures = [var.authorized_domains]
}
