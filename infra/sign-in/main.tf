# ログインの設定（Identity Platform）。プロジェクトに1つしかなく、すべての製品で共用する。
#
# 次の2つは、画面から手で行う（infra/README.md）。
# - アプリの名前とクライアント（Google Auth Platform）。OpenTofuからもTerraformからも、変える方法がない。
# - GoogleやGitHubとの接続。ここに書くと、クライアントの秘密の値が、stateに入り、変更の一覧にも出る。

resource "google_project_service" "identity" {
  project            = var.project_id
  service            = "identitytoolkit.googleapis.com"
  disable_on_destroy = false
}

# 書いていない項目（多要素認証など）は、画面で決めたとおりに残る。
# 読んだ値はstateに入る。公開のAPIキーのほかに、パスワードを照らし合わせる鍵も入る。stateは暗号化してから保存する。
# destroyしても、ログインの設定は消えない。OpenTofuの管理から外れるだけ。
resource "google_identity_platform_config" "this" {
  project            = var.project_id
  authorized_domains = var.authorized_domains
  sign_in {
    # 同じメールアドレスの人を、2人作らせない。Accountは、断られたことを見て、前と同じ方法でのログインを案内する。
    allow_duplicate_emails = false
    # どの製品も使わない。開けておくと、公開の値だけで、だれでも利用者を増やせる。
    email {
      enabled = false
    }
    phone_number {
      enabled = false
    }
    anonymous {
      enabled = false
    }
  }
  depends_on = [google_project_service.identity]
}
